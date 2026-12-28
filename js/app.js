import { Chess } from '../vendor/chess.js';
import { Engine } from './engine.js';
import { analyzeMoves, chooseReply, judge, posKey } from './evaluate.js';
import { generate } from './generator.js';

const $ = (id) => document.getElementById(id);
const COLOR = { w: '白方', b: '黑方' };
const NAME = { p: '兵', n: '馬', b: '象', r: '車', q: '后', k: '王' };

// ---------- 儲存 ----------
const load = (key, fallback) => {
  try { return { ...fallback, ...JSON.parse(localStorage.getItem(key)) }; } catch { return { ...fallback }; }
};
const save = (key, v) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* 無痕模式等情況就不存 */ } };

const settings = load('settings', {
  goal: 'any', theme: 'any', count: 'small', tolerance: 'any', color: 'any', hold: '15', instant: true, resign: true,
});
const stats = load('stats', { winOk: 0, winN: 0, drawOk: 0, drawN: 0, streak: 0 });

// ---------- 狀態 ----------
const playEngine = new Engine();
const genEngine = new Engine(); // 背景出下一題，不和對局搶引擎
let game = null;
let ticket = 0; // 每次換題/悔棋就加一，讓過期的非同步結果失效
let selected = null;
let hintMove = null;
let busy = false;

// ---------- 出題 ----------
const genKey = () => JSON.stringify(['goal', 'theme', 'count', 'tolerance', 'color'].map((k) => settings[k]));
let pending = null;

function prepare(onTry) {
  if (pending && pending.key === genKey() && !pending.failed) {
    if (onTry) pending.onTry = onTry;
    return pending;
  }
  pending?.abort.abort();
  const p = { key: genKey(), abort: new AbortController(), onTry };
  p.promise = generate({ ...settings }, genEngine, p.abort.signal, (n) => p.onTry?.(n));
  p.promise.catch(() => { p.failed = true; });
  pending = p;
  return p;
}

async function nextPuzzle() {
  leaveGame();
  const my = ++ticket;
  game = null;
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
    start(puzzle);
    prepare();
  } catch (e) {
    if (my !== ticket) return;
    busy = false;
    setVerdict('', '沒有題目', e.message);
    render();
  }
}

function start(puzzle, counted = true) {
  ticket++;
  game = {
    ...puzzle, chess: new Chess(puzzle.fen), log: [], over: null, state: null,
    counted, // 這局是否還會列入成績
    slipped: false,
  };
  selected = hintMove = null;
  busy = false;
  $('analysis').hidden = true;
  const who = COLOR[puzzle.userColor];
  const how = `Stockfish 評估 ${formatCp(puzzle.cp)}`;
  if (puzzle.goal === 'win') setVerdict('win', '你大優，目標：取勝', `你執${who}先走。${how}。`);
  else setVerdict('draw', '均勢，目標：守和', `你執${who}先走。${how}。${Number(settings.hold) ? `撐過 ${settings.hold} 步不敗就算成功。` : ''}`);
  setStatus('輪到你走。');
  render();
}

// ---------- 成績 ----------
function record(ok) {
  if (!game?.counted) return;
  game.counted = false;
  stats[game.goal + 'N']++;
  if (ok) { stats[game.goal + 'Ok']++; stats.streak++; } else stats.streak = 0;
  save('stats', stats);
  renderStats();
}
// 已經失誤卻直接離開或悔棋，也算失敗
const leaveGame = () => { if (game?.slipped && !game.over) record(false); };

// ---------- 對局 ----------
const formatCp = (cp) => (Math.abs(cp) > 90000 ? (cp > 0 ? '可將殺' : '被將殺') : (cp >= 0 ? '+' : '−') + (Math.abs(cp) / 100).toFixed(1));
const myTurn = () => game && !game.over && !busy && game.chess.turn() === game.userColor;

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
  game.over = { ok };
  busy = false;
  record(ok);
  const head = ok ? '成功' : '失敗';
  const slip = game.log.find((m) => m.slip);
  const outcome = result.win ? '獲勝' : result.draw ? '和棋' : '輸棋';
  setStatus(`${head}：${result.text}，${outcome}。${slip ? `失誤在 ${slip.label}。` : ''}`, ok ? 'good' : 'bad');
  if (slip) addAction('回到失誤處', () => rewindTo(game.log.indexOf(slip)));
  render();
}

function checkEnd() {
  const r = ruleResult();
  if (r) { finish(r); return true; }
  return false;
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
    const slipNow = before && !verdict.keeps;
    if (slipNow) { entry.slip = true; g.slipped = true; }

    if (canAdjudicate(verdict)) return finish({ win: true, text: '對手只剩單王，直接判勝' });
    const myMoves = g.log.filter((m) => m.mine).length;
    const hold = Number(settings.hold);
    if (g.goal === 'draw' && hold && verdict.keeps && myMoves >= hold) {
      return finish({ draw: true, text: `守住 ${myMoves} 步` });
    }

    const seen = new Set([posKey(g.fen), ...g.log.map((m) => posKey(m.fenBefore))]);
    const uci = await chooseReply({
      startFen: g.fen, moves: g.log.map((m) => m.uci), fen, goal: g.goal, seen, engine: playEngine,
    });
    if (my !== ticket) return;
    const reply = g.chess.move(uci);
    g.log.push({ san: reply.san, uci: reply.lan, fenBefore: fen });
    busy = false;
    if (checkEnd()) return;

    if (slipNow && settings.instant) {
      setStatus(slipText(entry, verdict), 'bad');
      addAction('悔棋再試', () => rewindTo(g.log.indexOf(entry)));
      addAction('看正解', () => showAnalysis(entry.fenBefore));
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
  selected = hintMove = null;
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
    game.counted = game.counted && game.slipped; // 沒失誤前用提示，這題就不計分
    hintMove = best;
    setStatus(`建議：${game.chess.moves({ verbose: true }).find((m) => m.lan === best).san}`);
  } catch (e) { if (my === ticket) setStatus(`無法分析：${e.message}`, 'bad'); }
  render();
}

async function showAnalysis(fen = game.chess.fen()) {
  const my = ticket;
  const box = $('analysis');
  box.hidden = false;
  box.textContent = '分析中…';
  if (!game.over) game.counted = game.counted && game.slipped;
  try {
    const list = await analyzeMoves(fen, game.goal, playEngine);
    if (my !== ticket) return;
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
function addAction(text, fn) {
  const b = document.createElement('button');
  b.className = 'link';
  b.textContent = text;
  b.onclick = fn;
  $('status').append(' ', b);
}
function renderStats() {
  const part = (name, ok, n) => `${name} ${ok}/${n}`;
  $('stats').textContent = `${part('取勝', stats.winOk, stats.winN)}　${part('守和', stats.drawOk, stats.drawN)}　連續成功 ${stats.streak}`;
}

function render() {
  renderBoard();
  const has = !!game;
  $('next').disabled = !has && busy;
  $('retry').disabled = !has;
  $('undo').disabled = !has || !game.log.length;
  $('hint').disabled = !myTurn();
  $('show').disabled = !has || busy || game.chess.isGameOver();
  const fen = has ? game.chess.fen() : '';
  $('fen').textContent = fen;
  $('copy').hidden = !has;

  const reveal = has && (settings.instant || game.over);
  $('moves').replaceChildren(...(has ? game.log : []).map((m, i) => {
    const li = document.createElement('li');
    const [, turn, , , , no] = m.fenBefore.split(' ');
    li.textContent = (turn === 'w' ? `${no}. ` : i === 0 ? `${no}… ` : '') + m.san + (m.slip && reveal ? '？' : '');
    if (m.slip && reveal) li.className = 'slip';
    return li;
  }));
}

function renderBoard() {
  const c = game?.chess;
  const black = game?.userColor === 'b';
  const last = game?.log.at(-1)?.uci;
  const targets = selected ? c.moves({ square: selected, verbose: true }) : [];
  const squares = [];
  for (let i = 0; i < 64; i++) {
    const r = black ? 7 - (i >> 3) : i >> 3;
    const f = black ? 7 - (i & 7) : i & 7;
    const name = 'abcdefgh'[f] + (8 - r);
    const piece = c?.get(name);
    const el = document.createElement('div');
    el.className = `sq ${(r + f) % 2 ? 'd' : 'l'}`;
    el.dataset.sq = name;
    if (piece) {
      const img = document.createElement('img');
      img.src = `vendor/pieces/${piece.color}${piece.type.toUpperCase()}.svg`;
      img.alt = `${name} ${COLOR[piece.color]}${NAME[piece.type]}`;
      img.draggable = false;
      el.append(img);
      if (piece.color === game.userColor && myTurn()) el.classList.add('mine');
      if (piece.type === 'k' && piece.color === c.turn() && c.isCheck()) el.classList.add('check');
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
  if (e.button !== 0 || !myTurn()) return;
  const sq = squareAt(e.clientX, e.clientY);
  if (!sq) return;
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
$('retry').onclick = () => {
  leaveGame();
  const { fen, goal, userColor, cp, share, theme } = game;
  start({ fen, goal, userColor, cp, share, theme }, false);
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

renderStats();
nextPuzzle();

// 供自動測試使用
window.trainer = { get game() { return game; }, get busy() { return busy; }, start, userMove, settings, stats };
