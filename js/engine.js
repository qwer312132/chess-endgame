// Stockfish (WASM) 的 UCI 包裝。搜尋會排隊，一次只跑一個。
const MATE = 100000;

export class Engine {
  constructor() {
    this.queue = Promise.resolve();
    this.onLine = null;
    this.fail = null;
    this.worker = new Worker('vendor/stockfish-19-lite-single.js');
    this.worker.onmessage = (e) => {
      if (this.onLine) for (const line of String(e.data).split('\n')) this.onLine?.(line);
    };
    this.worker.onerror = (e) => {
      this.dead = new Error('Stockfish 載入失敗：' + (e.message || '未知錯誤'));
      this.fail?.(this.dead);
    };
    this.ready = this.#talk(['uci'], (l) => l === 'uciok', 30000);
    this.ready.catch(() => {});
    this.queue = this.ready.catch(() => {});
  }

  #talk(commands, isDone, timeout, onInfo) {
    return new Promise((resolve, reject) => {
      if (this.dead) return reject(this.dead);
      const finish = (fn, v) => {
        clearTimeout(timer);
        this.onLine = this.fail = null;
        fn(v);
      };
      const timer = setTimeout(() => {
        // 引擎沒回應就不再使用，避免遲來的輸出混進下一次搜尋
        this.dead = new Error('Stockfish 沒有回應');
        this.worker.terminate();
        finish(reject, this.dead);
      }, timeout);
      this.fail = (err) => finish(reject, err);
      this.onLine = (line) => (isDone(line) ? finish(resolve, line) : onInfo?.(line));
      for (const c of commands) this.worker.postMessage(c);
    });
  }

  /** 回傳 { best, lines: [{ uci, cp, pv }] }，cp 以輪走方為準，將殺以 ±100000 附近的值表示。
   * signal 可以中途停止搜尋；onInfo 在搜尋途中收到目前的 lines 項目。 */
  search({ fen, moves = [], movetime = 500, multipv = 1, searchmoves = null, signal = null, onInfo = null }) {
    const run = async () => {
      await this.ready;
      if (signal?.aborted) return { best: null, lines: [] };
      const stop = () => this.worker.postMessage('stop');
      signal?.addEventListener('abort', stop);
      const lines = new Map();
      const done = await this.#talk(
        [
          `setoption name MultiPV value ${multipv}`,
          `position fen ${fen}` + (moves.length ? ` moves ${moves.join(' ')}` : ''),
          `go movetime ${movetime}` + (searchmoves ? ` searchmoves ${searchmoves.join(' ')}` : ''),
        ],
        (l) => l.startsWith('bestmove'),
        movetime + 20000,
        (l) => {
          const m = l.match(/^info .*?score (cp|mate) (-?\d+)(?! (?:upper|lower)bound).* pv (.+)$/);
          if (!m || / (upper|lower)bound /.test(l)) return;
          const v = Number(m[2]);
          const cp = m[1] === 'cp' ? v : v > 0 ? MATE - v : -MATE - v;
          const found = { uci: m[3].split(' ')[0], cp, pv: m[3].trim().split(' ') };
          lines.set(Number(l.match(/ multipv (\d+)/)?.[1] ?? 1), found);
          onInfo?.(found);
        },
      ).finally(() => signal?.removeEventListener('abort', stop));
      const best = done.split(' ')[1];
      return {
        best: best === '(none)' ? null : best,
        lines: [...lines.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1]),
      };
    };
    const p = this.queue.then(run);
    this.queue = p.catch(() => {});
    return p;
  }
}
