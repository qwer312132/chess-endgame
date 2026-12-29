// 隨機出題：抽子力 → 隨機擺子 → 過濾不合法或太無聊的局面 → Stockfish 確認。
import { Chess } from '../vendor/chess.js';
import { TOPICS, placeTopic } from './classics.js';
import { analyzeMoves, winFloor } from './evaluate.js';
import { POOL } from './trade-pool.js';

const VALUE = { P: 1, N: 3, B: 3, R: 5, Q: 9 };
const MIXED = [
  ['R', 'B'], ['R', 'N'], ['R', 'BN'], ['Q', 'R'], ['Q', 'RB'], ['Q', 'RN'], ['Q', 'RR'],
  ['RB', 'R'], ['RN', 'R'], ['BB', 'N'], ['BN', 'B'], ['BB', 'R'], ['BN', 'R'],
  ['R', ''], ['Q', ''], ['B', ''], ['N', ''],
];
// 基本將殺：[我方, 對方]
const MATES = [['BB', ''], ['BN', ''], ['Q', 'B'], ['Q', 'N'], ['Q', 'R']];
const TOTAL = [3, 12]; // 總子數範圍（含王）
// 能保住結果的走法佔合法走法的比例
const TOLERANCE = { any: [0, 0.95], easy: [0.5, 0.95], medium: [0.2, 0.5], hard: [0, 0.2] };

const rnd = (n) => Math.floor(Math.random() * n);
const pick = (a) => a[rnd(a.length)];
const between = (a, b) => a + rnd(b - a + 1);
const value = (s) => [...s].reduce((t, p) => t + VALUE[p], 0);

const MAX_EDGE = 3; // 取勝題最多只多一個輕子的子力，否則太像直接多一隻后

/** 回傳 [使用者子力, 對手子力]（不含王），抽不到合適的就回傳 null。基本將殺另外處理。 */
function drawMaterial(theme, goal, mixSides) {
  if (goal === 'loss') return drawMaterial(theme, 'win')?.reverse() ?? null; // 劣勢題就是取勝題換邊，數子力才看不出來
  const total = between(...TOTAL);
  let a, b;
  if (theme === 'mixed') [a, b] = pick(MIXED);
  else if (theme === 'pawn') a = b = '';
  else if (theme === 'rook') a = b = 'R';
  else if (theme === 'queen') a = b = 'Q';
  else [a, b] = [pick(['B', 'N']), pick(['B', 'N'])];

  const pawns = total - 2 - a.length - b.length;
  if (pawns < 0 || (theme !== 'mixed' && pawns === 0)) return null;
  const pa = theme === 'mixed' ? between(0, pawns) : Math.ceil(pawns / 2) + (goal === 'win' && pawns > 3 ? rnd(2) : 0);
  a += 'P'.repeat(pa);
  b += 'P'.repeat(pawns - pa);
  if (pa > 8 || pawns - pa > 8) return null;

  // 取勝題使用者是優勢方；守和題使用者是子力相等或較少的一方
  const diff = value(a) - value(b);
  if (goal === 'win') return diff >= -2 && diff <= MAX_EDGE ? [a, b] : null;
  if (Math.abs(diff) > 5) return null;
  // 要使用者先判斷局面時，有些均勢題讓他子力較多，才不會數子力就知道答案
  if (mixSides && Math.abs(diff) <= MAX_EDGE && Math.random() < 0.5) return diff > 0 ? [a, b] : [b, a];
  return diff > 0 ? [b, a] : [a, b];
}

/** 隨機擺子，回傳輪到 userColor 走的 FEN。row 0 = 第 8 橫線。 */
function place([mine, theirs], userColor) {
  const board = Array.from({ length: 8 }, () => Array(8).fill(null));
  const kings = [];
  for (const [set, color] of [[mine, userColor], [theirs, userColor === 'w' ? 'b' : 'w']]) {
    let bishopShade = null;
    const files = new Set();
    for (const p of 'K' + set) {
      for (let tries = 0; ; tries++) {
        if (tries > 60) return null;
        const c = rnd(8);
        let r = rnd(8);
        if (p === 'P') {
          r = color === 'w' ? between(2, 6) : between(1, 5);
          if (files.has(c) && Math.random() < 0.85) continue; // 少一點疊兵比較像實戰
        }
        if (board[r][c]) continue;
        if (p === 'B') {
          const shade = (r + c) % 2;
          if (shade === bishopShade) continue;
          bishopShade = shade;
        }
        if (p === 'K') {
          if (kings.some(([kr, kc]) => Math.abs(kr - r) <= 1 && Math.abs(kc - c) <= 1)) continue;
          kings.push([r, c]);
        }
        if (p === 'P') files.add(c);
        board[r][c] = color === 'w' ? p : p.toLowerCase();
        break;
      }
    }
  }
  const rows = board.map((row) => row.map((x) => x ?? '1').join('').replace(/1+/g, (m) => m.length));
  return `${rows.join('/')} ${userColor} - - 0 1`;
}

const ANY = ['pawn', 'pawn', 'rook', 'rook', 'minor', 'minor', 'queen', 'mixed', 'mixed'];

function pickWeighted(list) {
  let r = Math.random() * list.reduce((t, x) => t + x.weight, 0);
  return list.find((x) => (r -= x.weight) < 0) ?? list.at(-1);
}

const flip = (fen) => fen.replace(/ ([wb]) /, (_, c) => ` ${c === 'w' ? 'b' : 'w'} `);
const takesPiece = (m) => m.captured && m.captured !== 'p';

/** 合法、雙方都沒被將軍、沒有立刻吃子或升變這種一步定勝負的局面。 */
export function isQuiet(fen) {
  const me = new Chess(fen);
  const opp = new Chess(flip(fen));
  if (me.isCheck() || opp.isCheck() || me.isGameOver()) return false;
  const moves = me.moves({ verbose: true });
  if (moves.length < 4 || moves.some((m) => takesPiece(m) || m.promotion)) return false;
  return !opp.moves({ verbose: true }).some(takesPiece);
}

/** 后對單子時，對方的王和子要靠在一起，否則一兩步就能捉雙，練不到東西。輪到攻方走。 */
function defended(fen) {
  const c = new Chess(fen);
  const men = c.board().flat().filter((p) => p && p.color !== c.turn()).map((p) => [p.square.charCodeAt(0), p.square.charCodeAt(1)]);
  return Math.max(Math.abs(men[0][0] - men[1][0]), Math.abs(men[0][1] - men[1][1])) <= 2;
}

const breathe = () => new Promise((r) => setTimeout(r, 0));

/** 經典理論題要求比較鬆：合法、沒被將軍、不能馬上吃子或升變、對方也沒有子可以白吃。 */
function isCalm(fen) {
  const me = new Chess(fen);
  const opp = new Chess(flip(fen));
  if (me.isCheck() || opp.isCheck() || me.isGameOver()) return false;
  const moves = me.moves({ verbose: true });
  return moves.length > 1 && !moves.some((m) => m.captured || m.promotion) && !opp.moves({ verbose: true }).some(takesPiece);
}

/** 出一題經典理論殘局；時間到了還找不到就回傳 null。 */
async function generateClassic({ goal, tolerance, color, mixSides, deadline, topicWeights }, engine, signal, onTry) {
  const [lo, hi] = TOLERANCE[tolerance];
  let topic, quiz, rotate = 0;
  for (let tries = 1; Date.now() < deadline; tries++) {
    signal?.throwIfAborted();
    if (tries % 200 === 0) await breathe();
    if (Date.now() >= rotate) { // 先選定主題再找，各主題才會平均出現；太久找不到就換一個
      topic = topicWeights ? pickWeighted(topicWeights).topic : pick(Object.keys(TOPICS));
      quiz = goal === 'loss' || (goal === 'draw' && mixSides && Math.random() < 0.5); // 見 classics.js 的 isQuiz
      rotate = Date.now() + 5000;
    }
    const userColor = color === 'any' ? pick(['w', 'b']) : color;
    const other = userColor === 'w' ? 'b' : 'w';
    const strong = goal === 'win' || (goal === 'draw' && quiz) ? userColor : other;
    const turn = TOPICS[topic].first === 'strong' ? strong : pick(['w', 'b']);
    const fen = placeTopic(topic, strong, turn);
    if (!fen || !isCalm(fen)) continue;
    onTry?.(tries);

    const evaluate = async (movetime) => {
      const { best, lines } = await engine.search({ fen, movetime });
      return { best, cp: (lines[0]?.cp ?? 0) * (turn === userColor ? 1 : -1) || 0 };
    };
    // 錯色象之類的理論和棋，引擎常會給到 +1 左右
    const fits = (cp) => (goal === 'win' ? cp >= 300 : goal === 'loss' ? cp <= -300 : Math.abs(cp) <= 130);
    if (!fits((await evaluate(100)).cp)) continue;
    signal?.throwIfAborted();
    const { best, cp } = await evaluate(1200);
    signal?.throwIfAborted();
    if (!fits(cp)) continue;
    const puzzle = { fen, goal, userColor, cp, theme: 'classic', topic };
    if (quiz) return puzzle;

    // 從使用者的第一步算容錯
    const c = new Chess(fen);
    if (turn !== userColor) c.move(best);
    if (c.isGameOver()) continue;
    const moves = await analyzeMoves(c.fen(), goal, engine, 800);
    signal?.throwIfAborted();
    const share = moves.filter((m) => m.keeps).length / moves.length;
    if (!share || share < lo || share > hi) continue;
    return { ...puzzle, share };
  }
  return null;
}

/** 左右翻轉（mirror）或黑白互換（swap）後，還是同一道兌子題。 */
export function transform(puzzle, mirror, swap) {
  const [board, turn] = puzzle.fen.split(' ');
  const other = (c) => (c === 'w' ? 'b' : 'w');
  let rows = board.split('/');
  if (mirror) rows = rows.map((r) => [...r].reverse().join(''));
  if (swap) rows = rows.reverse().map((r) => r.replace(/[a-z]/gi, (p) => (p < 'a' ? p.toLowerCase() : p.toUpperCase())));
  const fen = `${rows.join('/')} ${swap ? other(turn) : turn} - - 0 1`;
  const uci = puzzle.trade.uci.replace(/([a-h])([1-8])/g, (_, f, r) => (mirror ? 'hgfedcba'['abcdefgh'.indexOf(f)] : f) + (swap ? 9 - r : r));
  return { ...puzzle, fen, userColor: swap ? other(puzzle.userColor) : puzzle.userColor, trade: { ...puzzle.trade, uci, san: new Chess(fen).move(uci).san } };
}

/** 從題庫抽一題兌子題：先出沒做過的，都做過了就挑最久以前的。 */
function pickTrade(goal, color) {
  let seen = [];
  try { seen = JSON.parse(localStorage.getItem('trades')) ?? []; } catch { /* 沒有紀錄就當作都沒做過 */ }
  const list = POOL.filter((p) => p.goal === goal);
  const fresh = list.filter((p) => !seen.includes(p.fen));
  // 先選定答案再挑，該兌和不該兌才會各半
  const should = Math.random() < 0.5;
  const half = fresh.filter((p) => p.trade.should === should);
  const puzzle = fresh.length ? pick(half.length ? half : fresh) : list.reduce((a, b) => (seen.indexOf(a.fen) < seen.indexOf(b.fen) ? a : b));
  try { localStorage.setItem('trades', JSON.stringify([...seen.filter((f) => f !== puzzle.fen), puzzle.fen])); } catch { /* 存不了就算了 */ }
  return transform(puzzle, Math.random() < 0.5, color === 'any' ? Math.random() < 0.5 : color !== puzzle.userColor);
}

const LOSS = 0.25; // 要先判斷時，隨機目標裡劣勢題的比例

/** 出一題。settings: { goal, theme, tolerance, color, guess, weights, topicWeights }，兩個權重只有「加強弱點」用得到 */
export async function generate(settings, engine, signal, onTry) {
  let wanted = settings.theme;
  const mixSides = settings.guess && settings.goal === 'any';
  const loss = mixSides && Math.random() < LOSS;
  let goal = loss ? 'loss' : settings.goal === 'any' ? pick(['win', 'draw']) : settings.goal;
  // 「隨機」時約 10% 基本將殺、20% 經典理論、10% 兌子題；將殺題都是取勝題，也和兌子題一樣不看容錯，所以條件不合就不混入
  const roll = Math.random();
  const mates = wanted === 'any' && settings.goal !== 'draw' && settings.tolerance === 'any';
  if (mates && roll >= 0.9) wanted = 'mate';
  if (wanted === 'mate') goal = 'win';
  if (wanted === 'weak') {
    ({ theme: wanted, goal } = pickWeighted(settings.weights.filter((w) => (loss || settings.goal !== 'any' ? w.goal === goal : w.goal !== 'loss'))));
  }
  const [lo, hi] = wanted === 'mate' ? [0, 1] : TOLERANCE[settings.tolerance];
  const deadline = Date.now() + 60000;

  // 混入的經典理論題找不到符合容錯的，就照常出題
  if (wanted === 'classic' || (wanted === 'any' && roll < 0.2)) {
    const limit = wanted === 'any' ? Date.now() + 15000 : deadline;
    const puzzle = await generateClassic({ ...settings, goal, mixSides, deadline: limit, topicWeights: settings.theme === 'weak' && settings.topicWeights }, engine, signal, onTry);
    if (puzzle) return puzzle;
  }

  // 兌子題沒有劣勢的
  const mixTrade = wanted === 'any' && settings.tolerance === 'any' && roll >= 0.2 && roll < 0.3;
  if (wanted === 'trade' || (mixTrade && goal !== 'loss')) return pickTrade(goal === 'loss' ? pick(['win', 'draw']) : goal, settings.color);

  let mate, rotate = 0;
  for (let tries = 1; Date.now() < deadline; tries++) {
    signal?.throwIfAborted();
    if (tries % 200 === 0) await breathe();
    if (Date.now() >= rotate) { // 先選定殺法再找，難找的才不會被簡單的擠掉
      mate = pick(MATES);
      rotate = Date.now() + 10000;
    }
    const theme = wanted === 'any' ? pick(ANY) : wanted;
    const material = theme === 'mate' ? mate : drawMaterial(theme, goal, mixSides);
    if (!material) continue;
    const userColor = settings.color === 'any' ? pick(['w', 'b']) : settings.color;
    const fen = place(material, userColor);
    if (!fen || !isQuiet(fen)) continue;
    if (theme === 'mate' && material[1] && !defended(fen)) continue;
    if (goal === 'loss' && new Chess(flip(fen)).moves({ verbose: true }).some((m) => m.promotion)) continue; // 對手馬上要升變，太明顯
    onTry?.(tries);

    // 先粗篩，再逐步分析，最後多想一下確認
    const enough = theme !== 'mate' ? 300 : mate[1] ? 200 : winFloor(fen);
    const fits = (cp) => (goal === 'win' ? cp >= enough : goal === 'loss' ? cp <= -300 : Math.abs(cp) <= 50);
    const evaluate = async (movetime) => (await engine.search({ fen, movetime })).lines[0]?.cp ?? 0;
    if (!fits(await evaluate(100))) continue;
    signal?.throwIfAborted();
    if (goal === 'loss') { // 沒有守得住的走法，不看容錯
      const cp = await evaluate(1200);
      signal?.throwIfAborted();
      if (fits(cp)) return { fen, goal, userColor, cp, theme };
      continue;
    }
    const moves = await analyzeMoves(fen, goal, engine, 800);
    signal?.throwIfAborted();
    const share = moves.filter((m) => m.keeps).length / moves.length;
    if (share < lo || share > hi || (settings.tolerance !== 'hard' && theme !== 'mate' && share === lo && lo > 0)) continue;
    const cp = await evaluate(1000);
    signal?.throwIfAborted();
    if (!fits(cp)) continue;
    // 后對單子：引擎一下就看到將殺的太簡單
    if (theme === 'mate' && material[1] && cp > 90000) continue;
    return { fen, goal, userColor, cp, share, theme };
  }
  throw new Error('一分鐘內找不到符合條件的局面，請放寬條件再試。');
}
