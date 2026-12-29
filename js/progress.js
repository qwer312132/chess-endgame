// 練習紀錄：每題結果、弱點統計、錯題本。存在這台裝置的 localStorage，有設定同步時由 sync.js 和其他裝置合併。
export const THEMES = { pawn: '兵殘局', rook: '車殘局', minor: '輕子殘局', queen: '后殘局', mixed: '不同子力', classic: '經典理論', mate: '基本將殺' };
export const GOALS = { win: '取勝', draw: '守和' };
export const MASTERED = 3; // 連續答對幾次後，詢問要不要從錯題本刪除

const read = (key) => {
  try { const v = JSON.parse(localStorage.getItem(key)); return Array.isArray(v) ? v : []; } catch { return []; }
};
const write = (key, v) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* 存不了就只留在記憶體 */ } };

const MATES = { 'q|': '后', 'r|': '車', 'bb|': '雙象', 'bn|': '象加馬', 'q|b': '后對象', 'q|n': '后對馬', 'q|r': '后對車' };
/** 基本將殺的種類名稱；只看子力，不是基本將殺就回傳 undefined。 */
export function mateKind({ fen, goal }) {
  if (goal !== 'win') return undefined;
  const men = fen.split(' ')[0].replace(/[^a-z]|k/gi, '');
  const w = [...men.replace(/[a-z]/g, '').toLowerCase()].sort().join('');
  const b = [...men.replace(/[A-Z]/g, '')].sort().join('');
  return MATES[`${w}|${b}`] ?? MATES[`${b}|${w}`];
}

let changed = () => {};
/** 紀錄有變動、該上傳時呼叫 fn。 */
export const onRecordsChanged = (fn) => { changed = fn; };

let history = read('history');
// 練的是同一套技巧，所以每種基本將殺在錯題本裡只算一題，留最近一次的局面；其他題目以局面區分
const bookKey = (m) => (mateKind(m) ? `mate|${mateKind(m)}` : `${m.fen}|${m.goal}`);
const newer = (a, b) => {
  if (a.at !== b.at) return a.at > b.at ? a : b;
  if (a.streak !== b.streak) return (a.streak ?? 0) < (b.streak ?? 0) ? a : b;
  return JSON.stringify(a) < JSON.stringify(b) ? a : b;
};
function dedupe(list) {
  const entries = new Map();
  for (const m of list) {
    const k = bookKey(m);
    entries.set(k, entries.has(k) ? newer(entries.get(k), m) : m);
  }
  return [...entries.values()];
}
// 舊版以日期排程，step 是已答對次數
// at 是最後修改時間，合併時以較新的為準；刪除的題目留一筆 gone，別台才知道要跟著刪
let book = dedupe(read('book').map(({ step, due, ...m }) => ({ ...m, ...(!m.gone && { streak: m.streak ?? step ?? 0 }), at: m.at ?? 0 })));

const same = (a, b) => bookKey(a) === bookKey(b);
const entry = (p) => book.find((m) => same(m, p));
function putEntry(m) {
  const at = Math.max(Date.now(), (entry(m)?.at ?? 0) + 1);
  book = [...book.filter((x) => !same(x, m)), { ...m, at }];
  write('book', book);
  changed();
}

export const allMistakes = () => book.filter((m) => !m.gone);
export const removeMistake = ({ fen, goal }) => putEntry({ fen, goal, gone: true });
export const findMistake = (p) => allMistakes().find((m) => same(m, p));

/** 放進錯題本；已經在裡面就把連續答對次數歸零。 */
export function addMistake({ fen, goal, userColor, cp, share, theme, topic }) {
  putEntry({ fen, goal, userColor, cp, share, theme, topic, streak: 0 });
  navigator.storage?.persist?.().catch(() => {}); // 請瀏覽器不要自動清掉紀錄
}

/** 隨機挑一題錯題，避開剛做過的；沒有符合的就回傳 undefined。 */
export function pickMistake(skipFen, fits = () => true) {
  const list = allMistakes().filter((m) => m.fen !== skipFen && fits(m));
  return list[Math.floor(Math.random() * list.length)];
}

// 每 5～10 題穿插一題錯題
const newGap = () => 5 + Math.floor(Math.random() * 6);
let [gap = newGap()] = read('gap');
export function mistakeTurn() {
  gap--;
  const now = gap <= 0;
  if (now) gap = newGap();
  write('gap', [gap]);
  return now;
}

/** 記錄一題的結果。lucky：這局判斷錯誤或使用者自己按了加入錯題本，答對也不算連對。 */
export function recordResult(puzzle, ok, { review = false, lucky = false } = {}) {
  const { goal, theme } = puzzle;
  history.push({ t: Date.now(), theme, goal, ok, ...(review && { review: true }) });
  if (history.length > 2000) history.splice(0, history.length - 2000);
  write('history', history);

  const old = findMistake(puzzle);
  if (!ok) addMistake(puzzle);
  else if (old && !lucky) putEntry({ ...old, streak: old.streak + 1 });
  changed();
}

// ---------- 總成績 ----------
// 每台裝置只加自己的那一份，合併時才不會重複計算
const COUNTS = ['winOk', 'winN', 'drawOk', 'drawN', 'guessOk', 'guessN'];
const readObject = (key) => {
  try { const v = JSON.parse(localStorage.getItem(key)); return v && typeof v === 'object' ? v : null; } catch { return null; }
};
let [device] = read('device');
if (!device) {
  device = Math.random().toString(36).slice(2, 12);
  write('device', [device]);
}
const pickCounts = (c) => Object.fromEntries(COUNTS.map((k) => [k, Number(c?.[k]) || 0]));
let counts = readObject('counts') ?? { [device]: pickCounts(readObject('stats')) }; // 舊版存在 stats

export function count(...keys) {
  counts[device] ??= pickCounts();
  for (const k of keys) counts[device][k]++;
  write('counts', counts);
}
export function totals() {
  const out = pickCounts();
  for (const c of Object.values(counts)) for (const k of COUNTS) out[k] += c[k];
  return out;
}

// ---------- 合併 ----------
const byKey = (key) => (a, b) => (key(a) < key(b) ? -1 : 1);
const historyKey = (h) => `${h.t}|${h.theme}|${h.goal}`;
// 固定欄位順序，兩台合併出來的檔案才會一模一樣，不會互相一直重傳
const tidy = ({ fen, goal, userColor, cp, share, theme, topic, streak, at, gone }) => (
  gone ? { fen, goal, at, gone } : { fen, goal, userColor, cp, share, theme, topic, streak, at });

/** 把另一份紀錄併進來並存檔，回傳合併後的完整紀錄；格式不認得就回傳 null，什麼都不改。 */
export function mergeRecords(remote) {
  const r = remote ?? { v: 1, history: [], book: [], counts: {} };
  if (r.v !== 1 || !Array.isArray(r.history) || !Array.isArray(r.book) || !r.counts || typeof r.counts !== 'object') return null;

  const events = new Map([...r.history, ...history].map((h) => [historyKey(h), h]));
  history = [...events.values()].sort((a, b) => a.t - b.t || byKey(historyKey)(a, b)).slice(-2000);

  book = dedupe([...r.book, ...book].map(tidy)).sort(byKey(bookKey));

  const devices = [...new Set([...Object.keys(r.counts), ...Object.keys(counts)])].sort();
  counts = Object.fromEntries(devices.map((d) => {
    const [a, b] = [pickCounts(r.counts[d]), pickCounts(counts[d])];
    return [d, Object.fromEntries(COUNTS.map((k) => [k, Math.max(a[k], b[k])]))]; // 只會增加，取大的就是較新的
  }));

  write('history', history);
  write('book', book);
  write('counts', counts);
  return { v: 1, history, book, counts };
}

/** { pawn: { win: { ok, n }, draw: { ok, n } }, ... }，不含手動複習（同一題重做會讓數字失真）。 */
export function summary() {
  const out = {};
  for (const t of Object.keys(THEMES)) out[t] = { win: { ok: 0, n: 0 }, draw: { ok: 0, n: 0 } };
  for (const h of history) {
    const c = out[h.theme]?.[h.goal];
    if (!c || h.review) continue;
    c.n++;
    if (h.ok) c.ok++;
  }
  return out;
}

/** 出題權重：失敗率越高越常出現；題數少時當作一半一半，避免一兩題就定生死。 */
export function weakWeights() {
  const s = summary();
  return Object.keys(THEMES).filter((t) => t !== 'mate').flatMap((theme) => ['win', 'draw'].map((goal) => {
    const { ok, n } = s[theme][goal];
    return { theme, goal, weight: ((n - ok + 1) / (n + 2)) ** 2 };
  }));
}
