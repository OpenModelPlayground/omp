// Direct, drawn controls for the editors. Each builder returns an element and
// reports one onChange per committed change (release, key up, click), so every
// report is one undo step. Before reporting, a bubbling "change" event is sent so
// mountEditor treats it as a local change and does not rebuild the editor.
import { h, nextId, icon } from './ui.js';
import { loopBounds } from './models.js';

const NS = 'http://www.w3.org/2000/svg';
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const roundTo = (x, step) => {
  const d = String(step).split('.')[1]?.length || 0;
  return Number((Math.round(x / step) * step).toFixed(d));
};
const svg = (tag, attrs = {}, ...kids) => {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  for (const k of kids) el.append(k);
  return el;
};
function local(el) { el.dispatchEvent(new Event('change', { bubbles: true })); }

function row(label, control, cls = '') {
  const id = nextId('in');
  control.setAttribute('aria-labelledby', id);
  return h(`div.field.row.inst${cls ? '.' + cls : ''}`, h('span.lbl', { id }, label), control);
}

// Roving focus over a set of buttons with arrow keys (radiogroup behaviour).
function roving(group, items, onPick, { cols = 0 } = {}) {
  group.addEventListener('keydown', (e) => {
    const i = items.indexOf(document.activeElement);
    if (i < 0) return;
    const step = { ArrowRight: 1, ArrowDown: cols || 1, ArrowLeft: -1, ArrowUp: -(cols || 1), Home: -i, End: items.length - 1 - i }[e.key];
    if (step == null) return;
    e.preventDefault();
    const j = clamp(i + step, 0, items.length - 1);
    items[j].focus();
    if (onPick) onPick(j);
  });
}

/* ---------- probe tiles: each probe shows its separation curve in miniature ---------- */

function miniCurve(sep) {
  const W = 72, H = 22;
  const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'mini-curve', 'aria-hidden': 'true' });
  if (!Array.isArray(sep) || !sep.length) {
    s.append(svg('path', { d: `M2 ${H - 2}H${W - 2}`, class: 'flat' }));
    return s;
  }
  const n = sep.length, bw = W / n, top = Math.max(...sep);
  sep.forEach((v, i) => {
    const bh = Math.max(1, v * (H - 2));
    s.append(svg('rect', { x: i * bw + 0.5, y: H - bh, width: Math.max(1, bw - 1), height: bh, class: v === top ? 'top' : '' }));
  });
  return s;
}

export function probeTiles({ label = 'Probe', state, value, onChange, key, exclude }) {
  const all = [...state.probes.map((p) => ({ ...p, g: false })), ...state.gallery.map((p) => ({ ...p, g: true }))]
    .filter((p) => p.id !== exclude);
  if (value && !all.some((p) => p.id === value)) all.unshift({ id: value, name: String(value).replace(/^gallery:/, '') });
  const group = h('div.tiles', { role: 'radiogroup', 'data-k': key });
  const items = all.map((p) => {
    const on = p.id === value;
    const b = h('button.tile', {
      type: 'button', role: 'radio', 'aria-checked': String(on), tabIndex: on ? 0 : -1, 'data-v': p.id, title: p.name || p.id,
      onclick: () => pick(p.id),
    },
    h('span.tile-win', miniCurve(p.separation)),
    h('span.tile-name', p.g ? icon('gallery') : null, h('span', p.name || p.id)));
    return b;
  });
  if (!items.some((b) => b.tabIndex === 0) && items[0]) items[0].tabIndex = 0;
  group.append(...items);
  roving(group, items, (j) => pick(all[j].id));
  function pick(id) {
    if (id === value) return;
    value = id;
    for (const b of items) {
      const on = b.dataset.v === id;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    }
    local(group);
    onChange(id);
  }
  return row(label, group, 'probe-row');
}

/* ---------- pictogram picker ---------- */

const PICTO = {
  remove: '<path class="ghost" d="M6 23L34 7"/><path d="M27 6.5l7 .5-3.5 6"/><path d="M6 23L34 7"/><path class="strike" d="M13 6l14 18"/>',
  strengthen: '<path class="ghost" d="M10 21L26 12"/><path class="thick" d="M5 24L33 8"/><path class="thick" d="M25 6.5l8.5 1.5-4 7.5"/>',
  link: '<path d="M4 23H27"/><path d="M23 19l4 4-4 4"/><path class="joint" d="M14 23V9"/><path class="thick2" d="M10 9H35"/><path class="thick2" d="M31 5l4 4-4 4"/>',
  boost: '<path d="M5 25h30"/><path class="bar" d="M8 25v-6M14 25v-8M26 25v-7M32 25v-5"/><path class="bar hi" d="M20 25V5"/>',
  mute: '<path d="M5 25h30"/><path class="bar" d="M8 25v-6M14 25v-8M26 25v-7M32 25v-5"/><path class="bar lo" d="M20 25v-2"/>',
  cut: '<path d="M5 25h30"/><path class="bar" d="M8 25v-6M14 25v-8M26 25v-7M32 25v-5"/><path class="strike" d="M16.5 10.5l7 7M23.5 10.5l-7 7"/>',
};

// options: [[value, label, pictogram name]]
export function pictoPicker({ label, options, value, onChange, key }) {
  const group = h('div.pictos', { role: 'radiogroup', 'data-k': key });
  const items = options.map(([v, l, p]) => {
    const pic = svg('svg', { viewBox: '0 0 40 30', class: 'picto', 'aria-hidden': 'true' });
    pic.innerHTML = PICTO[p || v] || '';
    const on = v === value;
    return h('button.picto-key', { type: 'button', role: 'radio', 'aria-checked': String(on), tabIndex: on ? 0 : -1, 'data-v': v, onclick: () => pick(v) }, pic, h('span', l));
  });
  if (!items.some((b) => b.tabIndex === 0)) items[0].tabIndex = 0;
  group.append(...items);
  roving(group, items, (j) => pick(options[j][0]));
  function pick(v) {
    if (v === value) return;
    value = v;
    for (const b of items) {
      const on = b.dataset.v === v;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    }
    local(group);
    onChange(v);
  }
  const f = row(label, group, 'picto-row');
  f.set = (v) => { value = null; pick(v); };
  return f;
}

/* ---------- fader: a weighted cap on a slotted track with a live readout ---------- */

export function fader({ label, value, min = 0, max = 1, step = 0.05, ticks, onChange, key, disabled = false, digits }) {
  const dig = digits ?? (String(step).split('.')[1]?.length || 0);
  const fill = h('span.fd-fill');
  const cap = h('span.fd-cap', { role: 'slider', tabIndex: disabled ? -1 : 0, 'aria-valuemin': min, 'aria-valuemax': max, 'aria-label': label });
  const slot = h('span.fd-slot', fill);
  const tickEl = h('span.fd-ticks', { 'aria-hidden': 'true' });
  for (const t of ticks || [min, (min + max) / 2, max]) {
    tickEl.append(h('span', { style: { left: `${((t - min) / (max - min)) * 100}%` } }, String(t)));
  }
  const track = h('span.fd-track', slot, cap);
  const num = h('input.fd-num', { type: 'number', min, max, step, value: Number(value).toFixed(dig), 'data-k': key, 'aria-label': label, disabled });
  const box = h('div.fader', { class: disabled ? 'disabled' : '' }, h('div.fd-body', track, tickEl), h('label.fd-read.readout', num));
  let cur = value;
  const show = (v) => {
    const p = (v - min) / (max - min);
    box.style.setProperty('--p', p);
    cap.setAttribute('aria-valuenow', v);
    cap.setAttribute('aria-valuetext', v.toFixed(dig));
    if (document.activeElement !== num) num.value = v.toFixed(dig);
  };
  show(cur);
  function commit(v) {
    v = clamp(roundTo(v, step), min, max);
    cur = v;
    show(v);
    num.value = v.toFixed(dig);
    if (v === value) return;
    value = v;
    local(box);
    onChange(v);
  }
  const at = (e) => {
    const r = track.getBoundingClientRect();
    return min + clamp((e.clientX - r.left) / r.width, 0, 1) * (max - min);
  };
  let drag = false;
  track.addEventListener('pointerdown', (e) => {
    if (box.classList.contains('disabled')) return;
    e.preventDefault();
    drag = true;
    track.setPointerCapture(e.pointerId);
    cur = clamp(roundTo(at(e), step), min, max);
    show(cur);
    cap.focus({ preventScroll: true });
  });
  track.addEventListener('pointermove', (e) => { if (drag) { cur = clamp(roundTo(at(e), step), min, max); show(cur); } });
  track.addEventListener('pointerup', () => { if (drag) { drag = false; commit(cur); } });
  cap.addEventListener('keydown', (e) => {
    const big = (max - min) / 10;
    const d = { ArrowRight: step, ArrowUp: step, ArrowLeft: -step, ArrowDown: -step, PageUp: big, PageDown: -big }[e.key];
    if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); cur = e.key === 'Home' ? min : max; show(cur); return; }
    if (d == null) return;
    e.preventDefault();
    cur = clamp(roundTo(cur + d, step), min, max);
    show(cur);
  });
  cap.addEventListener('keyup', (e) => { if (/^(Arrow|Page|Home|End)/.test(e.key)) commit(cur); });
  num.addEventListener('change', (e) => {
    e.stopPropagation();
    const v = Number(num.value);
    if (Number.isNaN(v)) { num.value = cur.toFixed(dig); return; }
    commit(v);
  });
  const f = row(label, box, 'fader-row');
  f.setDisabled = (d) => {
    box.classList.toggle('disabled', d);
    num.disabled = d;
    cap.tabIndex = d ? -1 : 0;
  };
  return f;
}

/* ---------- layer strip with the falloff envelope, peak and source handles ---------- */

// opts: {n, value: [a, b], peak, source, onChange([a,b]), onPeak(x|undefined), onSource(x|undefined)}
export function layerStrip({ label = 'Layers', n, value, peak, source, onChange, onPeak, onSource, key = 'layers' }) {
  let [a, b] = value || [0, n - 1];
  const W = n * 10, H = 30;
  const env = svg('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', class: 'ls-env', 'aria-hidden': 'true' });
  const envFill = svg('path', { class: 'fill' });
  const envLine = svg('path', { class: 'line' });
  env.append(envFill, envLine);
  const peakKnob = h('span.ls-peak', { role: 'slider', tabIndex: 0, 'aria-label': 'Peak', 'aria-valuemin': 0, 'aria-valuemax': n - 1, title: 'Peak' });
  const envBox = h('div.ls-envbox', env, peakKnob);
  const cells = [];
  const scale = h('div.scale.ls-scale', { 'aria-hidden': 'true' });
  scale.style.setProperty('--n', n);
  for (let i = 0; i < n; i++) { const c = h('i'); cells.push(c); scale.append(c); }
  const srcPin = h('span.ls-src', { role: 'slider', tabIndex: 0, 'aria-label': 'Source layer', 'aria-valuemin': 0, 'aria-valuemax': n - 1, title: 'Source layer' }, h('span.ls-src-tag', 'S'));
  const rail = h('div.ls-rail', srcPin);
  const ticks = h('div.ticks', { 'aria-hidden': 'true' });
  ticks.style.setProperty('--n', n);
  for (let i = 0; i < n; i++) ticks.append(h('span', i % 6 === 0 || i === n - 1 ? String(i) : ''));

  const id = nextId('ls');
  const from = h('input', { type: 'number', id, min: 0, max: n - 1, value: a, 'aria-label': `${label} start`, 'data-k': key + '0' });
  const to = h('input', { type: 'number', min: 0, max: n - 1, value: b, 'aria-label': `${label} end`, 'data-k': key + '1' });
  const chip = (name, k, val, on) => {
    const inp = h('input', { type: 'number', min: 0, max: n - 1, value: val ?? '', 'aria-label': name, 'data-k': k, hidden: val == null });
    const t = h('button.chip', { type: 'button', 'aria-pressed': String(val != null), onclick: on }, name);
    return { el: h('span.chip-pair', t, inp), t, inp };
  };
  const pk = chip('Peak', 'peak', peak, () => setPeak(peak == null ? Math.round((a + b) / 2) : undefined, true));
  const sc = chip('Source', 'source', source, () => setSource(source == null ? (peak ?? a) : undefined, true));
  const box = h('div.lstrip', envBox, scale, ticks, rail,
    h('div.ls-keys', h('span.ends', from, h('span.muted', { 'aria-hidden': 'true' }, 'to'), to), pk.el, sc.el));

  function paint(x = a, y = b, p = peak, s = source) {
    cells.forEach((c, i) => {
      c.classList.toggle('on', i >= x && i <= y);
      c.classList.toggle('peak', p != null && i === p);
      c.classList.toggle('src', s != null && i === s);
    });
    const L = x * 10, R = (y + 1) * 10;
    let d;
    if (p == null) d = `M${L} ${H}V4H${R}V${H}`;
    else d = `M${L} ${H - 2}L${(p + 0.5) * 10} 4L${R} ${H - 2}`;
    envLine.setAttribute('d', d);
    envFill.setAttribute('d', p == null ? d + 'Z' : `${d}V${H}H${L}Z`);
    peakKnob.hidden = p == null;
    if (p != null) {
      peakKnob.style.left = `${((p + 0.5) / n) * 100}%`;
      peakKnob.setAttribute('aria-valuenow', p);
    }
    srcPin.hidden = s == null;
    rail.hidden = s == null;
    if (s != null) {
      srcPin.style.left = `${((s + 0.5) / n) * 100}%`;
      srcPin.setAttribute('aria-valuenow', s);
    }
  }
  paint();

  function emit() { local(box); }
  function setRange(x, y) {
    x = clamp(Math.round(x), 0, n - 1);
    y = clamp(Math.round(y), 0, n - 1);
    if (y < x) [x, y] = [y, x];
    from.value = x; to.value = y;
    if (x === a && y === b) { paint(); return; }
    a = x; b = y;
    if (peak != null) peak = clamp(peak, a, b);
    paint();
    emit();
    onChange([a, b]);
  }
  function setPeak(p, structural) {
    if (p != null) p = clamp(Math.round(p), a, b);
    pk.t.setAttribute('aria-pressed', String(p != null));
    pk.inp.hidden = p == null;
    if (p != null) pk.inp.value = p;
    if (p === peak) { paint(); return; }
    peak = p;
    paint();
    if (!structural) emit();
    onPeak(p);
  }
  function setSource(s, structural) {
    if (s != null) s = clamp(Math.round(s), 0, n - 1);
    sc.t.setAttribute('aria-pressed', String(s != null));
    sc.inp.hidden = s == null;
    if (s != null) sc.inp.value = s;
    if (s === source) { paint(); return; }
    source = s;
    paint();
    if (!structural) emit();
    onSource(s);
  }

  from.addEventListener('change', (e) => { e.stopPropagation(); setRange(+from.value, +to.value); });
  to.addEventListener('change', (e) => { e.stopPropagation(); setRange(+from.value, +to.value); });
  pk.inp.addEventListener('change', (e) => { e.stopPropagation(); setPeak(+pk.inp.value); });
  sc.inp.addEventListener('change', (e) => { e.stopPropagation(); setSource(+sc.inp.value); });

  const cellAt = (e, el) => {
    const r = el.getBoundingClientRect();
    return clamp(Math.floor(((e.clientX - r.left) / r.width) * n), 0, n - 1);
  };
  // Drag on the strip selects the range.
  let s0 = null, s1 = null;
  scale.addEventListener('pointerdown', (e) => { s0 = s1 = cellAt(e, scale); scale.setPointerCapture(e.pointerId); paint(s0, s0, null, source); });
  scale.addEventListener('pointermove', (e) => { if (s0 != null) { s1 = cellAt(e, scale); paint(Math.min(s0, s1), Math.max(s0, s1), null, source); } });
  scale.addEventListener('pointerup', () => { if (s0 == null) return; const x = s0; s0 = null; setRange(Math.min(x, s1), Math.max(x, s1)); });
  // Drag a handle, or press on its lane, to move it.
  function handleDrag(lane, knob, get, set, enabled) {
    let on = false, v = null;
    const move = (e) => { v = cellAt(e, lane); if (knob === peakKnob) v = clamp(v, a, b); paint(a, b, knob === peakKnob ? v : peak, knob === srcPin ? v : source); };
    lane.addEventListener('pointerdown', (e) => {
      if (!enabled()) return;
      e.preventDefault();
      on = true;
      lane.setPointerCapture(e.pointerId);
      move(e);
    });
    lane.addEventListener('pointermove', (e) => { if (on) move(e); });
    lane.addEventListener('pointerup', () => { if (!on) return; on = false; set(v); knob.focus({ preventScroll: true }); });
    let kv = null;
    knob.addEventListener('keydown', (e) => {
      const d = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
      if (d == null) return;
      e.preventDefault();
      kv = clamp((kv ?? get()) + d, knob === peakKnob ? a : 0, knob === peakKnob ? b : n - 1);
      paint(a, b, knob === peakKnob ? kv : peak, knob === srcPin ? kv : source);
    });
    knob.addEventListener('keyup', () => { if (kv != null) { const x = kv; kv = null; set(x); } });
  }
  handleDrag(envBox, peakKnob, () => peak, (v) => setPeak(v), () => peak != null);
  handleDrag(rail, srcPin, () => source, (v) => setSource(v), () => true);

  return row(label, box, 'strip-row');
}

/* ---------- targets: the two blocks of a decoder layer, each a switch ---------- */

export function targetBlocks({ label = 'Targets', value, onChange, key = 'targets' }) {
  const set = new Set(value || ['attn']);
  const blocks = [['attn', 'Attention'], ['mlp', 'MLP']].map(([v, l]) =>
    h('button.tblock', { type: 'button', 'aria-pressed': String(set.has(v)), 'data-v': v, onclick: () => flip(v) }, l));
  const el = h('div.tdiagram', { role: 'group', 'data-k': key },
    h('span.td-wire', { 'aria-hidden': 'true' }), blocks[0], h('span.td-wire', { 'aria-hidden': 'true' }), blocks[1], h('span.td-wire', { 'aria-hidden': 'true' }));
  function flip(v) {
    if (set.has(v) && set.size === 1) return;
    set.has(v) ? set.delete(v) : set.add(v);
    for (const b of blocks) b.setAttribute('aria-pressed', String(set.has(b.dataset.v)));
    local(el);
    onChange(['attn', 'mlp'].filter((x) => set.has(x)));
  }
  return row(label, el, 'target-row');
}

/* ---------- experts as a grid of cells ---------- */

export function expertGrid({ label = 'Experts', n, cols = 16, value, onChange, key = 'experts-grid' }) {
  const set = new Set(value || []);
  const cells = [];
  const grid = h('div.xgrid', { role: 'group', 'data-k': key });
  grid.style.setProperty('--cols', cols);
  for (let i = 0; i < n; i++) {
    const c = h('button.xcell', { type: 'button', tabIndex: i === (value?.[0] ?? 0) ? 0 : -1, 'aria-pressed': String(set.has(i)), 'aria-label': `Expert ${i}`, title: String(i), 'data-i': i });
    cells.push(c);
    grid.append(c);
  }
  const rowsLbl = h('div.xrows', { 'aria-hidden': 'true' });
  for (let r = 0; r < Math.ceil(n / cols); r++) rowsLbl.append(h('span', String(r * cols)));
  const count = h('span.readout.sm.xcount', h('span.v', String(set.size)));
  const box = h('div.xbox', h('div.xwrap', rowsLbl, grid), count);
  const paint = () => {
    for (const c of cells) c.setAttribute('aria-pressed', String(set.has(+c.dataset.i)));
    count.firstChild.textContent = String(set.size);
  };
  const emit = () => { paint(); local(box); onChange([...set].sort((x, y) => x - y)); };
  let mode = null, touched = false;
  grid.addEventListener('pointerdown', (e) => {
    const c = e.target.closest('.xcell');
    if (!c) return;
    e.preventDefault();
    const i = +c.dataset.i;
    mode = !set.has(i);
    mode ? set.add(i) : set.delete(i);
    touched = true;
    paint();
    grid.setPointerCapture(e.pointerId);
    c.focus({ preventScroll: true });
  });
  grid.addEventListener('pointermove', (e) => {
    if (mode == null) return;
    const el = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('.xcell');
    if (!el || !grid.contains(el)) return;
    const i = +el.dataset.i;
    if (mode ? !set.has(i) : set.has(i)) { mode ? set.add(i) : set.delete(i); paint(); }
  });
  grid.addEventListener('pointerup', () => { if (mode == null) return; mode = null; if (touched) emit(); touched = false; });
  grid.addEventListener('keydown', (e) => {
    const i = cells.indexOf(document.activeElement);
    if (i < 0) return;
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      set.has(i) ? set.delete(i) : set.add(i);
      emit();
      return;
    }
    const d = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols, ArrowUp: -cols }[e.key];
    if (d == null) return;
    e.preventDefault();
    const j = clamp(i + d, 0, n - 1);
    cells[i].tabIndex = -1;
    cells[j].tabIndex = 0;
    cells[j].focus();
  });
  grid.addEventListener('click', (e) => e.preventDefault());
  const f = row(label, box, 'xgrid-row');
  f.set = (list) => { set.clear(); for (const x of list) set.add(x); paint(); };
  return f;
}

/* ---------- structure: the loop drawn over the layer blocks ---------- */

// passes / range may be undefined (model default). onPasses(x|undefined), onRange([s,e]|undefined)
export function loopDiagram({ model, passes, range, onPasses, onRange }) {
  const n = model.layers, blk = model.block;
  const bounds = loopBounds(model);
  const nb = bounds.length - 1;
  const def = { passes: model.loop.passes, range: [model.loop.start, model.loop.end] };
  let P = passes, Rg = range;
  const eff = () => ({ p: P ?? def.passes, r: Rg ?? def.range });
  const W = n * 10, H = 46;
  const arcs = svg('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', class: 'loop-arcs', 'aria-hidden': 'true' });
  const blocks = [];
  const strip = h('div.loop-blocks', { role: 'group', 'aria-label': 'Loop range' });
  strip.style.setProperty('--nb', nb);
  for (let i = 0; i < nb; i++) {
    const cellsIn = h('span.loop-cells', { 'aria-hidden': 'true' });
    for (let j = 0; j < blk; j++) cellsIn.append(h('i'));
    const b = h('button.loop-block', { type: 'button', 'data-b': i, 'aria-label': `Layers ${bounds[i]} to ${bounds[i + 1] - 1}`, tabIndex: i ? -1 : 0 }, cellsIn);
    blocks.push(b);
    strip.append(b);
  }
  const ticks = h('div.loop-ticks', { 'aria-hidden': 'true' });
  for (const x of bounds) ticks.append(h('span', { style: { left: `${(x / n) * 100}%` } }, String(x)));
  const passKeys = [1, 2, 3].slice(0, Math.max(def.passes, 3)).map((x) =>
    h('button.pass', { type: 'button', role: 'radio', 'data-v': x, onclick: () => setPasses(x) }, `${x}`));
  const passes_ = h('div.passes', { role: 'radiogroup', 'aria-label': 'Passes' }, h('span.lbl', 'Passes'), ...passKeys);
  const reset = h('button.key.text.sm', { type: 'button', onclick: () => { P = undefined; Rg = undefined; paint(); local(box); onPasses(undefined); onRange(undefined); } }, 'Default');
  const box = h('div.loop', h('div.loop-draw', arcs, strip, ticks), h('div.loop-keys', passes_, reset));

  function paint(sel) {
    const { p, r } = eff();
    const [s, e] = sel || r;
    const bs = bounds.indexOf(s), be = bounds.indexOf(e);
    blocks.forEach((b, i) => b.setAttribute('aria-pressed', String(i >= bs && i < be)));
    box.classList.toggle('is-default', P == null && Rg == null);
    passKeys.forEach((k) => { k.setAttribute('aria-checked', String(+k.dataset.v === p)); k.tabIndex = +k.dataset.v === p ? 0 : -1; });
    reset.hidden = P == null && Rg == null;
    arcs.replaceChildren();
    const L = s * 10, R = e * 10;
    for (let k = 1; k < p; k++) {
      const top = H - 6 - k * 14;
      arcs.append(svg('path', { d: `M${R - 4} ${H}V${top + 6}Q${R - 4} ${top} ${R - 12} ${top}H${L + 12}Q${L + 4} ${top} ${L + 4} ${top + 6}V${H}`, class: 'arc' }));
      arcs.append(svg('path', { d: `M${L - 1} ${H - 9}L${L + 4} ${H - 1}L${L + 9} ${H - 9}`, class: 'arc head' }));
    }
  }
  function setPasses(x) {
    if (x === eff().p && P != null) return;
    P = x;
    paint();
    local(box);
    onPasses(x);
  }
  function setRange(i, j) {
    const r = [bounds[Math.min(i, j)], bounds[Math.max(i, j) + 1]];
    Rg = r;
    paint();
    local(box);
    onRange(r);
  }
  let d0 = null, d1 = null;
  const blockAt = (e) => {
    const r = strip.getBoundingClientRect();
    return clamp(Math.floor(((e.clientX - r.left) / r.width) * nb), 0, nb - 1);
  };
  strip.addEventListener('pointerdown', (e) => { e.preventDefault(); d0 = d1 = blockAt(e); strip.setPointerCapture(e.pointerId); paint([bounds[d0], bounds[d0 + 1]]); });
  strip.addEventListener('pointermove', (e) => { if (d0 != null) { d1 = blockAt(e); paint([bounds[Math.min(d0, d1)], bounds[Math.max(d0, d1) + 1]]); } });
  strip.addEventListener('pointerup', () => { if (d0 == null) return; const x = d0; d0 = null; setRange(x, d1); });
  strip.addEventListener('keydown', (e) => {
    const i = blocks.indexOf(document.activeElement);
    if (i < 0) return;
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      const { r } = eff();
      const bs = bounds.indexOf(r[0]), be = bounds.indexOf(r[1]) - 1;
      if (e.shiftKey) setRange(Math.min(bs, i), Math.max(be, i));
      else setRange(i, i);
      return;
    }
    const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (d == null) return;
    e.preventDefault();
    const j = clamp(i + d, 0, nb - 1);
    blocks[i].tabIndex = -1; blocks[j].tabIndex = 0; blocks[j].focus();
  });
  roving(passes_, passKeys, (j) => setPasses(+passKeys[j].dataset.v));
  paint();
  return row('Loop', box, 'loop-row');
}

/* ---------- experts per token: a row of cells, filled up to the count ---------- */

export function countCells({ label, max, value, def, onChange, key }) {
  let v = value;
  const items = [];
  const group = h('div.ccells', { role: 'radiogroup', 'data-k': key });
  for (let i = 1; i <= max; i++) {
    const c = h('button.ccell', { type: 'button', role: 'radio', 'aria-label': String(i), 'data-v': i, onclick: () => pick(i) }, h('span', String(i)));
    items.push(c);
    group.append(c);
  }
  const reset = h('button.key.text.sm', { type: 'button', onclick: () => { v = undefined; paint(); local(group); onChange(undefined); } }, 'Default');
  const box = h('div.ccount', group, reset);
  function paint() {
    const e = v ?? def;
    box.classList.toggle('is-default', v == null);
    items.forEach((c, i) => {
      c.classList.toggle('on', i + 1 <= e);
      c.setAttribute('aria-checked', String(i + 1 === e));
      c.tabIndex = i + 1 === e ? 0 : -1;
    });
    reset.hidden = v == null;
  }
  function pick(i) {
    if (i === v) return;
    v = i;
    paint();
    local(group);
    onChange(i);
  }
  roving(group, items, (j) => pick(j + 1));
  paint();
  return row(label, box, 'count-row');
}

/* ---------- merge: a crossfader between two model names ---------- */

// value 0 keeps this model (cap at the left end), 1 takes the other (right end).
export function blendBar({ label = 'Ratio', left, right, value, onChange, key, disabled = false, onPickRight }) {
  const cap = h('span.bl-cap', { role: 'slider', tabIndex: disabled ? -1 : 0, 'aria-label': label, 'aria-valuemin': 0, 'aria-valuemax': 1 });
  const track = h('span.bl-track', h('span.bl-a'), h('span.bl-b'), cap);
  const pa = h('span.bl-pct'), pb = h('span.bl-pct');
  const num = h('input.fd-num', { type: 'number', min: 0, max: 1, step: 0.05, value: Number(value).toFixed(2), 'data-k': key, 'aria-label': label, disabled });
  const rightName = onPickRight
    ? h('button.bl-name.pick', { type: 'button', onclick: (e) => onPickRight(e.currentTarget) }, right, icon('chevron'))
    : h('span.bl-name', right);
  const box = h('div.blend', { class: disabled ? 'disabled' : '' },
    h('div.bl-ends', h('span.bl-side', h('span.bl-name', left), pa), h('span.bl-side.r', pb, rightName)),
    track,
    h('label.fd-read.readout', num));
  let cur = value;
  const show = (v) => {
    box.style.setProperty('--p', v);
    pa.textContent = `${Math.round((1 - v) * 100)}%`;
    pb.textContent = `${Math.round(v * 100)}%`;
    cap.setAttribute('aria-valuenow', v);
    cap.setAttribute('aria-valuetext', `${Math.round(v * 100)} percent ${right}`);
    if (document.activeElement !== num) num.value = v.toFixed(2);
  };
  show(cur);
  function commit(v) {
    v = clamp(roundTo(v, 0.05), 0, 1);
    cur = v; show(v); num.value = v.toFixed(2);
    if (v === value) return;
    value = v;
    local(box);
    onChange(v);
  }
  const at = (e) => { const r = track.getBoundingClientRect(); return clamp((e.clientX - r.left) / r.width, 0, 1); };
  let drag = false;
  track.addEventListener('pointerdown', (e) => {
    if (box.classList.contains('disabled')) return;
    e.preventDefault(); drag = true; track.setPointerCapture(e.pointerId);
    cur = clamp(roundTo(at(e), 0.05), 0, 1); show(cur); cap.focus({ preventScroll: true });
  });
  track.addEventListener('pointermove', (e) => { if (drag) { cur = clamp(roundTo(at(e), 0.05), 0, 1); show(cur); } });
  track.addEventListener('pointerup', () => { if (drag) { drag = false; commit(cur); } });
  cap.addEventListener('keydown', (e) => {
    const d = { ArrowRight: 0.05, ArrowUp: 0.05, ArrowLeft: -0.05, ArrowDown: -0.05, PageUp: 0.25, PageDown: -0.25 }[e.key];
    if (d == null) return;
    e.preventDefault(); cur = clamp(roundTo(cur + d, 0.05), 0, 1); show(cur);
  });
  cap.addEventListener('keyup', (e) => { if (/^(Arrow|Page)/.test(e.key)) commit(cur); });
  num.addEventListener('change', (e) => { e.stopPropagation(); const v = Number(num.value); if (Number.isNaN(v)) { show(cur); return; } commit(v); });
  return row(label, box, 'blend-row');
}

// An optional instrument: a switch in the label column turns it on; off shows it dimmed at a fallback.
export function optionalInst({ label, present, onToggle, build }) {
  const id = nextId('oi');
  const sw = h('button.chip', { type: 'button', 'aria-pressed': String(present), id, 'data-k': 'opt-' + label, onclick: () => onToggle(!present) }, label);
  const inner = build(!present);
  const ctl = inner.lastElementChild || inner;
  const f = h('div.field.row.inst.opt-inst', { class: present ? '' : 'absent' }, h('span.lbl', sw), ctl);
  return f;
}

/* ---------- choice questions: rows of question, options and the correct one ---------- */

const pickText = (x) => (typeof x === 'string' ? x : String(x ?? ''));
export function normChoice(x) {
  if (!x || typeof x !== 'object') return null;
  const question = pickText(x.question ?? x.prompt ?? x.q ?? x.text ?? '');
  let options = x.options ?? x.choices ?? x.answers ?? [];
  if (!Array.isArray(options)) options = Object.values(options);
  options = options.map(pickText);
  let answer = x.answer ?? x.correct ?? x.label ?? 0;
  if (typeof answer === 'string') {
    const i = options.indexOf(answer);
    answer = i >= 0 ? i : /^[A-Z]$/i.test(answer) ? answer.toUpperCase().charCodeAt(0) - 65 : 0;
  }
  return { question, options: options.length ? options : ['', ''], answer: clamp(+answer || 0, 0, Math.max(0, options.length - 1)) };
}

export function parseChoices(text) {
  text = text.trim();
  if (!text) return [];
  try {
    const v = JSON.parse(text);
    const arr = Array.isArray(v) ? v : [v];
    return arr.map(normChoice).filter(Boolean);
  } catch { /* lines */ }
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { const c = normChoice(JSON.parse(line)); if (c) out.push(c); } catch { return null; }
  }
  return out;
}

export function choiceList({ value, onChange }) {
  let items = (value || []).map(normChoice).filter(Boolean);
  const list = h('ol.qlist');
  const count = h('span.count');
  const emit = () => { count.textContent = String(items.length); local(list); onChange(items.map((x) => ({ ...x, options: [...x.options] }))); };

  function qRow(q, qi) {
    const name = nextId('q');
    const opts = h('div.qopts');
    const drawOpts = () => {
      opts.replaceChildren(...q.options.map((o, oi) => {
        const inp = h('input', { value: o, 'aria-label': `Option ${oi + 1}`, spellcheck: false, 'data-k': `q${qi}o${oi}` });
        inp.addEventListener('change', (e) => { e.stopPropagation(); q.options[oi] = inp.value; emit(); });
        const r = h('input', { type: 'radio', name, checked: q.answer === oi, 'aria-label': `Correct: option ${oi + 1}` });
        r.addEventListener('change', (e) => { e.stopPropagation(); q.answer = oi; drawOpts(); emit(); });
        const del = q.options.length > 2 ? h('button.key.icon.sm', { type: 'button', title: 'Remove option', 'aria-label': 'Remove option', onclick: () => { q.options.splice(oi, 1); q.answer = clamp(q.answer > oi ? q.answer - 1 : q.answer, 0, q.options.length - 1); drawOpts(); emit(); } }, icon('close')) : null;
        return h('label.qopt', { class: q.answer === oi ? 'right' : '' }, r, h('span.qmark', { 'aria-hidden': 'true' }, String.fromCharCode(65 + oi)), inp, del);
      }), h('button.key.text.sm', { type: 'button', onclick: () => { q.options.push(''); drawOpts(); emit(); opts.querySelectorAll('input:not([type=radio])')[q.options.length - 1]?.focus(); } }, icon('plus'), 'Option'));
    };
    drawOpts();
    const qt = h('textarea', { rows: 1, value: q.question, 'aria-label': `Question ${qi + 1}`, spellcheck: true, 'data-k': `q${qi}` });
    qt.addEventListener('change', (e) => { e.stopPropagation(); q.question = qt.value; emit(); });
    return h('li.qrow',
      h('span.qnum', String(qi + 1)),
      h('div.qbody', qt, opts),
      h('button.key.icon', { type: 'button', title: 'Remove question', 'aria-label': `Remove question ${qi + 1}`, onclick: () => { items.splice(qi, 1); draw(); emit(); } }, icon('trash')));
  }
  function draw() {
    list.replaceChildren(...items.map(qRow));
    count.textContent = String(items.length);
  }
  draw();
  const addQ = h('button.key', { type: 'button', onclick: () => { items.push({ question: '', options: ['', ''], answer: 0 }); draw(); emit(); list.lastChild?.querySelector('textarea')?.focus(); } }, icon('plus'), 'Question');
  const err = h('span.err', { role: 'alert' });
  async function addText(t) {
    const got = parseChoices(t);
    if (!got || !got.length) { err.textContent = 'Not JSON'; return; }
    err.textContent = '';
    items.push(...got);
    draw();
    emit();
  }
  const pick = h('input', { type: 'file', accept: '.json,.jsonl,application/json', multiple: true, class: 'sr', tabIndex: -1 });
  pick.addEventListener('change', async (e) => { e.stopPropagation(); for (const f of pick.files) await addText(await f.text()); pick.value = ''; });
  const file = h('button.key.text.sm', { type: 'button', title: 'Load file', 'aria-label': 'Load file', onclick: () => pick.click() }, icon('export'), 'File');
  const box = h('div.field.choices', h('div.lbl-row', h('span.lbl', 'Questions'), count, h('span.grow'), file, pick), list, h('div.keys', addQ, err));
  box.addEventListener('dragover', (e) => { e.preventDefault(); box.classList.add('drop'); });
  box.addEventListener('dragleave', () => box.classList.remove('drop'));
  box.addEventListener('drop', async (e) => {
    e.preventDefault();
    box.classList.remove('drop');
    for (const f of e.dataTransfer.files) await addText(await f.text());
    if (!e.dataTransfer.files.length) { const t = e.dataTransfer.getData('text/plain'); if (t) addText(t); }
  });
  box.addEventListener('paste', (e) => {
    if (e.target.closest('input, textarea')) {
      const t = e.clipboardData?.getData('text/plain') || '';
      if (!/^\s*[[{]/.test(t)) return;
    }
    const t = e.clipboardData?.getData('text/plain') || '';
    if (/^\s*[[{]/.test(t)) { e.preventDefault(); addText(t); }
  });
  return box;
}
