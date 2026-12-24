import * as db from './db.js';
import * as packs from './pack.js';
import { Viewer, parse } from './viewer.js';
import * as rec from './records.js';
import * as ins from './inspect.js';
import * as backup from './backup.js';
import * as sync from './sync.js';

const $ = i => document.getElementById(i);
const h = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.flat(9).filter(k => k != null && k !== false)); return e; };
const btn = (t, f, cls = '') => h('button', { type: 'button', className: cls, onclick: f }, t);
const nap = ms => new Promise(r => setTimeout(r, ms));
const day = s => s.slice(0, 16).replace('T', ' ');
const ios = /iPhone|iPad/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
const FLOOR_NOTE = 'N 樓的柱，是立在 N 樓樓板上的柱；N 樓的梁和版，是 N 樓樓板的梁和版。例如澆置 4F 樓板前，要查的是 3F 柱和 4F 梁版。';

let P = null, floor = null, sheet = null, sel = null, plan = null, full = null, persisted = null, theme = 'auto', urls = [];

let offer = null;
const show = id => { for (const p of ['home', 'plan', 'find', 'settings', 'sub']) $(p).hidden = p !== id; if (id === 'home') offer?.(); else $('update').hidden = true; };
function dialog(title, body, acts, onCancel) {
  const d = $('dlg');
  if (d.open) d.close();
  d.oncancel = e => { if (d.querySelector('progress')) e.preventDefault(); else onCancel?.(); };
  d.replaceChildren(h('h2', {}, title), ...body, ...acts.map(([t, f, c]) => btn(t, () => { d.close(); f?.(); }, 'w ' + (c || ''))));
  d.showModal();
}
const fail = e => { console.error(e); dialog('發生問題', [h('p', {}, e instanceof packs.PackError || e instanceof sync.SyncError ? e.message : e?.name === 'QuotaExceededError' ? '手機空間不足，沒有存入。請清出空間後再試一次。' : '操作沒有完成，請再試一次。'), h('p', { className: 'm' }, '原本的資料沒有變動。')], [['知道了']]); };
const safe = f => async (...a) => { try { return await f(...a); } catch (e) { fail(e); } };
let tt;
function toast(t) { $('toast').textContent = t; $('toast').hidden = false; clearTimeout(tt); tt = setTimeout(() => { $('toast').hidden = true; }, 3200); }

document.documentElement.classList.toggle('app', standalone);

// ───── 轉向後重新對齊 ─────
// iPhone 主畫面 App 轉向、收起鍵盤或回到前景後，畫面和觸控位置可能錯開。
// 高度改 1 點、捲動 1 點再還原，讓系統重新計算觸控位置。
const log = [];
const note = t => { log.push(`${new Date().toTimeString().slice(0, 8)} ${t}`); if (log.length > 40) log.shift(); };
const typing = () => /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName) && document.activeElement.type !== 'file';
const frame = () => new Promise(r => requestAnimationFrame(r));
let settling = 0;
async function settle(why) {
  const me = ++settling, root = document.documentElement;
  for (const wait of [0, 350, 700]) {
    await nap(wait); await frame();
    if (me !== settling || typing()) return;
    root.style.setProperty('--vh', `${innerHeight + 1}px`);
    scrollTo(0, 1);
    await frame();
    root.style.setProperty('--vh', `${innerHeight}px`);
    scrollTo(0, 0); root.scrollTop = 0; document.body.scrollTop = 0;
  }
  const v = visualViewport;
  note(`${why} 畫面${innerWidth}x${innerHeight} 可見${v?.width | 0}x${v?.height | 0} 偏移${v?.offsetTop | 0},${scrollY | 0} 螢幕${screen.width}x${screen.height} 比例${v?.scale?.toFixed(2)} 上緣${getComputedStyle($('home')).paddingTop}`);
}
let size = `${innerWidth}x${innerHeight}`;
addEventListener('resize', () => { const s = `${innerWidth}x${innerHeight}`; if (s !== size) { size = s; settle('大小'); } });
addEventListener('orientationchange', () => settle('轉向'));
screen.orientation?.addEventListener?.('change', () => settle('轉向'));
addEventListener('pageshow', () => settle('開啟'));
document.addEventListener('visibilitychange', () => { if (!document.hidden) settle('回到前景'); });
document.addEventListener('focusout', () => settle('收鍵盤'));
document.addEventListener('pointerdown', e => note(`按 ${e.clientX | 0},${e.clientY | 0}（螢幕 ${e.screenX | 0},${e.screenY | 0}）→ ${e.target.id || e.target.dataset?.z || e.target.tagName}`), true);

// ───── 首頁 ─────
const floorGroups = () => [['屋突', f => /^(R\d|PF)/.test(f)], ['地上', f => /^\d/.test(f)], ['地下', f => !/^(R\d|PF|\d)/.test(f)]].map(([n, t]) => [n, P.floors.filter(t)]).filter(g => g[1].length);
const floorGrid = (pick, sum = P && ins.summary()) => floorGroups().map(([n, fs]) => [h('h2', {}, n), h('div', { className: 'floors' }, fs.map(f => { const n = sum?.floors.get(f), b = btn(f, () => pick(f), f === floor ? 'on' : ''); if (n) b.append(h('small', {}, [n.fail && `✕${n.fail}`, n.changed && `↻${n.changed}`].filter(Boolean).join(' '))); return b; }))]);
const statusCard = m => h('div', { className: 'card' + (m.status === '已核定' ? '' : ' warn') }, h('b', {}, `圖面版次：${m.version}`), h('div', {}, m.status === '已核定' ? '已核定' : `⚠ ${m.status}，請勿當作核定圖使用`));

// ───── 上傳狀態 ─────
const upText = () => { const n = sync.unsent(); return n ? `未上傳 ${n} 筆` : rec.count() ? '✓ 已全部上傳' : ''; };
function upCard() {
  const c = sync.config(), n = sync.unsent(), { busy, text, error, at } = sync.state;
  return h('div', { className: 'card' + (error && n ? ' warn' : ''), id: 'up' }, h('b', { role: 'status' }, n ? `未上傳 ${n} 筆` : '✓ 已全部上傳'), c ? null : h('div', {}, '還沒有設定上傳，資料只存在這支手機。'),
    busy ? h('div', {}, text) : error ? h('div', {}, `⚠ ${error}`) : null, c && at ? h('div', { className: 'm' }, `上次上傳完成：${day(at)}`) : null,
    c ? n || error ? btn(busy ? '上傳中，請先不要關 App' : '立即上傳', () => sync.now(), 'w go') : null : btn('設定上傳', editUpload, 'w'));
}
function upChanged() {
  document.getElementById('up')?.replaceWith(upCard());
  document.querySelectorAll('.upn').forEach(e => { e.textContent = upText(); });
}
function editUpload() {
  const c = sync.config(), u = h('input', { type: 'text', inputMode: 'url', value: c?.url || '', placeholder: 'https://script.google.com/…/exec', autocomplete: 'off', autocapitalize: 'none', spellcheck: false });
  const k = h('input', { type: 'text', placeholder: '32 個字，空格可以不打', autocomplete: 'off', autocapitalize: 'none', spellcheck: false }), msg = h('div', { role: 'status' });
  k.setAttribute('autocorrect', 'off');
  const go = btn('測試並儲存', async () => {
    go.disabled = true; msg.textContent = '連線中，第一次可能要十幾秒……';
    try {
      const r = await sync.connect(u.value, k.value || c?.key || '');
      dialog('連線成功', [h('p', {}, `試算表：${r.name}`), r.project ? h('p', {}, `工程：${r.project}`) : null, h('p', {}, '之後 App 開著而且有網路時，會自動上傳。')].filter(Boolean), [['知道了', () => { sync.now(); if (!$('settings').hidden) settings(); else home(); }, 'go']]);
    } catch (e) { if (!(e instanceof sync.SyncError)) console.error(e); msg.textContent = `✕ ${e instanceof sync.SyncError ? e.message.replace('，會自動再試', '') : '沒有存成功，請再試一次。'}`; go.disabled = false; }
  }, 'w go');
  dialog('上傳到 Google', [h('p', { className: 'm' }, '做法請看「Google設定說明」。密鑰只存在這支手機，不會放進備份檔。'), h('b', {}, '網址'), u, h('b', {}, '密鑰'), k, c ? h('div', { className: 'm' }, '密鑰沒有要改就留空白。') : null, msg, go].filter(Boolean), [['取消']]);
}

const lists = v => () => ins.enter(v, home);
const home = safe(async () => {
  closePanel();
  const last = await db.get('kv', 'backup'), draft = P && await ins.resume(), sum = P && ins.summary();
  const top = h('div', { className: 'row' }, h('h1', {}, '工地鋼筋檢核器'), btn('設定', settings));
  const out = [top];
  if (!P) {
    if (ios && !standalone) out.push(h('div', { className: 'card warn' }, h('b', {}, '請先加入主畫面'),
      h('p', {}, '在這裡匯入的圖面，主畫面的 App 可能讀不到，請先完成這三步：'),
      h('ol', {}, h('li', {}, '按 Safari 的「分享」按鈕（方框加向上箭頭）'), h('li', {}, '往下找到「加入主畫面」並按「加入」'), h('li', {}, '回到主畫面，點「鋼筋檢核」圖示開啟，再匯入圖面'))));
    out.push(h('div', { className: 'card' }, h('b', {}, '還沒有圖面'), h('p', {}, '請選擇電腦產生的「圖面包_版次.zip」。檔案只會存在這支手機裡，不會上傳。'), btn('匯入圖面包', pickFile, ios && !standalone ? 'w' : 'w go')));
  } else out.push(statusCard(P.meta), ...[draft,
    sum.changed ? btn(`↻ 需重新確認 ${sum.changed} 個`, lists(ins.changedView), 'w chg') : null,
    sum.defects ? btn(sum.open ? `✕ 未改善缺失 ${sum.open} 筆` : `缺失清單（全部已改善）`, lists(ins.defectsView()), 'w' + (sum.open ? ' bad' : '')) : null,
    sum.gone ? btn(`舊版構件 ${sum.gone} 個`, lists(ins.goneView), 'w') : null,
    sum.records ? [upCard(), h('div', { className: 'card' }, h('div', { className: 'm' }, last ? `上次備份：${day(last.at)}（${last.count} 筆）` : '還沒有備份過。'), btn('匯出備份', exportBackup, 'w'))] : null].flat().filter(Boolean),
    h('p', { className: 'm' }, '選擇樓層'), ...floorGrid(openFloor, sum).flat(), h('div', { className: 'card' }, h('b', {}, '樓層怎麼看'), h('p', {}, FLOOR_NOTE)));
  $('home').replaceChildren(...out);
  show('home');
});

// ───── 平面圖 ─────
const openFloor = safe(async f => {
  const s = P.sheetOf.get(f), same = sheet === s && plan;
  closePanel(); floor = f;
  $('p-floor').textContent = f;
  const i = P.floors.indexOf(f);
  $('p-up').disabled = i === P.floors.length - 1; $('p-down').disabled = i === 0;
  $('p-note').textContent = `${s.title}結構平面圖　${P.meta.version}${P.meta.status === '已核定' ? '' : `（${P.meta.status}）`}${s.floors.length > 1 ? '　只顯示本樓層適用的標籤' : ''}　`;
  $('p-note').append(h('span', { className: 'upn' }, upText()));
  show('plan');
  plan ??= new Viewer($('p-view'), { onTap: tap });
  const root = parse(await P.zip.text(s.file));
  if (floor !== f) return;
  // 共用平面圖：標籤寫明是其他樓層的（例如 (5F-14F)），在本樓層隱藏
  if (s.floors.length > 1) {
    const here = new Set(P.byFloor.get(f).map(m => m.text));
    const other = new Set(s.floors.flatMap(x => P.byFloor.get(x)).map(m => m.text).filter(t => !here.has(t)));
    root.querySelectorAll('text').forEach(t => { if (other.has(t.textContent)) t.remove(); });
  }
  sheet = s; plan.set(root); mark();
  if (!same) fitPlan();
  db.setKv('floor', f).catch(() => {});
});
function fitPlan() {
  const X = Object.values(sheet.ax), Y = Object.values(sheet.ay), g = 380;
  plan.fit(X.length && Y.length ? [Math.max(0, Math.min(...X) - g), Math.max(0, Math.min(...Y) - g), Math.min(sheet.w, Math.max(...X) + g), Math.min(sheet.h, Math.max(...Y) + g)] : undefined);
}
const mark = () => plan.rects([...P.byFloor.get(floor).filter(m => m !== sel).map(m => { const st = ins.statusOf(m); const bar = st !== 'none' && m.bar; return { box: m.box, bar, cls: `mb s-${st}${bar ? ' lb' : ''}`, sym: rec.STATE[st][0], st }; }), ...(sel ? [{ box: sel.box, bar: sel.bar, cls: sel.bar ? 'sel lb' : 'sel' }] : [])]);

// 點是否在梁的四邊形裡，容許外擴 pad
function inBar(q, x, y, pad) {
  let pos = true, neg = true;
  q.forEach(([ax, ay], i) => {
    const [bx, by] = q[(i + 1) % 4], d = ((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / Math.hypot(bx - ax, by - ay);
    if (d < -pad) pos = false;
    if (d > pad) neg = false;
  });
  return pos || neg;
}
// 點選範圍在畫面上至少 44×44；重疊時列出來讓使用者選
function tap(px, py) {
  const { view: v } = plan, [x, y] = plan.toDoc(px, py), hit = [];
  for (const m of P.byFloor.get(floor)) {
    const b = m.box, cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2, hw = Math.max((b[2] - b[0]) / 2, 22 / v.k), hh = Math.max((b[3] - b[1]) / 2, 22 / v.k);
    if (Math.abs(x - cx) <= hw && Math.abs(y - cy) <= hh) hit.push([Math.hypot(Math.max(0, Math.abs(x - cx) - (b[2] - b[0]) / 2), Math.max(0, Math.abs(y - cy) - (b[3] - b[1]) / 2)), m]);
  }
  // 沒有正好點在柱或編號上時，再看是不是點在梁身；點在梁身的排最前面
  if (!hit.some(q => q[0] === 0)) {
    const near = hit.length ? 0 : 8 / v.k, bars = P.byFloor.get(floor).filter(m => m.bar && inBar(m.bar, x, y, near));
    for (const m of bars) { const i = hit.findIndex(q => q[1] === m); if (i >= 0) hit.splice(i, 1); hit.push([-1, m]); }
  }
  hit.sort((a, b) => a[0] - b[0]);
  if (!hit.length) return closePanel();
  if (hit.length === 1) return openMember(hit[0][1]);
  if (hit.length > 6 && v.k < .8) { closePanel(); plan.zoom(2.5, px, py); return toast('這裡構件太密，已放大，請再點一次'); }
  dialog('請選擇構件', [h('p', { className: 'm' }, `這裡有 ${hit.length} 個構件，最近的排在前面。`), h('div', { className: 'list' }, hit.map(([, m]) => btn(name(m), () => { $('dlg').close(); openMember(m); })))], [['取消']]);
}
const name = m => `${m.type} ${m.no}${m.size ? `（${m.size}）` : ''}　${m.grid}`;

// ───── 構件面板 ─────
function clearUrls() { urls.forEach(u => URL.revokeObjectURL(u)); urls = []; }
function closePanel() { sel = null; clearUrls(); $('panel').hidden = true; $('p-zoom').hidden = false; if (sheet && plan) mark(); }

const openMember = safe(async m => {
  clearUrls(); sel = m; mark(); $('toast').hidden = true;
  const ds = m.details.map(i => P.details.get(i)), k = P.doubts.get(m.id), body = [];
  const box = (cls, t, ...x) => h('div', { className: 'card ' + cls }, h('b', {}, t), ...x.map(s => h('div', {}, s)));
  if (m.status === 'none') body.push(box('bad', '✕ 找不到詳圖', '圖面包裡沒有這個樓層、這個編號的詳圖。請查圖說或向設計單位確認，不要用其他樓層或編號代替。'));
  if (m.status === 'diff') body.push(box('bad', '⚠ 斷面不一致', ...m.flags, '請向設計單位確認。'));
  if (m.status === 'note') body.push(box('warn', '沒有專屬詳圖，依平面圖附註', m.remark));
  if (m.status === 'slab') body.push(box('warn', '尚無詳圖', '目前的圖檔沒有版配筋詳圖，請查圖說。'));
  if (k) body.push(box('warn', '圖面疑點（請向設計單位確認）', k.desc, ...(k.confirmed ? [`已向設計單位確認：${k.confirmed.text}（${k.confirmed.reason}）`] : [])));
  const dv = [[m.type === '版' ? '版厚' : '平面圖斷面', m.size || '平面圖未標示']];
  if (ds.length === 1) for (const [a, b] of Object.entries(ds[0].values)) dv.push([a === '斷面尺寸' ? '配筋表斷面' : a, b]);
  body.push(h('dl', {}, dv.map(([a, b]) => [h('dt', {}, a), h('dd', {}, b)])));
  const notes = [...new Set([...(m.status === 'diff' ? [] : m.flags), ...m.notes.map(n => `平面圖註記：${n}`), ...ds.flatMap(d => d.flags)])];
  if (floor === '基礎' && ds.length) notes.push('基礎層的配筋以 B4F 查詢');
  if (notes.length) body.push(h('ul', {}, notes.map(n => h('li', {}, n))));
  if (ds.length) body.push(h('div', { className: 'note' }, '自動配對，請核對圖說'));
  for (const d of ds) {
    if (!d.files.length) body.push(box('warn', d.label, '原圖這一格沒有配筋圖，註明詳其他圖。請查圖說。'));
    for (const f of d.files) {
      const u = URL.createObjectURL(new Blob([await P.zip.text(f)], { type: 'image/svg+xml' }));
      if (sel !== m) { URL.revokeObjectURL(u); return; }
      urls.push(u);
      body.push(h('button', { type: 'button', className: 'det', onclick: () => openFull(d, f) }, h('span', {}, `詳圖：${d.label}`, h('br'), h('small', {}, `${d.source}　點一下放大`)), h('img', { src: u, alt: d.label })));
    }
  }
  const p = $('panel');
  p.replaceChildren(h('div', { className: 'top row' }, h('div', {}, h('h1', {}, `${floor} ${m.type} ${m.no}`), h('div', { className: 'm' }, `位置 ${m.grid}`)), btn('關閉', closePanel)), h('div', { className: 'row' }, ins.chip(ins.statusOf(m)), h('span', {}, `已查 ${ins.progress(m)}`)), btn('查驗這個構件', () => ins.enter(ins.checkView(m), async () => { show('plan'); await openMember(m); }), 'w go'), ...body);
  p.hidden = false; p.scrollTop = 0; $('p-zoom').hidden = true;
  place();
});
// 把選到的構件移到面板沒遮住的地方
function place() {
  if (!sel || $('plan').hidden || $('panel').hidden) return;
  const p = $('panel'), m = sel, side = p.offsetWidth < plan.w, b = m.box;
  plan.show((b[0] + b[2]) / 2, (b[1] + b[3]) / 2, side ? (plan.w - p.offsetWidth) / 2 : plan.w / 2, side ? plan.h / 2 : Math.max(50, ($('plan').clientHeight - p.offsetHeight - $('p-view').offsetTop) / 2), .3);
}
new ResizeObserver(() => requestAnimationFrame(place)).observe($('p-view'));

// ───── 詳圖全螢幕 ─────
let cur = null;
const openFull = safe(async (d, file, frame = false, pk = P) => {
  $('f-title').textContent = (pk === P ? '' : `舊版 ${pk.meta.version}　`) + d.label;
  $('f-frame').hidden = !d.edit; $('f-frame').textContent = frame ? '只看詳圖' : '整張圖';
  $('full').hidden = false;
  full ??= new Viewer($('f-view'));
  const crop = parse(await pk.zip.text(file));
  if (!frame) { cur = { d, file, frame, pk, box: undefined }; full.set(crop, true); }
  else {
    const e = d.edit, [ox, oy] = e.o, b = [ox + e.box[0], oy - e.box[3], ox + e.box[2], oy - e.box[1]], rs = [{ box: b, cls: 'crop' }], k = crop.querySelector('.mark');
    if (k) { const g = n => +k.getAttribute(n), x = ox + g('x') - d.view[2], y = oy + g('y') - d.view[3]; rs.push({ box: [x, y, x + g('width'), y + g('height')], cls: 'sel' }); }
    full.set(parse(await pk.zip.text(e.file))); full.rects(rs); cur = { d, file, frame, pk, box: b };
  }
  $('f-note').textContent = `自動配對，請核對圖說。${frame ? '粗紅框是目標名稱，虛線是詳圖範圍，可拖曳看相鄰的部分。' : '字太小時請按＋，或把手機轉橫。'}`;
  full.fit(cur.box);
});
const closeFull = () => { $('full').hidden = true; };

// ───── 搜尋 ─────
const up = s => s.toUpperCase();
const words = v => v.normalize('NFKC').trim().split(/\s+/).filter(Boolean).flatMap(x => { const f = P.floors.find(f => up(x).startsWith(up(f))); return f && x.length > f.length ? [f, x.slice(f.length)] : [x]; });
function find() {
  const q = h('input', { type: 'search', placeholder: '例如 G5 或 4F G5', autocapitalize: 'off', autocomplete: 'off', spellcheck: false }), res = h('div', { className: 'list' });
  q.setAttribute('autocorrect', 'off'); q.setAttribute('aria-label', '搜尋編號');
  const run = () => {
    const w = words(q.value);
    if (!w.length) return res.replaceChildren();
    const hit = eq => P.members.filter(m => w.every(x => up(m.floor) === up(x) || eq(m.no, x) || m.type === x));
    const r = hit((a, b) => a === b).sort((a, b) => (b.floor === floor) - (a.floor === floor));
    if (r.length) return res.replaceChildren(h('p', { className: 'm' }, `找到 ${r.length} 個${r.length > 40 ? '，只列前 40 個，請加上樓層' : ''}。${floor} 排在前面。`), ...r.slice(0, 40).map(m => btn(`${m.floor}　${name(m)}`, () => go(m))));
    const near = [...new Set(hit((a, b) => up(a) === up(b)).map(m => (w.length > 1 ? m.floor + ' ' : '') + m.no))].slice(0, 8);
    res.replaceChildren(h('p', {}, `找不到。編號大小寫有分，B5 和 b5 不同。${near.length ? '您是不是要找：' : ''}`), ...near.map(t => btn(t, () => { q.value = t; run(); })));
  };
  q.oninput = run;
  $('find').replaceChildren(h('div', { className: 'row' }, h('h1', {}, '搜尋編號'), btn('關閉', () => show('plan'))), q, res);
  show('find'); q.focus();
}
const go = async m => { document.activeElement?.blur(); if (m.floor !== floor || !sheet) await openFloor(m.floor); show('plan'); await nap(60); openMember(m); };

// ───── 設定、匯入 ─────
const settings = safe(async () => {
  const ver = (await globalThis.caches?.keys().catch(() => []) || []).filter(k => k.startsWith('app-')).map(k => k.slice(4)).join('、');
  const list = (await db.all('packs')).sort((a, b) => b.imported.localeCompare(a.imported)), est = await navigator.storage?.estimate?.().catch(() => null);
  const th = [['auto', '自動'], ['light', '高對比淺色'], ['dark', '深色']];
  $('settings').replaceChildren(h('div', { className: 'row' }, h('h1', {}, '設定'), btn('完成', home)),
    h('h2', {}, '圖面'), ...list.map(i => h('div', { className: 'card' }, h('b', {}, i.version), h('div', {}, `${i.status}　電腦產生：${day(i.created)}`), h('div', { className: 'm' }, `柱 ${i.counts.柱}、梁 ${i.counts.梁}、版 ${i.counts.版}`),
      P?.id === i.id ? h('div', {}, '✓ 目前使用') : btn('改用這一版', () => ask(i, () => db.setKv('active', i.id)), 'w'))),
    btn('匯入圖面包', pickFile, 'w go'),
    h('h2', {}, '查驗'), h('div', { className: 'card' }, h('div', {}, `檢查人：${ins.getInspector() || '（未填）'}`), btn('修改檢查人', editName, 'w'), btn('設定標準值', () => ins.enter(ins.standardsView, settings), 'w')),
    h('h2', {}, '上傳到 Google'), h('div', { className: 'card' }, sync.config() ? [h('div', {}, `✓ 已連線：${sync.config().name}`), h('div', { className: 'upn' }, upText()), btn('修改網址或密鑰', editUpload, 'w'),
      btn('停止上傳', () => dialog('停止上傳？', [h('p', {}, '會清除手機裡的網址和密鑰。紀錄、照片和 Google 上的資料都不受影響。')], [['停止上傳', safe(async () => { await sync.disconnect(); settings(); })], ['取消', null, 'go']]), 'w')] : [h('div', {}, '還沒有設定。'), btn('設定上傳', editUpload, 'w go')]),
    h('h2', {}, '備份'), h('div', { className: 'card' }, h('div', {}, `紀錄 ${rec.count()} 筆`), h('div', { className: 'm' }, '備份含全部紀錄和照片。換手機或手機故障時，可以用備份還原。'), btn('匯出備份', exportBackup, 'w'), btn('從備份還原', () => { $('restore').value = ''; $('restore').click(); }, 'w')),
    h('h2', {}, '畫面'), h('div', { className: 'row' }, th.map(([k, t]) => btn((theme === k ? '✓ ' : '') + t, safe(async () => { await db.setKv('theme', k); theme = k; paint(); settings(); })))),
    h('h2', {}, '手機儲存'), h('div', { className: 'card' }, h('div', {}, persisted ? '✓ 手機已同意長期保存資料' : '⚠ 手機尚未同意長期保存。空間不足或很久沒開時，圖面可能被清掉，需要重新匯入。'), est?.usage ? h('div', { className: 'm' }, `目前使用約 ${(est.usage / 1e6).toFixed(0)} MB`) : null, standalone ? null : h('div', { className: 'm' }, '目前在瀏覽器裡開啟，不是主畫面 App。')),
    h('h2', {}, '說明'), h('div', { className: 'card' }, h('b', {}, '樓層怎麼看'), h('p', {}, FLOOR_NOTE), h('b', {}, '離線使用'), h('p', {}, offline ? '✓ 程式已存在手機，沒有網路也能開啟。' : '程式還沒存進手機。請在有網路時開著 App 幾秒，再回來看這裡。'),
      h('div', { className: 'm' }, `App 版本：${ver || '尚未安裝'}`), h('div', { className: 'm' }, `畫面 ${innerWidth}x${innerHeight}／螢幕 ${screen.width}x${screen.height}／${standalone ? '主畫面 App' : '瀏覽器'}`)),
    h('details', { className: 'card' }, h('summary', {}, '按鈕沒反應時的檢查記錄'), h('p', { className: 'm' }, '只記畫面大小和按的位置，不會傳出去。關掉 App 就清除。'), h('div', { className: 'log' }, log.slice().reverse().join('\n') || '沒有記錄')));
  show('settings');
});
const pickFile = () => { $('file').value = ''; $('file').click(); };
function editName() {
  const q = h('input', { type: 'text', maxLength: 40, value: ins.getInspector(), autocomplete: 'off' });
  dialog('檢查人姓名', [q], [['儲存', safe(async () => { await ins.setInspector(q.value); settings(); }), 'go'], ['取消']]);
}
const working = t => { const bar = h('progress', { max: 1, value: 0 }); dialog(t, [h('p', {}, '請不要關閉 App。'), bar], []); return v => { bar.value = v; }; };
// 先做好檔案再請使用者按一次：iPhone 只允許在按下的當下開啟分享
const exportBackup = safe(async () => {
  let b;
  try { b = await backup.make(working('正在整理備份')); } finally { $('dlg').close(); }
  const done = async () => { await db.setKv('backup', { at: rec.iso(Date.now()), count: b.count }); if (!$('home').hidden) home(); else if (!$('settings').hidden) settings(); };
  dialog('備份準備好了', [h('p', {}, `紀錄 ${b.count} 筆、照片 ${b.photos} 張，共 ${(b.file.size / 1e6).toFixed(1)} MB。`), b.missing ? h('div', { className: 'card bad' }, `有 ${b.missing} 張照片在手機裡找不到。`) : null, b.cloud ? h('p', {}, `另有 ${b.cloud} 張較早的照片只在 Google 雲端，不在這個備份裡。`) : null, h('p', {}, '建議選「儲存到檔案」，放到 iCloud 雲碟。備份含工地照片，請勿公開分享。')].filter(Boolean),
    [['儲存備份檔', safe(async () => {
      if (navigator.canShare?.({ files: [b.file] })) { try { await navigator.share({ files: [b.file] }); } catch (e) { if (e.name === 'AbortError') return; throw e; } }
      else { const u = URL.createObjectURL(b.file); h('a', { href: u, download: b.file.name }).click(); setTimeout(() => URL.revokeObjectURL(u), 60000); }
      await done();
    }), 'go'], ['取消']]);
});
$('restore').onchange = safe(async () => {
  const f = $('restore').files[0];
  if (!f) return;
  let r;
  try { working('正在檢查備份'); r = await backup.read(await f.arrayBuffer()); } finally { $('dlg').close(); }
  dialog('還原這份備份？', [h('p', {}, `備份時間 ${day(r.b.created)}，共 ${r.b.records.length} 筆紀錄、${r.b.photos.length} 張照片。`), h('p', {}, `會加入手機裡沒有的 ${r.fresh.length} 筆，現有紀錄不會被蓋掉。`)],
    [['還原', safe(async () => { try { await backup.restore(r, working('正在還原')); } finally { $('dlg').close(); } sync.changed(); dialog('還原完成', [h('p', {}, `手機裡現在有 ${rec.count()} 筆紀錄。`)], [['知道了', settings]]); }), 'go'], ['取消']]);
});
const ask = safe(async (i, act) => {
  if (await rec.draft()) return dialog('查驗還沒存完', [h('p', {}, '有一筆查驗填到一半。請先回首頁存檔或捨棄，再換圖面。')], [['知道了']]);
  const last = await db.get('kv', 'backup'), risk = Math.min(sync.unsent(), rec.count() - (last?.count || 0));
  dialog('換用這份圖面？', [h('dl', {}, [['版次', i.version], ['狀態', i.status], ['產生', day(i.created)], ['構件', `柱 ${i.counts.柱}、梁 ${i.counts.梁}、版 ${i.counts.版}`]].map(([a, b]) => [h('dt', {}, a), h('dd', {}, b)])), i.status === '已核定' ? null : h('div', { className: 'card warn' }, `這份圖是「${i.status}」。`), P ? h('p', { className: 'm' }, `目前使用：${P.meta.version}。舊圖面會保留，可以再切換回來。查驗紀錄和照片都會保留。`) : null,
    risk > 0 ? h('div', { className: 'card warn' }, `有 ${risk} 筆紀錄還沒上傳也還沒備份。建議先上傳或匯出備份。`) : null].filter(Boolean),
  [['確定使用', safe(async () => { await act(); await start(); }), 'go'], ['取消']]);
});
$('file').onchange = safe(async () => {
  const f = $('file').files[0];
  if (!f) return;
  const bar = h('progress', { max: 1, value: 0 });
  dialog('正在檢查圖面包', [h('p', {}, '請不要關閉 App。'), bar], []);
  try {
    const buf = await f.arrayBuffer(), info = await packs.check(buf, v => { bar.value = v; });
    $('dlg').close();
    if (await db.get('packs', info.id)) return ask(info, () => db.setKv('active', info.id));
    ask(info, () => packs.save(info, buf));
  } catch (e) { $('dlg').close(); throw e; }
});

// ───── 啟動 ─────
function paint() { document.documentElement.dataset.theme = theme === 'auto' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : theme; }
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', paint);

async function start() {
  const id = await db.get('kv', 'active');
  closePanel();
  P = id ? await packs.load(id) : null; sheet = null;
  const f = await db.get('kv', 'floor');
  floor = P?.floors.includes(f) ? f : null;
  home();
}

let offline = false;
async function worker() {
  if (!('serviceWorker' in navigator)) return;
  const r = await navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' });
  // 有新版時只提醒，使用者按下才更新
  offer = () => { if (r.waiting && navigator.serviceWorker.controller && !$('home').hidden) { $('update').replaceChildren(h('div', {}, 'App 有新版本。更新不會影響已匯入的圖面。'), h('div', { className: 'row' }, btn('稍後', () => { $('update').hidden = true; }, 'w'), btn('立即更新', () => { asked = true; r.waiting.postMessage('update'); }, 'w go'))); $('update').hidden = false; } };
  let asked = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (asked) location.reload(); });
  r.addEventListener('updatefound', () => r.installing?.addEventListener('statechange', () => offer()));
  offer();
  await navigator.serviceWorker.ready; offline = true;
  document.addEventListener('visibilitychange', () => { if (!document.hidden && navigator.onLine) r.update().catch(() => {}); });
}

$('p-home').onclick = home;
$('p-up').onclick = () => openFloor(P.floors[P.floors.indexOf(floor) + 1]);
$('p-down').onclick = () => openFloor(P.floors[P.floors.indexOf(floor) - 1]);
$('p-floor').onclick = () => dialog('選擇樓層', floorGrid(f => { $('dlg').close(); openFloor(f); }).flat(), [['取消']]);
$('p-find').onclick = find;
$('p-zoom').onclick = e => { const z = e.target.dataset.z; if (z) +z ? plan.zoom(+z) : fitPlan(); };
$('f-zoom').onclick = e => { const z = e.target.dataset.z; if (z) +z ? full.zoom(+z) : full.fit(cur.box); };
$('f-close').onclick = closeFull;
$('f-frame').onclick = () => openFull(cur.d, cur.file, !cur.frame, cur.pk);

(async () => {
  try {
    theme = await db.get('kv', 'theme') || 'auto'; paint();
    persisted = await navigator.storage?.persisted?.() || await navigator.storage?.persist?.() || false;
    await ins.init({ h, btn, dialog, safe, fail, show, openFull, home, PackError: packs.PackError, pack: () => P, clear: clearUrls, upText,
      url: b => { const u = URL.createObjectURL(b); urls.push(u); return u; }, locate: m => go(m), oldPack: async id => (id && id !== P.id ? packs.load(id) : null) });
    await sync.init(upChanged);
    await start();
  } catch (e) {
    console.error(e); paint();
    $('home').replaceChildren(h('h1', {}, '工地鋼筋檢核器'), h('div', { className: 'card bad' }, h('b', {}, '無法讀取手機裡的資料'), h('p', {}, '請關閉 App 再重新開啟。如果使用私密瀏覽，請改用一般模式。')));
  }
  worker().catch(console.error);
})();
