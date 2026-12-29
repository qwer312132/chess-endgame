// 「該不該兌？」：擺出馬上可以等值兌子的局面，兌與不兌只有一邊能保住目標。
// 擺子一律以「使用者是白方」來寫，最後再視需要換色。直線 f 為 0–7（a–h），橫線 r 為 1–8。
import { Chess } from '../vendor/chess.js';
import { cpKeeps } from './evaluate.js';

const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9 };
// 要兌的一對子 [使用者, 對方]；RESTS 是兌完雙方各自還剩的子，兩邊不等時用兵補到想要的子力差
const PAIRS = ['RR', 'RR', 'RR', 'QQ', 'QQ', 'BB', 'BN', 'NB', 'NN'];
const RESTS = [['', ''], ['', ''], ['', ''], ['', ''], ['R', 'R'], ['B', 'B'], ['B', 'N'], ['N', 'B'], ['N', 'N'], ['R', 'B'], ['R', 'N'], ['B', 'R'], ['N', 'R'], ['B', ''], ['N', ''], ['', 'B'], ['', 'N']];
// 使用者減對方的子力差。兩種目標要重疊，才不會數子力就知道答案
const EDGES = { win: [-2, -2, -1, -1, -1, 0, 0, 0, 1, 1, 2, 3], draw: [-2, -1, -1, 0, 0, 0, 1, 1, 2] };
// 子力較多卻只是均勢的局面很少見，多一個輕子、少幾個兵的比較容易出現
const EXTRA = [['B', ''], ['N', '']];
const LINES = [[0, 1], [1, 0], [0, -1], [-1, 0]];
const DIAGS = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
const JUMPS = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]];
const STEPS = { r: LINES, b: DIAGS, q: [...LINES, ...DIAGS], n: JUMPS };
const MAX_MEN = 12;

const rnd = (n) => Math.floor(Math.random() * n);
const pick = (a) => a[rnd(a.length)];
const between = (a, b) => a + rnd(b - a + 1);
const chance = (p) => Math.random() < p;
const value = (s) => [...s.toLowerCase()].reduce((t, p) => t + VALUE[p], 0);
const dist = (a, b) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]));
const flip = (fen) => fen.replace(/ ([wb]) /, (_, c) => ` ${c === 'w' ? 'b' : 'w'} `);
const breathe = () => new Promise((r) => setTimeout(r, 0));
const isPiece = (p) => p && p !== 'p';

/** c 裡的走法 m 是不是兌子：用等值的子吃子，而且對方能在同一格吃回來。 */
function trades(c, m) {
  if (!isPiece(m.captured) || VALUE[m.piece] !== VALUE[m.captured]) return false;
  c.move(m);
  const back = c.moves({ verbose: true }).some((r) => r.to === m.to);
  c.undo();
  return back;
}

/** 在 fen 走 uci 是不是兌子。 */
export function isTrade(fen, uci) {
  const c = new Chess(fen);
  const m = c.moves({ verbose: true }).find((x) => x.lan === uci);
  return !!m && trades(c, m);
}

/** 除了要兌的那一對，有沒有子或王正被攻擊。board: 'f,r' → 棋子。這一步比 chess.js 快很多，先擋掉大部分局面。 */
function tense(board, X, Y) {
  for (const [key, p] of board) {
    if (/k/i.test(p)) continue; // 王吃得到的子由 split() 檢查
    const [f, r] = key.split(',').map(Number);
    const white = p < 'a';
    const steps = STEPS[p.toLowerCase()] ?? [[-1, white ? 1 : -1], [1, white ? 1 : -1]];
    const slides = /[rbq]/i.test(p);
    for (const [df, dr] of steps) {
      let s = [f + df, r + dr];
      while (slides && s[0] >= 0 && s[0] < 8 && s[1] > 0 && s[1] < 9 && !board.has(`${s}`)) s = [s[0] + df, s[1] + dr];
      const hit = board.get(`${s}`);
      if (!hit || hit < 'a' === white || hit.toLowerCase() === 'p') continue;
      if ((key === `${X}` && `${s}` === `${Y}`) || (key === `${Y}` && `${s}` === `${X}`)) continue;
      return true;
    }
  }
  return false;
}

/** 直接擺出可以互兌、各有保護的一對子，再補上王、兵和其他子。擺不出來就回傳 null。 */
function place([x, y], edge, goal, userColor) {
  const [restA, restB] = pick(goal === 'draw' && edge > 0 && chance(0.6) ? EXTRA : RESTS);
  const diff = edge - value(restA) + value(restB); // 要用兵補的差
  const low = between(0, 4);
  const pawns = { P: low + Math.max(diff, 0), p: low + Math.max(-diff, 0) };
  const men = 4 + restA.length + restB.length + pawns.P + pawns.p;
  if (!(pawns.P + pawns.p) || men > MAX_MEN) return null;

  const board = new Map();
  const lane = new Set(); // 兩個子之間要保持淨空
  const put = (p, s) => {
    if (s[0] < 0 || s[0] > 7 || s[1] < 1 || s[1] > 8 || board.has(`${s}`) || lane.has(`${s}`)) return false;
    // 兵不擺在差一步就升變的地方
    if ((p === 'P' && (s[1] < 2 || s[1] > 6)) || (p === 'p' && (s[1] < 3 || s[1] > 7))) return false;
    board.set(`${s}`, p);
    return true;
  };
  const Y = [rnd(8), between(1, 8)];
  const [df, dr] = pick(STEPS[x.toLowerCase()]);
  const far = x === 'N' ? 1 : between(1, 6);
  const X = [Y[0] + df * far, Y[1] + dr * far];
  for (let i = 1; i < far; i++) lane.add(`${[Y[0] + df * i, Y[1] + dr * i]}`);
  if (!put(y.toLowerCase(), Y) || !put(x, X)) return null;

  const kings = {};
  // 保護者：王或兵
  for (const [K, P, s, back] of [['K', 'P', X, -1], ['k', 'p', Y, 1]]) {
    if (pawns[P] && chance(0.5)) {
      if (!put(P, [s[0] + pick([-1, 1]), s[1] + back])) return null;
      pawns[P]--;
    } else {
      kings[K] = [s[0] + between(-1, 1), s[1] + between(-1, 1)];
      if (!put(K, kings[K])) return null;
    }
  }
  for (const [K, P, rest] of [['K', 'P', restA], ['k', 'p', restB.toLowerCase()]]) {
    for (const p of (kings[K] ? '' : K) + rest + P.repeat(pawns[P])) {
      for (let tries = 0; ; tries++) {
        if (tries > 30) return null;
        const s = [rnd(8), between(1, 8)];
        // 少一點疊兵比較像實戰
        if (p === P && chance(0.9) && [2, 3, 4, 5, 6, 7].some((r) => board.get(`${[s[0], r]}`) === p)) continue;
        if (!put(p, s)) continue;
        if (p === K) kings[K] = s;
        break;
      }
    }
  }
  if (dist(kings.K, kings.k) <= 1 || tense(board, X, Y)) return null;

  const rows = [];
  for (let r = 8; r >= 1; r--) {
    let row = '';
    for (let f = 0; f < 8; f++) row += board.get(`${[f, userColor === 'w' ? r : 9 - r]}`) ?? '1';
    if (userColor === 'b') row = row.replace(/[a-z]/gi, (p) => (p < 'a' ? p.toLowerCase() : p.toUpperCase()));
    rows.push(row.replace(/1+/g, (m) => m.length));
  }
  return `${rows.join('/')} ${userColor} - - 0 1`;
}

/** 局面夠安靜就回傳 [兌子的走法, 其他走法]：沒被將軍，而且雙方除了等值兌子都沒有子可吃。 */
function split(fen) {
  const quiet = (c, moves) => moves.every((m) => !isPiece(m.captured) || trades(c, m));
  const me = new Chess(fen);
  if (me.isCheck()) return null;
  const moves = me.moves({ verbose: true });
  if (!quiet(me, moves)) return null;
  const swap = moves.filter((m) => isPiece(m.captured));
  const rest = moves.filter((m) => !isPiece(m.captured));
  if (!swap.length || rest.length < 4) return null;
  const opp = new Chess(flip(fen));
  return !opp.isCheck() && quiet(opp, opp.moves({ verbose: true })) ? [swap, rest] : null;
}

/** 沿著引擎的主變走幾步，看是不是靠戰術得子、將殺或馬上升變定勝負；那種題目跟兌不兌無關。 */
function tactical(fen, pv, plies) {
  const c = new Chess(fen);
  let diff = 0, sign = 1;
  for (const uci of pv.slice(0, plies)) {
    const m = c.move(uci);
    if (m.promotion || c.isCheckmate()) return true;
    if (isPiece(m.captured)) diff += sign * VALUE[m.captured];
    sign = -sign;
  }
  return Math.abs(diff) >= 2;
}

/** 出一題「該不該兌」；時間到了還找不到就回傳 null。 */
export async function generateTrade({ goal, color, deadline }, engine, signal, onTry) {
  // 保住與保不住之間要隔開一大段；粗篩時放寬一點。守和題保住的那邊必須真的是均勢，不能其實是贏的
  const holds = (cp, slack = 0) => (goal === 'win' ? cp >= 300 - slack : Math.abs(cp) <= 50 + slack);
  const fails = (cp, slack = 0) => (goal === 'win' ? cp <= 80 + slack : cp <= -300 + slack);
  const total = deadline - Date.now();
  let should = chance(0.5), pair, edge, turns = 0, rotate = 0, turnover = Date.now() + total / 2;
  for (let tries = 1; Date.now() < deadline; tries++) {
    signal?.throwIfAborted();
    if (tries % 200 === 0) await breathe();
    // 先選定答案、要兌的子和子力差再找，容易找的才不會擠掉難找的；太久找不到就換
    if (Date.now() >= turnover) {
      should = !should;
      turnover = Infinity;
      turns = rotate = 0;
    }
    if (Date.now() >= rotate) {
      pair = pick(PAIRS);
      if (turns++ % 2 === 0) edge = pick(EDGES[goal]); // 子力差撐久一點，不然難找的幾乎出不來
      rotate = Date.now() + Math.min(5000, total / 4);
    }
    const userColor = color === 'any' ? pick(['w', 'b']) : color;
    const fen = place(pair, edge, goal, userColor);
    const sides = fen && split(fen);
    if (!sides) continue;
    onTry?.(tries);

    const [swap, rest] = sides;
    const a = { moves: swap, fits: should ? holds : fails };
    const b = { moves: rest, fits: should ? fails : holds };
    // 由淺到深查兩邊，每一輪先查比較不容易符合的那邊，省時間
    const order = should === (goal === 'win' ? edge < 1 : edge < -1) ? [a, b] : [b, a];
    let ok = true;
    for (const [movetime, slack] of [[15, 100], [80, 70], [300, 40], [1500, 0]]) {
      for (const side of order) {
        const { lines } = await engine.search({ fen, movetime, searchmoves: side.moves.map((m) => m.lan) });
        signal?.throwIfAborted();
        side.line = lines[0];
        if (!(ok = side.line && side.fits(side.line.cp, slack))) break;
      }
      if (!ok) break;
      // 兌了之後對方就是要吃回來；兩邊的主變都不能是靠戰術，不兌也不能只是為了直接攻王或白吃一兵
      const { uci, pv } = a.line;
      ok = pv[1]?.slice(2, 4) === uci.slice(2, 4) && !tactical(fen, pv, 8) && !tactical(fen, b.line.pv, 8)
        && Math.abs(b.line.cp) < 99985 && (should || !rest.find((m) => m.lan === b.line.uci).captured);
      if (!ok) break;
    }
    if (!ok) continue;

    const { lines } = await engine.search({ fen, movetime: 800, multipv: swap.length + rest.length });
    signal?.throwIfAborted();
    const kept = lines.filter((l) => cpKeeps(goal, l.cp, fen));
    if (!kept.length || !holds(lines[0].cp, 50) || kept.some((l) => swap.some((m) => m.lan === l.uci) !== should)) continue;
    const { lan, san } = swap.find((m) => m.lan === a.line.uci);
    return { fen, goal, userColor, cp: (should ? a : b).line.cp, share: kept.length / lines.length, theme: 'trade', trade: { uci: lan, san, should } };
  }
  return null;
}
