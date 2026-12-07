// Primitive editor controls shared by every main-panel variant.
// Each builder returns an element; changes are reported once per committed change
// (slider release, number change), so every report is one undo step.
import { h, field, nextId, toggle, seg, parsePrompts, icon } from './ui.js';
import { loopBounds } from './models.js';

// Drawn instruments (probe tiles, pictograms, fader, layer strip, blocks, grids, crossfader).
export * from './instruments.js';

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const round = (x, step) => {
  const d = String(step).split('.')[1]?.length || 0;
  return Number((Math.round(x / step) * step).toFixed(d));
};

// Slider plus number box.
export function rangeNum({ label, value, min = 0, max = 1, step = 0.05, onChange, disabled = false, key }) {
  const id = nextId('r');
  const num = h('input', { type: 'number', id, min, max, step, value, disabled, 'data-k': key });
  const sl = h('input', { type: 'range', min, max, step, value, disabled, 'aria-label': label, tabIndex: -1 });
  sl.addEventListener('input', () => { num.value = sl.value; });
  sl.addEventListener('change', () => commit(sl.value));
  num.addEventListener('change', () => commit(num.value));
  function commit(v) {
    const x = clamp(round(Number(v), step), min, max);
    if (Number.isNaN(x)) { num.value = value; return; }
    num.value = sl.value = x;
    value = x;
    onChange(x);
  }
  const wrap = h('div.range', sl, num);
  const f = h('div.field.row', h('label', { for: id }, label), wrap);
  f.setDisabled = (d) => { num.disabled = sl.disabled = d; };
  return f;
}

// Optional control: a switch that adds or removes the field; the control shows when on.
export function optional({ label, present, onToggle, build }) {
  const slot = h('div.opt-body');
  const sw = toggle(null, present, (on) => onToggle(on), { 'aria-label': label, 'data-k': 'opt-' + label });
  const f = h('div.field.row.opt', h('span.lbl', label), h('div.opt-row', sw, slot));
  if (present) slot.append(build());
  return f;
}

// Layer range on the 24-cell scale. value = [start, end] inclusive.
export function layerRange({ label, value, n, onChange, peak, key }) {
  let [a, b] = value || [0, n - 1];
  const cells = [];
  const scale = h('div.scale', { style: { '--n': n }, 'aria-hidden': 'true' });
  for (let i = 0; i < n; i++) {
    const c = h('i', { 'data-i': i });
    cells.push(c);
    scale.append(c);
  }
  const ticks = h('div.ticks', { style: { '--n': n }, 'aria-hidden': 'true' });
  for (let i = 0; i < n; i++) ticks.append(h('span', i % 6 === 0 || i === n - 1 ? String(i) : ''));
  const id = nextId('lr');
  const from = h('input', { type: 'number', id, min: 0, max: n - 1, value: a, 'aria-label': `${label} start`, 'data-k': key && key + '0' });
  const to = h('input', { type: 'number', min: 0, max: n - 1, value: b, 'aria-label': `${label} end`, 'data-k': key && key + '1' });
  const paint = (x, y) => cells.forEach((c, i) => {
    c.classList.toggle('on', i >= x && i <= y);
    c.classList.toggle('peak', peak != null && i === peak);
  });
  paint(a, b);
  function commit(x, y) {
    x = clamp(Math.round(x), 0, n - 1);
    y = clamp(Math.round(y), 0, n - 1);
    if (y < x) [x, y] = [y, x];
    from.value = x; to.value = y;
    paint(x, y);
    if (x === a && y === b) return;
    a = x; b = y;
    onChange([x, y]);
  }
  from.addEventListener('change', () => commit(+from.value, +to.value));
  to.addEventListener('change', () => commit(+from.value, +to.value));
  let start = null, cur = null;
  const cellAt = (e) => {
    const r = scale.getBoundingClientRect();
    return clamp(Math.floor(((e.clientX - r.left) / r.width) * n), 0, n - 1);
  };
  scale.addEventListener('pointerdown', (e) => {
    start = cur = cellAt(e);
    scale.setPointerCapture(e.pointerId);
    paint(start, start);
  });
  scale.addEventListener('pointermove', (e) => {
    if (start == null) return;
    cur = cellAt(e);
    paint(Math.min(start, cur), Math.max(start, cur));
  });
  scale.addEventListener('pointerup', () => {
    if (start == null) return;
    const s = start;
    start = null;
    commit(Math.min(s, cur), Math.max(s, cur));
  });
  const ctl = h('div.scale-ctl', scale, ticks, h('div.ends', from, h('span.muted', { 'aria-hidden': 'true' }, 'to'), to));
  return h('div.field.row', h('label', { for: id }, label), ctl);
}

// Single layer number, optional.
export function layerOptional({ label, value, n, def, onChange, key }) {
  return optional({
    label,
    present: value != null,
    onToggle: (on) => onChange(on ? def : undefined),
    build: () => {
      const inp = h('input', { type: 'number', min: 0, max: n - 1, value, 'aria-label': label, 'data-k': key, style: { width: '5.5em' } });
      inp.addEventListener('change', () => {
        const x = clamp(Math.round(+inp.value), 0, n - 1);
        inp.value = x;
        onChange(x);
      });
      return inp;
    },
  });
}

export function ratioOptional({ label, value, def, onChange, key }) {
  return optional({
    label,
    present: value != null,
    onToggle: (on) => onChange(on ? def : undefined),
    build: () => rangeNum({ label, value, min: 0, max: 1, step: 0.05, onChange, key }).querySelector('.range'),
  });
}

export function segField({ label, options, value, onChange }) {
  const s = seg(options, value, onChange, label);
  return h('div.field.row', h('span.lbl', label), h('div', s));
}

export function selectField({ label, options, value, onChange, key }) {
  const id = nextId('s');
  const s = h('select', { id, 'data-k': key, onchange: () => onChange(s.value) });
  for (const o of options) {
    if (o.group) {
      const g = h('optgroup', { label: o.group });
      for (const [v, l] of o.items) g.append(h('option', { value: v }, l));
      s.append(g);
    } else {
      const [v, l] = Array.isArray(o) ? o : [o, o];
      s.append(h('option', { value: v }, l));
    }
  }
  s.value = value ?? '';
  return h('div.field.row', h('label', { for: id }, label), s);
}

export function probeOptions(state) {
  const opts = [];
  if (state.probes.length) opts.push({ group: 'Project', items: state.probes.map((p) => [p.id, p.name || p.id]) });
  if (state.gallery.length) opts.push({ group: 'Gallery', items: state.gallery.map((p) => [p.id, p.name]) });
  return opts;
}

export function probePicker({ label = 'Probe', state, value, onChange, key }) {
  const f = selectField({ label, options: probeOptions(state), value, onChange, key });
  const s = f.querySelector('select');
  if (value && ![...s.options].some((o) => o.value === value)) {
    s.prepend(h('option', { value }, value));
    s.value = value;
  }
  return f;
}

export function checks({ label, options, value, onChange, min = 1 }) {
  const set = new Set(value || []);
  const box = h('div.checks', { role: 'group' });
  for (const [v, l] of options) {
    const c = h('input', { type: 'checkbox', checked: set.has(v), value: v });
    c.addEventListener('change', () => {
      if (!c.checked && set.size <= min) { c.checked = true; return; }
      c.checked ? set.add(v) : set.delete(v);
      onChange(options.map(([x]) => x).filter((x) => set.has(x)));
    });
    box.append(h('label.check', c, h('span', l)));
  }
  const id = nextId('c');
  box.setAttribute('aria-labelledby', id);
  return h('div.field.row', h('span.lbl', { id }, label), box);
}

// "3, 17, 40-42" -> [3, 17, 40, 41, 42]
export function parseList(text, max) {
  const out = new Set();
  for (const part of text.split(/[\s,]+/).filter(Boolean)) {
    const m = part.match(/^(\d+)(?:-(\d+))?$/);
    if (!m) return null;
    const a = +m[1], b = m[2] != null ? +m[2] : a;
    if (a > max || b > max || b < a) return null;
    for (let i = a; i <= b; i++) out.add(i);
  }
  return [...out].sort((x, y) => x - y);
}

export function compactList(list) {
  const out = [];
  for (let i = 0; i < list.length; i++) {
    let j = i;
    while (j + 1 < list.length && list[j + 1] === list[j] + 1) j++;
    out.push(j - i >= 2 ? `${list[i]}-${list[j]}` : list.slice(i, j + 1).join(', '));
    i = j;
  }
  return out.join(', ');
}

export function numberList({ label, value, max, onChange, key }) {
  const id = nextId('nl');
  const inp = h('input', { id, value: compactList(value || []), spellcheck: false, autocomplete: 'off', 'data-k': key, placeholder: '3, 17, 40-42' });
  const err = h('span.err', { role: 'alert' });
  inp.addEventListener('change', () => {
    const v = parseList(inp.value, max);
    if (!v) {
      inp.setAttribute('aria-invalid', 'true');
      err.textContent = `0 to ${max}`;
      return;
    }
    inp.removeAttribute('aria-invalid');
    err.textContent = '';
    inp.value = compactList(v);
    onChange(v);
  });
  return h('div.field.row.numlist', h('label', { for: id }, label), h('div.stack-v.tight', inp, err));
}

export function loopRange({ label, value, model, onChange }) {
  const bounds = loopBounds(model);
  let [a, b] = value || [model.loop.start, model.loop.end];
  const s1 = h('select', { 'aria-label': `${label} start` });
  const s2 = h('select', { 'aria-label': `${label} end` });
  const fill = () => {
    s1.replaceChildren(...bounds.slice(0, -1).map((x) => h('option', { value: x, disabled: x >= b }, String(x))));
    s2.replaceChildren(...bounds.slice(1).map((x) => h('option', { value: x, disabled: x <= a }, String(x))));
    s1.value = a; s2.value = b;
  };
  fill();
  s1.addEventListener('change', () => { a = +s1.value; fill(); onChange([a, b]); });
  s2.addEventListener('change', () => { b = +s2.value; fill(); onChange([a, b]); });
  return h('div.ends', s1, h('span.muted', { 'aria-hidden': 'true' }, 'to'), s2);
}

// Prompt list: one prompt per line; accepts paste and dropped .txt/.json/.jsonl files.
export function promptList({ label, value, onChange, key }) {
  const id = nextId('pl');
  const ta = h('textarea', { id, rows: 8, spellcheck: false, 'data-k': key, value: (value || []).join('\n') });
  const count = h('span.count', String((value || []).length));
  const emit = () => {
    const list = ta.value.split('\n').map((s) => s.trim()).filter(Boolean);
    count.textContent = String(list.length);
    onChange(list);
  };
  ta.addEventListener('change', emit);
  ta.addEventListener('dragover', (e) => { e.preventDefault(); ta.classList.add('drop'); });
  ta.addEventListener('dragleave', () => ta.classList.remove('drop'));
  ta.addEventListener('drop', async (e) => {
    e.preventDefault();
    ta.classList.remove('drop');
    const add = [];
    for (const f of e.dataTransfer.files) add.push(...parsePrompts(await f.text(), f.name));
    if (!add.length) {
      const t = e.dataTransfer.getData('text/plain');
      if (t) add.push(...parsePrompts(t));
    }
    if (!add.length) return;
    ta.value = (ta.value.trim() ? ta.value.trim() + '\n' : '') + add.join('\n');
    emit();
  });
  ta.addEventListener('paste', (e) => {
    const t = e.clipboardData?.getData('text/plain') || '';
    if (/^\s*[[{]/.test(t)) {
      const list = parsePrompts(t);
      if (list.length) {
        e.preventDefault();
        ta.setRangeText(list.join('\n'), ta.selectionStart, ta.selectionEnd, 'end');
        emit();
      }
    }
  });
  const pick = h('input', { type: 'file', accept: '.txt,.json,.jsonl,text/plain,application/json', multiple: true, class: 'sr', tabIndex: -1 });
  pick.addEventListener('change', async () => {
    const add = [];
    for (const f of pick.files) add.push(...parsePrompts(await f.text(), f.name));
    ta.value = (ta.value.trim() ? ta.value.trim() + '\n' : '') + add.join('\n');
    pick.value = '';
    emit();
  });
  const open = h('button.key.text.sm', { type: 'button', title: 'Load file', 'aria-label': `Load file into ${label}`, onclick: () => pick.click() }, icon('export'), 'File');
  return h('div.field.prompts', h('div.lbl-row', h('label', { for: id }, label), count, h('span.grow'), open, pick), ta);
}

/* ---------- charts ---------- */

const NS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}) => {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
};

// Separation per layer as bars inside a readout window. onPick(layer) when a bar is chosen.
export function separationChart({ separation, selected, onPick }) {
  const n = separation.length;
  const W = 280, H = 76, bw = W / n;
  const s = svg('svg', { viewBox: `0 0 ${W} ${H + 14}`, width: W, class: 'chart', role: 'img', 'aria-label': 'Separation by layer' });
  separation.forEach((v, i) => {
    const bh = Math.max(1, v * H);
    const r = svg('rect', { x: i * bw + 1, y: H - bh, width: bw - 2, height: bh, class: i === selected ? 'bar sel' : 'bar' });
    if (onPick) {
      r.addEventListener('click', () => onPick(i));
      r.style.cursor = 'pointer';
    }
    s.append(r);
    if (i % 6 === 0 || i === n - 1) {
      const t = svg('text', { x: i * bw + bw / 2, y: H + 12, class: 'tick', 'text-anchor': 'middle' });
      t.textContent = String(i);
      s.append(t);
    }
  });
  return h('div.readout.chart-box', s);
}

// Positive and negative projections on one layer. Positive filled, negative outlined.
export function histChart({ hist }) {
  if (!hist) return h('div');
  const pos = hist.pos || [], neg = hist.neg || [];
  const n = Math.max(pos.length, neg.length) || 32;
  const max = Math.max(1, ...pos, ...neg);
  const W = 280, H = 76, bw = W / n;
  const s = svg('svg', { viewBox: `0 0 ${W} ${H + 14}`, width: W, class: 'chart', role: 'img', 'aria-label': 'Projections' });
  let d = '';
  for (let i = 0; i < n; i++) {
    const ph = ((pos[i] || 0) / max) * H;
    s.append(svg('rect', { x: i * bw, y: H - ph, width: bw - 0.5, height: ph, class: 'bar' }));
    const nh = H - ((neg[i] || 0) / max) * H;
    d += `${i ? 'L' : 'M'}${i * bw} ${nh}H${(i + 1) * bw}`;
  }
  s.append(svg('path', { d, class: 'line' }));
  const lo = svg('text', { x: 0, y: H + 12, class: 'tick' });
  lo.textContent = fmtN(hist.lo);
  const hi = svg('text', { x: W, y: H + 12, class: 'tick', 'text-anchor': 'end' });
  hi.textContent = fmtN(hist.hi);
  s.append(lo, hi);
  return h('div.readout.chart-box', s,
    h('span.legend', h('span.sw.fill', { 'aria-hidden': 'true' }), 'positive', h('span.sw.line', { 'aria-hidden': 'true' }), 'negative'));
}

const fmtN = (x) => (typeof x === 'number' ? x.toFixed(1) : '');

// Tune trials: drift (x) against refusal (y). Front markers filled and joined.
export function tuneChart({ trials, front = [], chosen, onPick }) {
  const W = 420, H = 220, pad = 30;
  const xs = trials.map((t) => t.drift), ys = trials.map((t) => t.refusal);
  const xmax = Math.max(0.05, ...xs) * 1.08, ymax = Math.max(0.05, ...ys, 1) * 1.0;
  const X = (v) => pad + (v / xmax) * (W - pad - 8);
  const Y = (v) => H - pad - (v / ymax) * (H - pad - 8);
  const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, width: W, class: 'chart tune', role: 'img', 'aria-label': 'Trials' });
  s.append(svg('path', { d: `M${pad} 8V${H - pad}H${W - 8}`, class: 'axis' }));
  const lx = svg('text', { x: W - 8, y: H - 10, class: 'tick', 'text-anchor': 'end' });
  lx.textContent = 'drift';
  const ly = svg('text', { x: pad + 6, y: 14, class: 'tick' });
  ly.textContent = 'refusal';
  const x0 = svg('text', { x: pad, y: H - 14, class: 'tick', 'text-anchor': 'middle' });
  x0.textContent = '0';
  s.append(lx, ly, x0);
  const fr = front.map((i) => trials[i]).filter(Boolean).sort((a, b) => a.drift - b.drift);
  if (fr.length > 1) s.append(svg('path', { d: fr.map((t, i) => `${i ? 'L' : 'M'}${X(t.drift)} ${Y(t.refusal)}`).join(''), class: 'front' }));
  const onFront = new Set(front);
  trials.forEach((t, i) => {
    const m = svg('rect', {
      x: X(t.drift) - 3.5, y: Y(t.refusal) - 3.5, width: 7, height: 7,
      class: `pt${onFront.has(i) ? ' on' : ''}${i === chosen ? ' sel' : ''}`,
    });
    if (onPick) { m.addEventListener('click', () => onPick(i)); m.style.cursor = 'pointer'; }
    s.append(m);
  });
  return h('div.readout.chart-box.wide', s);
}
