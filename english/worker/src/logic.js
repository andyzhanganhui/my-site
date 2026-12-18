// 纯逻辑：间隔复习、提示、日期、分词。无副作用，便于测试。

export const INTERVALS = [1, 2, 4, 7, 15];      // Leitner 5 档的复习间隔（天）
export const SESSION_LIMIT_SEC = 600;           // 每段最长 10 分钟
export const GRACE_SEC = 20;                    // 网络延迟宽限
export const SKILLS = ['listen', 'write', 'read'];
export const SEGMENTS = ['A', 'B', 'C'];

// 由提示级别推出结果；没有分数，只有三种结果
export function outcomeOf(hintLevel, answerShown) {
  if (answerShown) return 'shown';
  return hintLevel === 0 ? 'first_try' : 'after_hint';
}

// 一次就会：升一档；用了提示：留在原档；看了答案：回第 1 档（只是更早复习）
export function nextBox(box, outcome) {
  if (outcome === 'first_try') return Math.min(5, box + 1);
  if (outcome === 'after_hint') return box;
  return 1;
}

export function nextDue(today, box, outcome) {
  if (outcome === 'shown') return addDays(today, 1);
  return addDays(today, INTERVALS[box - 1]);
}

export function statusOf(box) {
  return box >= 4 ? 'known' : 'learning';
}

// 北京时间的日期字符串
export function localDate(ms) {
  return new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

export function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// 拼写的 3 级提示：逐级接近答案
export function spellingHints(word) {
  const chars = [...word];
  const letterIdx = chars.map((c, i) => (/[a-z]/i.test(c) ? i : -1)).filter(i => i >= 0);
  const n = letterIdx.length;
  const mask = keep => chars.map((c, i) => (/[a-z]/i.test(c) ? (keep(i) ? c : '_') : c)).join(' ');
  const first = letterIdx[0];
  const hidden = letterIdx[Math.floor(n / 2)];
  return [
    `首字母是 ${chars[first]}，一共 ${n} 个字母：${mask(i => i === first)}`,
    `看一半字母：${mask(i => letterIdx.indexOf(i) % 2 === 0)}`,
    `只差一个字母：${mask(i => i !== hidden)}`,
  ];
}

// 选择题的 3 级提示：逐个去掉干扰项，第 3 级只剩正确项高亮
export function choiceHints() {
  return ['去掉一个不对的选项', '再去掉一个，只剩两个', '正确的那个已经标亮了'];
}

export function tokenize(text) {
  return (text.toLowerCase().match(/[a-z]+(?:['-][a-z]+)*/g) || []);
}

// 粗略还原词形；不保证 100% 准确，因此只用于"放行"已学词，不用于判定新词以外的东西
export function lemmaCandidates(tok) {
  const c = new Set([tok]);
  if (tok.endsWith("'s")) c.add(tok.slice(0, -2));
  if (tok.endsWith('ies')) c.add(tok.slice(0, -3) + 'y');
  if (tok.endsWith('es')) c.add(tok.slice(0, -2));
  if (tok.endsWith('s')) c.add(tok.slice(0, -1));
  if (tok.endsWith('ied')) c.add(tok.slice(0, -3) + 'y');
  if (tok.endsWith('ed')) { c.add(tok.slice(0, -2)); c.add(tok.slice(0, -1)); }
  if (tok.endsWith('ing')) { c.add(tok.slice(0, -3)); c.add(tok.slice(0, -3) + 'e'); }
  if (tok.endsWith('ly')) c.add(tok.slice(0, -2));
  return [...c];
}

// 统计短文中不在已知集合里的词（去重）
export function unknownTokens(text, knownSet) {
  const out = new Set();
  for (const t of tokenize(text)) {
    if (!lemmaCandidates(t).some(x => knownSet.has(x))) out.add(t);
  }
  return [...out];
}

export function countWords(text) {
  return tokenize(text).length;
}

export function shuffle(arr, rnd = Math.random) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
