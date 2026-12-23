// 匯出備份與還原：一個 zip，內含全部紀錄（JSON 與 CSV）和照片。
import * as db from './db.js';
import * as rec from './records.js';
import { photoSent } from './sync.js';
import { Zip, PackError, crc32 } from './pack.js';

const FIELDS = [['created_at', '時間'], ['round', '第幾次'], ['floor', '樓層'], ['member_type', '類型'], ['member_no', '編號'], ['grid', '位置'], ['item_name', '查驗項目'], ['design_value', '設計值'], ['result', '結果'], ['note', '說明'], ['photo_ids', '照片'], ['drawing_version', '圖面版次'], ['drawing_status', '圖面狀態'], ['inspector', '檢查人'], ['member_id', '構件 ID'], ['record_id', '紀錄 ID'], ['supersedes', '更正哪一筆']];
// 開頭是 = + - @ 的文字前面加單引號，避免在 Excel 變成公式
const cell = v => { let s = Array.isArray(v) ? v.map(i => `photos/${i}.jpg`).join(' ') : String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; };
const csv = rs => '\ufeff' + [FIELDS.map(f => cell(f[1])), ...rs.map(r => FIELDS.map(f => cell(r[f[0]])))].map(r => r.join(',')).join('\r\n');

export async function make(progress = () => {}) {
  const rs = rec.all().slice(), enc = new TextEncoder(), parts = [], dir = [], photos = [], missing = [];
  let off = 0;
  const add = (name, data) => {
    const n = enc.encode(name), crc = crc32(data), head = (sig, extra) => { const v = new DataView(new ArrayBuffer(sig === 0x04034b50 ? 30 : 46)), p = extra ? 2 : 0; v.setUint32(0, sig, true); if (extra) v.setUint16(4, 20, true); v.setUint16(4 + p, 20, true); v.setUint16(6 + p, 0x800, true); v.setUint16(12 + p, 0x21, true); v.setUint32(14 + p, crc, true); v.setUint32(18 + p, data.length, true); v.setUint32(22 + p, data.length, true); v.setUint16(26 + p, n.length, true); if (extra) v.setUint32(42, off, true); return v.buffer; };
    parts.push(new Blob([head(0x04034b50), n, data])); dir.push(head(0x02014b50, true), n);
    off += 30 + n.length + data.length;
  };
  const ids = [...new Set(rs.flatMap(r => r.photo_ids))];
  for (const [k, id] of ids.entries()) {
    const p = await rec.photo(id);
    if (p) { add(`photos/${id}.jpg`, new Uint8Array(p.data)); const { data, ...meta } = p; photos.push(meta); } else missing.push(id);
    progress((k + 1) / ids.length);
  }
  add('backup.json', enc.encode(JSON.stringify({ kind: 'rebar-backup', format: 1, created: rec.iso(Date.now()), records: rs, photos, missing, standards: await db.get('kv', 'standards') || {}, inspector: await db.get('kv', 'inspector') || '' })));
  add('查驗紀錄.csv', enc.encode(csv(rs)));
  const d = new Blob(dir), e = new DataView(new ArrayBuffer(22)), n = photos.length + 2;
  if (n > 65535 || off > 4e9) throw new PackError('資料太多，無法放進一個備份檔。');
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, n, true); e.setUint16(10, n, true); e.setUint32(12, d.size, true); e.setUint32(16, off, true);
  const name = `查驗備份_${rec.iso(Date.now()).slice(0, 16).replace(/[-:]/g, '').replace('T', '_')}.zip`;
  return { file: new File([...parts, d, e.buffer], name, { type: 'application/zip' }), count: rs.length, photos: photos.length, missing: missing.filter(i => !photoSent(i)).length, cloud: missing.filter(photoSent).length };
}

export async function read(buf) {
  const z = new Zip(buf);
  if (!z.files.has('backup.json')) throw new PackError('這不是查驗備份。請選擇「查驗備份_日期.zip」。');
  const b = JSON.parse(await z.text('backup.json'));
  if (b.kind !== 'rebar-backup' || b.format !== 1) throw new PackError('這個備份比 App 新。請先更新 App。');
  if (!Array.isArray(b.records) || b.records.some(r => !r.record_id || !r.member_id || !r.item_id || !r.t || !Array.isArray(r.photo_ids)) || b.photos.some(p => !z.files.has(`photos/${p.id}.jpg`))) throw new PackError('備份檔不完整，沒有還原任何資料。');
  for (const p of b.photos) await z.bytes(`photos/${p.id}.jpg`);
  return { z, b, fresh: b.records.filter(r => !rec.has(r.record_id)) };
}

// 只補上手機裡沒有的，不蓋掉現有資料。先存照片，全部成功後才存紀錄
export async function restore({ z, b, fresh }, progress = () => {}) {
  const have = new Set(await db.keys('photos'));
  for (const [k, p] of b.photos.entries()) {
    if (!have.has(p.id)) { const u = await z.bytes(`photos/${p.id}.jpg`); await db.write(['photos'], s => s('photos').add({ ...p, data: u.slice().buffer })); }
    progress((k + 1) / b.photos.length);
  }
  const std = { ...b.standards, ...await db.get('kv', 'standards') }, who = await db.get('kv', 'inspector') || b.inspector;
  await db.write(['records', 'kv'], s => { fresh.forEach(r => s('records').add(r)); s('kv').put(std, 'standards'); s('kv').put(who, 'inspector'); });
  await rec.load();
}
