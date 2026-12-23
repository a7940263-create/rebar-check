// 手機端資料庫（IndexedDB）。寫入一律等到交易完成才算成功。
let db;
const wrap = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });

export async function open() {
  if (db) return db;
  const r = indexedDB.open('rebar', 3);
  r.onupgradeneeded = e => {
    const d = r.result;
    if (e.oldVersion < 1) {
    d.createObjectStore('kv');                          // 設定、目前使用的圖面包
    d.createObjectStore('packs', { keyPath: 'id' });    // 圖面包的版次資訊
    d.createObjectStore('packdata');                    // 圖面包本體（整個 zip）
    }
    if (e.oldVersion < 2) {
    d.createObjectStore('records', { keyPath: 'record_id' });   // 查驗紀錄，只新增
    d.createObjectStore('photos', { keyPath: 'id' });           // 照片
    }
    if (e.oldVersion < 3) d.createObjectStore('sent', { keyPath: 'k' });   // 哪些已上傳到哪一份試算表
  };
  db = await wrap(r);
  db.onversionchange = () => { db.close(); db = null; };
  db.onclose = () => { db = null; };
  return db;
}

// 在一個交易裡寫入多筆：全部成功，或全部沒寫
export async function write(stores, fn) {
  const t = (await open()).transaction(stores, 'readwrite', { durability: 'strict' });
  const done = new Promise((ok, no) => {
    t.oncomplete = () => ok();
    t.onerror = t.onabort = () => no(t.error || Error('寫入中斷'));
  });
  try { fn(n => t.objectStore(n)); } catch (e) { done.catch(() => {}); t.abort(); throw e; }
  return done;
}

const read = async (s, f) => wrap(f((await open()).transaction(s).objectStore(s)));
export const get = (s, k) => read(s, o => o.get(k));
export const keys = s => read(s, o => o.getAllKeys());
export const all = s => read(s, o => o.getAll());
export const setKv = (k, v) => write(['kv'], s => s('kv').put(v, k));
