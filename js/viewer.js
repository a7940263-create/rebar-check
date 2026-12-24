// 圖面檢視：雙指縮放、拖曳。手勢中只移動畫面，放開後才重畫，線條保持清晰。
const NS = 'http://www.w3.org/2000/svg';
const OK = new Set(['svg', 'g', 'path', 'text', 'tspan', 'rect', 'style']);
const CSS = `:host{display:block;position:relative;overflow:hidden;background:#fff;touch-action:none;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none}
.stage{position:absolute;left:-50%;top:-50%;width:200%;height:200%;transform-origin:25% 25%}.stage>svg{display:block;width:100%;height:100%}.stage>svg>svg{overflow:visible}.stage>svg>svg.clip{overflow:hidden}
rect.mb{fill:#5b6570;fill-opacity:.13;stroke:#5b6570;stroke-opacity:.55;stroke-width:1;vector-effect:non-scaling-stroke}
polygon{vector-effect:non-scaling-stroke}.s-doing{fill:#e0a800;fill-opacity:.4;stroke:#8a6500;stroke-opacity:1}.s-pass{fill:#1b8a3f;fill-opacity:.38;stroke:#0d5c27;stroke-opacity:1;stroke-width:2}.s-fail{fill:#d40000;fill-opacity:.38;stroke:#a00000;stroke-opacity:1;stroke-width:2}.s-changed{fill:#ff7a00;fill-opacity:.42;stroke:#b34700;stroke-opacity:1;stroke-width:2}
text.sy{font:700 64px -apple-system,sans-serif;text-anchor:middle;dominant-baseline:central;stroke:#fff;stroke-width:12;paint-order:stroke;pointer-events:none}text.s-doing{fill:#6b4e00}text.s-pass{fill:#0d5c27}text.s-fail{fill:#a00000}text.s-changed{fill:#b34700}
rect.lb{fill-opacity:.1}text.sy{fill-opacity:1}.sel{fill:#ff6a00;fill-opacity:.22;stroke:#d40000;stroke-width:4;vector-effect:non-scaling-stroke}
rect.sel.lb{fill:none;stroke-width:1}
rect.crop{fill:none;stroke:#d40000;stroke-width:2;stroke-dasharray:8 5;vector-effect:non-scaling-stroke}`;

export function parse(text) {
  const root = new DOMParser().parseFromString(text, 'image/svg+xml').documentElement;
  if (root.nodeName !== 'svg') throw Error('圖面格式不正確');
  root.querySelectorAll('*').forEach(e => { if (!OK.has(e.localName)) e.remove(); });
  return document.importNode(root, true);
}

export class Viewer {
  constructor(host, { onTap } = {}) {
    this.host = host; this.onTap = onTap; this.pts = new Map(); this.w = host.clientWidth; this.h = host.clientHeight;
    const s = host.attachShadow({ mode: 'open' }), st = document.createElement('style');
    st.textContent = CSS;
    this.stage = document.createElement('div'); this.stage.className = 'stage';
    s.append(st, this.stage);
    host.addEventListener('pointerdown', e => this.down(e));
    host.addEventListener('pointermove', e => this.move(e));
    for (const n of ['pointerup', 'pointercancel']) host.addEventListener(n, e => this.up(e));
    host.addEventListener('wheel', e => { e.preventDefault(); const [x, y] = this.at(e); this.zoom(Math.exp(-e.deltaY / 400), x, y); }, { passive: false });
    host.addEventListener('gesturestart', e => e.preventDefault());
    new ResizeObserver(() => this.resize()).observe(host);
  }

  // clip：詳圖只畫截取範圍內的線；平面圖不裁切，圖邊的註記才不會被切掉
  set(root, clip = false) {
    root.classList.toggle('clip', clip);
    const [, , W, H] = root.getAttribute('viewBox').split(/\s+/).map(Number);
    this.W = W; this.H = H;
    // 原圖放在裡層，外層只負責縮放位置
    root.setAttribute('width', W); root.setAttribute('height', H);
    this.svg = document.createElementNS(NS, 'svg'); this.svg.setAttribute('preserveAspectRatio', 'none');
    this.layer = document.createElementNS(NS, 'g'); this.svg.append(root, this.layer);
    this.stage.replaceChildren(this.svg);
    if (this.view) this.commit();
  }

  rects(list) {
    // 有整根梁範圍的先畫，編號框和符號疊在上面
    const bars = list.filter(i => i.bar).map(({ bar, cls, st }) => {
      const p = document.createElementNS(NS, 'polygon');
      p.setAttribute('class', st ? `s-${st}` : 'sel'); p.setAttribute('points', bar.map(q => q.join(',')).join(' '));
      return p;
    });
    this.layer.replaceChildren(...bars, ...list.flatMap(({ box: b, cls, sym, st }) => {
      const r = document.createElementNS(NS, 'rect');
      r.setAttribute('class', cls);
      r.setAttribute('x', b[0]); r.setAttribute('y', b[1]); r.setAttribute('width', b[2] - b[0]); r.setAttribute('height', b[3] - b[1]);
      if (!sym) return [r];
      const t = document.createElementNS(NS, 'text'), tall = b[3] - b[1] > b[2] - b[0];
      t.setAttribute('class', `sy s-${st}`); t.textContent = sym;
      // 符號放在編號旁邊，不蓋住文字
      t.setAttribute('x', tall ? (b[0] + b[2]) / 2 : b[2] + 34); t.setAttribute('y', tall ? b[1] - 34 : (b[1] + b[3]) / 2);
      return [r, t];
    }));
  }

  // 讓指定範圍剛好放進畫面
  fit(box = [0, 0, this.W, this.H], pad = 12) {
    this.w = this.host.clientWidth; this.h = this.host.clientHeight;
    const k = Math.min((this.w - 2 * pad) / (box[2] - box[0]), (this.h - 2 * pad) / (box[3] - box[1]));
    this.fitK = Math.min((this.w - 2 * pad) / this.W, (this.h - 2 * pad) / this.H);
    this.view = { k, x: (box[0] + box[2]) / 2 - this.w / 2 / k, y: (box[1] + box[3]) / 2 - this.h / 2 / k };
    this.commit();
    this.fitted = { box, pad, k, x: this.view.x, y: this.view.y };
  }

  // 把圖上的點 (x, y) 放到畫面的 (px, py)，至少放大到 k
  show(x, y, px, py, k) {
    k = Math.max(this.view.k, k);
    this.view = { k, x: x - px / k, y: y - py / k };
    this.commit();
  }

  zoom(f, px = this.w / 2, py = this.h / 2) {
    const v = this.view, k = this.limit(v.k * f), x = v.x + px / v.k, y = v.y + py / v.k;
    this.view = { k, x: x - px / k, y: y - py / k };
    this.draw(); this.later();
  }

  limit(k) { return Math.max(this.fitK * .8, Math.min(Math.max(4, this.fitK * 12), k)); }
  at(e) { const r = this.host.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
  toDoc(px, py) { return [this.view.x + px / this.view.k, this.view.y + py / this.view.k]; }

  down(e) {
    if (!this.view) return;
    if (e.isPrimary) this.pts.clear();      // 轉向時手指離開的訊號可能遺失，清掉殘留
    try { this.host.setPointerCapture(e.pointerId); } catch { /* 手指已離開 */ }
    if (!this.pts.size) this.tap = { p: this.at(e), t: e.timeStamp };
    else this.tap = null;
    this.pts.set(e.pointerId, this.at(e)); this.anchor();
  }

  anchor() {
    clearTimeout(this.timer);
    const [a, b] = [...this.pts.values()];
    if (!a) return;
    const m = b ? [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] : a;
    this.a = { doc: this.toDoc(...m), k: this.view.k, d: b ? Math.hypot(a[0] - b[0], a[1] - b[1]) : 0 };
  }

  move(e) {
    if (!this.pts.has(e.pointerId)) return;
    const q = this.at(e);
    this.pts.set(e.pointerId, q);
    if (this.tap) { if (Math.hypot(q[0] - this.tap.p[0], q[1] - this.tap.p[1]) < 10) return; this.tap = null; this.anchor(); }
    const [a, b] = [...this.pts.values()], m = b ? [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] : a;
    const k = b && this.a.d ? this.limit(this.a.k * Math.hypot(a[0] - b[0], a[1] - b[1]) / this.a.d) : this.view.k;
    this.view = { k, x: this.a.doc[0] - m[0] / k, y: this.a.doc[1] - m[1] / k };
    this.draw();
  }

  up(e) {
    if (!this.pts.delete(e.pointerId)) return;
    const t = this.tap;
    if (this.pts.size) return this.anchor();
    this.tap = null;
    if (t && e.type === 'pointerup' && e.timeStamp - t.t < 700) this.onTap?.(...t.p);
    this.later();
  }

  resize() {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    if (!this.view || !w || !h || (w === this.w && h === this.h)) return;
    this.pts.clear(); this.tap = null;
    // 還沒縮放或移動過（例如剛打開就把手機轉橫），重新放到剛好
    const f = this.fitted;
    if (f && this.view.k === f.k && this.view.x === f.x && this.view.y === f.y) return this.fit(f.box, f.pad);
    this.view.x += (this.w - w) / 2 / this.view.k; this.view.y += (this.h - h) / 2 / this.view.k;
    this.w = w; this.h = h; this.commit();
  }

  clamp() {
    const v = this.view, cx = v.x + this.w / 2 / v.k, cy = v.y + this.h / 2 / v.k;
    v.x += Math.max(0, Math.min(this.W, cx)) - cx; v.y += Math.max(0, Math.min(this.H, cy)) - cy;
  }

  later() { clearTimeout(this.timer); this.timer = setTimeout(() => this.commit(), 140); }

  draw() {
    this.clamp();
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      const v = this.view, b = this.base, s = v.k / b.k, tx = (b.x - v.x) * v.k, ty = (b.y - v.y) * v.k;
      // 預先多畫的邊界快用完時就重畫，避免出現空白
      if (tx - s * this.w / 2 > 0 || ty - s * this.h / 2 > 0 || tx + s * 1.5 * this.w < this.w || ty + s * 1.5 * this.h < this.h) return this.commit();
      this.stage.style.transform = `translate(${tx}px,${ty}px) scale(${s})`;
    });
  }

  commit() {
    clearTimeout(this.timer);
    this.clamp();
    const v = this.view, w = this.w / v.k, h = this.h / v.k;
    this.base = { ...v };
    this.stage.style.transform = '';
    this.svg.setAttribute('viewBox', `${v.x - w / 2} ${v.y - h / 2} ${2 * w} ${2 * h}`);
  }
}
