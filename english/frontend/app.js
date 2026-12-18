// 每日英语：前端（无框架，手机优先）
// 规则：每页 1 个知识点；提示最多 3 级，之后展示答案；界面不出现分数、红叉、排名。
import { api, ApiError, DEV, LOCAL } from './api.js';

const $app = document.getElementById('app');
const $timer = document.getElementById('timer');
const state = { me: null, student: null, session: null, timerId: null, segmentStats: { words: 0 } };

// ---------- 小工具 ----------
const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, '');
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k.nodeType ? k : document.createTextNode(String(k)));
  return el;
};
const render = (...nodes) => { $app.replaceChildren(...nodes.flat().filter(n => n != null && n !== false)); window.scrollTo(0, 0); };
const mins = sec => (sec > 0 && sec < 60 ? '不到1' : String(Math.round(sec / 60)));
const norm = s => s.trim().toLowerCase().replace(/\s+/g, ' ').replace(/[’]/g, "'");

// 发音：优先播放提前生成的音频包（微软神经网络美式语音，见 tools/gen_audio.py）；
// 包里没有的词，或取不到音频时，退回手机自带语音。
let voice = null;
function pickVoice() {
  const vs = speechSynthesis.getVoices().filter(v => /^en/i.test(v.lang));
  const us = vs.filter(v => /en[-_]US/i.test(v.lang));
  voice = us.find(v => /google|natural|neural|enhanced|premium/i.test(v.name)) || us[0] || vs[0] || null;
}
if ('speechSynthesis' in window) { pickVoice(); speechSynthesis.onvoiceschanged = pickVoice; }
function ttsSpeak(text) {
  if (!('speechSynthesis' in window)) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = voice ? voice.lang : 'en-US';
  if (voice) u.voice = voice;
  u.rate = 0.85;
  speechSynthesis.speak(u);
}
// 与 tools/gen_audio.py 的 norm() 保持一致
const audioKey = s => s.replace(/’/g, "'").trim().toLowerCase().replace(/\s+/g, ' ').replace(/^[.,!?;:"()[\]]+|[.,!?;:"()[\]]+$/g, '');
let audioIndex = null;
const audioUrls = new Map();
const player = new Audio();
function loadAudioIndex() {
  if (!audioIndex) audioIndex = fetch('audio/index.json').then(r => (r.ok ? r.json() : { items: {} })).catch(() => ({ items: {} }));
  return audioIndex;
}
async function clipUrl(key) {
  if (audioUrls.has(key)) return audioUrls.get(key);
  const idx = await loadAudioIndex();
  const it = idx.items[key];
  if (!it) return null;
  const [off, len] = it;
  const r = await fetch('audio/pack.bin', { headers: { Range: `bytes=${off}-${off + len - 1}` } });
  if (!r.ok) return null;
  let buf = await r.arrayBuffer();
  if (r.status === 200) buf = buf.slice(off, off + len);   // 服务器不支持 Range 时会整包返回，自己截取
  const url = URL.createObjectURL(new Blob([buf], { type: 'audio/mpeg' }));
  audioUrls.set(key, url);
  return url;
}
async function speak(text) {
  try {
    const url = await clipUrl(audioKey(text));
    if (url) {
      if ('speechSynthesis' in window) speechSynthesis.cancel();
      player.pause();
      player.src = url;
      await player.play();
      return;
    }
  } catch { /* 退回手机语音 */ }
  ttsSpeak(text);
}
loadAudioIndex();
const speakBtn = (text, label = '🔊 点我听') => h('button', { class: 'secondary speak', type: 'button', onclick: () => speak(text) }, label);

// ---------- 会话与计时（服务端也会强制 600 秒） ----------
async function startSession(segment) {
  const s = await api('/sessions', { method: 'POST', body: { student_id: state.student.id, segment } });
  state.session = { ...s, segment, localStart: Date.now() };
  state.segmentStats = { words: 0 };
  $timer.hidden = false;
  clearInterval(state.timerId);
  const tick = () => {
    const left = state.session.limit_sec - Math.floor((Date.now() - state.session.localStart) / 1000);
    if (left <= 0) { finishSession('time'); return; }
    $timer.textContent = `还剩 ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
    $timer.classList.toggle('soon', left <= 60);
  };
  tick();
  state.timerId = setInterval(tick, 1000);
}

async function finishSession(reason = 'done') {
  clearInterval(state.timerId);
  $timer.hidden = true;
  const s = state.session;
  state.session = null;
  if (!s) return;
  let practised = state.segmentStats.words;
  try { practised = (await api(`/sessions/${s.id}/end`, { method: 'POST' })).words_practised; } catch { /* 忽略 */ }
  render(h('div', { class: 'stack' },
    h('h1', {}, reason === 'time' ? '时间到啦，今天这一段完成了' : '这一段完成了'),
    h('div', { class: 'ok' }, `这次练了 ${practised} 个词。`),
    h('a', { class: 'btn', href: '#/' }, '回到今天')));
}

async function guarded(fn) {
  try { await fn(); } catch (e) {
    if (e instanceof ApiError && (e.code === 'session_time_up' || e.code === 'session_ended')) return finishSession('time');
    throw e;
  }
}

async function record(item, skill, hintLevel, shown) {
  if (!state.session) return;
  await guarded(() => api('/attempts', { method: 'POST', body: {
    session_id: state.session.id, word_id: item.word_id, skill, hint_level: hintLevel, answer_shown: shown } }));
}

// ---------- 三种练习 ----------
// 选择题：答不对就给下一级提示（去掉干扰项），3 级后标出答案
function choiceTask({ title, prompt, options, correct, hints, onDone }) {
  let level = 0;
  const $msg = h('div');
  const buttons = options.map(opt => h('button', { type: 'button', onclick: () => pick(opt, btn(opt)) }, opt));
  const btn = opt => buttons[options.indexOf(opt)];
  const wrongLeft = () => buttons.filter(b => !b.classList.contains('gone') && b.textContent !== correct);
  function pick(opt, b) {
    if (opt === correct) {
      buttons.forEach(x => (x.disabled = true));
      b.classList.add('hl');
      $msg.replaceChildren(h('div', { class: 'ok' }, level === 0 ? '对啦！' : '找到了！'));
      setTimeout(() => onDone(level, false), 700);
      return;
    }
    if (level >= 3) {
      buttons.forEach(x => (x.disabled = true));
      btn(correct).classList.add('hl');
      $msg.replaceChildren(h('div', { class: 'note' }, `答案是：${correct}。明天再见它。`));
      setTimeout(() => onDone(3, true), 1400);
      return;
    }
    level += 1;
    if (level <= 2) { const w = wrongLeft()[0]; if (w) w.classList.add('gone'); }
    if (level === 3) btn(correct).classList.add('hl');
    $msg.replaceChildren(h('div', { class: 'hint' }, `再试一次。提示 ${level}/3：${hints[level - 1]}`));
  }
  return h('div', { class: 'card' }, h('div', { class: 'muted small' }, title), prompt, h('div', { class: 'options' }, buttons), $msg);
}

// 拼写：听音写词；每次没拼对给下一级提示，3 级后展示答案并照着打一遍
function spellTask({ item, onDone }) {
  let level = 0;
  let shown = false;
  const $in = h('input', { type: 'text', autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false', inputmode: 'latin', 'aria-label': '拼写' });
  const $msg = h('div');
  const $btn = h('button', { type: 'submit' }, '好了');
  const form = h('form', { class: 'stack', onsubmit: e => { e.preventDefault(); check(); } }, $in, $btn);
  function check() {
    const ok = norm($in.value) === norm(item.word);
    if (ok) {
      $in.disabled = true; $btn.disabled = true;
      $msg.replaceChildren(h('div', { class: 'ok' }, shown ? '照着写对了，明天再练它。' : level === 0 ? '拼对了！' : '拼对了，提示帮上忙了。'));
      setTimeout(() => onDone(level, shown), 800);
      return;
    }
    if (!$in.value.trim()) return;
    if (level >= 3) {
      shown = true;
      $msg.replaceChildren(h('div', { class: 'note' }, `答案是：${item.word}。照着打一遍吧。`));
      $in.value = '';
      $in.focus();
      return;
    }
    level += 1;
    $msg.replaceChildren(h('div', { class: 'hint' }, `差一点，再试一次。提示 ${level}/3：${item.spelling_hints[level - 1]}`));
    $in.select();
  }
  setTimeout(() => $in.focus(), 50);
  return h('div', { class: 'card' },
    h('div', { class: 'muted small' }, '听写'),
    h('p', {}, '听一听，把这个词拼出来：'), speakBtn(item.word), h('p', { class: 'muted small' }, `中文：${item.meaning}`),
    form, $msg);
}

function taskFor(item, skill, onDone) {
  if (skill === 'write') return spellTask({ item, onDone: (l, s) => onDone(l, s) });
  if (skill === 'listen') return choiceTask({
    title: '听音选词', prompt: h('div', {}, h('p', {}, '听一听，是哪个词？'), speakBtn(item.word)),
    options: item.listen_options, correct: item.word, hints: item.choice_hints, onDone });
  return choiceTask({
    title: '认读', prompt: h('div', {}, h('p', { class: 'big-word' }, item.word), h('p', { class: 'muted' }, '它的意思是？')),
    options: item.read_options, correct: item.meaning, hints: item.choice_hints, onDone });
}

// ---------- 页面 ----------
async function home() {
  state.me = await api('/me');
  if (!state.me.students.length) return setup();
  state.student = state.student && state.me.students.find(s => s.id === state.student.id) || state.me.students[0];
  const t = await api(`/students/${state.student.id}/today`);
  const min = s => (t.seconds_by_segment[s] ? mins(t.seconds_by_segment[s]) : 0);
  const seg = (key, title, desc, href) => h('div', { class: 'card seg' },
    h('div', {}, h('b', {}, title), h('div', { class: 'muted small' }, desc), h('div', { class: 'small' }, min(key) ? `今天已学 ${min(key)} 分钟` : '今天还没开始')),
    h('a', { class: min(key) ? 'btn secondary' : 'btn', href }, min(key) ? '再来' : '开始'));
  render(
    h('h1', {}, `${state.student.nickname}，今天的 30 分钟`),
    seg('A', '① 学新词', '一组 3~4 个词：听、看、写、认', '#/learn'),
    seg('B', '② 阅读 / 写作', '只用学过的词的小短文；点词就能查', '#/read'),
    seg('C', '③ 复习', t.review_due ? `今天有 ${t.review_due} 项到期` : '今天没有到期的复习', '#/review'),
    h('p', { class: 'muted small' }, '每段最多 10 分钟，到点会自动结束。'),
    h('div', { class: 'row' }, h('a', { class: 'btn secondary', href: '#/parent' }, '家长视图')),
    DEV ? h('p', { class: 'muted small' }, `开发模式 · 当前身份 ${state.me.email}`) : null,
    LOCAL ? h('p', { class: 'muted small' }, '试用版：进度只存在这台设备的浏览器里，换手机或清除浏览器数据会丢失。') : null);
}

function setup() {
  const $n = h('input', { type: 'text', maxlength: '20', placeholder: '例如：小宇', 'aria-label': '昵称' });
  const $msg = h('div');
  render(h('h1', {}, '先建一个学习档案'),
    h('p', { class: 'muted' }, '只需要一个昵称，不填真实姓名。'),
    h('form', { class: 'stack', onsubmit: async e => {
      e.preventDefault();
      if (!$n.value.trim()) return;
      try { await api('/students', { method: 'POST', body: { nickname: $n.value.trim(), grade: 8 } }); location.hash = '#/'; route(); }
      catch (err) { $msg.replaceChildren(h('div', { class: 'note' }, '没保存上：' + err.code)); }
    } }, $n, h('button', { type: 'submit' }, '保存')), $msg);
}

async function learn() {
  await requireStudent();
  const data = await api(`/students/${state.student.id}/learn/next`);
  if (data.done) return render(h('h1', {}, '词库里的词都学过了'), h('a', { class: 'btn', href: '#/' }, '回到今天'));
  if (!state.session || state.session.segment !== 'A') await startSession('A');
  const words = data.words;
  const steps = [];
  for (const w of words) steps.push({ w, kind: 'intro' }, { w, kind: 'listen' }, { w, kind: 'write' }, { w, kind: 'read' });
  let i = 0;
  const next = () => {
    if (!state.session) return;
    if (i >= steps.length) {
      return render(h('h1', {}, `“${data.theme}”学完了`), h('div', { class: 'ok' }, `${words.map(w => w.word).join('、')}`),
        h('div', { class: 'row' }, h('button', { onclick: () => learn() }, '再学一组'), h('button', { class: 'secondary', onclick: () => finishSession('done') }, '今天这段到这里')));
    }
    const st = steps[i++];
    const bar = h('div', { class: 'progress' }, h('i', { style: `width:${Math.round(i / steps.length * 100)}%` }));
    const head = h('div', {}, h('div', { class: 'muted small' }, `${data.theme} · ${words.length} 个词`), bar);
    if (st.kind === 'intro') {
      return render(head, h('div', { class: 'card stack' },
        h('div', { class: 'muted small' }, '新词'), speakBtn(st.w.word),
        h('p', { class: 'big-word' }, st.w.word), h('div', { class: 'phon' }, st.w.phonetic || ''), h('div', {}, st.w.meaning),
        h('button', { onclick: next }, '记住了，下一步')));
    }
    render(head, taskFor(st.w, st.kind, async (lvl, shown) => {
      await record(st.w, st.kind, lvl, shown);
      state.segmentStats.words += st.kind === 'read' ? 1 : 0;
      next();
    }));
  };
  next();
}

async function review() {
  await requireStudent();
  const { items } = await api(`/students/${state.student.id}/review`);
  if (!items.length) return render(h('h1', {}, '今天没有要复习的'), h('p', { class: 'muted' }, '学过的词会按 1、2、4、7、15 天的间隔回来。'), h('a', { class: 'btn', href: '#/' }, '回到今天'));
  if (!state.session || state.session.segment !== 'C') await startSession('C');
  let i = 0;
  const next = () => {
    if (!state.session) return;
    if (i >= items.length) return finishSession('done');
    const it = items[i++];
    render(h('div', { class: 'muted small' }, `复习 ${i}/${items.length}`),
      h('div', { class: 'progress' }, h('i', { style: `width:${Math.round(i / items.length * 100)}%` })),
      taskFor(it, it.skill, async (lvl, shown) => { await record(it, it.skill, lvl, shown); state.segmentStats.words += 1; next(); }));
  };
  next();
}

async function read() {
  await requireStudent();
  const data = await api(`/students/${state.student.id}/passages/next`);
  if (!data.passage) return writeTask(data.reason);
  if (!state.session || state.session.segment !== 'B') await startSession('B');
  const p = data.passage;
  const looked = new Set();
  const $pop = h('div', { class: 'pop', hidden: true });
  const showWord = async (tok, span) => {
    span.classList.add('looked');
    const g = data.glossary[tok];
    $pop.hidden = false;
    $pop.replaceChildren(h('b', {}, tok), ' ', h('span', { class: 'phon' }, g ? g.phonetic || '' : ''), h('div', {}, g ? g.meaning : '查询中…'),
      h('div', { class: 'row' }, speakBtn(tok, '🔊'), h('button', { class: 'ghost', onclick: () => ($pop.hidden = true) }, '关闭')));
    if (!looked.has(tok)) {
      looked.add(tok);
      try {
        const r = await api('/lookups', { method: 'POST', body: { student_id: state.student.id, passage_id: p.id, token: tok } });
        if (!g) $pop.querySelector('div').textContent = r.word ? r.word.meaning : '（词库里没有这个词，可以问问陪你的大人）';
      } catch { /* 查询记录失败不影响阅读 */ }
    }
  };
  const body = h('p', { class: 'passage' }, ...p.body.split(/(\s+)/).map(part => {
    const m = part.match(/^([^A-Za-z]*)([A-Za-z]+(?:['-][A-Za-z]+)*)(.*)$/);
    if (!m) return part;
    const tok = m[2].toLowerCase();
    const span = h('span', { class: 'tok', onclick: () => showWord(tok, span) }, m[2]);
    return h('span', {}, m[1], span, m[3]);
  }));
  let qi = 0;
  const $q = h('div');
  const nextQ = () => {
    if (!state.session) return;
    if (qi >= p.questions.length) {
      return guarded(async () => {
        await api(`/passages/${p.id}/done`, { method: 'POST', body: { session_id: state.session.id } });
        $q.replaceChildren(h('div', { class: 'ok' }, `读完了！${looked.size ? `你点查了 ${looked.size} 个词，它们会出现在“学新词”里。` : ''}`),
          h('div', { class: 'row' }, h('button', { onclick: () => read() }, '再读一篇'), h('button', { class: 'secondary', onclick: () => finishSession('done') }, '今天这段到这里')));
      });
    }
    const q = p.questions[qi++];
    $q.replaceChildren(choiceTask({ title: `问题 ${qi}/${p.questions.length}`, prompt: h('p', {}, q.q), options: q.options, correct: q.options[q.answer],
      hints: ['去掉一个不对的选项', '再去掉一个', '答案已经标亮了'], onDone: nextQ }));
  };
  render(h('h1', {}, p.title), h('p', { class: 'muted small' }, '不认识的词点一下就能看意思，随便点。'),
    h('div', { class: 'card' }, body), h('h2', {}, '读完回答'), $q, $pop);
  nextQ();
}

async function writeTask(reason) {
  const pr = await api(`/students/${state.student.id}/writing/prompt`);
  if (!state.session || state.session.segment !== 'B') await startSession('B');
  let started = null;
  const $t = h('textarea', { 'aria-label': '写作', oninput: () => { started = started || Date.now(); } });
  const $msg = h('div');
  render(h('h1', {}, '写一写'), reason ? h('p', { class: 'muted small' }, reason + '，今天先练写句子。') : null,
    h('div', { class: 'card stack' }, h('p', {}, pr.prompt), $t,
      h('button', { onclick: () => guarded(async () => {
        if (!$t.value.trim()) return;
        const seconds = Math.max(1, Math.round((Date.now() - (started || Date.now())) / 1000));
        const r = await api('/writing', { method: 'POST', body: { session_id: state.session.id, stage: pr.stage, prompt: pr.prompt, body: $t.value, seconds } });
        $msg.replaceChildren(h('div', { class: 'ok' }, `写了 ${r.words} 个词，用了 ${seconds} 秒。`),
          h('div', { class: 'row' }, h('button', { onclick: () => writeTask() }, '再写一句'), h('button', { class: 'secondary', onclick: () => finishSession('done') }, '今天这段到这里')));
      }) }, '写好了')), $msg);
}

async function parent() {
  await requireStudent();
  const sid = state.student.id;
  const [r, m] = await Promise.all([api(`/students/${sid}/report/weekly`), api(`/students/${sid}/mastery`)]);
  const dayMap = {};
  for (const d of r.days) (dayMap[d.date] ||= { A: 0, B: 0, C: 0 })[d.segment] = mins(d.sec);
  const colors = ['#b9c6ee', '#93a9e6', '#6d8bdb', '#4469cf', '#1f47b0'];
  const skillName = { listen: '听', write: '写（拼写）', read: '认读' };
  const bars = Object.entries(m.by_skill).flatMap(([sk, boxes]) => {
    const total = Object.values(boxes).reduce((a, b) => a + b, 0);
    return [h('div', {}, `${skillName[sk]}`, h('div', { class: 'muted small' }, `${total} 个词`)), h('div', { class: 'bar', title: `${total} 个词` },
      ...[1, 2, 3, 4, 5].map(b => h('i', { style: `width:${total ? boxes[b] / total * 100 : 0}%;background:${colors[b - 1]}` })))];
  });
  const $inv = h('input', { type: 'text', placeholder: '对方的邮箱', 'aria-label': '邀请邮箱', inputmode: 'email' });
  const $invMsg = h('div');
  const isOwner = state.student.role === 'owner';
  render(
    h('h1', {}, `${state.student.nickname} 的本周（${r.from} ~ ${r.to}）`),
    h('div', { class: 'card' }, h('h2', {}, '每天学了多少分钟'),
      Object.keys(dayMap).length ? h('table', {}, h('tr', {}, h('th', {}, '日期'), h('th', {}, '学新词'), h('th', {}, '阅读/写作'), h('th', {}, '复习')),
        ...Object.entries(dayMap).map(([d, v]) => h('tr', {}, h('td', {}, d.slice(5)), h('td', {}, v.A), h('td', {}, v.B), h('td', {}, v.C))))
        : h('p', { class: 'muted' }, '本周还没有记录。')),
    h('div', { class: 'card' }, h('h2', {}, '掌握程度（按技能分开）'), h('div', { class: 'bars' }, bars),
      h('div', { class: 'legend' }, ...['最生', '', '', '', '最熟'].map((t, i) => h('span', { style: `--c:${colors[i]}` }, t || `第${i + 1}档`)))),
    h('div', { class: 'card' }, h('h2', {}, `本周新学 ${r.new_words.length} 个词`), h('p', { class: 'small' }, r.new_words.map(w => w.word).join('、') || '—')),
    h('div', { class: 'card' }, h('h2', {}, '常需要提示的词'), r.need_help.length
      ? h('table', {}, ...r.need_help.map(w => h('tr', {}, h('td', {}, w.word), h('td', { class: 'muted' }, w.meaning), h('td', {}, `${w.times} 次`))))
      : h('p', { class: 'muted' }, '—')),
    h('div', { class: 'card' }, h('h2', {}, '阅读时点查过的词'), h('p', { class: 'small' }, r.lookups.map(l => `${l.token}×${l.times}`).join('、') || '—'),
      h('p', { class: 'muted small' }, `本周读完 ${r.passages_read} 篇短文。`)),
    h('div', { class: 'card' }, h('h2', {}, '写作'), h('p', {}, r.writing.pieces ? `写了 ${r.writing.pieces} 次，平均每分钟 ${r.writing.words_per_minute} 个词` : '本周还没写。')),
    (isOwner && !LOCAL) ? h('div', { class: 'card stack' }, h('h2', {}, '让家人一起看'), h('p', { class: 'muted small' }, '填对方用来登录的邮箱（也要加进 Cloudflare Access 的允许名单）。'),
      $inv, h('button', { class: 'secondary', onclick: async () => {
        try { await api(`/students/${sid}/guardians`, { method: 'POST', body: { email: $inv.value } }); $invMsg.replaceChildren(h('div', { class: 'ok' }, '已添加。')); }
        catch (e) { $invMsg.replaceChildren(h('div', { class: 'note' }, '没添加上：' + e.code)); }
      } }, '添加'), $invMsg) : null,
    h('a', { class: 'btn secondary', href: '#/' }, '返回'));
}

async function requireStudent() {
  if (!state.student) {
    state.me = await api('/me');
    if (!state.me.students.length) { location.hash = '#/'; throw new Error('no student'); }
    state.student = state.me.students[0];
  }
}

// ---------- 路由 ----------
const pages = { '': home, learn, review, read, parent };
async function route() {
  const key = location.hash.replace(/^#\/?/, '');
  if (state.session && !['learn', 'review', 'read'].includes(key)) {
    await finishSession('done');
    if (key === '') return;   // 先看到总结页
  }
  try { await (pages[key] || home)(); }
  catch (e) {
    if (e instanceof ApiError && e.status === 401) return render(h('h1', {}, '需要先登录'), h('p', {}, '请用家长或家人的邮箱登录后再打开。'), h('button', { onclick: () => location.reload() }, '重新打开'));
    if (e.message === 'no student') return;
    console.error(e);
    render(h('h1', {}, '网络好像不太顺'), h('p', { class: 'muted' }, String(e.code || e.message)), h('button', { onclick: route }, '再试一次'));
  }
}
window.addEventListener('hashchange', route);
route();
