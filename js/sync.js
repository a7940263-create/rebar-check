// 上傳到使用者自己的 Google 試算表。先傳照片再傳紀錄；Google 回覆已寫入，才標記為已上傳。
// iPhone 不支援背景上傳，只在 App 開著時傳。密鑰只放在送出的內容裡，不放網址。
import * as db from './db.js';
import * as rec from './records.js';

const URL_OK = /^https:\/\/script\.google\.com\/(?:a\/macros\/[\w.-]+|macros)\/s\/[\w-]{20,}\/exec$/;
const WAIT = [5, 15, 45, 120, 300], KEEP = 30 * 864e5;
const STOP = { key: '密鑰不對，沒有上傳。請到「設定」重新輸入密鑰。', setup: '試算表還沒有完成「第一次設定」。', other: '這個網址現在連到另一份試算表。請到「設定」重新連線。' };
export class SyncError extends Error { constructor(message, stop = false) { super(message); this.stop = stop; } }

let cfg = null, sentR = new Set(), sentP = new Map(), tries = 0, timer = 0, again = false, verify = true, cleaned = false, dirty = false, tell = () => {};
export const state = { busy: false, text: '', error: '', at: null };
export const config = () => cfg;
export const unsent = () => rec.all().filter(r => !sentR.has(r.record_id)).length;
export const photoSent = id => sentP.has(id);
const say = (o = {}) => { Object.assign(state, o); tell(); };

async function loadSent() {
  sentR = new Set(); sentP = new Map();
  if (cfg) for (const x of await db.all('sent')) if (x.server === cfg.server) x.kind === 'r' ? sentR.add(x.id) : sentP.set(x.id, x.at);
}
async function mark(kind, ids) {
  const at = Date.now(), fresh = ids.filter(i => !(kind === 'r' ? sentR : sentP).has(i));
  if (!fresh.length) return;
  await db.write(['sent', 'kv'], s => { fresh.forEach(id => s('sent').put({ k: `${cfg.server}|${kind}|${id}`, server: cfg.server, kind, id, at })); if (kind === 'r') s('kv').put(true, 'rebuild'); });
  fresh.forEach(i => kind === 'r' ? sentR.add(i) : sentP.set(i, at));
  if (kind === 'r') dirty = true;
}

async function call(c, body, ms = 60000) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms);
  let o;
  try {
    // text/plain：Apps Script 不會處理瀏覽器的預檢請求。credentials omit：不帶手機上登入的 Google 帳號
    const r = await fetch(c.url, { method: 'POST', redirect: 'follow', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', signal: ctl.signal,
      headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ ...body, key: c.key }) });
    o = JSON.parse(await r.text());
  } catch (e) {
    throw new SyncError(!navigator.onLine ? '目前沒有網路，連線後會自動再傳。' : e.name === 'AbortError' ? '網路太慢，會自動再試。' : '連不到 Google，會自動再試。如果一直這樣，請檢查網址，以及部署時「誰可以存取」是不是選「所有人」（或「任何人」）。');
  } finally { clearTimeout(t); }
  if (o?.ok !== true) throw new SyncError(STOP[o?.code] || (o?.message ? `${o.message}` : 'Google 的回覆看不懂，會自動再試。'), ['key', 'setup', 'sheet', 'bad'].includes(o?.code));
  if (c.server && o.server !== c.server) throw new SyncError(STOP.other, true);
  return o;
}

const b64 = buf => { const u = new Uint8Array(buf), a = []; for (let i = 0; i < u.length; i += 0x8000) a.push(String.fromCharCode(...u.subarray(i, i + 0x8000))); return btoa(a.join('')); };
const chunk = (a, n) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, (i + 1) * n));
const pending = () => rec.all().filter(r => !sentR.has(r.record_id));

async function pass() {
  let todo = pending();
  // 上次中斷或換手機還原後，先問 Google 已經有哪些，避免重傳
  if (verify && todo.length) {
    say({ text: '正在核對已上傳的紀錄……' });
    for (const c of chunk(todo, 300)) {
      const o = await call(cfg, { action: 'status', records: c.map(r => r.record_id), photos: [...new Set(c.flatMap(r => r.photo_ids))].filter(i => !sentP.has(i)) });
      await mark('p', o.photos); await mark('r', o.records);
    }
    todo = pending();
  }
  verify = false;
  const total = todo.length;
  let done = 0, retry = false;
  while (todo.length) {
    const batch = [];
    while (todo.length && batch.length < 20) {
      const r = todo.shift(), lost = [];
      for (const [n, id] of r.photo_ids.entries()) {
        if (sentP.has(id)) continue;
        const p = await rec.photo(id);
        if (!p) { lost.push(id); continue; }                 // 手機裡也沒有這張，紀錄照傳並註明遺失
        say({ text: `上傳中：第 ${done + batch.length + 1}／${total} 筆的照片 ${n + 1}／${r.photo_ids.length}` });
        const o = await call(cfg, { action: 'photo', id, floor: r.floor, date: p.created_at.slice(0, 10), size: p.data.byteLength, data: b64(p.data) }, 120000);
        if (o.photo !== id) throw new SyncError('Google 沒有確認收到照片，會自動再試。');
        await mark('p', [id]);
      }
      batch.push(lost.length ? { ...r, lost } : r);
      if (r.photo_ids.length) break;                          // 有照片的先送出，減少中斷時要重來的量
    }
    say({ text: `上傳中：${done}／${total} 筆` });
    const o = await call(cfg, { action: 'records', records: batch }, 90000), ids = new Set(batch.map(r => r.record_id));
    await mark('r', o.saved.filter(i => ids.has(i)));
    const left = batch.filter(r => !sentR.has(r.record_id));
    if (left.length) {
      // Google 說照片不見了：把那幾張改回未上傳，重送一次
      if (retry || !o.need?.length) throw new SyncError('Google 沒有確認收到紀錄，會自動再試。');
      retry = true;
      await db.write(['sent'], s => o.need.forEach(i => s('sent').delete(`${cfg.server}|p|${i}`)));
      o.need.forEach(i => sentP.delete(i));
      todo.unshift(...left.map(({ lost, ...r }) => r));
    } else retry = false;
    done += batch.length - left.length;
    say();
  }
  if (dirty) {
    say({ text: '正在整理缺失清單……' });
    dirty = false;
    try { await call(cfg, { action: 'rebuild' }, 120000); } catch (e) { dirty = true; throw e; }
    if (!dirty) await db.write(['kv'], s => s('kv').delete('rebuild'));
  }
}

// 上傳滿 30 天的照片才清除，而且先向 Google 確認檔案還在
async function clean() {
  const old = [...sentP].filter(([, at]) => at < Date.now() - KEEP).map(([id]) => id), have = new Set(await db.keys('photos')), ids = old.filter(i => have.has(i));
  for (const c of chunk(ids, 40)) {
    const o = await call(cfg, { action: 'status', photos: c, check: true }, 120000), ok = new Set(o.photos), gone = c.filter(i => !ok.has(i));
    await db.write(['photos', 'sent'], s => { c.filter(i => ok.has(i)).forEach(i => s('photos').delete(i)); gone.forEach(i => s('sent').delete(`${cfg.server}|p|${i}`)); });
    gone.forEach(i => sentP.delete(i));
  }
}

async function run() {
  if (!cfg) return;
  if (state.busy) { again = true; return; }
  clearTimeout(timer);
  if (!navigator.onLine) return say({ error: unsent() ? '目前沒有網路，連線後會自動再傳。' : '' });
  if (!pending().length && !dirty && cleaned) return say({ error: '' });
  say({ busy: true, error: '', text: '正在連線……' });
  try {
    do { again = false; await pass(); } while (again);
    if (!cleaned) { await clean(); cleaned = true; }
    tries = 0;
    const at = rec.iso(Date.now());
    await db.setKv('uploaded', at);
    say({ busy: false, text: '', at });
  } catch (e) {
    if (!(e instanceof SyncError)) console.error(e);
    verify = true;
    say({ busy: false, text: '', error: e instanceof SyncError ? e.message : '上傳沒有完成，會自動再試。手機裡的資料不受影響。' });
    if (!e.stop) timer = setTimeout(run, WAIT[Math.min(tries++, WAIT.length - 1)] * 1000);
  }
}
export const now = () => { tries = 0; return run(); };
let soon = 0;
const kick = () => { clearTimeout(soon); soon = setTimeout(now, 600); };   // 連續按好幾項時合併成一次傳

export async function init(onChange) {
  tell = onChange;
  cfg = await db.get('kv', 'upload') || null; state.at = await db.get('kv', 'uploaded') || null; dirty = await db.get('kv', 'rebuild') || false;
  await loadSent();
  rec.onSave(kick);
  addEventListener('online', kick);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) kick(); });
  kick();
}

// 先測試連線，成功才存；失敗時原本的設定不變
export async function connect(url, key) {
  url = url.trim(); key = key.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (state.busy) throw new SyncError('正在上傳，請等一下再改。');
  if (/\/dev$/.test(url)) throw new SyncError('這是測試用網址。請複製結尾是 /exec 的「網頁應用程式」網址。');
  if (!URL_OK.test(url)) throw new SyncError('網址不對。應該是 https://script.google.com/macros/s/……/exec。');
  if (key.length !== 32) throw new SyncError(`密鑰應該是 32 個字，目前是 ${key.length} 個。`);
  const o = await call({ url, key }, { action: 'ping' });
  const c = { url, key, server: o.server, name: o.name, project: o.project };
  await db.setKv('upload', c);
  cfg = c; verify = true; cleaned = false;
  await loadSent(); say({ error: '' });
  return c;
}
export async function disconnect() {
  if (state.busy) throw new SyncError('正在上傳，請等一下再改。');
  clearTimeout(timer);
  await db.write(['kv'], s => s('kv').delete('upload'));
  cfg = null; await loadSent(); say({ error: '' });
}
export const changed = async () => { await loadSent(); verify = true; kick(); };
