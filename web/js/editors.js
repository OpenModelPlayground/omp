// Editors for edits and probes, the tune action and the try-it area.
// Built from the primitives in controls.js; every variant can reuse them.
import { h, icon, toggle, seg, key, busy, fmt, clear } from './ui.js';
import { MODELS } from './models.js';
import { parseRef, refOf } from './store.js';
import * as C from './controls.js';

const TITLES = { direction: 'Direction', expert: 'Experts', structure: 'Structure', merge: 'Merge' };
const MODE = { remove: 'Remove', strengthen: 'Strengthen', link: 'Link', boost: 'Boost', mute: 'Mute' };

export function probeName(state, ref) {
  if (!ref) return '';
  const p = state.probes.find((x) => x.id === ref) || state.gallery.find((x) => x.id === ref);
  return p ? p.name || p.id : String(ref).replace(/^gallery:/, '');
}

export function editLabel(e, state) {
  switch (e.type) {
    case 'direction': return `${MODE[e.mode] || e.mode} ${probeName(state, e.probe) || 'direction'}`;
    case 'expert': return `${MODE[e.mode] || e.mode} ${e.experts?.length ? C.compactList(e.experts) : 'experts'}`;
    case 'structure': return 'Structure';
    case 'merge': return `Merge ${(MODELS[e.with]?.name || e.with || '').split(' ')[0]}`;
    default: return e.type;
  }
}

export const editIcon = (type) => icon(type);
export const editTitle = (type) => TITLES[type] || type;

// Layers an edit touches, inclusive, for the layer scale.
export function editLayers(e, model) {
  if (e.type === 'structure') {
    if (!e.loop_range) return null;
    return [e.loop_range[0], e.loop_range[1] - 1];
  }
  if (e.type === 'merge' && !e.layers) return [0, model.layers - 1];
  return e.layers || null;
}

export function miniScale(e, model) {
  const r = editLayers(e, model);
  const s = h('span.scale', { style: { '--n': model.layers }, 'aria-hidden': 'true' });
  if (!e.on) s.classList.add('off');
  for (let i = 0; i < model.layers; i++) s.append(h('i', { class: r && i >= r[0] && i <= r[1] ? 'on' : '' }));
  return s;
}

/* ---------- edit editors ---------- */

function header(ctx, e) {
  return h('header.ed-head',
    h('span.ed-icon', editIcon(e.type)),
    h('h2', editTitle(e.type)),
    h('span.grow'),
    toggle('On', e.on, () => ctx.store.toggleEdit(e.id), { 'data-k': 'on' }));
}

export function directionEditor(ctx, e) {
  const st = ctx.store.get();
  const n = ctx.model.layers;
  const up = (patch) => ctx.store.updateEdit(e.id, patch);
  const cur = () => ctx.store.get().edits.find((x) => x.id === e.id) || e;
  const body = h('div.ed-body',
    C.probePicker({ state: st, value: e.probe, onChange: (v) => up({ probe: v }), key: 'probe' }),
    C.segField({
      label: 'Mode', value: e.mode, options: [['remove', 'Remove'], ['strengthen', 'Strengthen'], ['link', 'Link']],
      onChange: (v) => up(v === 'link' ? { mode: v, to: cur().to || st.probes.find((p) => p.id !== cur().probe)?.id || st.gallery[0]?.id } : { mode: v, to: undefined }),
    }),
    e.mode === 'link' ? C.probePicker({ label: 'To', state: st, value: e.to, onChange: (v) => up({ to: v }), key: 'to' }) : null,
    C.rangeNum({ label: 'Strength', value: e.strength ?? 1, min: 0, max: 2, step: 0.05, onChange: (v) => up({ strength: v }), key: 'strength' }),
    h('hr.seam'),
    C.layerRange({
      label: 'Layers', value: e.layers, n, peak: e.peak, key: 'layers',
      onChange: (v) => { const pk = cur().peak; up({ layers: v, ...(pk != null ? { peak: Math.max(v[0], Math.min(v[1], pk)) } : {}) }); },
    }),
    C.layerOptional({ label: 'Peak', value: e.peak, n, def: Math.round(((e.layers?.[0] ?? 0) + (e.layers?.[1] ?? n - 1)) / 2), onChange: (v) => up({ peak: v }), key: 'peak' }),
    C.layerOptional({ label: 'Source layer', value: e.source_layer, n, def: e.peak ?? e.layers?.[0] ?? 0, onChange: (v) => up({ source_layer: v }), key: 'source' }),
    C.checks({ label: 'Targets', options: [['attn', 'Attention'], ['mlp', 'MLP']], value: e.targets || ['attn'], onChange: (v) => up({ targets: v }) }),
    h('hr.seam'),
    tuneControl(ctx, e),
  );
  return h('section.editor', { 'aria-label': editTitle(e.type) }, header(ctx, e), body);
}

export function expertEditor(ctx, e) {
  const n = ctx.model.layers;
  const up = (patch) => ctx.store.updateEdit(e.id, patch);
  const amount = C.rangeNum({ label: 'Amount', value: e.amount ?? 1, min: 0, max: 10, step: 0.1, disabled: e.mode === 'remove', onChange: (v) => up({ amount: v }), key: 'amount' });
  const body = h('div.ed-body',
    C.layerRange({ label: 'Layers', value: e.layers, n, onChange: (v) => up({ layers: v }), key: 'layers' }),
    C.numberList({ label: 'Experts', value: e.experts, max: ctx.model.experts - 1, onChange: (v) => up({ experts: v }), key: 'experts' }),
    C.segField({ label: 'Mode', value: e.mode, options: [['boost', 'Boost'], ['mute', 'Mute'], ['remove', 'Remove']], onChange: (v) => { amount.setDisabled(v === 'remove'); up({ mode: v }); } }),
    amount,
  );
  return h('section.editor', { 'aria-label': editTitle(e.type) }, header(ctx, e), body);
}

export function structureEditor(ctx, e) {
  const m = ctx.model;
  const up = (patch) => ctx.store.updateEdit(e.id, patch);
  const body = h('div.ed-body',
    C.optional({
      label: 'Loop passes', present: e.loop_passes != null,
      onToggle: (on) => up({ loop_passes: on ? m.loop.passes : undefined }),
      build: () => seg([['1', '1'], ['2', '2'], ['3', '3']].slice(0, m.loop.passes), String(e.loop_passes), (v) => up({ loop_passes: +v }), 'Loop passes'),
    }),
    C.optional({
      label: 'Loop range', present: e.loop_range != null,
      onToggle: (on) => up({ loop_range: on ? [m.loop.start, m.loop.end] : undefined }),
      build: () => C.loopRange({ label: 'Loop range', value: e.loop_range, model: m, onChange: (v) => up({ loop_range: v }) }),
    }),
    C.optional({
      label: 'Experts per token', present: e.experts_per_token != null,
      onToggle: (on) => up({ experts_per_token: on ? m.expertsPerToken : undefined }),
      build: () => C.rangeNum({ label: 'Experts per token', value: e.experts_per_token, min: 1, max: m.expertsPerToken, step: 1, onChange: (v) => up({ experts_per_token: v }), key: 'ept' }).querySelector('.range'),
    }),
  );
  return h('section.editor', { 'aria-label': editTitle(e.type) }, header(ctx, e), body);
}

export function mergeEditor(ctx, e) {
  const n = ctx.model.layers;
  const up = (patch) => ctx.store.updateEdit(e.id, patch);
  const others = Object.values(MODELS).filter((m) => m.id !== ctx.project.model).map((m) => [m.id, m.name]);
  const body = h('div.ed-body',
    C.selectField({ label: 'Other model', options: others.length ? others : Object.values(MODELS).map((m) => [m.id, m.name]), value: e.with, onChange: (v) => up({ with: v }), key: 'with' }),
    C.rangeNum({ label: 'Ratio', value: e.ratio ?? 0.3, min: 0, max: 1, step: 0.05, onChange: (v) => up({ ratio: v }), key: 'ratio' }),
    C.ratioOptional({ label: 'Attention ratio', value: e.attn_ratio, def: e.ratio ?? 0.3, onChange: (v) => up({ attn_ratio: v }), key: 'attn' }),
    C.ratioOptional({ label: 'Expert ratio', value: e.expert_ratio, def: e.ratio ?? 0.3, onChange: (v) => up({ expert_ratio: v }), key: 'xr' }),
    C.optional({
      label: 'Layers', present: e.layers != null,
      onToggle: (on) => up({ layers: on ? [0, n - 1] : undefined }),
      build: () => C.layerRange({ label: 'Layers', value: e.layers, n, onChange: (v) => up({ layers: v }), key: 'layers' }).lastChild,
    }),
  );
  return h('section.editor', { 'aria-label': editTitle(e.type) }, header(ctx, e), body);
}

export function editEditor(ctx, e) {
  const fn = { direction: directionEditor, expert: expertEditor, structure: structureEditor, merge: mergeEditor }[e.type];
  return fn ? fn(ctx, e) : h('section.editor', h('p.err', e.type));
}

/* ---------- tune ---------- */

export function tuneControl(ctx, e) {
  const t = ctx.store.get().tune;
  let method = t?.editId === e.id ? t.method : 'tpe';
  const trials = h('input', { type: 'number', min: 4, max: 512, step: 1, value: t?.editId === e.id ? t.total : 32, 'aria-label': 'Trials', style: { width: '5.5em' }, 'data-k': 'trials' });
  const running = t && t.status === 'running' && t.editId === e.id;
  const btn = key(running ? 'Stop' : 'Tune', null, running ? '' : 'primary', { 'data-k': 'tune' });
  if (running) btn.setAttribute('aria-busy', 'true');
  btn.addEventListener('click', () => (running ? ctx.tune.stop() : ctx.tune.start(e.id, method, +trials.value || 32)));
  return h('div.field.row', h('span.lbl', 'Tune'),
    h('div.keys', seg([['sweep', 'Sweep'], ['tpe', 'TPE']], method, (v) => { method = v; }, 'Method'), trials, btn));
}

/* ---------- probes ---------- */

export function probeEditor(ctx, p) {
  const up = (patch) => ctx.store.updateProbe(p.id, patch);
  const name = h('input.title-input', { value: p.name || '', 'aria-label': 'Name', 'data-k': 'name', spellcheck: false });
  name.addEventListener('change', () => up({ name: name.value.trim() || p.name }));
  const run = key('Run', null, 'primary', { 'data-k': 'run' });
  const err = h('span.err', { role: 'alert' });
  run.addEventListener('click', () => busy(run, async (prog) => {
    err.textContent = '';
    try {
      await ctx.store.flushProbe(p.id);
      const r = await ctx.jobs.run('probe', { probe_id: p.id }, { onProgress: (s) => { const f = ctx.jobs.fraction(s); if (f != null) prog(f); } });
      ctx.store.setProbe(p.id, { separation: r?.separation, hist: r?.hist, status: 'ready' });
    } catch (e) { if (!e.cancelled) err.textContent = e.message; }
  }));
  const use = h('button.key', { type: 'button', 'data-k': 'use', onclick: () => ctx.store.addEdit('direction', { probe: p.id }) }, icon('direction'), 'Add edit');
  return h('section.editor.probe-ed', { 'aria-label': 'Probe' },
    h('header.ed-head', h('span.ed-icon', icon('probe')), name, h('span.grow'), err, run, use),
    h('div.ed-body',
      h('div.prompt-cols',
        C.promptList({ label: 'Positive', value: p.positive, onChange: (v) => up({ positive: v }), key: 'pos' }),
        C.promptList({ label: 'Negative', value: p.negative, onChange: (v) => up({ negative: v }), key: 'neg' })),
      probeResults(p)));
}

export function probeResults(p) {
  const sep = p.separation;
  if (!Array.isArray(sep) || !sep.length) return null;
  let layer = sep.indexOf(Math.max(...sep));
  const histSlot = h('div');
  const sepSlot = h('div');
  const layerOut = h('span.readout.sm', h('span.u', 'layer'), h('span.v', String(layer)), h('span.u', 'sep'), h('span.v', fmt(sep[layer])));
  const pick = (i) => {
    layer = i;
    layerOut.children[1].textContent = String(i);
    layerOut.children[3].textContent = fmt(sep[i]);
    sepSlot.replaceChildren(C.separationChart({ separation: sep, selected: i, onPick: pick }));
    const hist = Array.isArray(p.hist) ? p.hist[i] : p.hist?.[i] ?? p.hist?.[String(i)];
    histSlot.replaceChildren(hist ? C.histChart({ hist }) : '');
  };
  const sel = h('input', { type: 'number', min: 0, max: sep.length - 1, value: layer, 'aria-label': 'Layer', style: { width: '5em' } });
  sel.addEventListener('change', () => pick(Math.max(0, Math.min(sep.length - 1, +sel.value))));
  pick(layer);
  return h('div.probe-res', h('div.keys', h('h3', 'Separation'), layerOut, sel), h('div.charts', sepSlot, histSlot));
}

export function galleryView(ctx, g) {
  return h('section.editor', { 'aria-label': 'Gallery probe' },
    h('header.ed-head', h('span.ed-icon', icon('gallery')), h('h2', g.name), h('span.grow'),
      h('button.key.primary', { type: 'button', 'data-k': 'use', onclick: () => ctx.store.addEdit('direction', { probe: g.id }) }, icon('direction'), 'Add edit')),
    h('div.ed-body', probeResults(g)));
}

/* ---------- try it ---------- */

export function tryIt(ctx) {
  const prompt = h('textarea', { rows: 2, 'aria-label': 'Prompt', spellcheck: true, 'data-k': 'try' });
  const run = key('Try', null, '', { type: 'submit' });
  const orig = h('div.reply');
  const edit = h('div.reply');
  const err = h('span.err', { role: 'alert' });
  let job = null;
  const form = h('form.try', {
    onsubmit: (ev) => {
      ev.preventDefault();
      if (job) { job.cancel(); return; }
      const text = prompt.value.trim();
      if (!text) { prompt.focus(); return; }
      go(text);
    },
  },
  h('div.try-in', prompt, run),
  err,
  h('div.try-out',
    h('div.col', h('h3', 'Original'), orig),
    h('div.col', h('h3', 'Edited'), edit)));
  prompt.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); form.requestSubmit(); }
  });

  async function go(text) {
    err.textContent = '';
    clear(orig); clear(edit);
    run.setAttribute('aria-busy', 'true');
    run.textContent = 'Stop';
    try {
      const stack = await ctx.store.flush();
      job = await ctx.jobs.start('chat', { messages: [{ role: 'user', content: text }], stack, compare: true, max_tokens: 256 }, {
        onProgress: (s) => {
          const p = s.progress || {};
          if (p.original != null) orig.textContent = p.original;
          if (p.edited != null) edit.textContent = p.edited;
          else if (p.text != null) edit.textContent = p.text;
        },
      });
      const r = await job.promise;
      orig.textContent = r.original ?? '';
      clear(edit);
      if (Array.isArray(r.tokens) && r.tokens.length) {
        const max = Math.max(1e-6, ...r.tokens.map((t) => Math.abs(t.shift || 0)));
        for (const t of r.tokens) {
          const a = Math.round((Math.abs(t.shift || 0) / max) * 100);
          edit.append(a > 8 ? h('span.shift', { style: { '--a': a + '%' } }, t.text) : t.text);
        }
      } else edit.textContent = r.edited ?? r.text ?? '';
    } catch (e) {
      if (!e.cancelled) err.textContent = e.message;
    } finally {
      job = null;
      run.removeAttribute('aria-busy');
      run.textContent = 'Try';
    }
  }
  return form;
}

/* ---------- editor host ---------- */

// Mounts the editor for the active item and rebuilds it only when the item
// changes from outside the editor (undo, tune, another tab), keeping focus.
export function mountEditor(el, ctx) {
  let shown = null;
  let shape = null;
  let local = false;
  const mark = () => { local = true; queueMicrotask(() => { local = false; }); };
  el.addEventListener('change', mark, true);
  el.addEventListener('click', mark, true);
  function render(state) {
    const ref = state.active;
    const item = itemFor(state, ref);
    const sig = ref + '|' + JSON.stringify(item) + '|' + (state.tune?.status || '') + (state.tune?.editId || '') + '|' + state.probes.length + state.gallery.length;
    if (sig === shown) return;
    // A change made inside this editor only rebuilds it when the set of fields changes.
    const sh = ref + '|' + shapeOf(item) + '|' + (state.tune?.status || '') + (state.tune?.editId || '');
    const wasLocal = local && sh === shape;
    shown = sig;
    shape = sh;
    if (wasLocal) return;
    const focusKey = el.contains(document.activeElement) ? document.activeElement.dataset.k : null;
    clear(el);
    const r = parseRef(ref);
    if (!r || !item) return;
    if (r.kind === 'edit') el.append(editEditor(ctx, item));
    else if (r.kind === 'probe') el.append(probeEditor(ctx, item));
    else if (r.kind === 'gallery') el.append(galleryView(ctx, item));
    if (focusKey) el.querySelector(`[data-k="${focusKey}"]`)?.focus();
  }
  render(ctx.store.get());
  return { update: render, destroy: () => clear(el) };
}

function shapeOf(item) {
  if (!item) return '';
  return JSON.stringify([Object.keys(item).sort(), item.type, item.mode, item.separation, !!item.hist]);
}

export function itemFor(state, ref) {
  const r = parseRef(ref);
  if (!r) return null;
  if (r.kind === 'edit') return state.edits.find((e) => e.id === r.id) || null;
  if (r.kind === 'probe') return state.probes.find((p) => p.id === r.id) || null;
  if (r.kind === 'gallery') return state.gallery.find((p) => p.id === ref) || null;
  return null;
}

export { refOf };
