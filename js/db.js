// 手機端資料庫（IndexedDB）。寫入一律等到交易完成才算成功。
let db;
const wrap = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });

export async function open() {
  if (db) return db;
  const r = indexedDB.open('rebar', 1);
  r.onupgradeneeded = () => {
    const d = r.result;
    d.createObjectStore('kv');                          // 設定、目前使用的圖面包
    d.createObjectStore('packs', { keyPath: 'id' });    // 圖面包的版次資訊
    d.createObjectStore('packdata');                    // 圖面包本體（整個 zip）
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
  fn(n => t.objectStore(n));
  return done;
}

const read = async (s, f) => wrap(f((await open()).transaction(s).objectStore(s)));
export const get = (s, k) => read(s, o => o.get(k));
export const all = s => read(s, o => o.getAll());
export const setKv = (k, v) => write(['kv'], s => s('kv').put(v, k));
