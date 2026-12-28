// 跨裝置同步：把紀錄存成使用者自己私人 GitHub repo 裡的一個檔案。
// 這是整個 app 唯一會連到外部的地方，而且沒設定就完全不連線。
import { mergeRecords, onRecordsChanged } from './progress.js';

const API = 'https://api.github.com/repos/';
const FILE = 'records.json';
const KEY = 'sync';

let config = null; // { repo, token }
try { config = JSON.parse(localStorage.getItem(KEY)); } catch { /* 當作沒設定 */ }
let state = { kind: config ? 'busy' : 'off', text: '' };
let listener = () => {};
let timer = 0;
let running = null;
let again = false;

const setState = (kind, text = '') => { state = { kind, text }; listener(state); };
export const syncState = () => ({ ...state, repo: config?.repo });
export const onSync = (fn) => { listener = fn; };

class SyncError extends Error {}
const MESSAGES = {
  401: '金鑰無效或已過期，請重新產生一組再貼上。',
  403: 'GitHub 拒絕存取。請確認金鑰的 Contents 權限是 Read and write；如果確定沒錯，過一陣子再試。',
  404: '找不到這個 repo，或金鑰沒有選到它。',
};

async function call({ repo, token }, path = '', options = {}) {
  const res = await fetch(API + repo + path, {
    ...options,
    cache: 'no-store', // GitHub 的回應允許快取 60 秒，會讀到舊紀錄
    signal: AbortSignal.timeout(20000),
    headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}` },
  });
  if (MESSAGES[res.status] && !(res.status === 404 && options.missingOk)) throw new SyncError(MESSAGES[res.status]);
  if (res.status >= 500) throw new SyncError('GitHub 暫時沒有回應，稍後會再試。');
  return res;
}

const encode = (text) => {
  let bin = '';
  for (const b of new TextEncoder().encode(text)) bin += String.fromCharCode(b);
  return btoa(bin);
};
const decode = (b64) => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s/g, '')), (c) => c.charCodeAt(0)));

async function exchange(cfg) {
  for (let i = 0; i < 5; i++) {
    const got = await call(cfg, `/contents/${FILE}`, { missingOk: true });
    let sha;
    let remote = null;
    if (got.status !== 404) {
      if (!got.ok) throw new SyncError(`GitHub 回應 ${got.status}，稍後會再試。`);
      const file = await got.json();
      sha = file.sha;
      // 內容看不懂就停手，不要用這台的紀錄蓋掉它
      try { remote = JSON.parse(decode(file.content)); } catch { throw new SyncError(`${FILE} 的內容無法讀取，已停止同步以免蓋掉它。`); }
    }
    if (cfg !== config) return;
    const merged = mergeRecords(remote);
    if (!merged) throw new SyncError(`${FILE} 的格式不認得，請重新整理網頁更新程式後再試。`);
    const text = JSON.stringify(merged);
    if (remote && text === JSON.stringify(remote)) return;
    const put = await call(cfg, `/contents/${FILE}`, {
      method: 'PUT', body: JSON.stringify({ message: '同步練習紀錄', content: encode(text), ...(sha && { sha }) }),
    });
    if (put.ok) return;
    if (put.status !== 409 && put.status !== 422) throw new SyncError(`GitHub 回應 ${put.status}，稍後會再試。`);
    // 另一台剛好先上傳了：重新下載、合併再試
    await new Promise((r) => { setTimeout(r, 400 + Math.random() * 1200); });
  }
  throw new SyncError('兩台裝置同時在上傳，稍後會再試。');
}

/** 立刻同步；已經在同步就排在後面再跑一次。 */
export function syncNow() {
  clearTimeout(timer);
  timer = 0;
  if (!config) return Promise.resolve();
  if (running) { again = true; return running; }
  running = (async () => {
    setState('busy');
    do {
      again = false;
      const cfg = config;
      try {
        await exchange(cfg);
        if (cfg === config) setState('ok', new Date().toLocaleTimeString('zh-Hant', { hour: '2-digit', minute: '2-digit' }));
      } catch (e) {
        if (cfg !== config) continue;
        if (e instanceof SyncError) setState('error', e.message);
        else setState('offline'); // fetch 連不上或逾時
      }
    } while (again && config);
    running = null;
  })();
  return running;
}

/** 檢查設定後開始同步；有問題就丟出說明。 */
export async function connect(repo, token) {
  const name = repo.trim().replace(/^https?:\/\/github\.com\//, '').replace(/(\.git)?\/?$/, '');
  if (!/^[\w-]+\/[\w.-]+$/.test(name)) throw new Error('repo 請填「帳號/名稱」，例如 me/chess-endgame-data。');
  if (!/^[\x21-\x7e]+$/.test(token.trim())) throw new Error('請貼上金鑰。');
  const cfg = { repo: name, token: token.trim() };
  let info;
  try { info = await (await call(cfg)).json(); } catch (e) {
    throw e instanceof SyncError ? e : new Error('連不上 GitHub，請確認網路後再試。');
  }
  if (!info.private) throw new Error('這個 repo 是公開的，別人會看到你的紀錄。請改用私人 repo。');
  config = cfg;
  try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch { /* 這次開著時仍可同步 */ }
  await syncNow();
}

export function disconnect() {
  config = null;
  clearTimeout(timer);
  timer = 0;
  try { localStorage.removeItem(KEY); } catch { /* 沒存過 */ }
  setState('off');
}

onRecordsChanged(() => {
  if (!config) return;
  clearTimeout(timer);
  timer = setTimeout(syncNow, 1000);
});
addEventListener('online', syncNow);
document.addEventListener('visibilitychange', () => {
  // 切回來就抓別台的新紀錄；切走時把還沒送出的趕快送出
  if (document.visibilityState === 'visible' || timer) syncNow();
});
