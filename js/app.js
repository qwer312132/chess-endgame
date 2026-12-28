import { Chess } from '../vendor/chess.js';
import { Engine } from './engine.js';
import { analyzeMoves, chooseReply, judge, posKey } from './evaluate.js';
import { generate } from './generator.js';
import {
  THEMES, GOALS, addMistake, allMistakes, dueMistakes, findMistake, recordResult, removeMistake, summary, weakWeights,
} from './progress.js';
import { checkPosition, classify, parseFen, toFen } from './position.js';

const $ = (id) => document.getElementById(id);
const COLOR = { w: '白方', b: '黑方' };
const NAME = { p: '兵', n: '馬', b: '象', r: '車', q: '后', k: '王' };

// ---------- 儲存 ----------
const load = (key, fallback) => {
  try { return { ...fallback, ...JSON.parse(localStorage.getItem(key)) }; } catch { return { ...fallback }; }
};
const save = (key, v) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* 無痕模式等情況就不存 */ } };

const settings = load('settings', {
  goal: 'any', theme: 'any', count: 'small', tolerance: 'any', color: 'any', hold: '15', instant: true, resign: true, guess: true,
});
const stats = load('stats', { winOk: 0, winN: 0, drawOk: 0, drawN: 0, streak: 0, guessOk: 0, guessN: 0 });

// ---------- 狀態 ----------
const playEngine = new Engine();
const genEngine = new Engine(); // 背景出下一題，不和對局搶引擎
let game = null;
let ticket = 0; // 每次換題/悔棋就加一，讓過期的非同步結果失效
let selected = null;
let hintMove = null;
let busy = false;
let view = null; // 檢討畫面，見 openView
let lineTicket = 0;
let edit = null; // 自訂盤面編輯中，見 openEditor

// ---------- 出題 ----------
const genKey = () => JSON.stringify(['goal', 'theme', 'count', 'tolerance', 'color', 'guess'].map((k) => settings[k]));
let pending = null;

function prepare(onTry) {
  if (pending && pending.key === genKey() && !pending.failed) {
    if (onTry) pending.onTry = onTry;
    return pending;
  }
  pending?.abort.abort();
  const p = { key: genKey(), abort: new AbortController(), onTry };
  p.promise = generate({ ...settings, weights: weakWeights() }, genEngine, p.abort.signal, (n) => p.onTry?.(n));
  p.promise.catch(() => { p.failed = true; });
  pending = p;
  return p;
}

async function nextPuzzle() {
  leaveGame();
  const my = ++ticket;
  game = view = null;
  busy = true;
  $('analysis').hidden = true;
  setVerdict('', '出題中', '正在尋找符合條件的局面');
  setStatus('');
  render();
  try {
    const p = prepare((n) => { if (my === ticket) $('verdict-detail').textContent = `已試過 ${n} 個隨機局面`; });
    const puzzle = await p.promise;
    if (my !== ticket) return;
    if (pending === p) pending = null;
    start(puzzle, { guess: settings.guess && settings.goal === 'any' && puzzle.theme !== 'mate' });
    prepare();
  } catch (e) {
    if (my !== ticket) return;
    busy = false;
    setVerdict('', '沒有題目', e.message);
    render();
  }
}

function start(puzzle, { counted = true, review = false, guess = false, prefix = '' } = {}) {
  ticket++;
  game = {
    ...puzzle, chess: new Chess(puzzle.fen), log: [], over: null, state: null,
    counted, // 這局是否還會列入成績
    review, guessing: guess, slipped: false,
  };
  selected = hintMove = view = edit = null;
  busy = false;
  $('analysis').hidden = true;
  if (guess) {
    setVerdict('', '你覺得這個局面是？', `${whoStarts()}判斷完再開始下。`);
    setStatus('');
  } else reveal(prefix);
  render();
  if (!guess) opening();
}
const whoStarts = () => `你執${COLOR[game.userColor]}${game.chess.turn() === game.userColor ? '先走' : '，對手先走'}。`;

function reveal(prefix = '') {
  const { goal, cp, review } = game;
  const hold = Number(settings.hold);
  const detail = `${prefix}${review ? '錯題複習。' : ''}${whoStarts()}Stockfish 評估 ${formatCp(cp)}。`;
  if (goal === 'win') setVerdict('win', '你大優，目標：取勝', detail);
  else setVerdict('draw', '均勢，目標：守和', `${detail}${hold ? `撐過 ${hold} 步不敗就算成功。` : ''}`);
  setStatus('輪到你走。');
}

function answerGuess(goal) {
  if (!game?.guessing) return;
  const ok = goal === game.goal;
  game.guessing = false;
  stats.guessN++;
  if (ok) stats.guessOk++;
  save('stats', stats);
  reveal(ok ? '判斷正確！' : '判斷錯誤。');
  renderProgress();
  render();
  opening();
}

// 大優走成均勢後，那個局面輪到對手走，正好是一道守和題：換邊讓使用者親自守守看
const canSwap = (entry) => game.goal === 'win' && game.theme !== 'mate' && entry.cp != null && Math.abs(entry.cp) <= 100;
function swapSides(entry) {
  leaveGame();
  const c = new Chess(entry.fenBefore);
  c.move(entry.uci);
  start(
    { fen: c.fen(), goal: 'draw', userColor: c.turn(), cp: entry.cp ? -entry.cp : 0, theme: game.theme },
    { prefix: `換邊守和：${entry.san} 之後其實已經是均勢，換你守守看。` },
  );
}

function reviewPuzzle(m) {
  leaveGame();
  const { fen, goal, userColor, cp, share, theme } = m;
  start({ fen, goal, userColor, cp, share, theme }, { review: true });
}
function nextReview() {
  leaveGame();
  const due = dueMistakes();
  const m = due.find((x) => x.fen !== game?.fen) ?? due[0];
  if (m) reviewPuzzle(m);
}

// ---------- 成績 ----------
function record(ok) {
  if (!game?.counted) return;
  game.counted = false;
  recordResult(game, ok, game.review);
  if (!game.review) {
    stats[game.goal + 'N']++;
    if (ok) { stats[game.goal + 'Ok']++; stats.streak++; } else stats.streak = 0;
    save('stats', stats);
  }
  renderProgress();
}
// 看了提示或解答就不能再算成功；已經失誤的話直接記為失敗
function assisted() {
  if (game.over) return;
  if (game.slipped) record(false);
  game.counted = false;
}
// 已經失誤卻直接離開或悔棋，也算失敗
const leaveGame = () => { if (game?.slipped && !game.over) record(false); };

// ---------- 對局 ----------
const formatCp = (cp) => (Math.abs(cp) > 90000 ? (cp > 0 ? '可將殺' : '被將殺') : (cp >= 0 ? '+' : '−') + (Math.abs(cp) / 100).toFixed(1));
const myTurn = () => game && !game.over && !busy && !view && !edit && !game.guessing && game.chess.turn() === game.userColor;

function ruleResult() {
  const c = game.chess;
  if (c.isCheckmate()) return { win: c.turn() !== game.userColor, text: '將殺' };
  if (c.isStalemate()) return { draw: true, text: '逼和' };
  if (c.isInsufficientMaterial()) return { draw: true, text: '子力不足' };
  if (c.isThreefoldRepetition()) return { draw: true, text: '三次重複局面' };
  if (c.isDrawByFiftyMoves()) return { draw: true, text: '50 步規則' };
  return null;
}

function finish(result) {
  const ok = result.win || (game.goal === 'draw' && !!result.draw);
  const lastMove = game.log.at(-1);
  // 自己一步走成逼和之類，會在引擎判定前就結束，補標成失誤
  if (!ok && lastMove?.mine && !game.slipped) lastMove.slip = game.slipped = true;
  game.over = { ok };
  busy = false;
  record(ok);
  const slip = game.log.find((m) => m.slip);
  const outcome = result.win ? '獲勝' : result.draw ? '和棋' : '輸棋';
  setStatus(`${ok ? '成功' : '失敗'}：${result.text}，${outcome}。${slip ? `失誤在 ${slip.label}。` : ''}`, ok ? 'good' : 'bad');
  addAction('逐步檢討', () => openReplay(slip ? game.log.indexOf(slip) + 1 : game.log.length));
  if (slip && canSwap(slip)) addAction('換邊守和', () => swapSides(slip));
  if (slip) addAction('回到失誤處再下', () => rewindTo(game.log.indexOf(slip)));
  render();
}

function checkEnd() {
  const r = ruleResult();
  if (r) { finish(r); return true; }
  return false;
}

/** 對手走一步；期間換題或悔棋就回傳 false。 */
async function opponentMove(g, my) {
  const fen = g.chess.fen();
  const seen = new Set([posKey(g.fen), ...g.log.map((m) => posKey(m.fenBefore))]);
  const uci = await chooseReply({
    startFen: g.fen, moves: g.log.map((m) => m.uci), fen, goal: g.goal, seen, engine: playEngine,
  });
  if (my !== ticket) return false;
  const reply = g.chess.move(uci);
  g.log.push({ san: reply.san, uci: reply.lan, fenBefore: fen });
  busy = false;
  return true;
}

/** 自訂盤面可能是對手先走。 */
async function opening() {
  const g = game;
  if (g.chess.turn() === g.userColor) return;
  const my = ticket;
  busy = true;
  setStatus('對手思考中…');
  render();
  try {
    if (!(await opponentMove(g, my)) || checkEnd()) return;
    setStatus('輪到你走。');
  } catch (e) {
    if (my !== ticket) return;
    busy = false;
    setStatus(`對手無法應著：${e.message}`, 'bad');
  }
  render();
}

async function userMove(from, to, promotion) {
  const g = game;
  const fenBefore = g.chess.fen();
  let move;
  try { move = g.chess.move({ from, to, promotion }); } catch { return; }
  const my = ++ticket;
  const entry = { san: move.san, uci: move.lan, fenBefore, mine: true, label: `${fenBefore.split(' ')[5]}${move.color === 'w' ? '.' : '…'} ${move.san}` };
  g.log.push(entry);
  selected = hintMove = null;
  $('analysis').hidden = true;
  busy = true;
  setStatus('對手思考中…');
  render();
  if (checkEnd()) return;

  try {
    const fen = g.chess.fen();
    const verdict = await judge(fen, g.goal, playEngine);
    if (my !== ticket) return;
    const before = g.state?.keeps ?? true;
    g.state = verdict;
    entry.keeps = verdict.keeps;
    entry.cp = verdict.cp;
    const slipNow = before && !verdict.keeps;
    if (slipNow) { entry.slip = true; g.slipped = true; }

    if (canAdjudicate(verdict)) return finish({ win: true, text: '對手只剩單王，直接判勝' });
    const myMoves = g.log.filter((m) => m.mine).length;
    const hold = Number(settings.hold);
    if (g.goal === 'draw' && hold && verdict.keeps && myMoves >= hold) {
      return finish({ draw: true, text: `守住 ${myMoves} 步` });
    }

    if (!(await opponentMove(g, my)) || checkEnd()) return;

    if (slipNow && settings.instant) {
      setStatus(slipText(entry, verdict), 'bad');
      addAction('悔棋再試', () => rewindTo(g.log.indexOf(entry)));
      if (canSwap(entry)) addAction('換邊守和', () => swapSides(entry));
      addAction('對手如何懲罰', () => showLine(entry, 'punish'));
      addAction('正確走法', () => showLine(entry, 'right'));
    } else setStatus(g.slipped && settings.instant ? '輪到你走（這題已失誤，可以悔棋）。' : '輪到你走。');
    render();
  } catch (e) {
    if (my !== ticket) return;
    // 退回這一步，讓使用者可以重試
    g.chess.undo();
    g.log.pop();
    g.state = null;
    busy = false;
    setStatus(`對手無法應著：${e.message}`, 'bad');
    render();
  }
}

function slipText(entry, v) {
  return `失誤：${entry.san} 之後${game.goal === 'win' ? '勝勢沒了' : '守不住了'}（評估 ${formatCp(v.cp)}）。`;
}

function canAdjudicate(verdict) {
  if (!settings.resign || game.theme === 'mate') return false;
  if (verdict.cp <= 500) return false;
  const pieces = game.chess.board().flat().filter(Boolean);
  return pieces.filter((p) => p.color !== game.userColor).length === 1
    && pieces.some((p) => p.color === game.userColor && 'qr'.includes(p.type));
}

/** 回到 log[index] 走之前。 */
function rewindTo(index) {
  if (index < 0) return;
  if (game.slipped) record(false);
  game.counted = false; // 悔棋後不列入成績
  ticket++;
  while (game.log.length > index) { game.chess.undo(); game.log.pop(); }
  game.over = null;
  game.slipped = game.log.some((m) => m.slip);
  const last = game.log.findLast((m) => m.mine);
  game.state = last ? { keeps: last.keeps ?? true } : null;
  selected = hintMove = view = null;
  busy = false;
  $('analysis').hidden = true;
  setStatus('已退回，輪到你走。');
  render();
}

async function showHint() {
  const my = ticket;
  $('hint').disabled = true;
  try {
    const { best } = await playEngine.search({ fen: game.fen, moves: game.log.map((m) => m.uci), movetime: 1200 });
    if (my !== ticket || !best) return;
    assisted();
    hintMove = best;
    setStatus(`建議：${game.chess.moves({ verbose: true }).find((m) => m.lan === best).san}`);
  } catch (e) { if (my === ticket) setStatus(`無法分析：${e.message}`, 'bad'); }
  render();
}

async function showAnalysis(fen = shown().fen()) {
  const my = ticket;
  const box = $('analysis');
  box.hidden = false;
  box.textContent = '分析中…';
  assisted();
  try {
    const list = await analyzeMoves(fen, game.goal, playEngine);
    if (my !== ticket || fen !== shown().fen()) return;
    const label = (m) => `${m.san} (${formatCp(m.cp)})`;
    const row = (title, cls, items) => {
      if (!items.length) return null;
      const p = document.createElement('p');
      const b = document.createElement('b');
      b.className = cls;
      b.textContent = `${title}：`;
      p.append(b, items.map(label).join('、'));
      return p;
    };
    const rows = [row('保住目標', 'good', list.filter((m) => m.keeps)), row('保不住', 'bad', list.filter((m) => !m.keeps))];
    const note = document.createElement('p');
    note.className = 'muted';
    note.textContent = 'Stockfish 短時間評估，由好到壞排列。';
    box.replaceChildren(...rows.filter(Boolean), note);
  } catch (e) { if (my === ticket) box.textContent = `無法分析：${e.message}`; }
}

// ---------- 檢討：在棋盤上逐步看棋譜或引擎變化 ----------
// view = { title, start, moves: [uci], i, replay, chess, note }，i 是已走的步數
function openView(v, i) {
  lineTicket++;
  selected = hintMove = null;
  $('analysis').hidden = true;
  view = v;
  seek(i);
}
function seek(i) {
  view.i = Math.max(0, Math.min(view.moves.length, i));
  view.chess = new Chess(view.start);
  for (const m of view.moves.slice(0, view.i)) view.chess.move(m);
  render();
}
function closeView() {
  lineTicket++;
  const back = view?.back;
  view = null;
  if (back) openView(back, back.i);
  else render();
}
function openReplay(i) {
  openView({ title: '逐步檢討', start: game.fen, moves: game.log.map((m) => m.uci), replay: true }, i);
}

/** kind: 'punish' 看對手如何利用失誤；'right' 看正確走法與後續。 */
async function showLine(entry, kind) {
  assisted();
  const mine = ++lineTicket;
  const my = ticket;
  const back = view?.replay ? view : view?.back;
  const c = new Chess(entry.fenBefore);
  if (kind === 'punish') c.move(entry.uci);
  $('viewer-note').textContent = '計算中…';
  if (!view) setStatus('計算中…');
  try {
    const { lines } = c.isGameOver() ? { lines: [] } : await playEngine.search({ fen: c.fen(), movetime: 1500 });
    if (mine !== lineTicket || my !== ticket) return;
    if (!view) setStatus(game.over ? '' : '看完按「返回」繼續。');
    const moves = kind === 'punish' ? [entry.uci] : [];
    for (const uci of (lines[0]?.pv ?? []).slice(0, 12)) {
      try { c.move(uci); } catch { break; }
      moves.push(uci);
    }
    const cp = (lines[0]?.cp ?? 0) * (kind === 'punish' ? -1 : 1);
    openView({
      title: kind === 'punish' ? `${entry.san} 之後，對手可以這樣下` : '正確走法與後續',
      start: entry.fenBefore, moves, back,
      note: lines.length ? `這條變化的評估：${formatCp(cp)}` : '這步讓棋局直接結束。',
    }, 1);
  } catch (e) {
    if (mine === lineTicket && my === ticket) (view ? $('viewer-note') : $('status')).textContent = `無法分析：${e.message}`;
  }
}

function renderViewer() {
  $('viewer').hidden = !view;
  if (!view) return;
  const { i, moves } = view;
  $('viewer-title').textContent = view.title;
  $('v-first').disabled = $('v-prev').disabled = i === 0;
  $('v-next').disabled = $('v-last').disabled = i === moves.length;
  $('v-close').textContent = view.back ? '回到檢討' : '返回';
  const played = view.chess.history();
  $('viewer-pos').textContent = i ? `第 ${i}/${moves.length} 步：${played.at(-1)}` : '起始局面';
  $('viewer-actions').replaceChildren();
  if (!view.replay) { $('viewer-note').textContent = view.note; return; }

  const evals = [game.cp, ...game.log.map((m) => m.cp)];
  const known = (n) => evals.slice(0, n + 1).findLast((x) => x != null);
  const entry = i ? game.log[i - 1] : null;
  if (entry?.slip) {
    $('viewer-note').textContent = `失誤！評估 ${formatCp(known(i - 1))} → ${entry.cp == null ? '和棋' : formatCp(entry.cp)}`;
    if (canSwap(entry)) addAction('換邊守和', () => swapSides(entry), $('viewer-actions'));
    addAction('對手如何懲罰', () => showLine(entry, 'punish'), $('viewer-actions'));
    addAction('正確走法', () => showLine(entry, 'right'), $('viewer-actions'));
  } else $('viewer-note').textContent = `評估 ${formatCp(known(i))}（以你的角度）`;
}

// ---------- 自訂盤面 ----------
// edit = { board, turn, castling, ep, me, tool }，tool 是要擺的棋子（如 'wK'）或 'x' 擦除
function openEditor() {
  if (!game) { ticket++; busy = false; } // 還在出題就不等了，背景會繼續準備
  lineTicket++;
  selected = hintMove = null;
  const fen = shown()?.fen() ?? '8/8/8/8/8/8/8/8 w - - 0 1';
  view = null;
  const pos = parseFen(fen);
  edit = { ...pos, me: game?.userColor ?? 'w', tool: 'wK' };
  editMessage('');
  render();
}
function closeEditor() {
  edit = null;
  if (game) render();
  else nextPuzzle();
}
function editMessage(text) {
  $('edit-msg').textContent = text;
}
function editSquare(sq) {
  edit.badFen = false; // 改用擺子，欄位會換成目前盤面的 FEN
  const [color, type] = edit.tool === 'x' ? [] : [edit.tool[0], edit.tool[1].toLowerCase()];
  const old = edit.board[sq];
  if (type === 'k') { // 每方只有一個王，擺新的就把舊的移走
    for (const [s, p] of Object.entries(edit.board)) if (p.type === 'k' && p.color === color) delete edit.board[s];
  }
  if (!type || (old?.color === color && old.type === type)) delete edit.board[sq];
  else edit.board[sq] = { color, type };
  edit.castling = edit.ep = '-';
  editMessage('');
  render();
}
async function startCustom() {
  const e = edit;
  if (e.badFen) return editMessage('FEN 格式不正確，請修正或直接在棋盤上擺子。');
  let fen;
  try { fen = checkPosition(e); } catch (err) { return editMessage(err.message); }
  const { me, turn } = e;
  const theme = classify(e.board, me);
  editMessage('Stockfish 評估中…');
  $('edit-start').disabled = true;
  try {
    const { lines } = await playEngine.search({ fen, movetime: 2000 });
    if (edit !== e || toFen(e) !== fen || e.me !== me) return; // 等待時又改了盤面
    const cp = (lines[0]?.cp ?? 0) * (turn === me ? 1 : -1) || 0;
    if (cp <= -150) {
      editMessage(`你這方是劣勢（評估 ${formatCp(cp)}），不適合當取勝或守和題。`);
      addAction('改執對方', () => { e.me = me === 'w' ? 'b' : 'w'; render(); startCustom(); }, $('edit-msg'));
      return;
    }
    leaveGame();
    start({ fen, goal: cp >= 150 ? 'win' : 'draw', userColor: me, cp, theme }, { guess: settings.guess && theme !== 'mate', prefix: '自訂盤面。' });
  } catch (err) {
    if (edit === e) editMessage(`無法評估：${err.message}`);
  } finally { $('edit-start').disabled = false; }
}
function renderEditor() {
  $('editor').hidden = !edit;
  document.body.classList.toggle('editing', !!edit);
  if (!edit) return;
  for (const b of $('palette').children) b.setAttribute('aria-pressed', b.dataset.tool === edit.tool);
  $('edit-me').value = edit.me;
  $('edit-turn').value = edit.turn;
  if (document.activeElement !== $('edit-fen')) $('edit-fen').value = toFen(edit);
}

// ---------- 畫面 ----------
function setVerdict(cls, title, detail) {
  $('verdict').className = `verdict ${cls}`;
  $('verdict-title').textContent = title;
  $('verdict-detail').textContent = detail;
}
function setStatus(text, cls = '') {
  $('status').className = `status ${cls}`;
  $('status').textContent = text;
}
function addAction(text, fn, parent = $('status')) {
  const b = document.createElement('button');
  b.className = 'link';
  b.textContent = text;
  b.onclick = fn;
  parent.append(' ', b);
}
function renderProgress() {
  const part = (name, ok, n) => `${name} ${ok}/${n}`;
  $('stats').textContent = [
    part('取勝', stats.winOk, stats.winN), part('守和', stats.drawOk, stats.drawN),
    ...(stats.guessN ? [part('判斷', stats.guessOk, stats.guessN)] : []), `連續成功 ${stats.streak}`,
  ].join('　');

  // 弱點統計
  const data = summary();
  const cell = ({ ok, n }) => (n ? `${ok}/${n}（${Math.round((ok / n) * 100)}%）` : '—');
  $('weak-rows').replaceChildren(...Object.entries(THEMES).map(([key, name]) => {
    const tr = document.createElement('tr');
    const cells = [name, cell(data[key].win), key === 'mate' ? '' : cell(data[key].draw)];
    tr.append(...cells.map((text, i) => Object.assign(document.createElement(i ? 'td' : 'th'), { textContent: text })));
    return tr;
  }));
  const ranked = Object.keys(THEMES).flatMap((t) => ['win', 'draw'].map((g) => ({ t, g, ...data[t][g] })))
    .filter((x) => x.n >= 5 && x.ok < x.n).sort((a, b) => a.ok / a.n - b.ok / b.n);
  $('weak-note').textContent = ranked.length
    ? `目前最弱：${THEMES[ranked[0].t]}${GOALS[ranked[0].g]}。出題類型選「加強弱點」會多出這類題目。`
    : '同一項滿 5 題且有失敗時，會列出你最弱的項目。';

  // 錯題本
  const list = allMistakes();
  const due = dueMistakes().length;
  $('review').textContent = `複習錯題（${due}）`;
  $('review').disabled = !due;
  $('book-title').textContent = `錯題本（${list.length}）`;
  $('book-note').textContent = list.length ? '到期的題目連續答對三次就會移除。' : '失敗的題目會自動存到這裡，隔 1、3、7 天複習。';
  $('book-rows').replaceChildren(...list.map((m) => {
    const li = document.createElement('li');
    const days = Math.ceil((m.due - Date.now()) / 86400000);
    const text = document.createElement('span');
    text.textContent = `${THEMES[m.theme] ?? '其他'}・${GOALS[m.goal]}・${days <= 0 ? '今天可複習' : `${days} 天後`}`;
    li.append(text);
    addAction('練習', () => reviewPuzzle(m), li);
    addAction('刪除', () => { removeMistake(m); renderProgress(); render(); }, li);
    return li;
  }));
}

// 棋盤上目前顯示的局面：檢討中的，或對局本身
const shown = () => view?.chess ?? game?.chess;

function render() {
  renderBoard();
  renderViewer();
  renderEditor();
  const has = !!game;
  $('next').disabled = !has && busy;
  $('retry').disabled = !has || game.guessing;
  $('guess').hidden = !game?.guessing;
  $('undo').disabled = !has || !game.log.some((m) => m.mine);
  $('custom').disabled = has && busy;
  const saved = has && findMistake(game);
  const fresh = saved && saved.step === 0 && saved.due > Date.now();
  $('save').disabled = !has || !!fresh;
  $('save').textContent = fresh ? '已在錯題本' : saved ? '重新複習' : '加入錯題本';
  $('hint').disabled = !myTurn();
  $('show').disabled = !has || busy || game.guessing || shown().isGameOver() || shown().turn() !== game.userColor;
  const fen = has ? shown().fen() : '';
  $('fen').textContent = fen;
  $('copy').hidden = !has;

  const showSlips = has && (settings.instant || game.over);
  $('moves').replaceChildren(...(has ? game.log : []).map((m, i) => {
    const li = document.createElement('li');
    const [, turn, , , , no] = m.fenBefore.split(' ');
    const text = (turn === 'w' ? `${no}. ` : i === 0 ? `${no}… ` : '') + m.san + (m.slip && showSlips ? '？' : '');
    if (m.slip && showSlips) li.className = 'slip';
    if (game.over) {
      addAction(text, () => openReplay(i + 1), li);
      if (view?.replay && view.i === i + 1) li.classList.add('now');
    } else li.textContent = text;
    return li;
  }));
}

function renderBoard() {
  const c = edit ? null : shown();
  const black = (edit ? edit.me : game?.userColor) === 'b';
  const last = edit ? null : view ? view.moves[view.i - 1] : game?.log.at(-1)?.uci;
  const targets = selected ? c.moves({ square: selected, verbose: true }) : [];
  const squares = [];
  for (let i = 0; i < 64; i++) {
    const r = black ? 7 - (i >> 3) : i >> 3;
    const f = black ? 7 - (i & 7) : i & 7;
    const name = 'abcdefgh'[f] + (8 - r);
    const piece = edit ? edit.board[name] : c?.get(name);
    const el = document.createElement('div');
    el.className = `sq ${(r + f) % 2 ? 'd' : 'l'}`;
    el.dataset.sq = name;
    if (piece) {
      const img = document.createElement('img');
      img.src = `vendor/pieces/${piece.color}${piece.type.toUpperCase()}.svg`;
      img.alt = `${name} ${COLOR[piece.color]}${NAME[piece.type]}`;
      img.draggable = false;
      el.append(img);
      if (!edit && piece.color === game.userColor && myTurn()) el.classList.add('mine');
      if (c && piece.type === 'k' && piece.color === c.turn() && c.isCheck()) el.classList.add('check');
    }
    if (last && (last.startsWith(name) || last.slice(2, 4) === name)) el.classList.add('last');
    if (hintMove && (hintMove.startsWith(name) || hintMove.slice(2, 4) === name)) el.classList.add('hint');
    if (selected === name) el.classList.add('sel');
    const t = targets.find((m) => m.to === name);
    if (t) el.classList.add('to', ...(t.captured ? ['cap'] : []));
    if (i >= 56) el.insertAdjacentHTML('beforeend', `<i class="f">${name[0]}</i>`);
    if (i % 8 === 0) el.insertAdjacentHTML('beforeend', `<i class="r">${name[1]}</i>`);
    squares.push(el);
  }
  $('board').replaceChildren(...squares);
}

// ---------- 走子：點選或拖曳 ----------
const squareAt = (x, y) => document.elementFromPoint(x, y)?.closest?.('.sq')?.dataset.sq;

function tryMove(from, to) {
  const options = game.chess.moves({ square: from, verbose: true }).filter((m) => m.to === to);
  if (!options.length) return false;
  if (options[0].promotion) askPromotion((p) => userMove(from, to, p));
  else userMove(from, to);
  return true;
}

function askPromotion(done) {
  const dlg = $('promo');
  dlg.replaceChildren(...['q', 'r', 'b', 'n'].map((p) => {
    const b = document.createElement('button');
    b.innerHTML = `<img src="vendor/pieces/${game.userColor}${p.toUpperCase()}.svg" alt="${NAME[p]}">`;
    b.onclick = () => { dlg.close(); done(p); };
    return b;
  }));
  dlg.showModal();
}

$('board').addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !(edit || myTurn())) return;
  const sq = squareAt(e.clientX, e.clientY);
  if (!sq) return;
  if (edit) return editSquare(sq);
  if (selected && sq !== selected && tryMove(selected, sq)) return;
  const own = game.chess.get(sq)?.color === game.userColor;
  const wasSelected = selected === sq;
  selected = own ? sq : null;
  renderBoard();
  if (!own) return;

  const cell = $('board').querySelector(`[data-sq=${sq}]`);
  const my = ticket;
  let ghost = null;
  const move = (ev) => {
    if (!ghost && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 5) return;
    if (!ghost) {
      ghost = cell.querySelector('img').cloneNode();
      ghost.className = 'drag';
      ghost.style.width = `${cell.clientWidth}px`;
      document.body.append(ghost);
      cell.classList.add('lifted');
    }
    ghost.style.left = `${ev.clientX}px`;
    ghost.style.top = `${ev.clientY}px`;
  };
  const end = (ev) => {
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', end);
    removeEventListener('pointercancel', end);
    ghost?.remove();
    cell.classList.remove('lifted');
    if (my !== ticket) return;
    if (ghost && ev.type === 'pointerup') {
      const to = squareAt(ev.clientX, ev.clientY);
      if (to && to !== sq) tryMove(sq, to);
    } else if (!ghost && wasSelected) {
      selected = null;
      renderBoard();
    }
  };
  addEventListener('pointermove', move);
  addEventListener('pointerup', end);
  addEventListener('pointercancel', end);
});

// ---------- 按鈕與設定 ----------
$('next').onclick = nextPuzzle;
$('review').onclick = nextReview;
$('save').onclick = () => { addMistake(game); renderProgress(); render(); };
$('custom').onclick = openEditor;
$('edit-cancel').onclick = closeEditor;
$('edit-start').onclick = startCustom;
$('edit-clear').onclick = () => { edit.badFen = false; edit.board = {}; edit.castling = edit.ep = '-'; editMessage(''); render(); };
$('edit-me').onchange = (e) => { edit.me = e.target.value; editMessage(''); render(); };
$('edit-turn').onchange = (e) => { edit.turn = e.target.value; edit.ep = '-'; editMessage(''); render(); };
$('edit-fen').oninput = (e) => {
  edit.badFen = false;
  editMessage('');
  if (!e.target.value.trim()) return;
  try { Object.assign(edit, parseFen(e.target.value)); } catch (err) { edit.badFen = true; editMessage(err.message); }
  render();
};
$('palette').append(...['wK', 'wQ', 'wR', 'wB', 'wN', 'wP', 'x', 'bK', 'bQ', 'bR', 'bB', 'bN', 'bP'].map((tool) => {
  const b = document.createElement('button');
  b.dataset.tool = tool;
  if (tool === 'x') b.textContent = '擦除';
  else {
    const name = COLOR[tool[0]] + NAME[tool[1].toLowerCase()];
    b.append(Object.assign(document.createElement('img'), { src: `vendor/pieces/${tool}.svg`, alt: name }));
  }
  b.onclick = () => { edit.tool = tool; render(); };
  return b;
}));
$('guess-win').onclick = () => answerGuess('win');
$('guess-draw').onclick = () => answerGuess('draw');
$('v-first').onclick = () => seek(0);
$('v-prev').onclick = () => seek(view.i - 1);
$('v-next').onclick = () => seek(view.i + 1);
$('v-last').onclick = () => seek(view.moves.length);
$('v-close').onclick = closeView;
addEventListener('keydown', (e) => {
  if (!view || e.target.matches('select, input')) return;
  if (e.key === 'ArrowLeft') seek(view.i - 1);
  else if (e.key === 'ArrowRight') seek(view.i + 1);
});
addEventListener('pagehide', leaveGame); // 失誤後直接關掉也要記進錯題本
addEventListener('visibilitychange', () => { if (!document.hidden) renderProgress(); }); // 跨日後更新到期數
$('retry').onclick = () => {
  leaveGame();
  const { fen, goal, userColor, cp, share, theme } = game;
  start({ fen, goal, userColor, cp, share, theme }, { counted: false });
};
$('undo').onclick = () => rewindTo(game.log.findLastIndex((m) => m.mine));
$('hint').onclick = showHint;
$('show').onclick = () => ($('analysis').hidden ? showAnalysis() : ($('analysis').hidden = true));
$('copy').onclick = async () => {
  try { await navigator.clipboard.writeText($('fen').textContent); $('copy').textContent = '已複製'; } catch { $('copy').textContent = '複製失敗'; }
  setTimeout(() => { $('copy').textContent = '複製 FEN'; }, 1500);
};

for (const el of $('settings').querySelectorAll('[name]')) {
  if (el.type === 'checkbox') el.checked = settings[el.name];
  else {
    el.value = settings[el.name];
    if (!el.value) { el.selectedIndex = 0; settings[el.name] = el.value; }
  }
  el.onchange = () => {
    settings[el.name] = el.type === 'checkbox' ? el.checked : el.value;
    save('settings', settings);
    if (game) prepare(); // 條件變了就先在背景重出下一題
    render();
  };
}

// 手機上先收起設定，讓棋盤和按鈕留在第一屏
if (matchMedia('(max-width: 860px)').matches) $('settings').open = false;
navigator.serviceWorker?.register('sw.js').catch(() => {});

renderProgress();
nextPuzzle();

// 供自動測試使用
window.trainer = { get game() { return game; }, get busy() { return busy; }, get view() { return view; }, get edit() { return edit; }, start, userMove, settings, stats };
