import { h, icon, iconKey, confirmIcon, toggle, menu, fmt, clear } from '../ui.js';
import { refOf, TIERS } from '../store.js';
import { editLabel, miniScale } from '../editors.js';
import { markArt } from '../marks.js';

const ADD = [
  ['direction', 'Direction'],
  ['expert', 'Experts'],
  ['structure', 'Structure'],
  ['merge', 'Merge'],
];

// Side panel: the edits (applied in a fixed order by type, so no reordering),
// probes with the gallery, and benchmarks (built-in tiers first, then custom).
export function mountSide(el, ctx) {
  const { store } = ctx;
  const undo = iconKey('undo', 'Undo', () => store.undo());
  const redo = iconKey('redo', 'Redo', () => store.redo());
  const add = iconKey('plus', 'Add edit', () => menu(add, ADD.map(([t, l]) => ({ label: l, icon: t, onclick: () => store.addEdit(t) }))), { 'aria-haspopup': 'menu', 'aria-expanded': 'false' });
  const saveErr = h('p.err.save-err', { role: 'alert' });
  const list = h('ul.rows.edits-list', { 'aria-label': 'Edits' });
  const probeList = h('ul.rows', { 'aria-label': 'Probes' });
  const galleryList = h('ul.rows', { 'aria-label': 'Gallery' });
  const benchList = h('ul.rows', { 'aria-label': 'Benchmarks' });
  const addProbe = iconKey('plus', 'Add probe', async () => {
    try { await store.addProbe(); } catch (e) { saveErr.textContent = e.message; }
  });
  const addBench = iconKey('plus', 'Add benchmark', async () => {
    try { await store.addBench(); } catch (e) { saveErr.textContent = e.message; }
  });

  el.append(
    h('section.side-sec.edits-sec', { 'aria-labelledby': 'h-edits' },
      h('header.sec-head', h('h2', { id: 'h-edits' }, 'Edits'), h('span.grow'), undo, redo, add),
      saveErr,
      list,
      h('div.side-mark', { 'aria-hidden': 'true' }, markArt('lanes'))),
    h('section.side-sec.probe-sec', { 'aria-labelledby': 'h-probes' },
      h('header.sec-head', h('h2', { id: 'h-probes' }, 'Probes'), h('span.grow'), addProbe),
      probeList,
      h('h3.sub', { id: 'h-gallery' }, 'Gallery'),
      galleryList),
    h('section.side-sec.bench-sec', { 'aria-labelledby': 'h-benches' },
      h('header.sec-head', h('h2', { id: 'h-benches' }, 'Benchmarks'), h('span.grow'), addBench),
      benchList),
  );

  function editRow(e, state) {
    const ref = refOf('edit', e.id);
    const sel = state.active === ref;
    const main = h('button.row-main', { type: 'button', 'aria-current': sel ? 'true' : null, onclick: () => store.open(ref) },
      h('span.row-icon', icon(e.type)),
      h('span.row-label', editLabel(e, state)),
      miniScale(e, ctx.model));
    const sw = toggle(null, e.on, () => store.toggleEdit(e.id), { 'aria-label': `${editLabel(e, state)} on` });
    const del = confirmIcon('trash', 'Delete', () => store.removeEdit(e.id));
    const li = h('li.srow', { 'data-id': e.id, class: sel ? 'sel' : '' }, main, sw, del);
    if (!e.on) li.classList.add('off');
    return li;
  }

  function probeRow(p, state, gallery) {
    const ref = gallery ? p.id : refOf('probe', p.id);
    const sel = state.active === ref;
    const sep = Array.isArray(p.separation) && p.separation.length ? Math.max(...p.separation) : null;
    const main = h('button.row-main', { type: 'button', 'aria-current': sel ? 'true' : null, onclick: () => store.open(ref) },
      h('span.row-icon', icon(gallery ? 'gallery' : 'probe')),
      h('span.row-label', p.name || p.id),
      sep != null ? h('span.readout.sm', { title: 'Separation', 'aria-label': `Separation ${fmt(sep)}` }, h('span.v', fmt(sep))) : null);
    const li = h('li.srow', { class: sel ? 'sel' : '' }, main);
    if (!gallery) li.append(confirmIcon('trash', 'Delete', async () => {
      try { await store.removeProbe(p.id); } catch (e) { saveErr.textContent = e.message; }
    }));
    return li;
  }

  function benchRow(b, state) {
    const ref = refOf('bench', b.id);
    const sel = state.active === ref;
    const main = h('button.row-main', { type: 'button', 'aria-current': sel ? 'true' : null, onclick: () => store.open(ref) },
      h('span.row-icon', icon('bench')),
      h('span.row-label', b.name || b.id),
      b.builtin ? null : h('span.row-kind', b.kind === 'choice' ? 'Choice' : 'Refusal'));
    const li = h('li.srow', { class: [sel ? 'sel' : '', b.builtin ? 'fixed' : ''].join(' ') }, main);
    if (!b.builtin) li.append(confirmIcon('trash', 'Delete', async () => {
      try { await store.removeBench(b.id); } catch (e) { saveErr.textContent = e.message; }
    }));
    return li;
  }

  let last = '';
  function update(state) {
    undo.disabled = !state.canUndo;
    redo.disabled = !state.canRedo;
    saveErr.textContent = state.saveError || '';
    const sig = JSON.stringify([state.edits, state.active, state.probes.map((p) => [p.id, p.name, p.separation]), state.gallery.map((g) => g.id), state.benches.map((b) => [b.id, b.name, b.kind])]);
    if (sig === last) return;
    last = sig;
    const focused = el.contains(document.activeElement) ? document.activeElement : null;
    const focusId = focused?.closest('li')?.dataset.id;
    const focusCls = focused?.className;
    clear(list);
    for (const e of state.edits) list.append(editRow(e, state));
    if (!state.edits.length) list.append(h('li.srow.empty', h('button.key', { type: 'button', onclick: (ev) => add.click(ev) }, icon('plus'), 'Add edit')));
    clear(probeList);
    for (const p of state.probes) probeList.append(probeRow(p, state, false));
    if (!state.probes.length) probeList.append(h('li.srow.empty', h('button.key', { type: 'button', onclick: () => addProbe.click() }, icon('plus'), 'Add probe')));
    clear(galleryList);
    for (const g of state.gallery) galleryList.append(probeRow(g, state, true));
    clear(benchList);
    for (const b of [...TIERS, ...state.benches]) benchList.append(benchRow(b, state));
    if (focusId && focusCls) list.querySelector(`[data-id="${CSS.escape(focusId)}"] .${focusCls.split(' ')[0]}`)?.focus();
  }

  return { update };
}
