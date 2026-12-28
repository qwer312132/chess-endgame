// 自訂盤面：FEN 與盤面物件互轉、合法性檢查、殘局類型判斷。
// board 是 { e4: { color: 'w', type: 'p' }, ... }
import { Chess, validateFen } from '../vendor/chess.js';

const SIDE = { w: '白方', b: '黑方' };

/** 解析貼上的 FEN；只貼盤面那一段也可以。格式不對時丟出錯誤。 */
export function parseFen(text) {
  const [rows, turn = 'w', castling = '-', ep = '-'] = text.trim().split(/\s+/);
  const lines = rows.split('/');
  const bad = new Error('FEN 格式不正確。');
  if (lines.length !== 8 || !/^[wb]$/.test(turn)) throw bad;
  const board = {};
  lines.forEach((line, r) => {
    let f = 0;
    for (const ch of line) {
      if (/[1-8]/.test(ch)) f += Number(ch);
      else if (/[pnbrqk]/i.test(ch) && f < 8) {
        board['abcdefgh'[f] + (8 - r)] = { color: ch < 'a' ? 'w' : 'b', type: ch.toLowerCase() };
        f++;
      } else throw bad;
    }
    if (f !== 8) throw bad;
  });
  return { board, turn, castling, ep };
}

export function toFen({ board, turn, castling = '-', ep = '-' }) {
  const rows = [];
  for (let r = 8; r >= 1; r--) {
    let row = '';
    for (const f of 'abcdefgh') {
      const p = board[f + r];
      row += p ? (p.color === 'w' ? p.type.toUpperCase() : p.type) : '1';
    }
    rows.push(row.replace(/1+/g, (m) => m.length));
  }
  // 王或車不在原位的易位權不算數
  const at = (sq, color, type) => board[sq]?.color === color && board[sq].type === type;
  const rights = [['K', 'e1', 'h1', 'w'], ['Q', 'e1', 'a1', 'w'], ['k', 'e8', 'h8', 'b'], ['q', 'e8', 'a8', 'b']]
    .filter(([c, k, rook, color]) => castling.includes(c) && at(k, color, 'k') && at(rook, color, 'r'))
    .map(([c]) => c).join('');
  return `${rows.join('/')} ${turn} ${rights || '-'} ${/^[a-h][36]$/.test(ep) ? ep : '-'} 0 1`;
}

/** 檢查能不能拿來下，回傳正規化的 FEN；不行就丟出說明原因的錯誤。 */
export function checkPosition(pos) {
  const pieces = Object.entries(pos.board);
  for (const color of ['w', 'b']) {
    const own = pieces.filter(([, p]) => p.color === color);
    const n = (type) => own.filter(([, p]) => p.type === type).length;
    if (n('k') !== 1) throw new Error(`${SIDE[color]}要剛好一個王。`);
    if (own.some(([sq, p]) => p.type === 'p' && /[18]/.test(sq[1]))) throw new Error('兵不能放在第 1 或第 8 橫線。');
    const promoted = Math.max(0, n('q') - 1) + Math.max(0, n('r') - 2) + Math.max(0, n('b') - 2) + Math.max(0, n('n') - 2);
    if (n('p') + promoted > 8) throw new Error(`${SIDE[color]}的棋子太多，實戰不可能出現。`);
  }
  let fen = toFen(pos);
  if (!validateFen(fen).ok) fen = toFen({ ...pos, ep: '-' }); // 過路兵欄位對不上就忽略
  if (!validateFen(fen).ok) throw new Error('這個盤面不合法。');
  const c = new Chess(fen);
  const other = pos.turn === 'w' ? 'b' : 'w';
  const king = pieces.find(([, p]) => p.type === 'k' && p.color === other)[0];
  if (c.isAttacked(king, pos.turn)) throw new Error(`輪到${SIDE[pos.turn]}走，但${SIDE[other]}的王正被攻擊，不合法。`);
  if (c.isGameOver()) throw new Error('這個盤面已經結束了（將殺、逼和或子力不足）。');
  return c.fen();
}

/** 依子力歸類，讓自訂的題目也能列入弱點統計。 */
export function classify(board, me) {
  const set = (mine) => Object.values(board)
    .filter((p) => (p.color === me) === mine && p.type !== 'k').map((p) => p.type).sort().join('');
  const a = set(true), b = set(false);
  if (!b && !a.includes('p')) return 'mate';
  const x = a.replaceAll('p', ''), y = b.replaceAll('p', '');
  if (!x && !y) return 'pawn';
  if (x === 'r' && y === 'r') return 'rook';
  if (x === 'q' && y === 'q') return 'queen';
  if (/^[bn]$/.test(x) && /^[bn]$/.test(y)) return 'minor';
  return 'mixed';
}
