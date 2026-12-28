// 練習紀錄：每題結果、弱點統計、錯題本（間隔複習）。全部存在這台裝置的 localStorage。
export const THEMES = { pawn: '兵殘局', rook: '車殘局', minor: '輕子殘局', queen: '后殘局', mixed: '不同子力', mate: '基本將殺' };
export const GOALS = { win: '取勝', draw: '守和' };
const INTERVALS = [1, 3, 7]; // 答錯後隔 1 天複習，之後每答對一次拉長，三次都對就移除

const read = (key) => {
  try { const v = JSON.parse(localStorage.getItem(key)); return Array.isArray(v) ? v : []; } catch { return []; }
};
const write = (key, v) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* 存不了就只留在記憶體 */ } };

const history = read('history');
let book = read('book');

// 以日曆日計算，隔天一早就能複習，不必等滿 24 小時
function dayFromNow(days) {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + days);
  return d.getTime();
}
const same = (a, b) => a.fen === b.fen && a.goal === b.goal;

export const allMistakes = () => [...book].sort((a, b) => a.due - b.due);
export const dueMistakes = () => allMistakes().filter((m) => m.due <= Date.now());
export function removeMistake(m) {
  book = book.filter((x) => !same(x, m));
  write('book', book);
}

export const findMistake = (p) => book.find((m) => same(m, p));

/** 放進錯題本，明天開始複習；已經在裡面就從頭算。 */
export function addMistake({ fen, goal, userColor, cp, share, theme }) {
  book = book.filter((m) => !same(m, { fen, goal }));
  book.push({ fen, goal, userColor, cp, share, theme, step: 0, due: dayFromNow(INTERVALS[0]) });
  write('book', book);
  navigator.storage?.persist?.().catch(() => {}); // 請瀏覽器不要自動清掉紀錄
}

/** 記錄一題的結果，並更新錯題本。 */
export function recordResult(puzzle, ok, review) {
  const { goal, theme } = puzzle;
  history.push({ t: Date.now(), theme, goal, ok, ...(review && { review: true }) });
  if (history.length > 2000) history.splice(0, history.length - 2000);
  write('history', history);

  const old = findMistake(puzzle);
  if (!ok) addMistake(puzzle);
  else if (old && old.due <= Date.now()) {
    old.step++;
    if (old.step >= INTERVALS.length) book = book.filter((m) => m !== old);
    else old.due = dayFromNow(INTERVALS[old.step]);
    write('book', book);
  }
}

/** { pawn: { win: { ok, n }, draw: { ok, n } }, ... }，不含複習（同一題重做會讓數字失真）。 */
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
