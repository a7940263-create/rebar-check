// 查驗、缺失、變更、歷史等畫面。每一頁是一個函式，回傳標題與內容；用堆疊管理「返回」。
import * as db from './db.js';
import * as rec from './records.js';
import * as sync from './sync.js';
import { PASS, FAIL, NA, STATE } from './records.js';

const $ = i => document.getElementById(i);
let X, h, btn, CHECK = {}, STD = {}, inspector = '', skipName = false, stack = [], exit = null;
const P = () => X.pack();
const rule = () => P().meta.rule;
const when = r => r.created_at.slice(0, 16).replace('T', ' ');

export async function init(ctx) {
  X = ctx; ({ h, btn } = ctx);
  CHECK = await (await fetch('checklist.json')).json();
  STD = await db.get('kv', 'standards') || {}; inspector = await db.get('kv', 'inspector') || '';
  await rec.load();
  $('s-back').onclick = X.safe(async () => { const v = stack.at(-1); if (v.leave && !await v.leave()) return; back(); });
}
export const checks = m => CHECK[m.type] || [];
export const statusOf = m => rec.status(m, checks(m), rule());
export const progress = m => `${checks(m).filter(i => { const r = rec.latest(m.id, i.id); return r && !rec.stale(r, m, rule()); }).length}／${checks(m).length}`;
export const setInspector = async v => { await db.setKv('inspector', v.trim()); inspector = v.trim(); };
export const getInspector = () => inspector;

// ───── 頁面堆疊 ─────
export function enter(view, onExit) { stack = []; exit = onExit; open(view); }
function open(view) { if (stack.length) stack.at(-1).y = $('s-body').scrollTop; stack.push({ view, y: 0 }); draw(); }
function back() { stack.pop(); if (stack.length) draw(); else exit?.(); }
function draw() {
  const v = stack.at(-1), r = v.view();
  v.leave = r.leave;
  X.clear();
  $('s-title').textContent = r.title;
  $('s-act').hidden = !r.act; if (r.act) { $('s-act').textContent = r.act[0]; $('s-act').onclick = r.act[1]; }
  $('s-body').replaceChildren(...r.body.flat(9).filter(Boolean));
  X.show('sub');
  $('s-body').scrollTop = v.y;
  if (v.focus) { document.getElementById(v.focus)?.scrollIntoView({ block: 'center' }); v.focus = null; }
}
const card = (cls, ...k) => h('div', { className: 'card ' + cls }, ...k);
export const chip = s => h('span', { className: 'chip st-' + s }, `${STATE[s][0]} ${STATE[s][1]}`.trim());
const resChip = r => h('span', { className: 'chip st-' + ({ [PASS]: 'pass', [FAIL]: 'fail', [NA]: 'doing' })[r.result] }, `${({ [PASS]: '✓', [FAIL]: '✕', [NA]: '－' })[r.result]} ${r.result}`);

function thumbs(ids) {
  if (!ids?.length) return null;
  const box = h('div', { className: 'thumbs' });
  ids.forEach(async id => {
    const slot = h('button', { type: 'button', ariaLabel: '看照片' }, '…'); box.append(slot);
    const p = await rec.photo(id).catch(() => null);
    if (!p) { slot.textContent = sync.photoSent(id) ? '照片在 Google 雲端' : '照片不在手機裡'; return; }
    const u = X.url(new Blob([p.data], { type: 'image/jpeg' }));
    slot.replaceChildren(h('img', { src: u, alt: '查驗照片' }));
    slot.onclick = () => X.dialog('照片', [h('img', { src: u, alt: '查驗照片', className: 'big' }), h('p', { className: 'm' }, p.created_at.slice(0, 16).replace('T', ' '))], [['關閉']]);
  });
  return box;
}

// ───── 設計值 ─────
function valueOf(m, i) {
  const ds = m.details.map(d => P().details.get(d)), uniq = a => [...new Set(a.filter(Boolean))];
  if (i.source === 'blank') return STD[i.id] || '';
  if (i.source === 'pending') return '待補詳圖，請看圖說';
  if (i.source === 'detail') return ds.length ? '看詳圖' : m.status === 'note' ? '依平面圖附註，請看圖說' : '沒有詳圖，請看圖說';
  const vs = i.value === 'size' ? uniq([m.size]) : uniq(ds.map(d => d.values[i.value]));
  if (!vs.length) return i.value === 'size' ? '平面圖未標示，請看圖說' : '圖面包沒有這個數值，請看圖說';
  const other = i.value === 'size' ? uniq(ds.map(d => d.size)).filter(s => m.status === 'diff' && s !== m.size).map(s => `詳圖 ${s}`) : i.value === '斷面尺寸' && m.size && !vs.includes(m.size) ? [`平面圖 ${m.size}`] : [];
  return vs.join('／') + (vs.length > 1 ? '（有多張詳圖，請自行核對）' : '') + (other.length ? `（${other.join('、')}，不一致）` : '');
}

// ───── 查驗 ─────
const payload = (m, i, result, note = '', photo_ids = []) => ({ floor: m.floor, member_type: m.type, member_no: m.no, member_id: m.id, grid: m.grid, item_id: i.id, item_name: i.name,
  design_value: valueOf(m, i) || '（未填標準值）', result, note, photo_ids, drawing_version: P().meta.version, drawing_status: P().meta.status, pack_id: P().id, rule: rule(), design_hash: m.design_hash, inspector });

function askName() {
  if (inspector || skipName) return Promise.resolve(true);
  return new Promise(ok => {
    const q = h('input', { type: 'text', maxLength: 40, placeholder: '姓名', autocomplete: 'off' });
    X.dialog('檢查人是誰？', [h('p', {}, '會寫進每一筆紀錄，之後可以在「設定」修改。'), q],
      [['儲存', async () => { try { if (q.value.trim()) await setInspector(q.value); else skipName = true; ok(true); } catch (e) { X.fail(e); ok(false); } }, 'go'], ['這次先不填', () => { skipName = true; ok(true); }]], () => ok(false));
  });
}

export const checkView = m => {
  const mode = {};
  return () => {
    const st = statusOf(m), ds = m.details.map(i => P().details.get(i)).filter(d => d.files.length);
    const see = () => ds.length === 1 ? X.openFull(ds[0], ds[0].files[0]) : X.dialog('看哪一張詳圖？', [h('div', { className: 'list' }, ds.map(d => btn(`${d.label}　${d.source}`, () => { $('dlg').close(); X.openFull(d, d.files[0]); })))], [['取消']]);
    return { title: `${m.floor} ${m.type} ${m.no}`, act: ds.length ? ['看詳圖', see] : null, body: [
      h('div', { className: 'row' }, h('div', {}, `位置 ${m.grid}`, h('br'), `已查 ${progress(m)}　`, h('span', { className: 'upn m' }, X.upText())), chip(st)),
      m.status === 'none' ? card('bad', '✕ 找不到詳圖，請查圖說。') : m.status === 'diff' ? card('bad', `⚠ 斷面不一致：${m.flags.join('；')}`) : null,
      st === 'changed' ? changedBox(m) : null,
      checks(m).map(i => itemCard(m, i, mode)),
      h('div', { className: 'row' }, btn('歷史紀錄', () => open(historyView(m.id)), 'w'), btn('在平面圖上看', () => X.locate(m), 'w'))] };
  };
};

function changedBox(m) {
  const old = checks(m).map(i => [i, rec.latest(m.id, i.id)]).filter(([, r]) => r && rec.stale(r, m, rule()));
  const vs = old.filter(([i, r]) => i.source === 'auto' && r.design_value !== valueOf(m, i));
  const last = old.map(([, r]) => r).sort((a, b) => b.t - a.t)[0];
  return card('chg', h('b', {}, '↻ 設計已變更，請依新圖重新確認'), h('div', {}, `原本依 ${[...new Set(old.map(([, r]) => r.drawing_version))].join('、')} 查驗，目前是 ${P().meta.version}。`),
    vs.length ? h('ul', {}, vs.map(([i, r]) => h('li', {}, `${i.name}：${r.design_value} → ${valueOf(m, i)}`))) : h('div', {}, '自動帶入的數值相同，但詳圖的文字或線條有改，請看圖核對。'),
    btn('看舊版詳圖', X.safe(async () => {
      const p = await X.oldPack(last.pack_id), o = p?.byId.get(m.id), d = o?.details.map(i => p.details.get(i)).find(d => d.files.length);
      if (!d) return X.dialog('沒有舊版詳圖', [h('p', {}, '這支手機裡沒有當時的圖面，或當時就沒有詳圖。')], [['知道了']]);
      X.openFull(d, d.files[0], false, p);
    }), 'w'));
}

function itemCard(m, i, mode) {
  const r = rec.latest(m.id, i.id), old = r && rec.stale(r, m, rule()), box = h('div', { className: 'card item', id: 'it-' + i.id }), v = valueOf(m, i);
  const redo = x => { mode[i.id] = x; box.replaceWith(itemCard(m, i, mode)); };
  const md = mode[i.id] || (!r ? 'new' : old ? 'again' : null);
  const tell = h('div', { className: 'm', role: 'status' });
  const press = res => X.safe(async () => {
    if (box.dataset.busy) return;
    box.dataset.busy = 1;                                  // 先上鎖再做事，連按才不會存兩筆
    try { if (!await askName()) return; if (res === FAIL) return await startForm(m, i, md, FAIL); }
    finally { delete box.dataset.busy; }
    box.dataset.busy = 1; box.querySelectorAll('button').forEach(b => { b.disabled = true; }); tell.textContent = '存檔中……';
    try { await rec.save(payload(m, i, res), md); delete mode[i.id]; draw2(); } catch (e) { delete box.dataset.busy; box.querySelectorAll('button').forEach(b => { b.disabled = false; }); tell.textContent = '✕ 沒有存進去，請再按一次'; throw e; }
  });
  const draw2 = () => { stack.at(-1).y = $('s-body').scrollTop; draw(); };
  box.append(h('div', { className: 'row' }, h('b', {}, i.name), old ? h('span', { className: 'chip st-changed' }, `↻ 舊圖${r.result}`) : r ? resChip(r) : null),
    h('div', {}, i.source === 'blank' && !v ? h('span', { className: 'm' }, '標準值未填，請依圖說或施工規範 ') : `標準：${v} `, i.source === 'blank' ? btn(v ? '改標準' : '填標準', () => editStd(i, draw2), 'sm') : null));
  if (r) box.append(h('div', { className: 'm' }, `${old ? '↻ 依舊圖查驗　' : '已存　'}${when(r)}　第 ${r.round} 次${r.inspector ? '　' + r.inspector : ''}`), ...[r.note ? h('div', {}, `說明：${r.note}`) : null, thumbs(r.photo_ids)].filter(Boolean));
  if (md) {
    if (md === 'fix') box.append(h('div', {}, '更正：選正確的結果。原本那筆會保留。'));
    if (md === 'again') box.append(h('div', {}, old ? '依新圖重新確認：' : '複驗結果：'));
    box.append(h('div', { className: 'three' }, btn(PASS, press(PASS), 'ps'), btn(FAIL, press(FAIL), 'fl'), btn(NA, press(NA))), tell,
      h('div', { className: 'row' }, btn('加照片或說明', X.safe(async () => { if (await askName()) await startForm(m, i, md, ''); }), 'sm'), r && !old ? btn('取消', () => redo(null), 'sm') : null));
  } else box.append(h('div', { className: 'row' }, btn('複驗', () => redo('again')), btn('按錯更正', () => redo('fix'))));
  return box;
}

function editStd(i, done) {
  const q = h('textarea', { rows: 3, maxLength: 200, value: STD[i.id] || '', placeholder: '依圖說或施工規範填寫' });
  X.dialog(`標準值：${i.name}`, [h('p', { className: 'm' }, '所有同類構件共用。已存的紀錄會保留當時的標準值。'), q], [['儲存', X.safe(async () => { const n = { ...STD, [i.id]: q.value.trim() }; if (!n[i.id]) delete n[i.id]; await db.setKv('standards', n); STD = n; done(); }), 'go'], ['取消']]);
}
export const standardsView = () => ({ title: '標準值', body: [h('p', {}, '這些項目圖面上沒有數字，請依圖說或施工規範填寫。App 不會自己填。'),
  Object.entries(CHECK).filter(([, v]) => Array.isArray(v)).map(([t, v]) => [h('h2', {}, t), v.filter(i => i.source === 'blank').map(i => card('', h('b', {}, i.name), h('div', {}, STD[i.id] || '（未填）'), btn(STD[i.id] ? '修改' : '填寫', () => editStd(i, draw))))])] });

// ───── 填說明、拍照（草稿隨時存，App 被關掉也能接著填）─────
let opening = false;
async function startForm(m, i, mode, result) {
  if (opening) return;
  opening = true;
  try { await newForm(m, i, mode, result); } finally { opening = false; }
}
async function newForm(m, i, mode, result) {
  const d = { member_id: m.id, item_id: i.id, mode, result, note: '', photo_ids: [], started: rec.iso(Date.now()) };
  if (await rec.draft()) throw new X.PackError('還有一筆沒存完的查驗。請先回首頁處理那一筆。');
  await rec.setDraft(d); open(formView(m, i, d));
}
let flush = async () => {};
document.addEventListener('visibilitychange', () => { if (document.hidden) flush().catch(() => {}); });
addEventListener('pagehide', () => { flush().catch(() => {}); });

const formView = (m, i, d) => {
  let timer = 0, chain = Promise.resolve(), closed = false, busy = false;
  const queue = f => { const p = chain.then(f); chain = p.catch(() => {}); return p; };
  const keep = () => { clearTimeout(timer); return closed ? Promise.resolve() : queue(() => closed ? null : rec.setDraft({ ...d, photo_ids: [...d.photo_ids] })); };
  flush = keep;
  const end = () => { closed = true; clearTimeout(timer); flush = async () => {}; };
  const note = h('textarea', { id: 'q-note', rows: 4, maxLength: 1000, value: d.note, placeholder: '例如：東側主筋少 1 支' }), pics = h('div'), msg = h('div', { role: 'status' }), saveB = btn('存檔', null, 'w go');
  note.oninput = () => { d.note = note.value; clearTimeout(timer); timer = setTimeout(() => keep().catch(X.fail), 300); };
  const pickR = h('div', { className: 'three' });
  const drawR = () => pickR.replaceChildren(...[[PASS, 'ps'], [FAIL, 'fl'], [NA, '']].map(([t, c]) => btn((d.result === t ? '● ' : '') + t, () => { d.result = t; drawR(); keep().catch(X.fail); }, c + (d.result === t ? ' on' : ''))));
  const drawP = () => pics.replaceChildren(...d.photo_ids.map((id, n) => h('div', { className: 'row' }, thumbs([id]), btn(`刪除第 ${n + 1} 張`, X.safe(async () => { if (busy) return; const ids = d.photo_ids.filter(x => x !== id); await queue(() => rec.dropPhoto(id, { ...d, photo_ids: ids })); d.photo_ids = ids; drawP(); }), 'sm'))));
  const take = X.safe(async e => {
    const fs = [...e.target.files]; e.target.value = '';
    if (!fs.length || busy) return;
    busy = true; saveB.disabled = true;
    try {
      for (const [n, f] of fs.entries()) {
        msg.textContent = `處理照片 ${n + 1}／${fs.length}……`;
        let s; try { s = await rec.shrink(f); } catch { throw new X.PackError('這張照片無法讀取，沒有加入。請重拍或換一張。'); }
        const p = { id: crypto.randomUUID(), created_at: rec.iso(Date.now()), member_id: m.id, item_id: i.id, ...s }, ids = [...d.photo_ids, p.id];
        await queue(() => rec.addPhoto(p, { ...d, photo_ids: ids })); d.photo_ids = ids; drawP();
      }
      msg.textContent = `已存 ${d.photo_ids.length} 張照片，記得按「存檔」。`;
    } catch (x) { msg.textContent = ''; throw x; } finally { busy = false; saveB.disabled = false; }
  });
  const cam = h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: take }), lib = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true, onchange: take });
  cam.setAttribute('capture', 'environment'); cam.id = 'q-cam'; lib.id = 'q-lib';
  saveB.onclick = X.safe(async () => {
    if (busy || closed) return;
    d.note = note.value.trim();
    if (!d.result) { msg.textContent = '請先選結果'; return; }
    if (d.result === FAIL && !d.note) { msg.textContent = '不通過時請填說明'; note.focus(); return; }
    busy = true; saveB.disabled = true; msg.textContent = '存檔中……'; clearTimeout(timer);
    try { await chain; await rec.save(payload(m, i, d.result, d.note, d.photo_ids), d.mode, true); end(); }
    catch (x) { msg.textContent = '✕ 沒有存進去，內容還在，請再按一次'; throw x; } finally { busy = false; saveB.disabled = false; }
    if (stack.length === 1) stack.unshift({ view: checkView(m), y: 0 });
    else stack.at(-2).view = checkView(m);
    stack.at(-2).focus = 'it-' + i.id;
    back();
  });
  drawR(); drawP();
  return () => ({ title: `${m.floor} ${m.type} ${m.no}`, body: [h('h2', {}, i.name), h('div', {}, `標準：${valueOf(m, i) || '未填'}`), h('h2', {}, '結果'), pickR, h('h2', {}, '說明'), note,
    h('h2', {}, '照片'), pics, h('div', { className: 'two' }, btn('拍照', () => cam.click()), btn('從相簿選', () => lib.click())), cam, lib, msg, saveB, h('p', { className: 'm' }, '不通過時建議拍照，也可以略過。')],
    leave: () => { if (busy) return false; if (!note.value.trim() && !d.photo_ids.length) return queue(() => rec.dropDraft(d)).then(() => { end(); return true; });
      return new Promise(ok => X.dialog('這筆還沒存檔', [h('p', {}, '離開後，說明和照片會刪除。')], [['繼續填寫', () => ok(false), 'go'], ['捨棄這筆', X.safe(async () => { await queue(() => rec.dropDraft(d)); end(); ok(true); })]], () => ok(false))); } });
};

// 首頁用：上次沒存完的查驗
export async function resume() {
  const d = await rec.draft();
  if (!d) return null;
  const m = P()?.byId.get(d.member_id), i = m && checks(m).find(x => x.id === d.item_id);
  return card('chg', h('b', {}, '有一筆還沒存完的查驗'), h('div', {}, `${d.member_id.split('|').slice(0, 4).join(' ')}　${i?.name || ''}　照片 ${d.photo_ids.length} 張`),
    i ? btn('繼續填寫', () => enter(formView(m, i, d), X.home), 'w go') : null,
    btn('捨棄', () => X.dialog('捨棄這筆？', [h('p', {}, '說明和照片會刪除。')], [['捨棄', X.safe(async () => { await rec.dropDraft(d); X.home(); })], ['取消', null, 'go']]), 'w'));
}

// ───── 缺失、變更、舊版構件、歷史 ─────
const title = r => `${r.floor} ${r.member_type} ${r.member_no}（${r.grid}）`;
const openAny = (r, focus) => { const m = P().byId.get(r.member_id); open(m ? checkView(m) : historyView(r.member_id)); if (m && focus) { stack.at(-1).focus = 'it-' + focus; draw(); } };

export function defectsView() {
  let floor = '', only = 'open';
  return () => {
    const all = rec.defects(), fs = [...new Set([...P().floors.filter(f => all.some(d => d.now.floor === f)), ...all.map(d => d.now.floor)])];
    const ds = all.filter(d => (!floor || d.now.floor === floor) && (only === 'all' || d.open === (only === 'open')));
    const changed = d => { const m = P().byId.get(d.now.member_id); return m ? rec.stale(d.now, m, rule()) ? '↻ 設計已變更' : '' : '舊版構件（新圖找不到）'; };
    const names = { open: '待改善', done: '已改善', all: '全部' }, again = () => { stack.at(-1).y = 0; draw(); };
    const text = () => `缺失清單（${names[only]}${floor ? '，' + floor : ''}）${rec.iso(Date.now()).slice(0, 10)}\n` + ds.map((d, n) => `${n + 1}. ${title(d.now)} ${d.now.item_name}：${d.bad.note}（設計 ${d.bad.design_value}；發現 ${d.first.created_at.slice(0, 10)}；${d.open ? '待改善' : `已改善 ${d.now.created_at.slice(0, 10)}`}${changed(d) ? '；' + changed(d) : ''}）`).join('\n');
    const sel = h('select', { ariaLabel: '樓層', onchange: e => { floor = e.target.value; again(); } }, h('option', { value: '' }, '全部樓層'), fs.map(f => h('option', { value: f, selected: f === floor }, f)));
    return { title: '缺失清單', act: ds.length ? ['複製', async () => { const t = text(); try { await navigator.clipboard.writeText(t); X.dialog('已複製', [h('p', {}, `${ds.length} 筆缺失已複製，可以貼到 LINE。`)], [['知道了']]); } catch { X.dialog('請手動複製', [h('textarea', { rows: 8, value: t, readOnly: true })], [['關閉']]); } }] : null,
      body: [sel, h('div', { className: 'three' }, Object.entries(names).map(([k, t]) => btn((only === k ? '✓ ' : '') + t, () => { only = k; again(); }))), h('p', { className: 'm' }, `${ds.length} 筆`),
        ds.map(d => card(d.open ? 'bad' : '', h('div', { className: 'row' }, h('b', {}, title(d.now)), h('span', {}, d.open ? '✕ 待改善' : '✓ 已改善')), h('div', {}, `${d.now.item_name}：${d.bad.note}`), h('div', { className: 'm' }, `設計 ${d.bad.design_value}　發現 ${when(d.first)}`), changed(d) ? h('b', {}, changed(d)) : null, thumbs(d.bad.photo_ids), btn(d.open ? '複驗' : '查看', () => openAny(d.now, d.now.item_id), 'w')))] };
  };
}

const seen = () => [...new Set(rec.all().map(r => r.member_id))];
const changedMembers = () => seen().map(i => P().byId.get(i)).filter(m => m && statusOf(m) === 'changed');
const goneIds = () => seen().filter(i => !P().byId.has(i));
export const changedView = () => { const ms = changedMembers(); return { title: '需重新確認', body: [h('p', {}, '這些構件的設計和查驗當時不同，請依新圖重新確認。'), ms.length ? h('div', { className: 'list' }, ms.map(m => btn(`↻ ${m.floor} ${m.type} ${m.no}　${m.grid}`, () => open(checkView(m))))) : h('p', {}, '沒有需要重新確認的構件。')] }; };
export const goneView = () => ({ title: '舊版構件', body: [h('p', {}, '目前的圖面找不到這些構件。紀錄和照片都保留。'), h('div', { className: 'list' }, goneIds().map(id => btn(title(rec.all().find(r => r.member_id === id)), () => open(historyView(id)))))] });
const historyView = id => () => { const rs = rec.all().filter(r => r.member_id === id).reverse(); return { title: '歷史紀錄', body: [rs.length ? h('p', {}, title(rs[0])) : h('p', {}, '還沒有紀錄。'), rs.map(r => card('', h('div', { className: 'row' }, h('b', {}, r.item_name), resChip(r)), h('div', { className: 'm' }, `${when(r)}　第 ${r.round} 次${r.inspector ? '　' + r.inspector : ''}　圖面 ${r.drawing_version}`), h('div', {}, `設計 ${r.design_value}`), r.note ? h('div', {}, `說明：${r.note}`) : null, r.supersedes ? h('div', { className: 'm' }, '這筆是按錯後的更正') : null, rec.isReplaced(r) ? h('b', {}, '已被更正') : null, thumbs(r.photo_ids)))] }; };

export function summary() {
  const floors = new Map(), add = (f, k) => { const o = floors.get(f) || { fail: 0, changed: 0 }; o[k]++; floors.set(f, o); };
  const ch = changedMembers(); ch.forEach(m => add(m.floor, 'changed'));
  seen().map(i => P().byId.get(i)).forEach(m => { if (m && statusOf(m) === 'fail') add(m.floor, 'fail'); });
  return { records: rec.count(), open: rec.defects().filter(d => d.open).length, defects: rec.defects().length, changed: ch.length, gone: goneIds().length, floors };
}
