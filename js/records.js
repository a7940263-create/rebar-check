// 查驗紀錄：只新增、不修改、不刪除。複驗與更正都是新的一筆。
import * as db from './db.js';

export const PASS = '通過', FAIL = '不通過', NA = '不適用';
export const STATE = { none: ['', '未查'], doing: ['…', '查驗中'], pass: ['✓', '全部通過'], fail: ['✕', '有不通過'], changed: ['↻', '設計已變更'] };

let saved = () => {};
export const onSave = f => { saved = f; };
let list = [], by = new Map(), replaced = new Set(), have = new Set();

function index(r) {
  list.push(r); have.add(r.record_id);
  if (r.supersedes) replaced.add(r.supersedes);
  if (!by.has(r.member_id)) by.set(r.member_id, new Map());
  const m = by.get(r.member_id);
  if (!m.has(r.item_id)) m.set(r.item_id, []);
  m.get(r.item_id).push(r);
}

export async function load() {
  const rs = (await db.all('records')).sort((a, b) => a.t - b.t);
  list = []; by = new Map(); replaced = new Set(); have = new Set();
  rs.forEach(index);
}

export const all = () => list;
export const count = () => list.length;
export const has = id => have.has(id);
export const items = mid => by.get(mid) || new Map();
export const latest = (mid, iid) => by.get(mid)?.get(iid)?.at(-1);
export const isReplaced = r => replaced.has(r.record_id);

export function iso(t) {
  const d = new Date(t), p = (n, w = 2) => String(Math.abs(n)).padStart(w, '0'), z = -d.getTimezoneOffset();
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}${z < 0 ? '-' : '+'}${p(Math.trunc(z / 60))}:${p(z % 60)}`;
}

// 寫入成功後才更新記憶體，畫面才會顯示「已存」。t 保證遞增，手機時間被調慢也不會弄亂先後。
export async function save(data, mode, draft) {
  const old = latest(data.member_id, data.item_id), t = Math.max(Date.now(), (list.at(-1)?.t || 0) + 1);
  const r = { record_id: crypto.randomUUID(), t, created_at: iso(t), ...data,
    round: !old ? 1 : mode === 'fix' ? old.round : old.round + 1, supersedes: old && mode === 'fix' ? old.record_id : null };
  await db.write(draft ? ['records', 'kv'] : ['records'], s => { s('records').add(r); if (draft) s('kv').delete('draft'); });
  index(r); saved();
  return r;
}

// 紀錄當時的設計和目前圖面是否不同
export const stale = (r, m, rule) => r.design_hash !== m.design_hash || r.rule !== rule;

export function status(m, checks, rule) {
  const got = checks.map(i => latest(m.id, i.id)).filter(Boolean);
  if (!got.length) return 'none';
  if (got.some(r => stale(r, m, rule))) return 'changed';
  if (got.some(r => r.result === FAIL)) return 'fail';
  return got.length === checks.length ? 'pass' : 'doing';
}

// 缺失：每個「構件＋項目」曾經不通過（按錯更正掉的不算），以最新一次判定狀態
export function defects() {
  const out = [];
  for (const m of by.values()) for (const rs of m.values()) {
    const bad = rs.filter(r => r.result === FAIL && !replaced.has(r.record_id));
    if (!bad.length) continue;
    const now = rs.at(-1);
    out.push({ first: bad[0], bad: bad.at(-1), now, open: now.result === FAIL });
  }
  return out.sort((a, b) => b.bad.t - a.bad.t);
}

// ───── 照片與草稿 ─────
export async function shrink(file) {
  const u = URL.createObjectURL(file);
  try {
    const i = new Image();
    i.src = u;
    await i.decode();
    const k = Math.min(1, 1600 / Math.max(i.naturalWidth, i.naturalHeight)), c = document.createElement('canvas');
    c.width = Math.round(i.naturalWidth * k); c.height = Math.round(i.naturalHeight * k);
    c.getContext('2d').drawImage(i, 0, 0, c.width, c.height);
    const b = await new Promise(r => c.toBlob(r, 'image/jpeg', .82));
    if (!b?.size) throw Error('照片轉換失敗');
    const out = { width: c.width, height: c.height, data: await b.arrayBuffer() };
    c.width = c.height = 0;
    return out;
  } finally { URL.revokeObjectURL(u); }
}

export const draft = () => db.get('kv', 'draft');
export const setDraft = d => db.setKv('draft', d);
export const addPhoto = (p, d) => db.write(['photos', 'kv'], s => { s('photos').add(p); s('kv').put(d, 'draft'); });
export const dropPhoto = (id, d) => db.write(['photos', 'kv'], s => { s('photos').delete(id); s('kv').put(d, 'draft'); });
export const dropDraft = d => db.write(['photos', 'kv'], s => { d.photo_ids.forEach(i => s('photos').delete(i)); s('kv').delete('draft'); });
export const photo = id => db.get('photos', id);
