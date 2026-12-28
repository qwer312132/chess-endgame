// 練習紀錄：每題結果、弱點統計、錯題本。全部存在這台裝置的 localStorage。
export const THEMES = { pawn: '兵殘局', rook: '車殘局', minor: '輕子殘局', queen: '后殘局', mixed: '不同子力', mate: '基本將殺' };
export const GOALS = { win: '取勝', draw: '守和' };
export const MASTERED = 3; // 連續答對幾次後，詢問要不要從錯題本刪除

const read = (key) => {
  try { const v = JSON.parse(localStorage.getItem(key)); return Array.isArray(v) ? v : []; } catch { return []; }
};
const write = (key, v) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* 存不了就只留在記憶體 */ } };

const history = read('history');
// 舊版以日期排程，step 是已答對次數
let book = read('book').map(({ step, due, ...m }) => ({ ...m, streak: m.streak ?? step ?? 0 }));

const same = (a, b) => a.fen === b.fen && a.goal === b.goal;

export const allMistakes = () => [...book];
export function removeMistake(m) {
  book = book.filter((x) => !same(x, m));
  write('book', book);
}

export const findMistake = (p) => book.find((m) => same(m, p));

/** 放進錯題本；已經在裡面就把連續答對次數歸零。 */
export function addMistake({ fen, goal, userColor, cp, share, theme }) {
  removeMistake({ fen, goal });
  book.push({ fen, goal, userColor, cp, share, theme, streak: 0 });
  write('book', book);
  navigator.storage?.persist?.().catch(() => {}); // 請瀏覽器不要自動清掉紀錄
}

/** 隨機挑一題錯題，避開剛做過的；沒有符合的就回傳 undefined。 */
export function pickMistake(skipFen, fits = () => true) {
  const list = book.filter((m) => m.fen !== skipFen && fits(m));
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

/** 記錄一題的結果。lucky：使用者這局自己按了加入錯題本，答對也不算數。 */
export function recordResult(puzzle, ok, { review = false, lucky = false } = {}) {
  const { goal, theme } = puzzle;
  history.push({ t: Date.now(), theme, goal, ok, ...(review && { review: true }) });
  if (history.length > 2000) history.splice(0, history.length - 2000);
  write('history', history);

  const old = findMistake(puzzle);
  if (!ok) addMistake(puzzle);
  else if (old && !lucky) {
    old.streak++;
    write('book', book);
  }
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
