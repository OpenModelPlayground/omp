// Variant B: the two humps. Every prompt placed along the probe's direction gives
// two humps per layer, one per prompt set; the layers are stacked as a ridgeline.
// A direction edit shows the humps under the current stack, measured by a `humps`
// job, moving from where they were to where they are now.
const NS = 'http://www.w3.org/2000/svg';
const Q = 96; // quantiles per hump
const GRID = 140; // density samples across a row
const SIGMA = 2.4; // smoothing, in grid samples
const GUTTER = 80; // layer scale left of the screen
const LIFT = 1.6; // hump height in row pitches

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const lerp = (a, b, t) => a + (b - a) * t;
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

function s(tag, attrs = {}) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, v);
  return el;
}

/* ---------- hump maths ---------- */

const rowOf = (hist, i) => (Array.isArray(hist) ? hist[i] : hist?.[i] ?? hist?.[String(i)]) || null;

// Quantile positions of one set: lets a hump slide (not fade) from one place to another.
function quantiles(row, set) {
  const bins = row?.[set];
  if (!Array.isArray(bins) || !bins.length) return null;
  const total = bins.reduce((a, b) => a + (b || 0), 0);
  if (!(total > 0)) return null;
  const n = bins.length, w = (row.hi - row.lo) / n;
  const q = new Float64Array(Q);
  let j = 0, acc = 0;
  for (let k = 0; k < Q; k++) {
    const target = ((k + 0.5) / Q) * total;
    while (j < n - 1 && acc + (bins[j] || 0) < target) acc += bins[j++] || 0;
    const b = bins[j] || 0;
    q[k] = row.lo + (j + (b ? clamp((target - acc) / b, 0, 1) : 0.5)) * w;
  }
  return q;
}

const mean = (q) => q.reduce((a, b) => a + b, 0) / q.length;
const sd = (q) => { const m = mean(q); return Math.sqrt(q.reduce((a, b) => a + (b - m) * (b - m), 0) / q.length); };

// One layer's humps in units of its own spread, centred on the negative set, so every
// layer shares one axis and the distance between humps reads the same on each row.
// `fr` (from the original humps) keeps an edited layer on its original's axis.
function shapeOf(row, fr) {
  if (!row || !(row.hi > row.lo)) return null;
  const pos = quantiles(row, 'pos'), neg = quantiles(row, 'neg');
  if (!pos && !neg) return null;
  if (!fr) {
    const c = neg ? mean(neg) : mean(pos);
    const v = ((pos ? sd(pos) ** 2 : 0) + (neg ? sd(neg) ** 2 : 0)) / ((pos ? 1 : 0) + (neg ? 1 : 0));
    fr = { c, s: Math.sqrt(v) || (row.hi - row.lo) / 8 || 1 };
  }
  const z = (q) => q && q.map((x) => (x - fr.c) / fr.s);
  return { pos: z(pos), neg: z(neg), fr };
}

// Shared axis for all layers: the humps' bulk with a margin.
function axisOf(shapes) {
  let lo = Infinity, hi = -Infinity;
  for (const sh of shapes) {
    if (!sh) continue;
    for (const q of [sh.pos, sh.neg]) if (q) { lo = Math.min(lo, q[1]); hi = Math.max(hi, q[Q - 2]); }
  }
  if (!(hi > lo)) return [-4, 4];
  const m = Math.max(0.6, (hi - lo) * 0.06);
  return [lo - m, hi + m];
}

function mix(a, b, t) {
  if (!a) return b;
  if (!b || t >= 1) return t >= 1 ? b : a;
  if (t <= 0) return a;
  const m = (x, y) => (x && y ? x.map((v, k) => lerp(v, y[k], t)) : t < 0.5 ? x : y);
  return { pos: m(a.pos, b.pos), neg: m(a.neg, b.neg), fr: b.fr };
}

const KERNEL = (() => {
  const r = Math.ceil(SIGMA * 3), k = [];
  for (let i = -r; i <= r; i++) k.push(Math.exp(-(i * i) / (2 * SIGMA * SIGMA)));
  const sum = k.reduce((a, b) => a + b, 0);
  return k.map((v) => v / sum);
})();

// Density of a set of quantiles on the row's grid, x0..x1.
function density(q, x0, x1) {
  const raw = new Float64Array(GRID);
  if (!q) return raw;
  const f = (GRID - 1) / (x1 - x0);
  for (const x of q) {
    const p = (x - x0) * f, i = Math.floor(p), fr = p - i;
    if (i >= 0 && i < GRID) raw[i] += (1 - fr) / Q;
    if (i + 1 >= 0 && i + 1 < GRID) raw[i + 1] += fr / Q;
  }
  const out = new Float64Array(GRID), r = (KERNEL.length - 1) / 2;
  for (let i = 0; i < GRID; i++) {
    let v = 0;
    for (let k = -r; k <= r; k++) { const j = i + k; if (j >= 0 && j < GRID) v += raw[j] * KERNEL[k + r]; }
    out[i] = v;
  }
  return out;
}

// 0..1: how far apart the two sets lie (|2 AUC - 1|) from the quantiles.
function separation(sh) {
  if (!sh?.pos || !sh?.neg) return null;
  const neg = Array.from(sh.neg).sort((a, b) => a - b);
  let below = 0, j = 0;
  for (const x of Array.from(sh.pos).sort((a, b) => a - b)) {
    while (j < neg.length && neg[j] < x) j++;
    below += j;
  }
  return Math.abs((2 * below) / (Q * Q) - 1);
}

// Strength weight per layer for a direction edit: peak falls off linearly to the ends.
function weights(e, n) {
  const w = new Array(n).fill(0);
  if (!e?.layers) return w;
  const [a, b] = e.layers;
  for (let i = a; i <= b && i < n; i++) {
    if (e.peak == null) w[i] = 1;
    else {
      const span = i < e.peak ? e.peak - a + 1 : b - e.peak + 1;
      w[i] = 1 - Math.abs(i - e.peak) / span;
    }
  }
  return w;
}

/* ---------- panel ---------- */

export function mount(el, ctx) {
  const { h, icon, iconKey, toggle, fmt, key } = ctx.ui;
  const C = ctx.controls;

  const css = new URL('../../css/panel-b.css', import.meta.url).href;
  if (![...document.styleSheets].some((x) => x.href === css) && !document.querySelector(`link[href="${css}"]`)) {
    document.head.append(h('link', { rel: 'stylesheet', href: css }));
  }

  /* ----- skeleton ----- */
  const readLayer = h('span.v', '--');
  const readOrig = h('span.v', '--');
  const readArrow = h('span.arrow', { 'aria-hidden': 'true' }, '→');
  const readEdit = h('span.v', '--');
  const readout = h('span.readout.sm.pb-read', { role: 'status', 'aria-live': 'polite' },
    h('span.u', 'layer'), readLayer, h('span.u', 'apart'), readOrig, readArrow, readEdit);
  const peakKey = h('button.key.sm', { type: 'button', 'data-k': 'b-peak', 'aria-pressed': 'false' }, 'Peak');
  const srcKey = h('button.key.sm', { type: 'button', 'data-k': 'b-src', 'aria-pressed': 'false' }, 'Source');
  const measureLbl = h('span.lbl', 'Measure');
  const measure = h('button.key.sm', { type: 'button', 'data-k': 'b-measure', title: 'Measure', 'aria-label': 'Measure' }, icon('run'), measureLbl);
  const measureState = (running) => {
    const name = running ? 'Stop' : 'Measure';
    if (measureLbl.textContent === name) return;
    measureLbl.textContent = name;
    measure.title = name;
    measure.setAttribute('aria-label', name);
    measure.firstChild.replaceWith(icon(running ? 'stop' : 'run'));
  };
  const watchSlot = h('div.pb-watch');
  const errEl = h('span.err', { role: 'alert' });
  const head = h('div.pb-head', watchSlot, readout, h('span.grow'), errEl, peakKey, srcKey, measure);

  const svg = s('svg', { class: 'pb-svg', role: 'slider', tabindex: '0', 'aria-label': 'Layer', 'aria-orientation': 'vertical' });
  const plot = h('div.pb-plot', svg);
  const runEmpty = h('button.key.primary', { type: 'button', 'data-k': 'b-run' }, icon('run'), 'Run');
  const emptyEl = h('div.pb-empty', { hidden: true }, runEmpty);
  plot.append(emptyEl);
  const figure = h('div.pb-figure', head, plot);

  const ctlEl = h('div.pb-ctl');
  const tryEl = h('section.pb-try', { 'aria-label': 'Try it' }, C.tryIt(ctx));
  const side = h('div.pb-side', ctlEl, tryEl);
  const root = h('div.pb', figure, side);
  el.append(root);

  /* ----- view state ----- */
  const n0 = ctx.model.layers;
  let n = n0;
  let mode = 'none'; // probe | edit | watch | none
  let item = null; // active edit or probe item
  let probe = null; // probe item whose humps are drawn
  let probeId = null;
  let edit = null; // the active edit, if any
  let sel = 0;
  const selFor = new Map(); // item ref -> selected layer
  let watchId = null;
  let liveStrength = null;

  let orig = []; // per layer original shape
  let from = [], to = [], t = 1, anim = 0;
  let measured = false; // a result is displayed
  const cache = new Map(); // probe|edits -> hist
  let axisFrom = [-4, 4], axisTo = [-4, 4]; // shared x axis, animated with the humps
  let scale = 0; // density that fills one hump height

  /* ----- geometry and svg nodes ----- */
  let W = 0, H = 0, pitch = 16, top0 = 40, lift = 40, DX = GUTTER + 4;
  let rows = [];
  let gutterG, screenG, legendG, prog, rangeBand, loopG, hover = -1, drag = null;
  let legendParts = [];

  function layout() {
    const r = plot.getBoundingClientRect();
    W = Math.max(200, Math.round(r.width));
    H = Math.max(160, Math.round(r.height));
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    const pad = 12, head = 24;
    pitch = (H - head - pad) / (n - 1 + LIFT);
    lift = pitch * LIFT;
    top0 = head + lift;
    build();
    paint();
  }

  const baseY = (i) => top0 + i * pitch;
  const xs = () => [DX + 16, W - 18];

  function build() {
    svg.replaceChildren();
    svg.append(s('rect', { class: 'pb-screen', x: DX, y: 0, width: W - DX, height: H, rx: 3 }));
    svg.append(s('path', { class: 'pb-lip', d: `M${DX + 1} 0.5H${W - 1}` }));
    rangeBand = s('g', { class: 'pb-band' });
    screenG = s('g');
    gutterG = s('g', { class: 'pb-gutter' });
    loopG = s('g', { class: 'pb-loop' });
    legendG = s('g', { class: 'pb-legend', 'aria-hidden': 'true' });
    prog = s('rect', { class: 'pb-prog', x: DX, y: 0, width: W - DX, height: 2 });
    svg.append(rangeBand, screenG, gutterG, loopG, legendG, prog);
    rows = [];
    for (let i = 0; i < n; i++) {
      const g = s('g', { class: 'pb-row' });
      const occ = s('path', { class: 'pb-occ' });
      const pos = s('path', { class: 'pb-pos' });
      const ghost = s('path', { class: 'pb-ghost' });
      const neg = s('path', { class: 'pb-neg' });
      const negFill = s('path', { class: 'pb-negfill' });
      const base = s('line', { class: 'pb-base', x1: DX + 6, x2: W - 6, y1: baseY(i), y2: baseY(i) });
      const bar = s('rect', { class: 'pb-sepbar', x: xs()[0], y: baseY(i) - 3, height: 3, width: 0 });
      g.append(occ, negFill, pos, ghost, neg, base, bar);
      screenG.append(g);
      const cell = s('rect', { class: 'pb-cell', y: baseY(i) - pitch / 2 + 0.75, height: Math.max(2, pitch - 1.5) });
      const num = s('text', { class: 'pb-num', x: GUTTER - 30, y: baseY(i) + 4, 'text-anchor': 'end' });
      num.textContent = String(i);
      const selRect = s('rect', { class: 'pb-numsel', x: GUTTER - 52, y: baseY(i) - Math.min(9, pitch / 2), width: 26, height: Math.min(18, pitch) });
      gutterG.append(selRect, num, cell);
      rows.push({ g, occ, negFill, pos, ghost, neg, base, bar, cell, num, selRect });
    }
    // legend, top right of the screen: label widths measured after insertion
    legendParts = [['pos', 'Positive'], ['neg', 'Negative'], ['ghost', 'Original']].map(([cls, label]) => {
      const g = s('g', { class: 'pb-leg-' + cls });
      const sw = cls === 'ghost' ? s('path', { class: 'pb-ghost sw', d: 'M0 11h14' }) : s('rect', { class: `pb-${cls} sw`, x: 0.5, y: 6.5, width: 10, height: 9 });
      const tx = s('text', { class: 'pb-leg', x: 18, y: 15 });
      tx.textContent = label;
      g.append(sw, tx);
      legendG.append(g);
      return g;
    });
  }

  function placeLegend() {
    let x = W - 12;
    for (const g of legendParts.slice().reverse()) {
      if (g.style.display === 'none') continue;
      const w = 18 + (g.lastChild.getComputedTextLength?.() || 50);
      x -= w;
      g.setAttribute('transform', `translate(${x.toFixed(1)} 0)`);
      x -= 14;
    }
  }

  /* ----- painting ----- */

  function rowPath(d, y, sc, close) {
    const [x0, x1] = xs();
    const step = (x1 - x0) / (GRID - 1);
    let p = close ? `M${x0} ${y}` : '';
    for (let k = 0; k < GRID; k++) {
      const v = Math.min(d[k] / sc, 1.25) * lift;
      p += `${close || k ? 'L' : 'M'}${(x0 + k * step).toFixed(1)} ${(y - v).toFixed(1)}`;
    }
    return close ? p + `L${x1} ${y}Z` : p;
  }

  const axisNow = () => { const k = ease(t); return [lerp(axisFrom[0], axisTo[0], k), lerp(axisFrom[1], axisTo[1], k)]; };

  function rescale() {
    let m = 0;
    orig.forEach((sh, i) => {
      const b = sh || to[i];
      if (b) m = Math.max(m, ...density(b.pos, axisTo[0], axisTo[1]), ...density(b.neg, axisTo[0], axisTo[1]));
    });
    scale = m || 1;
  }

  function paintHumps() {
    const dom = axisNow();
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i], y = baseY(i);
      const tt = clamp((t * (1 + n * 0.012)) - i * 0.012, 0, 1);
      const cur = mix(from[i], to[i], ease(tt));
      if (!cur) {
        for (const p of [r.occ, r.negFill, r.pos, r.ghost, r.neg]) p.setAttribute('d', '');
        const sp = probe?.separation?.[i];
        const [x0, x1] = xs();
        r.bar.setAttribute('width', !orig.some(Boolean) && typeof sp === 'number' ? Math.max(1, sp * (x1 - x0)) : 0);
        continue;
      }
      r.bar.setAttribute('width', 0);
      const dp = density(cur.pos, dom[0], dom[1]);
      const dn = density(cur.neg, dom[0], dom[1]);
      const sc = scale;
      const top = dp.map((v, k) => Math.max(v, dn[k]));
      const showGhost = measured && orig[i];
      let dg = null;
      if (showGhost) {
        dg = density(orig[i].pos, dom[0], dom[1]);
        for (let k = 0; k < GRID; k++) top[k] = Math.max(top[k], dg[k]);
      }
      r.occ.setAttribute('d', rowPath(top, y, sc, true));
      r.pos.setAttribute('d', cur.pos ? rowPath(dp, y, sc, true) : '');
      r.neg.setAttribute('d', cur.neg ? rowPath(dn, y, sc, false) : '');
      r.negFill.setAttribute('d', cur.neg ? rowPath(dn, y, sc, true) : '');
      r.ghost.setAttribute('d', dg ? rowPath(dg, y, sc, false) : '');
    }
  }

  function paintGutter() {
    const e = edit;
    const touched = e ? C.editLayers(e, ctx.model) : null;
    const w = e?.type === 'direction' ? weights(drag ? { ...e, layers: drag.range, peak: e.peak != null ? clamp(e.peak, drag.range[0], drag.range[1]) : null } : e, n) : null;
    const strength = e?.type === 'direction' ? (liveStrength ?? e.strength ?? 1) : 1;
    const range = drag ? drag.range : touched;
    const full = 18;
    rangeBand.replaceChildren();
    if (range && mode !== 'probe') {
      const y0 = baseY(range[0]) - pitch / 2, y1 = baseY(range[1]) + pitch / 2;
      rangeBand.append(s('rect', { class: e && !e.on ? 'off' : '', x: DX, y: y0, width: W - DX, height: y1 - y0 }));
    }
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const inR = range && i >= range[0] && i <= range[1];
      let cw = 6;
      if (inR) cw = w ? 3 + (full - 3) * w[i] * clamp(strength / 2, 0.08, 1) : full;
      r.cell.setAttribute('x', GUTTER - 4 - cw);
      r.cell.setAttribute('width', cw);
      const cls = ['pb-cell'];
      if (inR) cls.push('on');
      if (e && !e.on) cls.push('off');
      if (e?.type === 'direction' && e.peak === i && inR) cls.push('peak');
      if (e?.type === 'direction' && e.source_layer === i) cls.push('src');
      r.cell.setAttribute('class', cls.join(' '));
      const showNum = i === sel || i % 6 === 0 || i === n - 1 || (range && (i === range[0] || i === range[1]));
      r.num.setAttribute('class', `pb-num${i === sel ? ' sel' : ''}${showNum ? '' : ' hid'}`);
      r.selRect.setAttribute('class', `pb-numsel${i === sel ? ' sel' : ''}`);
      r.g.setAttribute('class', `pb-row${i === sel ? ' sel' : ''}${i === hover ? ' hov' : ''}`);
      r.occ.setAttribute('class', `pb-occ${range && inR ? ' in' : ''}${e && !e.on ? ' off' : ''}`);
    }
    // loop: from the model, or from a structure edit being edited
    loopG.replaceChildren();
    let lp = ctx.model.loop;
    if (e?.type === 'structure' && e.on) lp = { start: e.loop_range?.[0] ?? lp.start, end: e.loop_range?.[1] ?? lp.end, passes: e.loop_passes ?? lp.passes };
    if (lp && lp.passes > 1 && lp.end > lp.start) {
      const y0 = baseY(lp.start) - pitch / 2 + 2, y1 = baseY(Math.min(n - 1, lp.end - 1)) + pitch / 2 - 2, x = 26;
      loopG.append(s('path', { d: `M${x + 6} ${y1}H${x}V${y0}H${x + 6}M${x + 2} ${y0 - 3}L${x + 6} ${y0}L${x + 2} ${y0 + 3}` }));
      const tx = s('text', { x: x - 5, y: (y0 + y1) / 2 + 4, 'text-anchor': 'end' });
      tx.textContent = `×${lp.passes}`;
      loopG.append(tx);
    }
    legendG.style.display = orig.some(Boolean) || measured ? '' : 'none';
    if (legendParts[2]) legendParts[2].style.display = measured ? '' : 'none';
    placeLegend();
    svg.setAttribute('aria-valuemin', 0);
    svg.setAttribute('aria-valuemax', n - 1);
    svg.setAttribute('aria-valuenow', sel);
    svg.setAttribute('aria-valuetext', `Layer ${sel}`);
  }

  function paintReadout() {
    readLayer.textContent = String(sel);
    const o = orig[sel];
    let ov = o ? separation(o) : null;
    if (ov == null && typeof probe?.separation?.[sel] === 'number') ov = probe.separation[sel];
    readOrig.textContent = fmt(ov);
    const showEdit = mode === 'edit' || mode === 'watch';
    readArrow.hidden = readEdit.hidden = !showEdit;
    readEdit.textContent = measured && to[sel] ? fmt(separation(to[sel])) : '--';
    const isDir = edit?.type === 'direction';
    peakKey.hidden = srcKey.hidden = !isDir;
    if (isDir) {
      peakKey.setAttribute('aria-pressed', String(edit.peak === sel));
      srcKey.setAttribute('aria-pressed', String(edit.source_layer === sel));
    }
    measure.hidden = !(showEdit && probeId);
  }

  function paint() {
    if (!rows.length) return;
    paintGutter();
    paintHumps();
    paintReadout();
    const nothing = !orig.some(Boolean) && !measured && !(probe?.separation?.length);
    emptyEl.hidden = !(mode === 'probe' && nothing && item && !item.gallery);
  }

  /* ----- animation ----- */

  function current() {
    return from.map((a, i) => mix(a, to[i], ease(clamp((t * (1 + n * 0.012)) - i * 0.012, 0, 1))));
  }

  function show(hist, animate) {
    const target = [];
    for (let i = 0; i < n; i++) target.push(hist ? shapeOf(rowOf(hist, i), orig[i]?.fr) || orig[i] : orig[i]);
    const axisWas = axisNow();
    from = animate ? current() : target;
    to = target;
    measured = !!hist;
    axisFrom = animate ? axisWas : null;
    axisTo = axisOf([...orig, ...target]);
    axisFrom = axisFrom || axisTo;
    rescale();
    cancelAnimationFrame(anim);
    if (!animate || reduced()) { t = 1; from = target; axisFrom = axisTo; paint(); return; }
    t = 0;
    const t0 = performance.now(), dur = 720;
    const step = (now) => {
      t = clamp((now - t0) / dur, 0, 1);
      paintHumps();
      if (t < 1) anim = requestAnimationFrame(step);
      else { from = to; axisFrom = axisTo; paintReadout(); }
    };
    paintGutter();
    paintReadout();
    anim = requestAnimationFrame(step);
  }

  function setProbe(p, id) {
    probe = p;
    probeId = id;
    orig = [];
    for (let i = 0; i < n; i++) orig.push(shapeOf(rowOf(p?.hist, i)));
    from = orig.slice();
    to = orig.slice();
    t = 1;
    measured = false;
    axisFrom = axisTo = axisOf(orig);
    rescale();
  }

  /* ----- humps job ----- */
  let job = null, token = null, timer = 0;
  const editsSig = (st) => JSON.stringify(st.edits);
  const setProgress = (f) => {
    if (!prog) return;
    plot.classList.toggle('busy', f !== null);
    measure.toggleAttribute('aria-busy', f !== null);
    measureState(f !== null);
    if (f === null) measure.style.removeProperty('--p');
    else if (f > 0) measure.style.setProperty('--p', f);
    prog.classList.toggle('known', f > 0);
    prog.style.setProperty('--p', f > 0 ? f : 0);
  };

  function schedule(ms = 450) {
    clearTimeout(timer);
    timer = setTimeout(runHumps, ms);
  }

  function stopJob() {
    clearTimeout(timer);
    token = null;
    if (job) { job.cancel(); job = null; }
    setProgress(null);
  }

  async function runHumps() {
    if (!probeId) return;
    if (job) { job.cancel(); job = null; }
    const me = (token = {});
    const pid = probeId;
    errEl.textContent = '';
    setProgress(0);
    try {
      const stack = await ctx.store.flush();
      if (token !== me) return;
      const sig = editsSig(ctx.store.get());
      const j = await ctx.jobs.start('humps', { probe_id: pid, stack }, {
        onProgress: (st) => { if (token === me) setProgress(ctx.jobs.fraction(st) ?? 0); },
      });
      if (token !== me) { j.cancel(); return; }
      job = j;
      const r = await j.promise;
      if (token !== me) return;
      cache.set(pid + '|' + sig, r?.hist);
      if (probeId === pid && r?.hist) show(r.hist, true);
    } catch (e) {
      if (token === me && !e.cancelled && e.status !== 402 && e.status !== 429) errEl.textContent = e.message;
    } finally {
      if (token === me) { job = null; token = null; setProgress(null); }
    }
  }

  /* ----- interaction ----- */

  // Row i owns the band half a pitch either side of its baseline.
  function rowFromEvent(ev) {
    const r = svg.getBoundingClientRect();
    return clamp(Math.round((ev.clientY - r.top - top0) / pitch), 0, n - 1);
  }

  function select(i) {
    sel = clamp(i, 0, n - 1);
    if (item) selFor.set(ctx.store.get().active, sel);
    paintGutter();
    paintReadout();
  }

  svg.addEventListener('pointerdown', (ev) => {
    if (!rows.length || ev.button !== 0) return;
    const i = rowFromEvent(ev);
    drag = { start: i, range: [i, i], moved: false, id: ev.pointerId };
    svg.setPointerCapture(ev.pointerId);
    svg.focus({ preventScroll: true });
  });
  svg.addEventListener('pointermove', (ev) => {
    const i = rowFromEvent(ev);
    if (!drag) {
      if (i !== hover) { hover = i; paintGutter(); }
      return;
    }
    if (i !== drag.start) drag.moved = true;
    if (drag.moved && edit?.type === 'direction') {
      drag.range = [Math.min(drag.start, i), Math.max(drag.start, i)];
      paintGutter();
    }
  });
  svg.addEventListener('pointerleave', () => { if (!drag && hover !== -1) { hover = -1; paintGutter(); } });
  const endDrag = (ev, commit) => {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (commit && d.moved && edit?.type === 'direction') {
      const [a, b] = d.range;
      const pk = edit.peak;
      const cur = edit.layers || [];
      if (a !== cur[0] || b !== cur[1]) {
        ctx.store.updateEdit(edit.id, { layers: [a, b], ...(pk != null ? { peak: clamp(pk, a, b) } : {}) });
        return;
      }
      paintGutter();
    } else if (commit) select(rowFromEvent(ev));
    else paintGutter();
  };
  svg.addEventListener('pointerup', (ev) => endDrag(ev, true));
  svg.addEventListener('pointercancel', (ev) => endDrag(ev, false));
  svg.addEventListener('keydown', (ev) => {
    const k = ev.key;
    let i = null;
    if (k === 'ArrowUp' || k === 'ArrowLeft') i = sel - 1;
    else if (k === 'ArrowDown' || k === 'ArrowRight') i = sel + 1;
    else if (k === 'PageUp') i = sel - 6;
    else if (k === 'PageDown') i = sel + 6;
    else if (k === 'Home') i = 0;
    else if (k === 'End') i = n - 1;
    if (i == null) return;
    ev.preventDefault();
    select(i);
  });

  peakKey.addEventListener('click', () => {
    if (edit?.type !== 'direction') return;
    if (edit.peak === sel) { ctx.store.updateEdit(edit.id, { peak: undefined }); return; }
    const [a, b] = edit.layers || [sel, sel];
    ctx.store.updateEdit(edit.id, { peak: sel, layers: [Math.min(a, sel), Math.max(b, sel)] });
  });
  srcKey.addEventListener('click', () => {
    if (edit?.type !== 'direction') return;
    ctx.store.updateEdit(edit.id, { source_layer: edit.source_layer === sel ? undefined : sel });
  });
  measure.addEventListener('click', () => { if (token) stopJob(); else runHumps(); });

  /* ----- controls column ----- */
  let shownSig = null, shownShape = null, local = false;
  const mark = () => { local = true; queueMicrotask(() => { local = false; }); };
  ctlEl.addEventListener('change', mark, true);
  ctlEl.addEventListener('click', mark, true);

  function renderControls(st, sig, shape, build) {
    if (sig === shownSig) return;
    const wasLocal = local && shape === shownShape;
    shownSig = sig;
    shownShape = shape;
    if (wasLocal) return;
    const focusKey = ctlEl.contains(document.activeElement) ? document.activeElement.dataset.k : null;
    ctlEl.replaceChildren(...[build()].filter(Boolean));
    if (focusKey) ctlEl.querySelector(`[data-k="${focusKey}"]`)?.focus();
  }

  function edHead(e) {
    return h('header.ed-head',
      h('span.ed-icon', icon(e.type)),
      h('h2', C.editTitle(e.type)),
      h('span.grow'),
      toggle('On', e.on, () => ctx.store.toggleEdit(e.id), { 'data-k': 'on' }));
  }

  function directionControls(st, e) {
    const up = (patch) => ctx.store.updateEdit(e.id, patch);
    const cur = () => ctx.store.get().edits.find((x) => x.id === e.id) || e;
    const strength = C.rangeNum({ label: 'Strength', value: e.strength ?? 1, min: 0, max: 2, step: 0.05, onChange: (v) => { liveStrength = null; up({ strength: v }); }, key: 'strength' });
    strength.querySelector('input[type=range]').addEventListener('input', (ev) => { liveStrength = +ev.target.value; paintGutter(); });
    const lid = 'pb-l0';
    const l0 = h('input', { type: 'number', id: lid, min: 0, max: n - 1, value: e.layers?.[0] ?? 0, 'aria-label': 'Layers start', 'data-k': 'layers0' });
    const l1 = h('input', { type: 'number', min: 0, max: n - 1, value: e.layers?.[1] ?? n - 1, 'aria-label': 'Layers end', 'data-k': 'layers1' });
    const setLayers = () => {
      let a = clamp(Math.round(+l0.value || 0), 0, n - 1), b = clamp(Math.round(+l1.value || 0), 0, n - 1);
      if (b < a) [a, b] = [b, a];
      l0.value = a; l1.value = b;
      const pk = cur().peak;
      up({ layers: [a, b], ...(pk != null ? { peak: clamp(pk, a, b) } : {}) });
    };
    l0.addEventListener('change', setLayers);
    l1.addEventListener('change', setLayers);
    return h('section.editor.pb-ed', { 'aria-label': 'Direction' }, edHead(e), h('div.ed-body',
      C.probePicker({ state: st, value: e.probe, onChange: (v) => up({ probe: v }), key: 'probe' }),
      C.segField({
        label: 'Mode', value: e.mode, options: [['remove', 'Remove'], ['strengthen', 'Strengthen'], ['link', 'Link']],
        onChange: (v) => up(v === 'link' ? { mode: v, to: cur().to || st.probes.find((p) => p.id !== cur().probe)?.id || st.gallery[0]?.id } : { mode: v, to: undefined }),
      }),
      e.mode === 'link' ? C.probePicker({ label: 'To', state: st, value: e.to, onChange: (v) => up({ to: v }), key: 'to' }) : null,
      strength,
      h('div.field.row', h('label', { for: lid }, 'Layers'), h('div.ends', l0, h('span.muted', { 'aria-hidden': 'true' }, 'to'), l1)),
      C.layerOptional({ label: 'Peak', value: e.peak, n, def: Math.round(((e.layers?.[0] ?? 0) + (e.layers?.[1] ?? n - 1)) / 2), onChange: (v) => up({ peak: v }), key: 'peak' }),
      C.layerOptional({ label: 'Source', value: e.source_layer, n, def: e.peak ?? e.layers?.[0] ?? 0, onChange: (v) => up({ source_layer: v }), key: 'source' }),
      C.checks({ label: 'Targets', options: [['attn', 'Attention'], ['mlp', 'MLP']], value: e.targets || ['attn'], onChange: (v) => up({ targets: v }) }),
      h('hr.seam'),
      C.tuneControl(ctx, e)));
  }

  function probeControls(st, p, gallery) {
    const add = h('button.key', { type: 'button', 'data-k': 'use', onclick: () => ctx.store.addEdit('direction', { probe: p.id }) }, icon('direction'), 'Add edit');
    if (gallery) {
      return h('section.editor.pb-ed', { 'aria-label': 'Gallery probe' },
        h('header.ed-head', h('span.ed-icon', icon('gallery')), h('h2', p.name || p.id), h('span.grow'), add));
    }
    const up = (patch) => ctx.store.updateProbe(p.id, patch);
    const name = h('input.title-input', { value: p.name || '', 'aria-label': 'Name', 'data-k': 'name', spellcheck: false });
    name.addEventListener('change', () => up({ name: name.value.trim() || p.name }));
    const run = key('Run', null, 'primary', { 'data-k': 'run' });
    run.addEventListener('click', () => runProbe(p, run));
    return h('section.editor.pb-ed', { 'aria-label': 'Probe' },
      h('header.ed-head', h('span.ed-icon', icon('probe')), name),
      h('div.keys.pb-pkeys', run, add),
      h('div.ed-body',
        C.promptList({ label: 'Positive', value: p.positive, onChange: (v) => up({ positive: v }), key: 'pos' }),
        C.promptList({ label: 'Negative', value: p.negative, onChange: (v) => up({ negative: v }), key: 'neg' })));
  }

  async function runProbe(p, btn) {
    errEl.textContent = '';
    const keys = [btn, runEmpty].filter((b) => b && b.isConnected);
    const go = async (prog) => {
      try {
        await ctx.store.flushProbe(p.id);
        const r = await ctx.jobs.run('probe', { probe_id: p.id }, { onProgress: (st) => { const f = ctx.jobs.fraction(st); if (f != null) prog(f); } });
        ctx.store.setProbe(p.id, { separation: r?.separation, hist: r?.hist, status: 'ready' });
      } catch (e) {
        if (!e.cancelled && e.status !== 402 && e.status !== 429) errEl.textContent = e.message;
      }
    };
    const [first, ...rest] = keys;
    rest.forEach((b) => b.setAttribute('aria-busy', 'true'));
    try { await ctx.ui.busy(first, go); } finally { rest.forEach((b) => b.removeAttribute('aria-busy')); }
  }
  runEmpty.addEventListener('click', () => {
    if (mode === 'probe' && item && !item.gallery) runProbe(item, runEmpty);
  });

  function watchPicker(st) {
    return C.probePicker({ label: 'Watch', state: st, value: watchId, onChange: (v) => { watchId = v; update(ctx.store.get()); }, key: 'watch' });
  }

  /* ----- update ----- */
  let lastActive, lastEdits, lastProbeKey, lastWatchSig;

  function probeById(st, id) {
    return st.probes.find((p) => p.id === id) || st.gallery.find((g) => g.id === id) || null;
  }

  function update(st) {
    const ref = st.active;
    const r = ctx.parseRef(ref);
    const it = C.itemFor(st, ref);
    root.hidden = false;
    item = it;
    edit = r?.kind === 'edit' ? it : null;
    let nextMode = 'none', p = null, pid = null;
    if (r && it) {
      if (r.kind === 'probe' || r.kind === 'gallery') { nextMode = 'probe'; p = it; pid = it.id; }
      else if (it.type === 'direction') { nextMode = 'edit'; pid = it.probe; p = probeById(st, pid); }
      else {
        nextMode = 'watch';
        if (!watchId || !probeById(st, watchId)) {
          const dir = st.edits.find((e) => e.type === 'direction' && probeById(st, e.probe));
          watchId = dir?.probe || st.probes.find((x) => x.hist)?.id || st.probes[0]?.id || st.gallery[0]?.id || null;
        }
        pid = watchId;
        p = probeById(st, pid);
      }
    }
    figure.hidden = nextMode === 'none';
    const sig = editsSig(st);
    const probeKey = pid + '|' + JSON.stringify(p?.hist ?? null).length + '|' + (p?.separation || []).join();
    const activeChanged = ref !== lastActive;
    const probeChanged = probeKey !== lastProbeKey || nextMode !== mode;
    const editsChanged = sig !== lastEdits;
    mode = nextMode;
    n = Math.max(1, (Array.isArray(p?.hist) && p.hist.length) || n0);

    if (activeChanged) {
      sel = selFor.get(ref) ?? null;
      liveStrength = null;
    }
    if (probeChanged || activeChanged) {
      if (probeChanged && token) stopJob();
      setProbe(p, pid);
      if (sel == null || sel >= n) {
        const sep = orig.map((o) => separation(o));
        const fromHist = sep.some((x) => x != null);
        const arr = fromHist ? sep.map((x) => x ?? -1) : (p?.separation || []);
        sel = arr.length ? arr.indexOf(Math.max(...arr)) : Math.floor(n / 2);
        if (sel < 0) sel = Math.floor(n / 2);
      }
      if (rows.length !== n) layout();
      const hit = mode !== 'probe' && cache.get(pid + '|' + sig);
      if (hit) show(hit, false);
      else paint();
      if (mode !== 'probe' && !activeChanged && pid && !hit) schedule();
    } else if (editsChanged && mode !== 'probe' && pid) {
      const hit = cache.get(pid + '|' + sig);
      if (hit) { clearTimeout(timer); if (token) stopJob(); show(hit, true); }
      else schedule();
      paint();
    } else paint();

    lastActive = ref;
    lastEdits = sig;
    lastProbeKey = probeKey;

    // header: watch picker for edits without a picture of their own
    const watchSig = mode === 'watch' ? watchId + '|' + st.probes.map((x) => x.id + x.name).join() + st.gallery.length : '';
    if (watchSig !== lastWatchSig) {
      watchSlot.replaceChildren(mode === 'watch' ? watchPicker(st) : '');
      lastWatchSig = watchSig;
    }

    // controls column
    if (!it) { renderControls(st, 'none', 'none', () => null); return; }
    const itemSig = ref + '|' + JSON.stringify(it) + '|' + (st.tune?.status || '') + (st.tune?.editId || '') + '|' + st.probes.length + st.gallery.length;
    const shape = ref + '|' + JSON.stringify([Object.keys(it).sort(), it.type, it.mode]) + '|' + (st.tune?.status || '') + (st.tune?.editId || '');
    renderControls(st, itemSig, shape, () => {
      if (mode === 'probe') return probeControls(st, it, r.kind === 'gallery');
      if (it.type === 'direction') return directionControls(st, it);
      return C.editEditor(ctx, it);
    });
  }

  const ro = new ResizeObserver(() => { if (!figure.hidden) layout(); });
  ro.observe(plot);

  return {
    update,
    destroy() {
      ro.disconnect();
      stopJob();
      cancelAnimationFrame(anim);
      el.replaceChildren();
    },
  };
}
