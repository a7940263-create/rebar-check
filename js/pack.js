// 圖面包：讀 zip、完整檢查、存進手機。整個 zip 存成一筆，匯入中斷時舊版不受影響。
import * as db from './db.js';

export const FORMAT = 1;
export class PackError extends Error {}
const bad = m => { throw new PackError(m); };
const BROKEN = '檔案不完整或已損壞。請在電腦上重新下載圖面包，再傳到手機。';

const CRC = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n; });
export const crc32 = u => { let c = -1; for (let i = 0; i < u.length; i++) c = CRC[(c ^ u[i]) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };

export class Zip {
  constructor(buf) {
    const v = new DataView(buf), n = buf.byteLength, dec = new TextDecoder();
    this.buf = buf; this.files = new Map();
    let e = n - 22;
    const low = Math.max(0, n - 65557);
    while (e >= low && v.getUint32(e, true) !== 0x06054b50) e--;
    if (e < low || n < 22) bad(BROKEN);
    let p = v.getUint32(e + 16, true);
    for (let i = v.getUint16(e + 10, true); i > 0; i--) {
      if (p + 46 > n || v.getUint32(p, true) !== 0x02014b50) bad(BROKEN);
      const nl = v.getUint16(p + 28, true), name = dec.decode(new Uint8Array(buf, p + 46, nl));
      this.files.set(name, { method: v.getUint16(p + 10, true), crc: v.getUint32(p + 16, true), csize: v.getUint32(p + 20, true), size: v.getUint32(p + 24, true), off: v.getUint32(p + 42, true) });
      p += 46 + nl + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
    }
  }

  async text(name) { return new TextDecoder().decode(await this.bytes(name)); }

  async bytes(name) {
    const f = this.files.get(name), v = new DataView(this.buf);
    if (!f || f.off + 30 > this.buf.byteLength || v.getUint32(f.off, true) !== 0x04034b50) bad(BROKEN);
    const at = f.off + 30 + v.getUint16(f.off + 26, true) + v.getUint16(f.off + 28, true);
    if (at + f.csize > this.buf.byteLength) bad(BROKEN);
    let u = new Uint8Array(this.buf, at, f.csize);
    try {
      if (f.method === 8) u = new Uint8Array(await new Response(new Blob([u]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
      else if (f.method !== 0) bad(BROKEN);
    } catch { bad(BROKEN); }
    if (u.length !== f.size || crc32(u) !== f.crc) bad(BROKEN);
    return u;
  }
}

export function supported() {
  try { new DecompressionStream('deflate-raw'); return true; } catch { return false; }
}

// 完整檢查：每個檔都解得開、構件指到的詳圖和圖都存在
export async function check(buf, progress = () => {}) {
  if (!supported()) bad('這支手機的系統太舊，無法讀取圖面包。請更新到 iOS 16.4 以上。');
  const z = new Zip(buf);
  if (!z.files.has('manifest.json')) bad('這不是圖面包。請選擇電腦產生的「圖面包_版次.zip」。');
  let m;
  try { m = JSON.parse(await z.text('manifest.json')); } catch (e) { if (e instanceof PackError) throw e; bad(BROKEN); }
  if (m.format !== FORMAT) bad(m.format > FORMAT ? '這個圖面包比 App 新。請先更新 App 再匯入。' : '這個圖面包是舊格式。請在電腦上用「更新圖面.bat」重新產生，再匯入。');
  const need = new Set(), ids = new Set(m.details.map(d => d.id)), titles = new Set(m.sheets.map(s => s.title));
  m.sheets.forEach(s => need.add(s.file));
  m.details.forEach(d => { d.files.forEach(f => need.add(f)); if (d.edit) need.add(d.edit.file); });
  if (!m.meta?.version || !m.meta.created || !m.members.length || new Set(m.members.map(x => x.id)).size !== m.members.length
    || m.members.some(x => !titles.has(x.sheet) || x.details.some(i => !ids.has(i))) || [...need].some(f => !z.files.has(f))) bad(BROKEN);
  const names = [...z.files.keys()];
  for (let i = 0; i < names.length; i += 24) {
    await Promise.all(names.slice(i, i + 24).map(n => z.text(n)));
    progress(Math.min(1, (i + 24) / names.length));
  }
  const count = t => m.members.filter(x => x.type === t).length;
  return { id: `${m.meta.version}|${m.meta.created}`, version: m.meta.version, status: m.meta.status, created: m.meta.created, bytes: buf.byteLength,
    counts: { 柱: count('柱'), 梁: count('梁'), 版: count('版') } };
}

// 圖面包本體、版次資訊、「目前使用」在同一個交易裡寫入
export const save = (info, buf) => db.write(['packs', 'packdata', 'kv'], s => {
  s('packs').put({ ...info, imported: new Date().toISOString() });
  s('packdata').put(buf, info.id);
  s('kv').put(info.id, 'active');
});

export async function load(id) {
  const buf = await db.get('packdata', id);
  if (!buf) return null;
  const zip = new Zip(buf), m = JSON.parse(await zip.text('manifest.json'));
  const floors = [], sheetOf = new Map(), byFloor = new Map();
  for (const s of m.sheets) for (const f of s.floors) { floors.push(f); sheetOf.set(f, s); byFloor.set(f, []); }
  for (const x of m.members) byFloor.get(x.floor)?.push(x);
  const doubts = new Map();
  for (const k of m.known) if (k.still) for (const i of k.members) doubts.set(i, k);
  return { id, zip, meta: m.meta, floors, sheetOf, byFloor, members: m.members, byId: new Map(m.members.map(x => [x.id, x])), doubts, details: new Map(m.details.map(d => [d.id, d])) };
}
