// Variant A: the model drawn once as a column of its layers. Every edit is made on
// that drawing; the remaining fields for the selected item sit beside it.
const NS = 'http://www.w3.org/2000/svg';
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const r2 = (x) => Math.round(x * 100) / 100;

function S(tag, attrs = {}, ...kids) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null && v !== false) el.setAttribute(k, v);
  for (const k of kids) if (k) el.append(k);
  return el;
}

function ensureCss() {
  const href = new URL('../../css/panel-a.css', import.meta.url).href;
  if ([...document.styleSheets].some((s) => s.href === href) || document.querySelector(`link[href="${href}"]`)) return;
  document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href }));
}

// Weight per layer: 1 at the peak, falling to 0 just outside the range; flat without a peak.
export function tent(lo, hi, peak, l) {
  if (l < lo || l > hi) return 0;
  if (peak == null) return 1;
  return l <= peak ? (l - lo + 1) / (peak - lo + 1) : (hi + 1 - l) / (hi + 1 - peak);
}

const MODES = { boost: 'Boost', mute: 'Mute', remove: 'Remove' };

export function mount(el, ctx) {
  ensureCss();
  const { h, icon, toggle, fmt } = ctx.ui;
  const C = ctx.controls;
  const m = ctx.model;
  const L = m.layers;
  const store = ctx.store;

  const svg = S('svg', { class: 'pa-svg', role: 'group', 'aria-label': 'Layers' });
  const grid = h('div.pa-experts', { role: 'group', 'aria-label': 'Experts', hidden: true });
  const xOut = h('span.readout.sm.pa-xout', h('span.u', 'expert'), h('span.v', '--'));
  const gridWrap = h('div.pa-xwrap', { hidden: true }, grid, xOut);
  const draw = h('div.pa-draw', svg, gridWrap);
  const ctl = h('div.pa-ctl');
  const tryEl = h('section.pa-try', { 'aria-label': 'Try it' }, C.tryIt(ctx));
  const root = h('div.pa', draw, h('div.pa-right', ctl, tryEl));
  el.append(root);

  let st = store.get();
  let drag = null;
  let hover = null;
  let xFocus = null;
  let selLane = null;
  const probeLayer = new Map();

  /* ---------- selection ---------- */

  function selected() {
    const ref = st.active;
    const r = ctx.parseRef(ref);
    const item = ref && ref !== 'toml' ? C.itemFor(st, ref) : null;
    if (!r || !item) return { kind: null, item: null };
    if (r.kind === 'edit') return { kind: item.type, item, edit: true };
    return { kind: 'probe', item };
  }

  const sepOf = (p) => (p && Array.isArray(p.separation) && p.separation.length ? p.separation : null);
  const probeById = (id) => st.probes.find((p) => p.id === id) || st.gallery.find((p) => p.id === id) || null;
  const bestLayer = (sep) => sep.indexOf(Math.max(...sep));
  const rangeOf = (e) => (e.type === 'merge' && !e.layers ? [0, L - 1] : e.layers || [0, L - 1]);

  /* ---------- geometry ---------- */

  function geo() {
    const H = draw.clientHeight;
    if (!H) return null;
    const head = 34, foot = 14, bg = 6;
    const nb = Math.ceil(L / m.block);
    const row = clamp((H - head - foot - bg * (nb - 1)) / L, 8, 26);
    const yOf = (l) => head + l * row + Math.floor(l / m.block) * bg;
    const slabH = Math.max(6, row - 2);
    const numW = 24;
    const ringStep = 7;
    const ringW = 10 + m.loop.passes * ringStep;
    const slabX = numW + ringW;
    const wide = root.clientWidth > 860;
    const slabW = wide ? (row < 13 ? 104 : 124) : 88;
    const dirW = wide ? 96 : 68;
    const sepW = wide ? 44 : 34;
    const layerAt = (y) => {
      let best = 0, d = Infinity;
      for (let l = 0; l < L; l++) {
        const dd = Math.abs(y - (yOf(l) + slabH / 2));
        if (dd < d) { d = dd; best = l; }
      }
      return best;
    };
    return { H, head, row, yOf, slabH, numW, ringStep, slabX, slabW, dirW, sepW, layerAt, top: yOf(0), bottom: yOf(L - 1) + slabH };
  }

  /* ---------- preview while dragging ---------- */

  function preview(e) {
    if (!drag || !e || drag.id !== e.id) return e;
    const n = { ...e };
    if (drag.kind === 'range' || drag.kind === 'a' || drag.kind === 'b') {
      const [a, b] = drag.kind === 'range' ? [Math.min(drag.a, drag.b), Math.max(drag.a, drag.b)] : drag.range;
      n.layers = [a, b];
      if (n.peak != null) n.peak = clamp(n.peak, a, b);
    } else if (drag.kind === 'pk') {
      n.strength = drag.strength;
      if (n.peak != null) n.peak = drag.peak;
    } else if (drag.kind === 'loop' || drag.kind === 'la' || drag.kind === 'lb') {
      n.loop_range = drag.loop;
    }
    return n;
  }

  function structureView(sel, selItem) {
    let { start, end, passes } = m.loop;
    let ept = m.expertsPerToken;
    let changed = false;
    for (const e of st.edits) {
      if (e.type !== 'structure') continue;
      const isSel = sel.edit && e.id === sel.item.id;
      if (!e.on && !isSel) continue;
      const x = isSel ? selItem : e;
      if (x.loop_range) [start, end] = x.loop_range;
      if (x.loop_passes != null) passes = x.loop_passes;
      if (x.experts_per_token != null) { ept = x.experts_per_token; changed = true; }
    }
    return { start, end, passes, ept, eptChanged: changed && ept !== m.expertsPerToken };
  }

  /* ---------- drawing ---------- */

  function render() {
    const g = geo();
    if (!g) return;
    const sel = selected();
    const it = preview(sel.item);
    const selId = sel.edit ? it.id : null;
    const focusKey = svg.contains(document.activeElement) ? document.activeElement.getAttribute('data-h') : null;
    svg.replaceChildren();

    svg.append(S('defs', {},
      hatch('pa-hatch', 'pa-hatch-ink'),
      hatch('pa-hatch-sel', 'pa-hatch-acc')));

    const struct = structureView(sel, it || {});
    const isStruct = sel.kind === 'structure';

    // Layer range highlighted on the slabs for the selected edit.
    let selRange = null;
    if (sel.edit && ['direction', 'expert', 'merge'].includes(sel.kind)) selRange = rangeOf(it);
    else if (isStruct) selRange = [struct.start, struct.end - 1];
    let probe = null, probeSel = null;
    if (sel.kind === 'probe') probe = it;
    else if (sel.kind === 'direction') probe = probeById(it.probe);
    const sep = sepOf(probe);
    if (sel.kind === 'probe' && sep) {
      if (!probeLayer.has(it.id)) probeLayer.set(it.id, bestLayer(sep));
      probeSel = probeLayer.get(it.id);
    }

    // Slabs: one per layer.
    const slabs = S('g', { class: 'slabs' });
    for (let l = 0; l < L; l++) {
      const y = g.yOf(l);
      const inSel = selRange && l >= selRange[0] && l <= selRange[1];
      const cls = ['slab', inSel ? 'in' : '', l === hover ? 'hov' : '', l === probeSel ? 'pick' : ''].filter(Boolean).join(' ');
      slabs.append(S('rect', { class: cls, x: g.slabX, y, width: g.slabW, height: g.slabH, rx: 2 }));
      slabs.append(S('rect', { class: 'slab-edge', x: g.slabX + 1, y: y + g.slabH - 1.5, width: g.slabW - 2, height: 1.5 }));
    }
    svg.append(slabs);

    // Merge: the share of the other model, hatched from the left of each slab.
    const merges = st.edits.filter((e) => e.type === 'merge' && (e.on || e.id === selId));
    for (const e0 of merges) {
      const e = e0.id === selId ? it : e0;
      const [a, b] = rangeOf(e);
      const sel_ = e.id === selId;
      const gm = S('g', { class: `merge${sel_ ? ' sel' : ''}${e.on ? '' : ' off'}` });
      const half = g.slabH / 2;
      for (let l = a; l <= b; l++) {
        const y = g.yOf(l);
        const ra = e.attn_ratio ?? e.ratio ?? 0;
        const rx = e.expert_ratio ?? e.ratio ?? 0;
        const fillA = sel_ ? 'url(#pa-hatch-sel)' : 'url(#pa-hatch)';
        if (ra > 0) gm.append(S('rect', { class: 'mfill', x: g.slabX, y, width: g.slabW * ra, height: half, fill: fillA }));
        if (rx > 0) gm.append(S('rect', { class: 'mfill', x: g.slabX, y: y + half, width: g.slabW * rx, height: g.slabH - half - 1.5, fill: fillA }));
        const edge = Math.max(ra, rx);
        if (edge > 0 && ra === rx) gm.append(S('line', { class: 'medge', x1: g.slabX + g.slabW * ra, x2: g.slabX + g.slabW * ra, y1: y, y2: y + g.slabH - 1.5 }));
      }
      svg.append(gm);
    }

    // Layer numbers.
    const nums = S('g', { class: 'nums' });
    const want = new Map();
    for (let l = 0; l < L; l += m.block) want.set(l, '');
    want.set(L - 1, '');
    if (selRange && !isStruct) { want.set(selRange[0], 'acc'); want.set(selRange[1], 'acc'); }
    if (probeSel != null) want.set(probeSel, 'acc');
    if (hover != null) want.set(hover, want.get(hover) || 'hov');
    if (selRange || probeSel != null || hover != null) {
      // Drop block labels that would collide with a highlighted number.
      for (const [l, c] of [...want]) {
        if (c) continue;
        if ([...want].some(([k, cc]) => cc && k !== l && Math.abs(k - l) * g.row < 11)) want.delete(l);
      }
    }
    for (const [l, c] of want) {
      const t = S('text', { class: `num ${c}`, x: g.numW - 4, y: g.yOf(l) + g.slabH / 2, 'text-anchor': 'end', 'dominant-baseline': 'central' });
      t.textContent = String(l);
      nums.append(t);
    }
    svg.append(nums);

    // The loop: one ring per pass around the looped layers.
    svg.append(loopRings(g, struct, isStruct ? it : null));

    // Experts per token, on the column head.
    if (isStruct || struct.eptChanged) svg.append(eptGauge(g, struct, isStruct ? it : null));

    let x = g.slabX + g.slabW + 12;
    let sepRight = x;

    // Probe separation, along the same column, as a lit readout strip.
    if (sep) {
      const w = sel.kind === 'probe' ? g.sepW + 28 : g.sepW;
      svg.append(sepStrip(g, x, w, sep, sel.kind === 'probe' ? probeSel : null, sel.kind !== 'probe'));
      sepRight = x + w;
      x += w + 12;
    }

    // Lanes: one per switched-on edit that acts on a layer range, in stack order.
    const marks = st.edits.filter((e) => (['direction', 'expert'].includes(e.type) && e.on) || e.id === selId)
      .filter((e) => ['direction', 'expert', 'merge'].includes(e.type));
    let xLane = null, laneW = 0;
    selLane = null;
    for (const e0 of marks) {
      const isSel = e0.id === selId;
      const e = isSel ? it : e0;
      const w = isSel && e.type === 'direction' ? g.dirW : isSel ? 16 : 12;
      svg.append(lane(g, x, w, e, isSel));
      if (isSel) { xLane = x; laneW = w; selLane = { x, w }; }
      x += w + 8;
    }

    if (sel.edit && xLane != null) svg.append(handles(g, xLane, laneW, it));
    if (sel.kind === 'probe' && sep) svg.append(cursor(g, probeSel, sepRight));

    // Expert grid, opened beside the edit's layers.
    let width = x + 4;
    if (sel.kind === 'expert') width = placeExperts(g, it, xLane, laneW, x + 14);
    else gridWrap.hidden = true;

    svg.setAttribute('width', Math.ceil(Math.max(width, g.slabX + g.slabW + 90)));
    svg.setAttribute('height', g.H);
    draw.style.width = Math.ceil(Math.max(width, g.slabX + g.slabW + 90)) + 'px';
    if (focusKey) svg.querySelector(`[data-h="${focusKey}"]`)?.focus();
  }

  function hatch(id, cls) {
    return S('pattern', { id, width: 4, height: 4, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' },
      S('rect', { width: 4, height: 4, class: cls + '-bg' }),
      S('line', { x1: 0, y1: 0, x2: 0, y2: 4, class: cls }));
  }

  function loopRings(g, s, editing) {
    const grp = S('g', { class: `loop${editing ? ' editing' : ''}${editing && !editing.on ? ' off' : ''}` });
    const yT = g.yOf(s.start) + 1;
    const yB = g.yOf(s.end - 1) + g.slabH - 1;
    const x0 = g.slabX - 3;
    const max = editing ? m.loop.passes : s.passes;
    for (let i = 0; i < max; i++) {
      const off = 6 + i * g.ringStep;
      const xl = g.slabX - off - 3;
      const rr = 4;
      const ghost = i >= s.passes;
      const d = `M${x0} ${yB}H${xl + rr}Q${xl} ${yB} ${xl} ${yB - rr}V${yT + rr}Q${xl} ${yT} ${xl + rr} ${yT}H${x0}`;
      const ring = S('g', { class: `ring${ghost ? ' ghost' : ''}` });
      ring.append(S('path', { class: 'ring-line', d }));
      if (!ghost) ring.append(S('path', { class: 'ring-arrow', d: `M${x0 - 3} ${yT - 3}L${x0} ${yT}L${x0 - 3} ${yT + 3}` }));
      if (editing) {
        ring.setAttribute('data-h', `ring${i}`);
        ring.setAttribute('tabindex', '0');
        ring.setAttribute('role', 'button');
        ring.setAttribute('aria-label', `${i + 1} ${i ? 'passes' : 'pass'}`);
        ring.setAttribute('aria-pressed', String(i + 1 === s.passes));
        ring.append(S('path', { class: 'hit', d }));
        ring.append(S('rect', { class: 'fr', x: xl - 3, y: yT - 3, width: x0 - xl + 6, height: yB - yT + 6, rx: 3 }));
      }
      grp.append(ring);
    }
    if (editing) {
      // Snap stops: block boundaries inside the trained loop.
      for (const b of validBounds()) {
        const y = b === L ? g.bottom : g.yOf(b) - 3;
        grp.append(S('line', { class: 'stop', x1: g.numW + 2, x2: g.numW + 6, y1: y, y2: y }));
      }
      const xh = g.slabX - 6 - (s.passes - 1) * g.ringStep - 3;
      grp.append(knob('la', xh, yT, 'Loop start', s.start, m.loop.start, m.loop.end - m.block, 'hbar'));
      grp.append(knob('lb', xh, yB, 'Loop end', s.end, m.loop.start + m.block, m.loop.end, 'hbar'));
    }
    return grp;
  }

  function validBounds() {
    return ctx.loopBounds(m).filter((b) => b >= m.loop.start && b <= m.loop.end);
  }

  function eptGauge(g, s, editing) {
    const grp = S('g', { class: `ept${editing ? ' editing' : ''}` });
    const n = m.expertsPerToken;
    const bw = 8, gap = 3, hh = 14, y = 8;
    for (let i = 0; i < n; i++) {
      const x = g.slabX + i * (bw + gap);
      const on = i < s.ept;
      const bar = S('g', { class: `pip${on ? ' on' : ''}` }, S('rect', { class: 'bar', x, y, width: bw, height: hh, rx: 1 }));
      if (editing) {
        bar.setAttribute('data-h', `ept${i}`);
        bar.setAttribute('tabindex', '0');
        bar.setAttribute('role', 'button');
        bar.setAttribute('aria-label', `${i + 1} per token`);
        bar.setAttribute('aria-pressed', String(i + 1 === s.ept));
        bar.append(S('rect', { class: 'fr', x: x - 2, y: y - 2, width: bw + 4, height: hh + 4, rx: 2 }));
      }
      grp.append(bar);
    }
    const t = S('text', { class: 'ept-n', x: g.slabX + n * (bw + gap) + 4, y: y + hh / 2, 'dominant-baseline': 'central' });
    t.textContent = `${s.ept}/${n}`;
    grp.append(t);
    return grp;
  }

  function sepStrip(g, x, w, sep, pick, guide) {
    const grp = S('g', { class: `sep${guide ? ' guide' : ''}` });
    grp.append(S('rect', { class: 'win', x, y: g.top - 5, width: w, height: g.bottom - g.top + 10, rx: 3 }));
    const best = bestLayer(sep);
    for (let l = 0; l < L; l++) {
      const v = clamp(sep[l] ?? 0, 0, 1);
      const cls = l === pick ? 'sbar pick' : l === best ? 'sbar best' : 'sbar';
      grp.append(S('rect', { class: cls, x: x + 4, y: g.yOf(l) + 1, width: Math.max(1, v * (w - 8)), height: g.slabH - 2 }));
    }
    return grp;
  }

  function lane(g, x, w, e, isSel) {
    const [a, b] = rangeOf(e);
    const grp = S('g', { class: `lane ${e.type}${isSel ? ' sel' : ''}${e.on ? '' : ' off'}`, 'data-edit': isSel ? null : e.id });
    if (e.type === 'direction') {
      const max = w - 4;
      const s = clamp(e.strength ?? 1, 0, 2);
      for (let l = a; l <= b; l++) {
        const v = (s / 2) * tent(a, b, e.peak, l) * max;
        if (v <= 0) continue;
        grp.append(S('rect', { class: 'lmk', x, y: g.yOf(l), width: Math.max(1.5, v), height: g.slabH, rx: 1 }));
      }
      if (isSel) grp.append(S('line', { class: 'axis', x1: x, x2: x, y1: g.yOf(a) - 2, y2: g.yOf(b) + g.slabH + 2 }));
    } else if (isSel) {
      // Expert and merge ranges: a dimension line, like a drawing's measured span.
      grp.append(S('rect', { class: 'lmk beam', x: x + w / 2 - 1.5, y: g.yOf(a), width: 3, height: g.yOf(b) + g.slabH - g.yOf(a) }));
    } else if (e.type === 'expert') {
      grp.append(S('rect', { class: 'lmk', x, y: g.yOf(a), width: w, height: g.yOf(b) + g.slabH - g.yOf(a), rx: 2 }));
    } else if (e.type === 'merge') {
      grp.append(S('rect', { class: 'lmk', x, y: g.yOf(a), width: w, height: g.yOf(b) + g.slabH - g.yOf(a), rx: 2, fill: isSel ? 'url(#pa-hatch-sel)' : 'url(#pa-hatch)' }));
    }
    if (!isSel) {
      grp.append(S('rect', { class: 'hit', x: x - 3, y: g.yOf(a) - 2, width: w + 6, height: g.yOf(b) + g.slabH - g.yOf(a) + 4 }));
      const t = S('title');
      t.textContent = C.editLabel(e, st);
      grp.append(t);
    }
    return grp;
  }

  function knob(key, x, y, label, now, min, max, shape) {
    const k = S('g', { class: `knob ${shape}`, 'data-h': key, tabindex: 0, role: 'slider', 'aria-label': label, 'aria-valuenow': now, 'aria-valuemin': min, 'aria-valuemax': max, 'aria-orientation': 'vertical' });
    if (shape === 'hbar') {
      k.append(S('rect', { class: 'hit', x: x - 12, y: y - 7, width: 24, height: 14 }));
      k.append(S('rect', { class: 'body', x: x - 8, y: y - 2.5, width: 16, height: 5, rx: 1.5 }));
      k.append(S('rect', { class: 'fr', x: x - 11, y: y - 5.5, width: 22, height: 11, rx: 3 }));
    } else {
      k.append(S('rect', { class: 'hit', x: x - 10, y: y - 10, width: 20, height: 20 }));
      k.append(S('rect', { class: 'body', x: x - 5, y: y - 5, width: 10, height: 10, rx: 1.5, transform: `rotate(45 ${x} ${y})` }));
      k.append(S('rect', { class: 'fr', x: x - 9, y: y - 9, width: 18, height: 18, rx: 3 }));
    }
    return k;
  }

  function handles(g, x, w, e) {
    const grp = S('g', { class: 'handles' });
    const [a, b] = rangeOf(e);
    if (e.type === 'merge' && !e.layers) return grp;
    const hw = Math.min(w, 28);
    grp.append(knob('a', x + hw / 2, g.yOf(a) - 4.5, 'First layer', a, 0, b, 'hbar'));
    grp.append(knob('b', x + hw / 2, g.yOf(b) + g.slabH + 3, 'Last layer', b, a, L - 1, 'hbar'));
    if (e.type === 'direction') {
      const s = clamp(e.strength ?? 1, 0, 2);
      const pk = e.peak ?? Math.round((a + b) / 2);
      const kx = x + (s / 2) * (w - 4);
      const ky = e.peak != null ? g.yOf(pk) + g.slabH / 2 : (g.yOf(a) + g.yOf(b) + g.slabH) / 2;
      const k = knob('pk', kx, ky, e.peak != null ? 'Peak' : 'Strength', e.peak != null ? pk : s, e.peak != null ? a : 0, e.peak != null ? b : 2, 'diamond');
      k.setAttribute('aria-valuetext', e.peak != null ? `layer ${pk}, strength ${fmt(s)}` : `strength ${fmt(s)}`);
      grp.append(k);
    }
    return grp;
  }

  function cursor(g, l, xr) {
    const y = g.yOf(l);
    const k = S('g', { class: 'cursor', 'data-h': 'cur', tabindex: 0, role: 'slider', 'aria-label': 'Layer', 'aria-valuenow': l, 'aria-valuemin': 0, 'aria-valuemax': L - 1, 'aria-orientation': 'vertical' });
    const yc = y + g.slabH / 2;
    k.append(S('path', { class: 'body', d: `M${xr + 2} ${yc}l6 -5v10z` }));
    k.append(S('rect', { class: 'fr', x: g.slabX - 2, y: y - 2, width: xr + 10 - g.slabX, height: g.slabH + 4, rx: 3 }));
    return k;
  }

  /* ---------- expert grid ---------- */

  function placeExperts(g, e, xLane, laneW, x) {
    const E = m.experts;
    const cols = 8;
    const rows = Math.ceil(E / cols);
    const avail = g.bottom - g.top - 28;
    const cs = clamp(Math.floor(avail / rows) - 2, 10, root.clientWidth > 860 ? 18 : 15);
    const gh = rows * (cs + 2);
    const [a, b] = rangeOf(e);
    const mid = (g.yOf(a) + g.yOf(b) + g.slabH) / 2;
    const top = clamp(mid - gh / 2, g.top, Math.max(g.top, g.bottom - gh - 28));
    gridWrap.hidden = false;
    gridWrap.style.left = x + 'px';
    gridWrap.style.top = top + 'px';
    grid.style.setProperty('--cs', cs + 'px');
    grid.style.setProperty('--cols', cols);
    grid.hidden = false;
    fillExperts(e);
    // Leader: from the edit's layers to the grid.
    if (xLane != null) {
      const xa = xLane + laneW + 3;
      const yA = g.yOf(a), yB = g.yOf(b) + g.slabH;
      const ym = clamp(mid, top + 6, top + gh - 6);
      svg.append(S('path', { class: 'leader', d: `M${xa} ${yA}h4V${yB}h-4M${xa + 4} ${mid}H${x - 8}V${ym}H${x - 2}` }));
    }
    return x + cols * (cs + 2) + 6;
  }

  let gridSig = '';
  function fillExperts(e) {
    const set = new Set(e.experts || []);
    const sig = JSON.stringify([e.id, e.mode, [...set], e.on]);
    if (sig === gridSig) return;
    gridSig = sig;
    const had = grid.contains(document.activeElement) ? document.activeElement.dataset.k : null;
    grid.replaceChildren();
    grid.className = `pa-experts ${e.mode}${e.on ? '' : ' off'}`;
    if (xFocus == null || xFocus >= m.experts) xFocus = set.size ? [...set][0] : 0;
    for (let i = 0; i < m.experts; i++) {
      const on = set.has(i);
      const b = h('button.x', {
        type: 'button', class: on ? 'on' : '', 'aria-pressed': String(on), 'aria-label': `Expert ${i}`,
        tabIndex: i === xFocus ? 0 : -1, 'data-k': 'x' + i, 'data-i': i,
      });
      grid.append(b);
    }
    if (had) grid.querySelector(`[data-k="${had}"]`)?.focus();
  }

  grid.addEventListener('click', (ev) => {
    const b = ev.target.closest('.x');
    if (!b) return;
    const sel = selected();
    if (sel.kind !== 'expert') return;
    const i = +b.dataset.i;
    xFocus = i;
    const set = new Set(sel.item.experts || []);
    set.has(i) ? set.delete(i) : set.add(i);
    store.updateEdit(sel.item.id, { experts: [...set].sort((p, q) => p - q) });
  });
  grid.addEventListener('keydown', (ev) => {
    const b = ev.target.closest('.x');
    if (!b) return;
    const i = +b.dataset.i;
    const d = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 8, ArrowUp: -8, Home: -i, End: m.experts - 1 - i }[ev.key];
    if (d == null) return;
    ev.preventDefault();
    const n = clamp(i + d, 0, m.experts - 1);
    const nb = grid.querySelector(`[data-i="${n}"]`);
    b.tabIndex = -1;
    nb.tabIndex = 0;
    xFocus = n;
    nb.focus();
  });
  const showX = (ev) => {
    const b = ev.target.closest?.('.x');
    xOut.lastChild.textContent = b ? b.dataset.i : '--';
  };
  grid.addEventListener('pointerover', showX);
  grid.addEventListener('focusin', showX);
  grid.addEventListener('pointerleave', () => { xOut.lastChild.textContent = grid.contains(document.activeElement) ? document.activeElement.dataset.i : '--'; });
  grid.addEventListener('focusout', () => { xOut.lastChild.textContent = '--'; });

  /* ---------- pointer on the drawing ---------- */

  const pt = (ev) => {
    const r = svg.getBoundingClientRect();
    return { x: ev.clientX - r.left, y: ev.clientY - r.top };
  };

  function snapLoop(l) {
    const s = Math.floor(l / m.block) * m.block;
    if (s < m.loop.start || s + m.block > m.loop.end) return null;
    return s;
  }

  svg.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    const g = geo();
    if (!g) return;
    const sel = selected();
    const p = pt(ev);
    const other = ev.target.closest('[data-edit]');
    if (other) { store.open(ctx.refOf('edit', other.getAttribute('data-edit'))); return; }
    const hk = ev.target.closest('[data-h]')?.getAttribute('data-h');
    const l = g.layerAt(p.y);
    const e = sel.item;
    if (hk && hk.startsWith('ring')) { ev.preventDefault(); setPasses(+hk.slice(4) + 1); return; }
    if (hk && hk.startsWith('ept')) { ev.preventDefault(); store.updateEdit(e.id, { experts_per_token: +hk.slice(3) + 1 }); return; }
    if (p.y < g.top - 8 || p.y > g.bottom + 10) return;
    if (sel.kind === 'probe') {
      probeLayer.set(e.id, l);
      drag = { id: e.id, kind: 'scrub' };
      afterPick();
    } else if (sel.kind === 'structure') {
      const s = structureView(sel, e);
      if (hk === 'la' || hk === 'lb') drag = { id: e.id, kind: hk, loop: [s.start, s.end] };
      else {
        const b0 = snapLoop(l);
        if (b0 == null) return;
        drag = { id: e.id, kind: 'loop', anchor: b0, loop: [b0, b0 + m.block] };
      }
    } else if (sel.edit && ['direction', 'expert', 'merge'].includes(sel.kind)) {
      if (hk === 'a' || hk === 'b') drag = { id: e.id, kind: hk, range: rangeOf(e).slice() };
      else if (hk === 'pk') drag = { id: e.id, kind: 'pk', strength: e.strength ?? 1, peak: e.peak };
      else {
        if (p.x < g.slabX - 4) return;
        drag = { id: e.id, kind: 'range', a: l, b: l };
      }
    } else return;
    ev.preventDefault();
    svg.setPointerCapture(ev.pointerId);
    root.classList.add('dragging');
    render();
  });

  svg.addEventListener('pointermove', (ev) => {
    const g = geo();
    if (!g) return;
    const p = pt(ev);
    const l = g.layerAt(p.y);
    if (!drag) {
      const inside = p.y >= g.top - 4 && p.y <= g.bottom + 4 && p.x >= g.slabX - 4;
      const nh = inside ? l : null;
      if (nh !== hover) { hover = nh; render(); }
      return;
    }
    const e = selected().item;
    if (!e || e.id !== drag.id) return;
    if (drag.kind === 'range') drag.b = l;
    else if (drag.kind === 'a') drag.range = [Math.min(l, drag.range[1]), drag.range[1]];
    else if (drag.kind === 'b') drag.range = [drag.range[0], Math.max(l, drag.range[0])];
    else if (drag.kind === 'pk') {
      if (!selLane) return;
      drag.strength = clamp(Math.round(((2 * (p.x - selLane.x)) / (selLane.w - 4)) * 20) / 20, 0, 2);
      if (e.peak != null) { const [a, b] = rangeOf(e); drag.peak = clamp(l, a, b); }
    } else if (drag.kind === 'loop') {
      const b0 = snapLoop(l);
      if (b0 != null) drag.loop = [Math.min(drag.anchor, b0), Math.max(drag.anchor, b0) + m.block];
    } else if (drag.kind === 'la' || drag.kind === 'lb') {
      const bounds = validBounds();
      const yb = (b) => (b === L ? g.bottom : g.yOf(b));
      const near = bounds.reduce((best, b) => (Math.abs(yb(b) - p.y) < Math.abs(yb(best) - p.y) ? b : best), bounds[0]);
      if (drag.kind === 'la' && near < drag.loop[1]) drag.loop = [near, drag.loop[1]];
      if (drag.kind === 'lb' && near > drag.loop[0]) drag.loop = [drag.loop[0], near];
    } else if (drag.kind === 'scrub') {
      if (probeLayer.get(e.id) !== l) { probeLayer.set(e.id, l); afterPick(); }
    }
    hover = l;
    render();
  });

  function endDrag() {
    if (!drag) return;
    const d = drag;
    drag = null;
    root.classList.remove('dragging');
    const e = selected().item;
    if (!e || e.id !== d.id) { render(); return; }
    let patch = null;
    if (d.kind === 'range' || d.kind === 'a' || d.kind === 'b') {
      const [a, b] = d.kind === 'range' ? [Math.min(d.a, d.b), Math.max(d.a, d.b)] : d.range;
      const old = rangeOf(e);
      if (a !== old[0] || b !== old[1] || (e.type === 'merge' && !e.layers)) {
        patch = { layers: [a, b] };
        if (e.peak != null) patch.peak = clamp(e.peak, a, b);
      }
    } else if (d.kind === 'pk') {
      patch = {};
      if (d.strength !== (e.strength ?? 1)) patch.strength = d.strength;
      if (e.peak != null && d.peak !== e.peak) patch.peak = d.peak;
      if (!Object.keys(patch).length) patch = null;
    } else if (d.kind === 'loop' || d.kind === 'la' || d.kind === 'lb') {
      const old = e.loop_range || [m.loop.start, m.loop.end];
      if (!e.loop_range || d.loop[0] !== old[0] || d.loop[1] !== old[1]) patch = { loop_range: d.loop };
    }
    if (patch) store.updateEdit(e.id, patch);
    else render();
  }
  svg.addEventListener('pointerup', endDrag);
  svg.addEventListener('pointercancel', endDrag);
  svg.addEventListener('pointerleave', () => { if (!drag && hover != null) { hover = null; render(); } });

  /* ---------- keyboard on the drawing ---------- */

  function setPasses(n) {
    const e = selected().item;
    if (e && e.type === 'structure') store.updateEdit(e.id, { loop_passes: n });
  }

  svg.addEventListener('keydown', (ev) => {
    const hk = ev.target.closest?.('[data-h]')?.getAttribute('data-h');
    if (!hk) return;
    const sel = selected();
    const e = sel.item;
    if (!e) return;
    if (hk.startsWith('ring') || hk.startsWith('ept')) {
      if (ev.key !== 'Enter' && ev.key !== ' ') return;
      ev.preventDefault();
      if (hk.startsWith('ring')) setPasses(+hk.slice(4) + 1);
      else store.updateEdit(e.id, { experts_per_token: +hk.slice(3) + 1 });
      return;
    }
    const dy = { ArrowUp: -1, ArrowDown: 1 }[ev.key] || 0;
    const dx = { ArrowLeft: -1, ArrowRight: 1 }[ev.key] || 0;
    if (!dy && !dx) return;
    ev.preventDefault();
    if (hk === 'cur') {
      const l = clamp((probeLayer.get(e.id) ?? 0) + (dy || dx), 0, L - 1);
      probeLayer.set(e.id, l);
      afterPick();
      render();
      return;
    }
    if (hk === 'a' || hk === 'b') {
      const [a, b] = rangeOf(e);
      const d = dy || dx;
      const n = hk === 'a' ? [clamp(a + d, 0, b), b] : [a, clamp(b + d, a, L - 1)];
      if (n[0] === a && n[1] === b) return;
      const patch = { layers: n };
      if (e.peak != null) patch.peak = clamp(e.peak, n[0], n[1]);
      store.updateEdit(e.id, patch);
    } else if (hk === 'pk') {
      if (dx) {
        const s = clamp(r2((e.strength ?? 1) + dx * (ev.shiftKey ? 0.25 : 0.05)), 0, 2);
        if (s !== (e.strength ?? 1)) store.updateEdit(e.id, { strength: s });
      } else if (e.peak != null) {
        const [a, b] = rangeOf(e);
        const pk = clamp(e.peak + dy, a, b);
        if (pk !== e.peak) store.updateEdit(e.id, { peak: pk });
      }
    } else if (hk === 'la' || hk === 'lb') {
      const s = structureView(sel, e);
      const bounds = validBounds();
      let [a, b] = [s.start, s.end];
      const d = dy || dx;
      if (hk === 'la') { const i = bounds.indexOf(a) + d; if (bounds[i] != null && bounds[i] < b) a = bounds[i]; }
      else { const i = bounds.indexOf(b) + d; if (bounds[i] != null && bounds[i] > a) b = bounds[i]; }
      if (a !== s.start || b !== s.end || !e.loop_range) store.updateEdit(e.id, { loop_range: [a, b] });
    }
  });

  /* ---------- controls beside the column ---------- */

  const histBox = h('div.pa-hist');
  function afterPick() {
    const sel = selected();
    if (sel.kind !== 'probe') return;
    const p = sel.item;
    const sep = sepOf(p);
    if (!sep) { histBox.replaceChildren(); return; }
    const l = probeLayer.get(p.id) ?? bestLayer(sep);
    const hist = Array.isArray(p.hist) ? p.hist[l] : p.hist?.[l] ?? p.hist?.[String(l)];
    histBox.replaceChildren(
      h('div.keys', h('span.readout.sm', h('span.u', 'layer'), h('span.v', String(l)), h('span.u', 'sep'), h('span.v', fmt(sep[l])))),
      ...(hist ? [C.histChart({ hist })] : []));
  }

  function head(e) {
    return h('header.pa-head',
      h('span.ed-icon', icon(e.type)),
      h('h2', C.editTitle(e.type)),
      h('span.grow'),
      toggle('On', e.on, () => store.toggleEdit(e.id), { 'data-k': 'on' }));
  }

  function directionFields(e) {
    const up = (patch) => store.updateEdit(e.id, patch);
    const cur = () => store.get().edits.find((x) => x.id === e.id) || e;
    const [a, b] = rangeOf(e);
    return [
      C.probePicker({ state: st, value: e.probe, onChange: (v) => up({ probe: v }), key: 'probe' }),
      C.segField({
        label: 'Mode', value: e.mode, options: [['remove', 'Remove'], ['strengthen', 'Strengthen'], ['link', 'Link']],
        onChange: (v) => up(v === 'link' ? { mode: v, to: cur().to || st.probes.find((p) => p.id !== cur().probe)?.id || st.gallery[0]?.id } : { mode: v, to: undefined }),
      }),
      e.mode === 'link' ? C.probePicker({ label: 'To', state: st, value: e.to, onChange: (v) => up({ to: v }), key: 'to' }) : null,
      C.rangeNum({ label: 'Strength', value: e.strength ?? 1, min: 0, max: 2, step: 0.05, onChange: (v) => up({ strength: v }), key: 'strength' }),
      C.optional({
        label: 'Peak', present: e.peak != null,
        onToggle: (on) => up({ peak: on ? Math.round((a + b) / 2) : undefined }),
        build: () => h('span.pa-val', String(e.peak)),
      }),
      C.layerOptional({ label: 'Source layer', value: e.source_layer, n: L, def: e.peak ?? a, onChange: (v) => up({ source_layer: v }), key: 'source' }),
      C.checks({ label: 'Targets', options: [['attn', 'Attention'], ['mlp', 'MLP']], value: e.targets || ['attn'], onChange: (v) => up({ targets: v }) }),
      h('hr.seam'),
      C.tuneControl(ctx, e),
    ];
  }

  function expertFields(e) {
    const up = (patch) => store.updateEdit(e.id, patch);
    const amount = C.rangeNum({ label: 'Amount', value: e.amount ?? 1, min: 0, max: 10, step: 0.1, disabled: e.mode === 'remove', onChange: (v) => up({ amount: v }), key: 'amount' });
    const mode = C.segField({ label: 'Mode', value: e.mode, options: Object.entries(MODES), onChange: (v) => { amount.setDisabled(v === 'remove'); up({ mode: v }); } });
    for (const b of mode.querySelectorAll('button')) b.prepend(h('span.pa-gl', { class: b.dataset.v, 'aria-hidden': 'true' }));
    const n = (e.experts || []).length;
    return [mode, amount, h('div.field.row', h('span.lbl', 'Experts'), h('div', h('span.readout.sm', h('span.v', String(n)), h('span.u', `of ${m.experts}`))))];
  }

  function structureFields(e) {
    const up = (patch) => store.updateEdit(e.id, patch);
    const { seg } = ctx.ui;
    return [
      C.optional({
        label: 'Loop passes', present: e.loop_passes != null,
        onToggle: (on) => up({ loop_passes: on ? m.loop.passes : undefined }),
        build: () => seg(Array.from({ length: m.loop.passes }, (_, i) => [String(i + 1), String(i + 1)]), String(e.loop_passes), (v) => up({ loop_passes: +v }), 'Loop passes'),
      }),
      C.optional({
        label: 'Loop range', present: e.loop_range != null,
        onToggle: (on) => up({ loop_range: on ? [m.loop.start, m.loop.end] : undefined }),
        build: () => h('span.pa-val', `${e.loop_range[0]} to ${e.loop_range[1] - 1}`),
      }),
      C.optional({
        label: 'Experts per token', present: e.experts_per_token != null,
        onToggle: (on) => up({ experts_per_token: on ? m.expertsPerToken : undefined }),
        build: () => C.rangeNum({ label: 'Experts per token', value: e.experts_per_token, min: 1, max: m.expertsPerToken, step: 1, onChange: (v) => up({ experts_per_token: v }), key: 'ept' }).querySelector('.range'),
      }),
    ];
  }

  function mergeFields(e) {
    const up = (patch) => store.updateEdit(e.id, patch);
    const others = Object.values(ctx.models).filter((x) => x.id !== ctx.project.model).map((x) => [x.id, x.name]);
    return [
      C.selectField({ label: 'Other model', options: others.length ? others : Object.values(ctx.models).map((x) => [x.id, x.name]), value: e.with, onChange: (v) => up({ with: v }), key: 'with' }),
      C.rangeNum({ label: 'Ratio', value: e.ratio ?? 0.3, min: 0, max: 1, step: 0.05, onChange: (v) => up({ ratio: v }), key: 'ratio' }),
      C.ratioOptional({ label: 'Attention ratio', value: e.attn_ratio, def: e.ratio ?? 0.3, onChange: (v) => up({ attn_ratio: v }), key: 'attn' }),
      C.ratioOptional({ label: 'Expert ratio', value: e.expert_ratio, def: e.ratio ?? 0.3, onChange: (v) => up({ expert_ratio: v }), key: 'xr' }),
      C.optional({
        label: 'Layers', present: e.layers != null,
        onToggle: (on) => up({ layers: on ? [0, L - 1] : undefined }),
        build: () => h('span.pa-val', `${e.layers[0]} to ${e.layers[1]}`),
      }),
    ];
  }

  function buildCtl() {
    const sel = selected();
    const e = sel.item;
    if (!e) return null;
    if (sel.kind === 'probe') {
      const isGallery = String(e.id).startsWith('gallery:') || e.gallery;
      const ed = isGallery ? C.galleryView(ctx, e) : C.probeEditor(ctx, e);
      ed.classList.add('pa-probe');
      const body = ed.querySelector('.ed-body');
      if (body) body.prepend(histBox);
      afterPick();
      return ed;
    }
    const fields = { direction: directionFields, expert: expertFields, structure: structureFields, merge: mergeFields }[e.type];
    return h('section.pa-ed', { 'aria-label': C.editTitle(e.type) }, head(e), h('div.pa-fields', fields ? fields(e) : null));
  }

  // Rebuild the fields only when the item changes from outside them, keeping focus.
  let shown = null, shape = null, local = false;
  const mark = () => { local = true; queueMicrotask(() => { local = false; }); };
  ctl.addEventListener('change', mark, true);
  ctl.addEventListener('click', mark, true);
  function renderCtl() {
    const ref = st.active;
    const item = ref && ref !== 'toml' ? C.itemFor(st, ref) : null;
    const t = st.tune;
    const sig = ref + '|' + JSON.stringify(item) + '|' + (t?.status || '') + (t?.editId || '') + '|' + st.probes.length + st.gallery.length;
    if (sig === shown) return;
    const sh = ref + '|' + JSON.stringify(item ? [Object.keys(item).sort(), item.type, item.mode, item.separation, !!item.hist] : '') + '|' + (t?.status || '') + (t?.editId || '');
    const wasLocal = local && sh === shape;
    shown = sig;
    shape = sh;
    if (wasLocal) return;
    const focusKey = ctl.contains(document.activeElement) ? document.activeElement.dataset.k : null;
    ctl.replaceChildren();
    const node = buildCtl();
    if (node) ctl.append(node);
    if (focusKey) ctl.querySelector(`[data-k="${focusKey}"]`)?.focus();
  }

  /* ---------- lifecycle ---------- */

  let lastSize = '';
  const ro = new ResizeObserver(() => {
    root.classList.toggle('short', draw.clientHeight < 480);
    const k = draw.clientHeight + 'x' + (root.clientWidth > 860);
    if (k !== lastSize) { lastSize = k; render(); }
  });
  ro.observe(root);

  function update(state) {
    st = state;
    if (drag && selected().item?.id !== drag.id) { drag = null; root.classList.remove('dragging'); }
    root.dataset.kind = selected().kind || '';
    renderCtl();
    render();
  }
  update(st);

  return {
    update,
    destroy() {
      ro.disconnect();
      el.replaceChildren();
    },
  };
}
