// 英语补差后端：Cloudflare Worker + D1
// 所有接口在 /api 下。教学硬约束在服务端强制：每段 600 秒、提示最多 3 级、无扣分字段、点词即入待学。
import { identify } from './auth.js';
import { BASIC_WORDS } from './basic_words.js';
import {
  SESSION_LIMIT_SEC, GRACE_SEC, SKILLS, SEGMENTS, INTERVALS,
  outcomeOf, nextBox, nextDue, statusOf, localDate, addDays,
  spellingHints, choiceHints, unknownTokens, lemmaCandidates, tokenize, countWords, shuffle,
} from './logic.js';

class HttpError extends Error {
  constructor(status, code, detail) { super(code); this.status = status; this.code = code; this.detail = detail; }
}

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
});

function clock(request, env) {
  if (env.DEV_MODE === '1') {
    const h = request.headers.get('X-Dev-Now');
    if (h) return Number(h);
  }
  return Date.now();
}

async function body(request, allowed) {
  let data;
  try { data = await request.json(); } catch { throw new HttpError(400, 'bad_json'); }
  if (!data || typeof data !== 'object') throw new HttpError(400, 'bad_json');
  const extra = Object.keys(data).filter(k => !allowed.includes(k));
  if (extra.length) throw new HttpError(400, 'unexpected_fields', extra);   // 拒收多余字段，例如真实姓名
  return data;
}

const db = env => ({
  first: (sql, ...a) => env.DB.prepare(sql).bind(...a).first(),
  all: async (sql, ...a) => (await env.DB.prepare(sql).bind(...a).all()).results || [],
  run: (sql, ...a) => env.DB.prepare(sql).bind(...a).run(),
});

async function guardianFor(env, email, now) {
  const q = db(env);
  let g = await q.first('SELECT * FROM guardian WHERE email = ?', email);
  if (!g) {
    const id = crypto.randomUUID();
    await q.run('INSERT INTO guardian (id, email, created_at) VALUES (?, ?, ?)', id, email, new Date(now).toISOString());
    g = { id, email };
  }
  return g;
}

async function requireStudent(env, guardian, studentId) {
  const link = await db(env).first(
    'SELECT role FROM guardian_student WHERE guardian_id = ? AND student_id = ?', guardian.id, studentId);
  if (!link) throw new HttpError(403, 'not_your_student');
  return link.role;
}

async function openSession(env, guardian, sessionId, now) {
  const q = db(env);
  const s = await q.first('SELECT * FROM study_session WHERE id = ?', sessionId);
  if (!s) throw new HttpError(404, 'no_session');
  await requireStudent(env, guardian, s.student_id);
  if (s.ended_at) throw new HttpError(409, 'session_ended');
  const elapsed = (now - s.started_at) / 1000;
  if (elapsed > SESSION_LIMIT_SEC + GRACE_SEC) {
    await q.run('UPDATE study_session SET ended_at = ?, seconds = ?, closed_reason = ? WHERE id = ?',
      s.started_at + SESSION_LIMIT_SEC * 1000, SESSION_LIMIT_SEC, 'time_limit', s.id);
    throw new HttpError(409, 'session_time_up');
  }
  return s;
}

// 把一个词做成可练习的条目：听（听音选词形）、写（听音拼写）、认读（看词选义）
async function itemFor(env, w) {
  const q = db(env);
  const forms = await q.all(
    'SELECT word FROM word WHERE id != ? AND is_phrase = ? AND level = ? ORDER BY random() LIMIT 3', w.id, w.is_phrase, w.level);
  const means = await q.all(
    'SELECT meaning FROM word WHERE id != ? AND level = ? ORDER BY random() LIMIT 3', w.id, w.level);
  return {
    word_id: w.id, word: w.word, phonetic: w.phonetic, meaning: w.meaning,
    spelling_hints: spellingHints(w.word),
    choice_hints: choiceHints(),
    listen_options: shuffle([w.word, ...forms.map(x => x.word)]),
    read_options: shuffle([w.meaning, ...means.map(x => x.meaning)]),
  };
}

async function knownSet(env, studentId) {
  const rows = await db(env).all(
    `SELECT DISTINCT lower(w.word) AS word FROM word_state s JOIN word w ON w.id = s.word_id
     WHERE s.student_id = ? AND s.status IN ('learning','known')`, studentId);
  const set = new Set(BASIC_WORDS);
  for (const r of rows) for (const t of tokenize(r.word)) set.add(t);
  return set;
}

async function findWordByToken(env, token) {
  for (const c of lemmaCandidates(token.toLowerCase())) {
    const w = await db(env).first('SELECT * FROM word WHERE lower(word) = ? LIMIT 1', c);
    if (w) return w;
  }
  return null;
}

const routes = [];
const route = (method, pattern, handler) => routes.push({ method, re: new RegExp(`^${pattern}$`), handler });

route('GET', '/api/health', async () => ({ ok: true }));

route('GET', '/api/me', async ({ env, guardian }) => {
  const students = await db(env).all(
    `SELECT s.id, s.nickname, s.grade, s.start_date, gs.role FROM student s
     JOIN guardian_student gs ON gs.student_id = s.id WHERE gs.guardian_id = ?`, guardian.id);
  return { email: guardian.email, students };
});

route('POST', '/api/students', async ({ env, guardian, request, now }) => {
  const b = await body(request, ['nickname', 'grade']);
  const nickname = String(b.nickname || '').trim();
  if (!nickname || nickname.length > 20) throw new HttpError(400, 'nickname_1_to_20_chars');
  const grade = Number(b.grade || 8);
  if (!(grade >= 1 && grade <= 9)) throw new HttpError(400, 'bad_grade');
  const id = crypto.randomUUID();
  const q = db(env);
  await q.run('INSERT INTO student (id, nickname, grade, start_date, created_at) VALUES (?, ?, ?, ?, ?)',
    id, nickname, grade, localDate(now), new Date(now).toISOString());
  await q.run('INSERT INTO guardian_student (guardian_id, student_id, role) VALUES (?, ?, ?)', guardian.id, id, 'owner');
  return { id, nickname, grade };
});

// 家长邀请爱人：对方用这个邮箱通过 Access 登录后即可看到同一个孩子
route('POST', '/api/students/([\\w-]+)/guardians', async ({ env, guardian, request, now, m }) => {
  const role = await requireStudent(env, guardian, m[1]);
  if (role !== 'owner') throw new HttpError(403, 'owner_only');
  const b = await body(request, ['email']);
  const email = String(b.email || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(400, 'bad_email');
  const g = await guardianFor(env, email, now);
  await db(env).run('INSERT OR IGNORE INTO guardian_student (guardian_id, student_id, role) VALUES (?, ?, ?)', g.id, m[1], 'companion');
  return { ok: true, email };
});

route('GET', '/api/students/([\\w-]+)/today', async ({ env, guardian, now, m }) => {
  await requireStudent(env, guardian, m[1]);
  const q = db(env);
  const today = localDate(now);
  const segs = await q.all(
    'SELECT segment, SUM(COALESCE(seconds,0)) AS sec FROM study_session WHERE student_id = ? AND local_date = ? GROUP BY segment', m[1], today);
  const due = await q.first(
    `SELECT COUNT(*) AS n FROM word_state WHERE student_id = ? AND status != 'todo' AND next_due <= ?`, m[1], today);
  const done = Object.fromEntries(SEGMENTS.map(s => [s, 0]));
  for (const r of segs) done[r.segment] = r.sec;
  return { date: today, seconds_by_segment: done, review_due: due.n, limit_sec: SESSION_LIMIT_SEC };
});

route('POST', '/api/sessions', async ({ env, guardian, request, now }) => {
  const b = await body(request, ['student_id', 'segment']);
  await requireStudent(env, guardian, b.student_id);
  if (!SEGMENTS.includes(b.segment)) throw new HttpError(400, 'bad_segment');
  const q = db(env);
  // 同一个孩子同时只允许一段在进行：旧的未结束会话按实际时长收尾
  const open = await q.all('SELECT * FROM study_session WHERE student_id = ? AND ended_at IS NULL', b.student_id);
  for (const s of open) {
    const sec = Math.min(SESSION_LIMIT_SEC, Math.round((now - s.started_at) / 1000));
    await q.run('UPDATE study_session SET ended_at = ?, seconds = ?, closed_reason = ? WHERE id = ?', s.started_at + sec * 1000, sec, 'superseded', s.id);
  }
  const id = crypto.randomUUID();
  await q.run('INSERT INTO study_session (id, student_id, segment, started_at, local_date) VALUES (?, ?, ?, ?, ?)',
    id, b.student_id, b.segment, now, localDate(now));
  return { id, started_at: now, limit_sec: SESSION_LIMIT_SEC };
});

route('POST', '/api/sessions/([\\w-]+)/end', async ({ env, guardian, now, m }) => {
  const q = db(env);
  const s = await q.first('SELECT * FROM study_session WHERE id = ?', m[1]);
  if (!s) throw new HttpError(404, 'no_session');
  await requireStudent(env, guardian, s.student_id);
  if (!s.ended_at) {
    const sec = Math.min(SESSION_LIMIT_SEC, Math.round((now - s.started_at) / 1000));
    const reason = sec >= SESSION_LIMIT_SEC ? 'time_limit' : 'done';
    await q.run('UPDATE study_session SET ended_at = ?, seconds = ?, closed_reason = ? WHERE id = ?', s.started_at + sec * 1000, sec, reason, s.id);
  }
  const n = await q.first('SELECT COUNT(DISTINCT word_id) AS n FROM attempt WHERE session_id = ?', m[1]);
  return { ok: true, words_practised: n.n };
});

// A 段：下一组新词（3~4 个）。点词查询进来的待学词优先。
route('GET', '/api/students/([\\w-]+)/learn/next', async ({ env, guardian, m }) => {
  await requireStudent(env, guardian, m[1]);
  const q = db(env);
  let words = await q.all(
    `SELECT DISTINCT w.* FROM word_state s JOIN word w ON w.id = s.word_id
     WHERE s.student_id = ? AND s.status = 'todo' ORDER BY s.first_seen, w.id LIMIT 4`, m[1]);
  let theme = '阅读里点过的词';
  if (words.length < 3) {
    const g = await q.first(
      `SELECT g.* FROM word_group g WHERE EXISTS (
         SELECT 1 FROM word w WHERE w.group_id = g.id AND NOT EXISTS (
           SELECT 1 FROM word_state s WHERE s.student_id = ? AND s.word_id = w.id AND s.status != 'todo'))
       ORDER BY g.seq LIMIT 1`, m[1]);
    if (!g) return { done: true, words: [] };
    words = await q.all(
      `SELECT w.* FROM word w WHERE w.group_id = ? AND NOT EXISTS (
         SELECT 1 FROM word_state s WHERE s.student_id = ? AND s.word_id = w.id AND s.status != 'todo') ORDER BY w.id`, g.id, m[1]);
    theme = g.theme;
  }
  const items = [];
  for (const w of words) items.push(await itemFor(env, w));
  return { done: false, theme, words: items };
});

// 提交一次作答：只记提示级别和是否看了答案，然后调整复习时间
route('POST', '/api/attempts', async ({ env, guardian, request, now }) => {
  const b = await body(request, ['session_id', 'word_id', 'skill', 'hint_level', 'answer_shown']);
  const s = await openSession(env, guardian, b.session_id, now);
  if (!SKILLS.includes(b.skill)) throw new HttpError(400, 'bad_skill');
  const hint = Number(b.hint_level);
  if (!Number.isInteger(hint) || hint < 0 || hint > 3) throw new HttpError(400, 'hint_level_0_to_3');
  const shown = b.answer_shown ? 1 : 0;
  const q = db(env);
  const w = await q.first('SELECT id FROM word WHERE id = ?', b.word_id);
  if (!w) throw new HttpError(404, 'no_word');
  const today = localDate(now);
  const outcome = outcomeOf(hint, shown);
  await q.run(
    `INSERT INTO attempt (id, session_id, student_id, word_id, skill, hint_level, answer_shown, outcome, at, local_date)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    crypto.randomUUID(), s.id, s.student_id, w.id, b.skill, hint, shown, outcome, now, today);
  const st = await q.first('SELECT * FROM word_state WHERE student_id = ? AND word_id = ? AND skill = ?', s.student_id, w.id, b.skill);
  // 新学的词从第 1 档开始；todo（点词进来的）也从第 1 档开始
  const fresh = !st || st.status === 'todo';
  const box = fresh ? (outcome === 'first_try' ? 2 : 1) : nextBox(st.box, outcome);
  const due = fresh ? addDays(today, 1) : nextDue(today, box, outcome);
  const status = statusOf(box);
  if (!st) {
    await q.run(`INSERT INTO word_state (student_id, word_id, skill, box, next_due, status, first_seen, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, s.student_id, w.id, b.skill, box, due, status, today, today);
  } else {
    await q.run('UPDATE word_state SET box = ?, next_due = ?, status = ?, updated_at = ? WHERE student_id = ? AND word_id = ? AND skill = ?',
      box, due, status, today, s.student_id, w.id, b.skill);
  }
  // 学过一个技能后，这个词的其他 todo 技能也转为学习中，避免它一直留在待学队列
  await q.run(`UPDATE word_state SET status = 'learning', updated_at = ? WHERE student_id = ? AND word_id = ? AND status = 'todo'`,
    today, s.student_id, w.id);
  return { outcome, box, next_due: due };
});

// C 段：今天到期的复习
route('GET', '/api/students/([\\w-]+)/review', async ({ env, guardian, now, m }) => {
  await requireStudent(env, guardian, m[1]);
  const q = db(env);
  const rows = await q.all(
    `SELECT s.skill, s.box, w.* FROM word_state s JOIN word w ON w.id = s.word_id
     WHERE s.student_id = ? AND s.status != 'todo' AND s.next_due <= ? ORDER BY s.box, s.next_due LIMIT 30`, m[1], localDate(now));
  const items = [];
  for (const r of rows) items.push({ skill: r.skill, box: r.box, ...(await itemFor(env, r)) });
  return { items: shuffle(items) };
});

// B 段：下一篇受控短文（新词最多 1 个）
route('GET', '/api/students/([\\w-]+)/passages/next', async ({ env, guardian, m }) => {
  await requireStudent(env, guardian, m[1]);
  const q = db(env);
  const known = await knownSet(env, m[1]);
  const list = await q.all(
    `SELECT p.* FROM passage p WHERE NOT EXISTS (SELECT 1 FROM passage_read r WHERE r.student_id = ? AND r.passage_id = p.id) ORDER BY p.id`, m[1]);
  for (const p of list) {
    const unknown = unknownTokens(p.body + ' ' + p.title, known);
    if (unknown.length <= 1) {
      const glossary = {};
      for (const t of new Set(tokenize(p.body))) {
        const w = await findWordByToken(env, t);
        if (w) glossary[t] = { word_id: w.id, word: w.word, meaning: w.meaning, phonetic: w.phonetic };
      }
      return { passage: { id: p.id, title: p.title, body: p.body, questions: JSON.parse(p.questions), source_note: p.source_note }, new_words: unknown, glossary };
    }
  }
  return { passage: null, reason: '还没有新词不超过 1 个的短文，先多学几组词' };
});

route('POST', '/api/passages/(\\d+)/done', async ({ env, guardian, request, now, m }) => {
  const b = await body(request, ['session_id']);
  const s = await openSession(env, guardian, b.session_id, now);
  await db(env).run('INSERT OR IGNORE INTO passage_read (student_id, passage_id, session_id, at) VALUES (?, ?, ?, ?)', s.student_id, Number(m[1]), s.id, now);
  return { ok: true };
});

// 点词查询：不扣分；记录，并把词放进待学
route('POST', '/api/lookups', async ({ env, guardian, request, now }) => {
  const b = await body(request, ['student_id', 'passage_id', 'token']);
  await requireStudent(env, guardian, b.student_id);
  const token = String(b.token || '').toLowerCase().slice(0, 40);
  if (!/^[a-z'-]+$/.test(token)) throw new HttpError(400, 'bad_token');
  const q = db(env);
  const w = await findWordByToken(env, token);
  const today = localDate(now);
  await q.run('INSERT INTO lookup (id, student_id, passage_id, token, word_id, at, local_date) VALUES (?, ?, ?, ?, ?, ?, ?)',
    crypto.randomUUID(), b.student_id, b.passage_id || null, token, w ? w.id : null, now, today);
  if (w) {
    for (const skill of SKILLS) {
      await q.run(`INSERT OR IGNORE INTO word_state (student_id, word_id, skill, box, next_due, status, first_seen, updated_at)
        VALUES (?, ?, ?, 1, ?, 'todo', ?, ?)`, b.student_id, w.id, skill, today, today, today);
    }
  }
  return { word: w ? { id: w.id, word: w.word, meaning: w.meaning, phonetic: w.phonetic } : null, queued: !!w };
});

route('GET', '/api/students/([\\w-]+)/writing/prompt', async ({ env, guardian, m }) => {
  await requireStudent(env, guardian, m[1]);
  const w = await db(env).first(
    `SELECT w.word, w.meaning FROM word_state s JOIN word w ON w.id = s.word_id
     WHERE s.student_id = ? AND s.status IN ('learning','known') AND w.is_phrase = 0 ORDER BY random() LIMIT 1`, m[1]);
  if (!w) return { stage: 'sentence', prompt: '用英语写一句话，介绍你自己（例如：I am ...）' };
  return { stage: 'sentence', prompt: `用 ${w.word}（${w.meaning}）写一个英语句子`, word: w.word };
});

route('POST', '/api/writing', async ({ env, guardian, request, now }) => {
  const b = await body(request, ['session_id', 'stage', 'prompt', 'body', 'seconds']);
  const s = await openSession(env, guardian, b.session_id, now);
  if (!['sentence', 'frame', 'essay'].includes(b.stage)) throw new HttpError(400, 'bad_stage');
  const text = String(b.body || '').slice(0, 4000);
  const seconds = Math.max(1, Math.min(SESSION_LIMIT_SEC, Number(b.seconds) || 1));
  const words = countWords(text);
  await db(env).run(`INSERT INTO writing_sample (id, student_id, session_id, stage, prompt, body, words, seconds, at, local_date)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, crypto.randomUUID(), s.student_id, s.id, b.stage, String(b.prompt || '').slice(0, 200), text, words, seconds, now, localDate(now));
  return { words, seconds, words_per_minute: Math.round(words / seconds * 60 * 10) / 10 };
});

route('GET', '/api/students/([\\w-]+)/mastery', async ({ env, guardian, m }) => {
  await requireStudent(env, guardian, m[1]);
  const rows = await db(env).all(
    `SELECT skill, box, COUNT(*) AS n FROM word_state WHERE student_id = ? AND status != 'todo' GROUP BY skill, box`, m[1]);
  const out = {};
  for (const sk of SKILLS) out[sk] = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  for (const r of rows) out[r.skill][r.box] = r.n;
  return { by_skill: out, boxes_meaning: '第1档最生，第5档最熟；按听、写、认读分开统计，不合成总分', intervals_days: INTERVALS };
});

// 家长周报：完成情况、新词、常需提示的词、点查过的词、写作速度。没有分数。
route('GET', '/api/students/([\\w-]+)/report/weekly', async ({ env, guardian, now, m }) => {
  await requireStudent(env, guardian, m[1]);
  const q = db(env);
  const today = localDate(now);
  const from = addDays(today, -6);
  const days = await q.all(
    `SELECT local_date AS date, segment, SUM(COALESCE(seconds,0)) AS sec FROM study_session
     WHERE student_id = ? AND local_date BETWEEN ? AND ? GROUP BY local_date, segment ORDER BY local_date`, m[1], from, today);
  const newWords = await q.all(
    `SELECT DISTINCT w.word, w.meaning FROM word_state s JOIN word w ON w.id = s.word_id
     WHERE s.student_id = ? AND s.status != 'todo' AND s.first_seen BETWEEN ? AND ? ORDER BY w.id`, m[1], from, today);
  const needHelp = await q.all(
    `SELECT w.word, w.meaning, COUNT(*) AS times FROM attempt a JOIN word w ON w.id = a.word_id
     WHERE a.student_id = ? AND a.local_date BETWEEN ? AND ? AND (a.answer_shown = 1 OR a.hint_level >= 2)
     GROUP BY w.id ORDER BY times DESC LIMIT 10`, m[1], from, today);
  const lookups = await q.all(
    `SELECT token, COUNT(*) AS times FROM lookup WHERE student_id = ? AND local_date BETWEEN ? AND ? GROUP BY token ORDER BY times DESC LIMIT 15`, m[1], from, today);
  const writing = await q.first(
    `SELECT COUNT(*) AS n, SUM(words) AS words, SUM(seconds) AS seconds FROM writing_sample WHERE student_id = ? AND local_date BETWEEN ? AND ?`, m[1], from, today);
  const passages = await q.first(
    `SELECT COUNT(*) AS n FROM passage_read WHERE student_id = ? AND at >= ?`, m[1], now - 7 * 86400 * 1000);
  return {
    from, to: today,
    days, new_words: newWords, need_help: needHelp, lookups,
    passages_read: passages.n,
    writing: { pieces: writing.n, words_per_minute: writing.seconds ? Math.round(writing.words / writing.seconds * 600) / 10 : null },
  };
});

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return json({ error: 'not_found' }, 404);
    try {
      const now = clock(request, env);
      const r = routes.find(x => x.method === request.method && x.re.test(url.pathname));
      if (!r) throw new HttpError(404, 'not_found');
      if (url.pathname === '/api/health') return json(await r.handler({}));
      const email = await identify(request, env);
      if (!email) throw new HttpError(401, 'not_signed_in');
      const guardian = await guardianFor(env, email, now);
      const m = url.pathname.match(r.re);
      return json(await r.handler({ env, request, guardian, now, m, url }));
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.code, detail: e.detail }, e.status);
      console.error(e);
      return json({ error: 'server' }, 500);
    }
  },
};
