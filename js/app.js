import { Chess } from '../vendor/chess.js';
import { Engine } from './engine.js';
import { analyzeMoves, chooseReply, judge, posKey, winFloor } from './evaluate.js';
import { TOPICS, isQuiz } from './classics.js';
import { generate } from './generator.js';
import { pickOpener } from './openers.js';
import {
  THEMES, GOALS, MASTERED, RECENT, addMistake, allMistakes, count, findMistake, mateKind, mistakeTurn, pickMistake, recordGuess, recordQuiz, recordResult, recordTrade, removeMistake,
  summary, topicWeights, weakWeights,
} from './progress.js';
import { connect, disconnect, onSync, syncNow, syncState } from './sync.js';
import { checkPosition, classify, disguise, parseFen, toFen } from './position.js';

const $ = (id) => document.getElementById(id);
const COLOR = { w: '白方', b: '黑方' };
const NAME = { p: '兵', n: '馬', b: '象', r: '車', q: '后', k: '王' };

// ---------- 儲存 ----------
const load = (key, fallback) => {
  try { return { ...fallback, ...JSON.parse(localStorage.getItem(key)) }; } catch { return { ...fallback }; }
};
const save = (key, v) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* 無痕模式等情況就不存 */ } };

const settings = load('settings', {
  goal: 'any', theme: 'any', tolerance: 'any', color: 'any', hold: '15', instant: true, resign: true, guess: true,
});

// ---------- 狀態 ----------
const playEngine = new Engine();
const genEngine = new Engine(); // 背景出下一題，不和對局搶引擎
let game = null;
let ticket = 0; // 每次換題/悔棋就加一，讓過期的非同步結果失效
let selected = null;
let hintMove = null;
let busy = false;
let view = null; // 檢討或研究中的畫面，見 openView；null 就是對局目前的局面
let lineTicket = 0;
let edit = null; // 自訂盤面編輯中，見 openEditor

// ---------- 出題 ----------
const genKey = () => JSON.stringify(['goal', 'theme', 'tolerance', 'color', 'guess'].map((k) => settings[k]));
let pending = null;

function prepare(onTry) {
  if (pending && pending.key === genKey() && !pending.failed) {
    if (onTry) pending.onTry = onTry;
    return pending;
  }
  pending?.abort.abort();
  const p = { key: genKey(), abort: new AbortController(), onTry };
  p.promise = generate({ ...settings, weights: weakWeights(), topicWeights: topicWeights() }, genEngine, p.abort.signal, (n) => p.onTry?.(n));
  p.promise.catch(() => { p.failed = true; });
  pending = p;
  return p;
}

// 穿插的錯題也要符合使用者選的條件；執色不用比，換色就能符合
const fitsSettings = (m) => (settings.goal === 'any' || m.goal === settings.goal)
  && (['any', 'weak'].includes(settings.theme) || m.theme === settings.theme)
  && (!isQuiz(m) || (settings.guess && settings.goal === 'any'));
const guessFirst = (puzzle) => isQuiz(puzzle) || (settings.guess && settings.goal === 'any' && puzzle.theme !== 'mate');

/** 剛開啟時的第一題：從錯題本或現成的基本將殺挑，不必等引擎出題；都不合設定才照常出題。 */
function firstPuzzle() {
  const old = pickMistake(undefined, fitsSettings);
  const mateFits = ['any', 'weak', 'mate'].includes(settings.theme) && settings.goal !== 'draw';
  const puzzle = old && (!mateFits || Math.random() < 0.5) ? disguise(puzzleOf(old), settings.color) : mateFits && pickOpener(settings.color);
  if (!puzzle) return nextPuzzle();
  start(puzzle, { guess: guessFirst(puzzle) });
  prepare(); // 趁使用者在下，先準備第二題
}

async function nextPuzzle() {
  leaveGame();
  const old = mistakeTurn() && pickMistake(game, fitsSettings);
  if (old) return start(disguise(puzzleOf(old), settings.color), { guess: guessFirst(old) }); // 不告訴使用者這題做過
  const my = ++ticket;
  game = view = null;
  renderWeak();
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
    start(puzzle, { guess: guessFirst(puzzle) });
    prepare();
  } catch (e) {
    if (my !== ticket) return;
    busy = false;
    setVerdict('', '沒有題目', e.message);
    render();
  }
}

function start(puzzle, { counted = true, review = false, guess = false, prefix = '', swapped = false } = {}) {
  guess ||= puzzle.goal === 'loss'; // 劣勢題只能考判斷，重練也一樣
  if (puzzle.topic !== game?.topic) { game = null; renderWeak(); } // 補上前一題沒更新的統計，見 renderWeak
  ticket++;
  game = {
    ...puzzle, chess: new Chess(puzzle.fen), log: [], over: null, state: null,
    counted, // 這局是否還會列入成績
    review, guessing: guess, asking: !!puzzle.trade, slipped: false, // asking：還沒回答該不該兌
    swapped, // 換邊守和的題目，見 opening
  };
  selected = hintMove = view = edit = null;
  $('ask').hidden = true;
  busy = false;
  $('analysis').hidden = true;
  if (guess) {
    setVerdict('', `${game.chess.turn() === game.userColor ? '你' : '對手'}先走，這個局面是？`, `你執${COLOR[game.userColor]}。判斷完再開始下。`);
    setStatus('');
  } else begin(prefix);
  render();
  if (!guess) opening();
}
const whoStarts = () => `你執${COLOR[game.userColor]}${game.chess.turn() === game.userColor ? '先走' : '，對手先走'}。`;

// ok：剛才答對與否，決定標題顏色；沒有作答就不上色
function reveal(prefix = '', ok = null) {
  const { goal, cp } = game;
  const hold = Number(settings.hold);
  const cls = ok === null ? '' : ok ? 'good' : 'bad';
  const detail = `${prefix}${whoStarts()}Stockfish 評估 ${formatCp(cp)}。`;
  if (goal === 'win') setVerdict(cls, '你大優，目標：取勝', detail);
  else if (goal === 'loss') setVerdict(cls, '你劣勢，正常下會輸', detail);
  else setVerdict(cls, '均勢，目標：守和', `${detail}${hold ? `撐過 ${hold} 步不敗就算成功。` : ''}`);
  setStatus('輪到你走。');
}

/** 公布目標；兌子題接著問該不該兌。 */
function begin(prefix, ok) {
  reveal(prefix, ok);
  if (!game.asking) return;
  $('verdict-detail').textContent += `現在可以用 ${game.trade.san} 兌子，該不該兌？`;
  setStatus('');
}

function answerTrade(yes) {
  if (!game?.asking || game.guessing) return;
  const { goal, trade: { san, should } } = game;
  const ok = yes === should;
  game.asking = false;
  if (game.counted) recordTrade(game, ok, { review: game.review });
  if (!ok) {
    addMistake(game);
    game.saved = true;
  }
  const win = goal === 'win';
  const why = should ? `該兌，不兌就${win ? '贏不了' : '守不住'}` : `不該兌，${san} 之後就${win ? '贏不了' : '守不住'}`;
  reveal(`${ok ? '答對了' : '答錯了，已放進錯題本'}：${why}。`, ok);
  renderProgress();
  render();
}

function answerGuess(goal) {
  if (!game?.guessing) return;
  const ok = goal === game.goal;
  game.guessing = false;
  if (game.counted) recordGuess(game, ok, { review: game.review });
  if (!ok) {
    addMistake(game);
    game.saved = true; // 判斷錯了，這局下成功也不算連對
  }
  if (isQuiz(game)) return finishQuiz(ok);
  begin(ok ? '判斷正確！' : '判斷錯誤，已放進錯題本。', ok);
  renderProgress();
  render();
  opening();
}

// 劣勢題和子力較多的理論和棋只考判斷，不列入取勝、守和成績，但一樣算錯題本的連對
function finishQuiz(ok) {
  reveal(ok ? '判斷正確！' : '判斷錯誤，已放進錯題本。', ok);
  const { fen, goal, userColor, cp, theme, topic } = game;
  const loss = goal === 'loss';
  if (!loss) setVerdict(ok ? 'good' : 'bad', '均勢，雖然你子力較多', $('verdict-detail').textContent.replace(/撐過.*$/, ''));
  if (game.counted) recordQuiz(game, ok, { lucky: game.saved });
  game.counted = false;
  game.over = { ok };
  setStatus('這題只考判斷，到這裡就結束。', ok ? 'good' : 'bad');
  if (ok) offerRemoval();
  if (loss) {
    const other = { fen, goal: 'win', userColor: userColor === 'w' ? 'b' : 'w', cp: -cp || 0, theme, topic };
    addAction('換邊贏贏看', () => start(other, { prefix: '換邊取勝：' }));
  } else addAction('換邊守和', () => holdOther(otherSide()));
  if (!loss) addAction('不信，我要贏贏看', () => $('retry').click());
  renderProgress();
  render();
}

// 均勢題結束後，可以從同一個局面改執對方，看看另一邊自己守不守得住
function otherSide() {
  const { fen, cp } = game;
  const userColor = game.userColor === 'w' ? 'b' : 'w';
  const theme = game.theme === 'classic' ? 'classic' : classify(parseFen(fen).board, userColor); // 換邊後就不是兌子題了
  return { fen, goal: 'draw', userColor, cp: -cp || 0, theme, topic: game.topic };
}
const holdOther = (puzzle) => start(puzzle, { swapped: true, prefix: '換邊守和：' });

// 大優走成均勢後，那個局面輪到對手走，正好是一道守和題：換邊讓使用者親自守守看
const canSwap = (entry) => game.goal === 'win' && game.theme !== 'mate' && entry.cp != null && Math.abs(entry.cp) <= 100;
function swapSides(entry) {
  leaveGame();
  const c = new Chess(entry.fenBefore);
  c.move(entry.uci);
  const theme = game.theme === 'trade' ? classify(parseFen(c.fen()).board, c.turn()) : game.theme; // 換邊後就不是兌子題了
  start(
    { fen: c.fen(), goal: 'draw', userColor: c.turn(), cp: entry.cp ? -entry.cp : 0, theme, topic: game.topic },
    { prefix: `換邊守和：${entry.san} 之後其實已經是均勢，換你守守看。`, swapped: true },
  );
}

const puzzleOf = ({ fen, goal, userColor, cp, share, theme, topic, trade }) => ({ fen, goal, userColor, cp, share, theme, topic, trade });
function reviewPuzzle(m, guess = false) {
  leaveGame();
  start(disguise(puzzleOf(m)), { review: true, guess: guess || isQuiz(m) });
}
function nextReview() {
  leaveGame();
  const m = pickMistake(game) ?? pickMistake();
  if (m) reviewPuzzle(m, guessFirst(m));
}

// ---------- 成績 ----------
function record(ok) {
  if (!game?.counted) return;
  game.counted = false;
  recordResult(game, ok, { review: game.review, lucky: game.saved });
  if (!game.review) count(`${game.goal}N`, ...(ok ? [`${game.goal}Ok`] : []));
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
const myTurn = () => game && !game.over && !busy && !view && !edit && !game.guessing && !game.asking && game.chess.turn() === game.userColor;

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
  renderWeak();
  const slip = game.log.find((m) => m.slip);
  const outcome = result.win ? '獲勝' : result.draw ? '和棋' : '輸棋';
  setStatus(`${ok ? '成功' : '失敗'}：${result.text}，${outcome}。${slip ? `失誤在 ${slip.label}。` : ''}`, ok ? 'good' : 'bad');
  if (ok) offerRemoval();
  if (slip) addAction('看失誤那步', () => openReplay(game.log.indexOf(slip) + 1));
  if (slip && canSwap(slip)) addAction('換邊守和', () => swapSides(slip));
  // 理論題換過去變成子力較多的一方，就沒什麼好守的
  if (game.goal === 'draw' && !game.swapped && !isQuiz(otherSide())) addAction('換邊守和', () => holdOther(otherSide()));
  if (slip) addAction('回到失誤處再下', () => rewindTo(game.log.indexOf(slip)));
  render();
}

// 連續答對夠多次的錯題，問要不要刪除
function offerRemoval() {
  const g = game;
  const m = findMistake(g);
  $('ask').hidden = !m || m.streak < MASTERED;
  if ($('ask').hidden) return;
  $('ask').textContent = `這題在錯題本裡，已經連續答對 ${m.streak} 次，要刪除嗎？`;
  const answer = (fn) => () => { fn(); $('ask').hidden = true; renderProgress(); render(); };
  addAction('刪除', answer(() => removeMistake(g)), $('ask'));
  addAction('保留', answer(() => addMistake(g)), $('ask')); // 次數歸零，再連對三次才會再問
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

/**
 * 自訂盤面或換邊後可能是對手先走。換邊守和時，對手走完第一步的局面才是題目：
 * 守不住就把這個局面存進錯題本，之後複習由使用者先走，也不會換成別的應著。
 */
async function opening() {
  const g = game;
  if (g.chess.turn() === g.userColor) return;
  const my = ticket;
  busy = true;
  setStatus('對手思考中…');
  render();
  try {
    if (!(await opponentMove(g, my)) || checkEnd()) return;
    if (g.swapped) {
      const { san, uci } = g.log.pop();
      g.fen = g.chess.fen();
      g.chess = new Chess(g.fen);
      g.lead = uci; // 只用來在棋盤上標示
      setStatus(`對手走了 ${san}，輪到你走。`);
    } else setStatus('輪到你走。');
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
    if (view?.replay) view = null;
    busy = false;
    setStatus(`對手無法應著：${e.message}`, 'bad');
    render();
  }
}

function slipText(entry, v) {
  return `失誤：${entry.san} 之後${game.goal === 'win' ? '勝勢沒了' : '守不住了'}（評估 ${formatCp(v.cp)}）。`;
}

function canAdjudicate(verdict) {
  // 將殺題一開始就只剩單王，要真的將殺；后對單子的，吃掉那個子就算贏
  const men = game.fen.split(' ')[0].replace(game.userColor === 'w' ? /[^a-z]/g : /[^A-Z]/g, '');
  if (!settings.resign || (game.theme === 'mate' && men.length === 1)) return false;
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
  $('analysis').hidden = $('ask').hidden = true;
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

// ---------- 檢討：在棋盤上逐步看棋譜、引擎變化或自己研究的變化 ----------
// view = { title, start, moves: [uci], i, replay, chess, note, from, back }，i 是已走的步數，from 是變化從第幾步開始
// 棋譜直接讀對局紀錄，翻看舊局面時對手剛好走完也不會漏掉
const mainLine = () => ({ replay: true, get start() { return game.fen; }, get moves() { return game.log.map((m) => m.uci); } });
const line = () => view ?? Object.assign(mainLine(), { i: game.log.length, chess: game.chess });
const studying = () => !!game?.over && !edit; // 結束後雙方的棋都可以自由走
function openView(v, i) {
  lineTicket++;
  selected = hintMove = null;
  $('analysis').hidden = true;
  view = v;
  seek(i);
}
function seek(i) {
  if (!game || edit) return;
  selected = hintMove = null;
  $('analysis').hidden = true;
  view ??= mainLine();
  view.i = Math.max(0, Math.min(view.moves.length, i));
  if (view.replay && !game.over && view.i === view.moves.length) { // 回到最新局面，繼續下
    view = null;
    return render();
  }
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
  view = mainLine();
  seek(i);
}
/** 結束後在目前顯示的局面走一步；和棋譜不同就開成一條變化。 */
function studyMove(from, to, promotion) {
  const cur = line();
  let uci;
  try { uci = new Chess(cur.chess.fen()).move({ from, to, promotion }).lan; } catch { return; }
  if (cur.moves[cur.i] === uci) return seek(cur.i + 1);
  openView({
    title: '', start: cur.start, moves: [...cur.moves.slice(0, cur.i), uci],
    from: Math.min(cur.from ?? cur.i, cur.i), back: cur.replay ? cur : cur.back,
  }, cur.i + 1);
}

/** kind: 'punish' 看對手如何利用失誤；'right' 看正確走法與後續。 */
async function showLine(entry, kind) {
  assisted();
  const mine = ++lineTicket;
  const my = ticket;
  const back = view?.replay ? view : view?.back;
  const c = new Chess(entry.fenBefore);
  if (kind === 'punish') c.move(entry.uci);
  const inViewer = view || game.over;
  $('viewer-note').textContent = '計算中…';
  if (!inViewer) setStatus('計算中…');
  try {
    const { lines } = c.isGameOver() ? { lines: [] } : await playEngine.search({ fen: c.fen(), movetime: 1500 });
    if (mine !== lineTicket || my !== ticket) return;
    if (!inViewer) setStatus('看完按「返回」繼續。');
    const moves = kind === 'punish' ? [entry.uci] : [];
    for (const uci of (lines[0]?.pv ?? []).slice(0, 12)) {
      try { c.move(uci); } catch { break; }
      moves.push(uci);
    }
    const cp = (lines[0]?.cp ?? 0) * (kind === 'punish' ? -1 : 1);
    openView({
      title: kind === 'punish' ? `${entry.san} 之後，對手可以這樣下` : '正確走法與後續',
      start: entry.fenBefore, moves, back, from: 0,
      note: lines.length ? `這條變化的評估：${formatCp(cp)}` : '這步讓棋局直接結束。',
    }, 1);
  } catch (e) {
    if (mine === lineTicket && my === ticket) (inViewer ? $('viewer-note') : $('status')).textContent = `無法分析：${e.message}`;
  }
}

function renderViewer() {
  const cur = game && line();
  if (!cur) {
    $('viewer').hidden = true;
    for (const id of ['v-first', 'v-prev', 'v-next', 'v-last']) $(id).disabled = true;
    $('viewer-pos').textContent = '';
    return;
  }
  const { i, moves } = cur;
  // 結束後翻看棋譜時，只有失誤那步需要說明
  $('viewer').hidden = game.over ? cur.replay && !game.log[i - 1]?.slip : !view;
  $('v-first').disabled = $('v-prev').disabled = i === 0;
  $('v-next').disabled = $('v-last').disabled = i === moves.length;
  $('viewer-pos').textContent = i ? `第 ${i}/${moves.length} 步：${cur.chess.history().at(-1)}` : '起始局面';
  $('viewer-actions').replaceChildren();
  $('v-close').hidden = cur.replay && !!game.over;
  $('v-close').textContent = cur.replay ? '回到目前局面' : cur.back || game.over ? '回到棋譜' : '返回';
  $('viewer-title').textContent = cur.title ?? (game.over ? '' : '之前的局面');
  $('viewer-title').parentElement.hidden = !$('viewer-title').textContent;
  if (!cur.replay) { $('viewer-note').textContent = cur.note ?? `變化：${sanLine(cur.start, cur.moves, cur.from)}`; return; }
  if (!game.over) { $('viewer-note').textContent = '回到目前局面才能繼續下。'; return; } // 還在下，不透露評估

  const evals = [game.cp, ...game.log.map((m) => m.cp)];
  const known = (n) => evals.slice(0, n + 1).findLast((x) => x != null);
  const entry = i ? game.log[i - 1] : null;
  if (entry?.slip) {
    $('viewer-note').textContent = `失誤！評估 ${formatCp(known(i - 1))} → ${entry.cp == null ? '和棋' : formatCp(entry.cp)}`;
    if (canSwap(entry)) addAction('換邊守和', () => swapSides(entry), $('viewer-actions'));
    addAction('對手如何懲罰', () => showLine(entry, 'punish'), $('viewer-actions'));
    addAction('正確走法', () => showLine(entry, 'right'), $('viewer-actions'));
  }
}

/** 從第 from 步起的著法，寫成「12. Kd5 Kf7 13. Ke5」。 */
function sanLine(start, moves, from = 0) {
  const c = new Chess(start);
  const out = [];
  moves.forEach((uci, i) => {
    const [, turn, , , , no] = c.fen().split(' ');
    const { san } = c.move(uci);
    if (i >= from) out.push((turn === 'w' ? `${no}. ` : i === from ? `${no}… ` : '') + san);
  });
  return out.join(' ');
}

// ---------- 結束後的 Stockfish 評估 ----------
let study = null; // 正在評估的局面 { key, turn, fen, abort, info, end, error }，info 的 cp 以輪走方為準
const evaluated = new Map(); // 看過的局面不用重算

function renderEval() {
  const cur = studying() ? line() : null;
  $('eval').hidden = !cur;
  const moves = cur?.moves.slice(0, cur.i);
  const key = cur && `${cur.start} ${moves.join(' ')}`;
  if (key === (study?.key ?? null)) return;
  study?.abort.abort();
  if (!cur) { study = null; evaluated.clear(); return; }
  const c = cur.chess;
  const s = study = { key, turn: c.turn(), fen: c.fen(), abort: new AbortController(), info: evaluated.get(key) };
  if (!c.moves().length) s.end = c.isCheckmate() ? '將殺' : '逼和';
  else if (!s.info) {
    playEngine.search({
      fen: cur.start, moves, movetime: 2000, signal: s.abort.signal,
      onInfo: (info) => { s.info = info; if (study === s) paintEval(); },
    }).then(({ lines }) => { if (study === s && lines[0]) evaluated.set(key, lines[0]); })
      .catch((e) => { s.error = e.message; if (study === s) paintEval(); });
  }
  paintEval();
}

function paintEval() {
  const { info, end, error, turn, fen } = study;
  const mine = turn === game.userColor;
  $('eval-bar').className = `bar ${game.userColor === 'b' ? 'black' : ''}`; // 左邊是你的顏色
  if (end || info) {
    const cp = (end === '逼和' ? 0 : end ? -100000 : info.cp) * (mine ? 1 : -1) || 0;
    const mate = 100000 - Math.abs(cp);
    const score = end ?? (mate < 10000 ? `${mate} 步內${cp > 0 ? '可將殺' : '被將殺'}` : formatCp(cp));
    $('eval-score').textContent = score;
    $('eval-fill').style.width = `${mate < 10000 ? (cp > 0 ? 100 : 0) : 100 / (1 + Math.exp(-0.00368 * cp))}%`;
    $('eval-bar').setAttribute('aria-label', `評估 ${score}（以你的角度）`);
  } else $('eval-score').textContent = error ? '' : '計算中…';
  $('eval-best').textContent = error ? `無法分析：${error}`
    : !end && info ? `${mine ? '你' : '對手'}的最佳走法：${sanLine(fen, info.pv.slice(0, 5))}` : '';
  renderMarks();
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
    const floor = winFloor(fen);
    if (cp <= -floor) {
      editMessage(`你這方是劣勢（評估 ${formatCp(cp)}），不適合當取勝或守和題。`);
      addAction('改執對方', () => { e.me = me === 'w' ? 'b' : 'w'; render(); startCustom(); }, $('edit-msg'));
      return;
    }
    leaveGame();
    start({ fen, goal: cp >= floor ? 'win' : 'draw', userColor: me, cp, theme }, { guess: settings.guess && theme !== 'mate', prefix: '自訂盤面。' });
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
  renderWeak();

  // 錯題本
  const list = allMistakes();
  $('review').textContent = `複習錯題（${list.length}）`;
  $('review').disabled = !list.length;
  $('book-title').textContent = `錯題本（${list.length}）`;
  $('book-note').textContent = list.length ? '每 5～10 題會隨機穿插一題，連續答對三次會問你要不要刪除。' : '失敗或判斷錯誤的題目會自動存到這裡，之後隨機穿插出現。';
  $('book-rows').replaceChildren(...list.map((m) => {
    const li = document.createElement('li');
    const text = document.createElement('span');
    text.textContent = `${mateKind(m) ? `基本將殺（${mateKind(m)}）` : `${THEMES[m.theme] ?? '其他'}・${GOALS[m.goal]}`}・連對 ${m.streak} 次`;
    li.append(text);
    addAction('練習', () => reviewPuzzle(m), li);
    addAction('刪除', () => { removeMistake(m); renderProgress(); render(); }, li);
    return li;
  }));
}

/** 弱點統計。經典理論題還沒下完時先不更新，否則哪一列的數字變了，就知道這題是什麼主題。 */
function renderWeak() {
  if (game?.topic && !game.over) return;
  weakData = [RECENT, Infinity].map((limit) => ({ data: summary('theme', limit), topics: summary('topic', limit) }));
  paintWeak();
}
let weakData; // [最近, 全部]，切換範圍時用存好的數字，才不會提早透露主題
function paintWeak() {
  const { data, topics } = weakData[settings.weakAll ? 1 : 0];
  $('weak-recent').setAttribute('aria-pressed', !settings.weakAll);
  $('weak-all').setAttribute('aria-pressed', !!settings.weakAll);
  const td = ({ ok, n }) => {
    const el = document.createElement('td');
    el.textContent = n ? `${ok}/${n}` : '—';
    if (n) el.append(Object.assign(document.createElement('small'), { textContent: `${Math.round((ok / n) * 100)}%` }));
    return el;
  };
  const row = (name, { win, draw, guess }, cls = '') => {
    const tr = document.createElement('tr');
    tr.className = cls;
    tr.append(Object.assign(document.createElement('th'), { textContent: name }), ...[win, draw, guess].map((c) => (c ? td(c) : document.createElement('td'))));
    return tr;
  };
  $('weak-rows').replaceChildren(...Object.entries(THEMES).flatMap(([key, name]) => [
    row(name, key === 'mate' ? { win: data.mate.win } : data[key]), // 基本將殺都是取勝題，也不用判斷
    ...(key === 'classic' ? Object.entries(TOPICS).map(([t, { name: topic }]) => row(topic, topics[t], 'topic')) : []),
    ...(key === 'trade' ? [row('兌或不兌', { guess: data.trade.judged.trade }, 'topic')] : []),
  ]));
  const ranked = Object.keys(THEMES).flatMap((t) => ['win', 'draw', 'guess'].map((g) => ({ t, g, ...weakData[0].data[t][g] })))
    .filter((x) => x.n >= 5 && x.ok < x.n).sort((a, b) => a.ok / a.n - b.ok / b.n);
  $('weak-note').textContent = `${settings.weakAll ? '' : `每一格各算最近 ${RECENT} 題。`}「加強弱點」一律依最近 ${RECENT} 題出題。${ranked.length
    ? `目前最弱：${THEMES[ranked[0].t]}${GOALS[ranked[0].g] ?? '判斷'}。`
    : '同一項滿 5 題且有失敗時，會列出你最弱的項目。'}`;
}

// 棋盤上目前顯示的局面：檢討中的，或對局本身
const shown = () => view?.chess ?? game?.chess;

function render() {
  renderEval();
  renderBoard();
  renderViewer();
  renderEditor();
  const has = !!game;
  $('next').disabled = !has && busy;
  $('retry').disabled = !has || game.guessing || game.asking;
  $('me').hidden = !has; // 我執哪一方
  if (has) {
    $('me').src = `vendor/pieces/${game.userColor}K.svg`;
    $('me').alt = `你執${COLOR[game.userColor]}`;
  }
  $('guess').hidden = !game?.guessing;
  $('trade').hidden = !game?.asking || game.guessing;
  const lesson = game?.over && TOPICS[game.topic]; // 下完才公布主題，免得透露答案
  $('lesson').hidden = !lesson;
  if (lesson) { $('lesson-name').textContent = lesson.name; $('lesson-text').textContent = lesson.text; }
  $('undo').disabled = !has || !game.log.some((m) => m.mine);
  $('custom').disabled = has && busy;
  // 還在下的時候不透露這題是不是錯題
  const known = has && (game.over || game.saved) && findMistake(game);
  $('save').disabled = !has || (game.swapped && busy && !game.log.length) || !!(known && !known.streak);
  $('save').textContent = !known ? '加入錯題本' : known.streak ? '重新計次' : '已在錯題本';
  $('hint').disabled = !myTurn();
  $('show').disabled = !has || busy || game.guessing || game.asking || shown().isGameOver() || shown().turn() !== game.userColor;
  const fen = has ? shown().fen() : '';
  $('fen').textContent = fen;
  $('copy').hidden = !has;

  const showSlips = has && (settings.instant || game.over);
  $('moves').replaceChildren(...(has ? game.log : []).map((m, i) => {
    const li = document.createElement('li');
    const [, turn, , , , no] = m.fenBefore.split(' ');
    const text = (turn === 'w' ? `${no}. ` : i === 0 ? `${no}… ` : '') + m.san + (m.slip && showSlips ? '？' : '');
    if (m.slip && showSlips) li.className = 'slip';
    addAction(text, () => openReplay(i + 1), li);
    if (line().replay && line().i === i + 1) li.classList.add('now');
    return li;
  }));
}

function renderBoard() {
  const c = edit ? null : shown();
  const black = (edit ? edit.me : game?.userColor) === 'b';
  const cur = !edit && game ? line() : null;
  const last = cur && (cur.moves[cur.i - 1] ?? (cur.replay ? game.lead : null));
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
      if (!edit && piece.color === movable()) el.classList.add('mine');
      if (c && piece.type === 'k' && piece.color === c.turn() && c.isCheck()) el.classList.add('check');
    }
    if (last && (last.startsWith(name) || last.slice(2, 4) === name)) el.classList.add('last');
    if (selected === name) el.classList.add('sel');
    const t = targets.find((m) => m.to === name);
    if (t) el.classList.add('to', ...(t.captured ? ['cap'] : []));
    if (i >= 56) el.insertAdjacentHTML('beforeend', `<i class="f">${name[0]}</i>`);
    if (i % 8 === 0) el.insertAdjacentHTML('beforeend', `<i class="r">${name[1]}</i>`);
    squares.push(el);
  }
  $('board').replaceChildren(...squares, marksLayer);
  renderMarks();
}

// ---------- 箭頭與圈（滑鼠右鍵） ----------
const marksLayer = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
marksLayer.setAttribute('viewBox', '0 0 8 8');
marksLayer.setAttribute('class', 'marks');
marksLayer.setAttribute('aria-hidden', 'true');
const marks = new Set(); // 'e2e4' 是箭頭，'e2e2' 是圈
let marksFor = ''; // 標記屬於哪個局面，局面一變就清掉
let draft = null; // 正在拖曳、還沒放開的標記

function markShape(mark) {
  const black = game?.userColor === 'b';
  const center = (sq) => {
    const f = 'abcdefgh'.indexOf(sq[0]);
    const r = 8 - sq[1];
    return black ? [7.5 - f, 7.5 - r] : [f + 0.5, r + 0.5];
  };
  const [x, y] = center(mark.slice(0, 2));
  const [tx, ty] = center(mark.slice(2));
  const len = Math.hypot(tx - x, ty - y);
  if (!len) return `<circle cx="${x}" cy="${y}" r=".45"/>`;
  const angle = Math.atan2(ty - y, tx - x) * 180 / Math.PI;
  const neck = len - 0.4;
  return `<path transform="translate(${x} ${y}) rotate(${angle})" d="M.1-.09H${neck}V-.25L${len} 0L${neck} .25V.09H.1Z"/>`;
}
function renderMarks() {
  const key = edit ? 'edit' : `${game?.userColor} ${shown()?.fen()}`;
  if (key !== marksFor) { marksFor = key; marks.clear(); }
  const all = new Set(marks);
  if (draft) all.add(draft);
  const best = hintMove ?? (!study?.end && study?.info?.uci); // 提示或結束後的最佳走法
  marksLayer.innerHTML = (best ? `<g class="best">${markShape(best.slice(0, 4))}</g>` : '') + [...all].map(markShape).join('');
}

$('board').addEventListener('contextmenu', (e) => e.preventDefault());
$('board').addEventListener('pointerdown', (e) => {
  if (e.button === 0 && marks.size) { marks.clear(); renderMarks(); }
  if (e.button !== 2 || e.pointerType === 'touch' || edit || !game) return;
  const from = squareAt(e.clientX, e.clientY);
  if (!from) return;
  const move = (ev) => {
    const to = squareAt(ev.clientX, ev.clientY);
    draft = to ? from + to : null; // 拖到棋盤外就是取消
    renderMarks();
  };
  const end = (ev) => {
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', end);
    removeEventListener('pointercancel', end);
    if (ev.type === 'pointerup') move(ev);
    else draft = null;
    if (draft && !marks.delete(draft)) marks.add(draft); // 再畫一次同樣的就是擦掉
    draft = null;
    renderMarks();
  };
  addEventListener('pointermove', move);
  addEventListener('pointerup', end);
  addEventListener('pointercancel', end);
  move(e);
});

// ---------- 走子：點選或拖曳 ----------
const squareAt = (x, y) => document.elementFromPoint(x, y)?.closest?.('.sq')?.dataset.sq;

// 現在可以動哪一方的棋子
const movable = () => (studying() ? shown().turn() : myTurn() ? game.userColor : null);

function tryMove(from, to) {
  const play = game.over ? studyMove : userMove;
  const options = shown().moves({ square: from, verbose: true }).filter((m) => m.to === to);
  if (!options.length) return false;
  if (options[0].promotion) askPromotion((p) => play(from, to, p));
  else play(from, to);
  return true;
}

function askPromotion(done) {
  const dlg = $('promo');
  const color = shown().turn();
  dlg.replaceChildren(...['q', 'r', 'b', 'n'].map((p) => {
    const b = document.createElement('button');
    b.innerHTML = `<img src="vendor/pieces/${color}${p.toUpperCase()}.svg" alt="${NAME[p]}">`;
    b.onclick = () => { dlg.close(); done(p); };
    return b;
  }));
  dlg.showModal();
}

$('board').addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !(edit || movable())) return;
  const sq = squareAt(e.clientX, e.clientY);
  if (!sq) return;
  if (edit) return editSquare(sq);
  if (selected && sq !== selected && tryMove(selected, sq)) return;
  const own = shown().get(sq)?.color === movable();
  const wasSelected = selected === sq;
  selected = own ? sq : null;
  renderBoard();
  if (!own) return;

  const cell = $('board').querySelector(`[data-sq=${sq}]`);
  const my = ticket;
  const fen = shown().fen();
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
    if (my !== ticket || fen !== shown()?.fen()) return; // 拖到一半換了局面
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
$('save').onclick = () => { addMistake(game); game.saved = true; $('ask').hidden = true; renderProgress(); render(); };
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
$('guess-loss').onclick = () => answerGuess('loss');
$('trade-yes').onclick = () => answerTrade(true);
$('trade-no').onclick = () => answerTrade(false);
$('v-first').onclick = () => seek(0);
$('v-prev').onclick = () => seek(line().i - 1);
$('v-next').onclick = () => seek(line().i + 1);
$('v-last').onclick = () => seek(line().moves.length);
$('v-close').onclick = closeView;
addEventListener('keydown', (e) => {
  const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
  if (!step || !game || e.altKey || e.ctrlKey || e.metaKey || $('page-play').hidden || $('promo').open || e.target.matches?.('select, input')) return;
  const i = line().i + step;
  if (i >= 0 && i <= line().moves.length) seek(i);
});
addEventListener('pagehide', leaveGame); // 失誤後直接關掉也要記進錯題本
$('retry').onclick = () => {
  leaveGame();
  start(puzzleOf(game), { counted: false, swapped: game.swapped });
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

// ---------- 分頁 ----------
let playScroll = 0;
function showTab(weak) {
  if (weak === !$('page-weak').hidden) return;
  if (weak) playScroll = scrollY;
  $('page-play').hidden = weak;
  $('page-weak').hidden = !weak;
  $('tab-play').setAttribute('aria-pressed', !weak);
  $('tab-weak').setAttribute('aria-pressed', weak);
  scrollTo(0, weak ? 0 : playScroll);
}
$('tab-play').onclick = () => showTab(false);
$('tab-weak').onclick = () => showTab(true);
for (const [id, all] of [['weak-recent', false], ['weak-all', true]]) {
  $(id).onclick = () => { settings.weakAll = all; save('settings', settings); paintWeak(); };
}

// ---------- 跨裝置同步 ----------
function renderSync() {
  const { kind, text, repo } = syncState();
  const on = kind !== 'off';
  $('sync-title').textContent = `手機與電腦同步${{ off: '', busy: '（同步中）', ok: '（已同步）', offline: '（離線）', error: '（需要處理）' }[kind]}`;
  $('sync-setup').hidden = on;
  $('sync-on').hidden = !on;
  $('sync-state').textContent = {
    off: '', busy: '同步中…', ok: `${text} 已同步。`, offline: '目前連不上 GitHub，紀錄先存在這台，連上後會自動補傳。', error: text,
  }[kind];
  $('sync-state').className = kind === 'error' ? 'bad' : '';
  $('sync-where').textContent = on ? `紀錄存放在 ${repo}` : '';
  $('sync-now').disabled = kind === 'busy';
  if (kind === 'ok') renderProgress();
}
onSync(renderSync);
$('sync-start').onclick = async () => {
  $('sync-start').disabled = true;
  $('sync-msg').textContent = '';
  try {
    await connect($('sync-repo').value, $('sync-token').value);
    $('sync-token').value = '';
  } catch (e) { $('sync-msg').textContent = e.message; }
  $('sync-start').disabled = false;
};
$('sync-now').onclick = syncNow;
$('sync-stop').onclick = disconnect;
renderSync();
syncNow();

// 手機上先收起設定，讓棋盤和按鈕留在第一屏
if (matchMedia('(max-width: 860px)').matches) $('settings').open = false;
navigator.serviceWorker?.register('sw.js').catch(() => {});

renderProgress();
firstPuzzle();

// 供自動測試使用
window.trainer = { get game() { return game; }, get busy() { return busy; }, get view() { return view; }, get edit() { return edit; }, start, userMove, settings };
