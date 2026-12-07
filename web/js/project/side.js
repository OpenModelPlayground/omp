import { h, icon, iconKey, confirmIcon, toggle, menu, fmt, clear } from '../ui.js';
import { refOf } from '../store.js';
import { editLabel, miniScale } from '../editors.js';

const ADD = [
  ['direction', 'Direction'],
  ['expert', 'Experts'],
  ['structure', 'Structure'],
  ['merge', 'Merge'],
];

export function mountSide(el, ctx) {
  const { store } = ctx;
  const undo = iconKey('undo', 'Undo', () => store.undo());
  const redo = iconKey('redo', 'Redo', () => store.redo());
  const up = iconKey('up', 'Move up', () => move(-1));
  const down = iconKey('down', 'Move down', () => move(1));
  const add = iconKey('plus', 'Add edit', () => menu(add, ADD.map(([t, l]) => ({ label: l, icon: t, onclick: () => store.addEdit(t) }))), { 'aria-haspopup': 'menu', 'aria-expanded': 'false' });
  const saveErr = h('p.err.save-err', { role: 'alert' });
  const list = h('ul.rows.stack-list', { 'aria-label': 'Stack' });
  const probeList = h('ul.rows', { 'aria-label': 'Probes' });
  const galleryList = h('ul.rows', { 'aria-label': 'Gallery' });
  const addProbe = iconKey('plus', 'Add probe', async () => {
    try { await store.addProbe(); } catch (e) { saveErr.textContent = e.message; }
  });

  el.append(
    h('section.side-sec.stack-sec', { 'aria-labelledby': 'h-stack' },
      h('header.sec-head', h('h2', { id: 'h-stack' }, 'Stack'), h('span.grow'), undo, redo, up, down, add),
      saveErr,
      list),
    h('section.side-sec.probe-sec', { 'aria-labelledby': 'h-probes' },
      h('header.sec-head', h('h2', { id: 'h-probes' }, 'Probes'), h('span.grow'), addProbe),
      probeList,
      h('h3.sub', { id: 'h-gallery' }, 'Gallery'),
      galleryList),
  );

  function selectedEditId() {
    const a = store.get().active;
    return a && a.startsWith('edit:') ? a.slice(5) : null;
  }

  function move(d) {
    const id = selectedEditId();
    if (!id) return;
    const i = store.get().edits.findIndex((e) => e.id === id);
    store.moveEdit(id, i + d);
    requestAnimationFrame(() => list.querySelector(`[data-id="${CSS.escape(id)}"] .row-main`)?.focus());
  }

  let dragId = null;

  function editRow(e, i, state) {
    const ref = refOf('edit', e.id);
    const sel = state.active === ref;
    const grip = h('button.grip', { type: 'button', title: 'Move', 'aria-label': 'Move', tabIndex: -1 }, icon('grip'));
    const main = h('button.row-main', { type: 'button', 'aria-current': sel ? 'true' : null, onclick: () => store.open(ref) },
      h('span.row-icon', icon(e.type)),
      h('span.row-label', editLabel(e, state)),
      miniScale(e, ctx.model));
    const sw = toggle(null, e.on, () => store.toggleEdit(e.id), { 'aria-label': `${editLabel(e, state)} on` });
    const del = confirmIcon('trash', 'Delete', () => store.removeEdit(e.id));
    const li = h('li.srow', { 'data-id': e.id, class: sel ? 'sel' : '', draggable: 'true' }, grip, main, sw, del);
    if (!e.on) li.classList.add('off');
    li.addEventListener('keydown', (ev) => {
      if (ev.altKey && (ev.key === 'ArrowUp' || ev.key === 'ArrowDown')) {
        ev.preventDefault();
        store.open(ref);
        move(ev.key === 'ArrowUp' ? -1 : 1);
      }
    });
    li.addEventListener('dragstart', (ev) => {
      dragId = e.id;
      ev.dataTransfer.effectAllowed = 'move';
      ev.dataTransfer.setData('text/x-omp-edit', e.id);
      li.classList.add('dragging');
    });
    li.addEventListener('dragend', () => { dragId = null; li.classList.remove('dragging'); clearMarks(); });
    li.addEventListener('dragover', (ev) => {
      if (!dragId) return;
      ev.preventDefault();
      const r = li.getBoundingClientRect();
      const after = ev.clientY > r.top + r.height / 2;
      clearMarks();
      li.classList.add(after ? 'drop-after' : 'drop-before');
    });
    li.addEventListener('drop', (ev) => {
      if (!dragId) return;
      ev.preventDefault();
      const r = li.getBoundingClientRect();
      const after = ev.clientY > r.top + r.height / 2;
      const from = store.get().edits.findIndex((x) => x.id === dragId);
      let to = i + (after ? 1 : 0);
      if (from < to) to--;
      clearMarks();
      store.moveEdit(dragId, to);
    });
    return li;
  }

  const clearMarks = () => list.querySelectorAll('.drop-before,.drop-after').forEach((x) => x.classList.remove('drop-before', 'drop-after'));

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

  let last = '';
  function update(state) {
    undo.disabled = !state.canUndo;
    redo.disabled = !state.canRedo;
    const selId = selectedEditId();
    const idx = state.edits.findIndex((e) => e.id === selId);
    up.disabled = idx <= 0;
    down.disabled = idx < 0 || idx >= state.edits.length - 1;
    saveErr.textContent = state.saveError || '';
    const sig = JSON.stringify([state.edits, state.active, state.probes.map((p) => [p.id, p.name, p.separation]), state.gallery.map((g) => g.id)]);
    if (sig === last) return;
    last = sig;
    const focused = el.contains(document.activeElement) ? document.activeElement : null;
    const focusId = focused?.closest('li')?.dataset.id;
    const focusCls = focused?.className;
    clear(list);
    state.edits.forEach((e, i) => list.append(editRow(e, i, state)));
    if (!state.edits.length) list.append(h('li.srow.empty', h('button.key', { type: 'button', onclick: (ev) => add.click(ev) }, icon('plus'), 'Add edit')));
    clear(probeList);
    for (const p of state.probes) probeList.append(probeRow(p, state, false));
    if (!state.probes.length) probeList.append(h('li.srow.empty', h('button.key', { type: 'button', onclick: () => addProbe.click() }, icon('plus'), 'Add probe')));
    clear(galleryList);
    for (const g of state.gallery) galleryList.append(probeRow(g, state, true));
    if (focusId && focusCls) list.querySelector(`[data-id="${CSS.escape(focusId)}"] .${focusCls.split(' ')[0]}`)?.focus();
  }

  return { update };
}
