// 經典理論殘局：每個主題是一套擺子規則，不是固定題目。
// 規則一律以「攻方是白方」來寫，之後再視需要換色。直線 f 為 0–7（a–h），橫線 r 為 1–8。
const rnd = (n) => Math.floor(Math.random() * n);
const between = (a, b) => a + rnd(b - a + 1);
const chance = (p) => Math.random() < p;
const dist = (a, b) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]));
const near = ([f, r], n) => [f + between(-n, n), r + between(-n, n)];
const any = () => [rnd(8), between(1, 8)];
const edge = () => (chance(0.5) ? 0 : 7);
const shade = ([f, r]) => (f + r) % 2;

// place() 回傳 { 棋子: [f, r] }，大寫是攻方；擺得不合規則就回傳 null 重來。
export const TOPICS = {
  key: {
    name: '單兵對單王：關鍵格與對王',
    text: '攻方的王要走在兵前面。兵還在自己這半邊時，兵前方第二排的三格（正前方和左右）是關鍵格，王踏進去就贏；兵過了半場，緊貼著兵前方的那三格也算。兩個王正面相對、中間隔一格叫「對王」，這時輪到誰走，誰就得讓路。守方要退到兵的正前方，等對方王上前再站到它對面。',
    place() {
      const P = [between(1, 6), between(2, 6)];
      const K = near(P, 2), k = near([P[0], P[1] + 2], 2);
      return K[1] >= P[1] - 1 && k[1] > P[1] ? { K, P, k } : null;
    },
  },
  square: {
    name: '方形法則',
    text: '從兵的位置到升變格畫一個正方形。輪到守方走時，王踏得進這個正方形就追得上兵，踏不進去就追不上。兵還在起始位置時可以一次走兩格，要當作已經往前一格來算。',
    place() {
      const P = [rnd(8), between(2, 6)];
      const K = any(), k = any();
      const gap = dist(k, [P[0], 8]) - (8 - P[1]);
      return dist(K, P) >= 3 && K[1] <= P[1] + 1 && Math.abs(gap) <= 1 && Math.abs(k[0] - P[0]) >= 2 ? { K, P, k } : null;
    },
  },
  edge: {
    name: '邊兵',
    text: '守方的王只要進得了升變的那個角落，就是和棋。就算攻方的王先擋在兵前面，守方把它關在邊線走不出來，也是和棋。攻方要贏，王得先佔住角落旁邊那條線的第七排（b7 或 g7），把守方擋在外面。',
    place() {
      const P = [edge(), between(2, 6)];
      const corner = [P[0], 8];
      const K = any(), k = any();
      return Math.abs(dist(K, corner) - dist(k, corner)) <= 1 && dist(k, corner) <= 5 && k[1] >= P[1] ? { K, P, k } : null;
    },
  },
  lucena: {
    name: 'Lucena：搭橋',
    text: '攻方的王在升變格、兵在第七排，守方的王又被隔開時，用「搭橋」取勝：先用車把守方的王再趕遠一條線，車走到第四排，王再走出來；守方從後面將軍時，用車回來擋住。邊兵是例外，王常常走不出來，多半是和棋。',
    place() {
      const f = chance(0.35) ? edge() : between(1, 6);
      const k = [f + (chance(0.5) ? 1 : -1) * between(2, 4), between(6, 8)];
      return { K: [f, 8], P: [f, 7], R: [rnd(8), between(1, 6)], k, r: [f + (chance(0.5) ? 1 : -1) * between(1, 2), between(1, 5)] };
    },
  },
  philidor: {
    name: 'Philidor：第三橫排防守',
    text: '守方的王守在升變格附近，車守住自己這邊數來的第三排，不讓攻方的王上前。等兵走到那一排，車立刻退到最遠的底線，從後面一直將軍，攻方的王就沒有地方躲。車如果太早離開第三排，或被困在底線，常常就守不住。',
    place() {
      const P = [between(1, 6), between(4, 6)];
      const K = near(P, 1), k = [P[0] + between(-1, 1), between(7, 8)];
      return K[1] >= P[1] - 1 && K[1] < 7 ? { K, P, R: any(), k, r: [rnd(8), chance(0.5) ? 6 : between(1, 8)] } : null;
    },
  },
  rook: {
    name: '車對單兵',
    text: '關鍵是攻方的王來不來得及趕到兵的旁邊，要一步一步算。攻方有時要先用車橫著切斷，不讓守方的王跟著兵前進。守方則要用自己的王擋住對方的王，多爭取一步。',
    place() {
      const p = [rnd(8), between(2, 5)];
      const k = near(p, 1), K = any();
      return dist(K, p) >= 3 ? { K, R: any(), k, p } : null;
    },
  },
  queen: {
    name: '后對第七排的兵',
    text: '兵在 b、d、e、g 線：后靠連續將軍，逼守方的王走到兵前面，再趁機讓自己的王走近一步，反覆幾次就贏。兵在 a、c、f、h 線：守方可以躲進角落，靠逼和守住，除非攻方的王已經夠近。',
    first: 'strong', // 輪到守方就直接升變了
    place() {
      const p = [rnd(8), 2];
      const k = near(p, 1), K = any(), Q = any();
      return k[1] <= 2 && dist(K, p) >= 3 && dist(Q, p) >= 2 ? { K, Q, k, p } : null;
    },
  },
  bishop: {
    name: '象加邊兵：錯色象',
    text: '先看升變的角落是什麼顏色。象走不到那個顏色，就叫「錯色象」：守方的王只要進得了角落，多一象一兵也贏不了。象管得到角落，或守方的王被擋在外面，攻方就能贏。',
    place() {
      const P = [edge(), between(2, 6)];
      const corner = [P[0], 8];
      const k = near(corner, 4), B = any(), K = any();
      if (shade(B) === shade(corner) && chance(0.7)) return null;
      return dist(K, corner) <= 6 ? { K, P, B, k } : null;
    },
  },
};

/** 依主題擺一個盤面，回傳 FEN；擺不出來就回傳 null。strong 是攻方的顏色，turn 是輪到誰走。 */
export function placeTopic(topic, strong, turn) {
  const spots = TOPICS[topic].place();
  if (!spots) return null;
  const board = Array.from({ length: 8 }, () => Array(8).fill('1'));
  for (const [piece, [f, r]] of Object.entries(spots)) {
    if (f < 0 || f > 7 || r < 1 || r > 8) return null;
    // 攻方是黑方時上下顛倒並換色
    const row = strong === 'w' ? 8 - r : r - 1;
    if (board[row][f] !== '1') return null;
    board[row][f] = strong === 'w' ? piece : piece === piece.toUpperCase() ? piece.toLowerCase() : piece.toUpperCase();
  }
  if (dist(spots.K, spots.k) <= 1) return null;
  return `${board.map((row) => row.join('').replace(/1+/g, (m) => m.length)).join('/')} ${turn} - - 0 1`;
}

const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9 };
/** 只考判斷的題目：使用者劣勢，或子力較多但其實是和棋（下起來沒有輸的風險）。判斷完就結束。 */
export function isQuiz({ theme, goal, fen, userColor }) {
  if (goal === 'loss') return true;
  if (theme !== 'classic' || goal !== 'draw') return false;
  let diff = 0;
  for (const ch of fen.split(' ')[0]) {
    const v = VALUE[ch.toLowerCase()];
    if (v) diff += (ch < 'a') === (userColor === 'w') ? v : -v;
  }
  return diff > 0;
}
