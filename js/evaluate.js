// 局面判定與對手應著，全部由內建的 Stockfish 在本機計算。
import { Chess } from '../vendor/chess.js';

// 對局中只要分數還在門檻內就算保住目標（比出題門檻寬，避免誤判）
export const cpKeeps = (goal, cp, fen) => cp >= (goal === 'win' ? winFloor(fen) : -150);

/** 多少分以上算贏。無兵、對方只剩單王時（尤其象加馬）引擎常只給 +1 左右；真的贏不了的都接近 0。 */
export function winFloor(fen) {
  const men = fen.split(' ')[0].replace(/[^a-z]/gi, '');
  const lone = men.replace(/[a-z]/g, '') === 'K' || men.replace(/[A-Z]/g, '') === 'k';
  return lone && !/p/i.test(men) ? 50 : 150;
}

/** 列出所有合法走法，由好到壞：[{ uci, san, cp, keeps }] */
export async function analyzeMoves(fen, goal, engine, movetime = 1200) {
  const san = new Map(new Chess(fen).moves({ verbose: true }).map((m) => [m.lan, m.san]));
  const { lines } = await engine.search({ fen, movetime, multipv: san.size });
  return lines.filter((l) => san.has(l.uci)).map((l) => ({ ...l, san: san.get(l.uci), keeps: cpKeeps(goal, l.cp, fen) }));
}

/** 使用者走完後（輪到對手）判定是否還保住目標；看似失誤時會多想一下再確認。 */
export async function judge(fenAfter, goal, engine) {
  let cp;
  for (const movetime of [600, 1500]) {
    const { lines } = await engine.search({ fen: fenAfter, movetime });
    cp = -(lines[0]?.cp ?? 0);
    if (cpKeeps(goal, cp, fenAfter)) return { cp, keeps: true };
  }
  return { cp, keeps: false };
}

/** 走完 uci 後，對方是否能白吃一子（吃了之後無法吃回）。 */
function givesAway(fen, uci) {
  const c = new Chess(fen);
  if (c.move(uci).captured) return false; // 兌子不算
  return c.moves({ verbose: true }).some((m) => {
    if (!m.captured) return false;
    c.move(m);
    const recapture = c.moves({ verbose: true }).some((r) => r.to === m.to);
    c.undo();
    return !recapture;
  });
}

export const posKey = (fen) => fen.split(' ').slice(0, 4).join(' ');

/** 對手應著。守和題裡如果有好幾步分數差不多，就挑讓使用者最難守的一步。 */
export async function chooseReply({ startFen, moves, fen, goal, seen, engine }) {
  const base = { fen: startFen, moves };
  const legal = new Chess(fen).moves({ verbose: true });
  if (legal.length === 1) return legal[0].lan;
  if (goal === 'win') return (await engine.search({ ...base, movetime: 800 })).best;

  const { best, lines } = await engine.search({ ...base, movetime: 700, multipv: Math.min(8, legal.length) });
  if (!lines.length || lines[0].cp >= 150) return (await engine.search({ ...base, movetime: 700 })).best ?? best;

  const after = (uci) => { const c = new Chess(fen); c.move(uci); return c; };
  let options = lines.filter((l) => l.cp >= lines[0].cp - 30);
  // 對手想贏，不該輕易重複局面或白送子成和
  for (const ok of [(l) => !seen.has(posKey(after(l.uci).fen())), (l) => !givesAway(fen, l.uci)]) {
    const kept = options.filter(ok);
    if (kept.length) options = kept;
  }
  let pick = options[0].uci, lowest = Infinity;
  if (options.length > 1) {
    for (const { uci } of options.slice(0, 3)) {
      const c = after(uci);
      if (c.isGameOver()) continue;
      const replies = await analyzeMoves(c.fen(), 'draw', engine, 250);
      const share = replies.filter((m) => m.keeps).length / replies.length;
      if (share < lowest) { lowest = share; pick = uci; }
    }
  }
  return pick;
}
