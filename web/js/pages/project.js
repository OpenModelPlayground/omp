import * as api from '../api.js';
import * as jobs from '../jobs.js';
import * as ui from '../ui.js';
import * as C from '../controls.js';
import * as E from '../editors.js';
import { mountFrame, onStatus, status } from '../frame.js';
import { MODELS, modelFacts, loopBounds } from '../models.js';
import { createStore, parseRef, refOf } from '../store.js';
import { mountSide } from '../project/side.js';
import { mountBottom } from '../project/bottom.js';
import { mountTrial } from '../project/trial.js';
import { mountToml } from '../project/toml.js';
import { createResults } from '../project/results.js';

const { h, icon, iconKey, seg, clear } = ui;

const q = new URLSearchParams(location.search);
const pid = q.get('id');
if (!pid) location.replace('index.html');
let mode = q.get('mode') === 'trial' ? 'trial' : 'ide';
const panelName = ['a', 'b', 'c'].includes(q.get('panel')) ? q.get('panel') : 'plain';

const store = createStore(pid);
const modeSeg = seg([['ide', 'IDE'], ['trial', 'Trial']], mode, setMode, 'Mode');
const crumb = {
  label: '',
  async onRename(name) {
    await store.rename(name);
    if (ctx.project) ctx.project.name = name;
    document.title = `${name} | OMP`;
  },
};
const frame = mountFrame({ crumbs: [crumb], middle: modeSeg });
const main = document.getElementById('main');

function setParam(k, v) {
  const u = new URL(location.href);
  u.searchParams.set(k, v);
  history.replaceState(null, '', u);
}

/* ---------- layout ---------- */

const LKEY = 'omp.layout';
const sizes = { side: 300, bottom: Math.round(Math.max(160, Math.min(280, innerHeight * 0.3))), ...JSON.parse(localStorage.getItem(LKEY) || '{}') };
const applySizes = () => {
  main.style.setProperty('--side', sizes.side + 'px');
  main.style.setProperty('--bottom', sizes.bottom + 'px');
};

function splitter(which, label) {
  const vertical = which === 'side';
  const s = h('div.split', {
    class: vertical ? 'split-v' : 'split-h',
    role: 'separator', tabIndex: 0, 'aria-label': label,
    'aria-orientation': vertical ? 'vertical' : 'horizontal',
  });
  const lim = () => (vertical ? [200, Math.max(220, innerWidth * 0.5)] : [96, Math.max(120, innerHeight - 220)]);
  const setv = (v) => {
    const [a, b] = lim();
    sizes[which] = Math.round(Math.max(a, Math.min(b, v)));
    s.setAttribute('aria-valuenow', sizes[which]);
    applySizes();
  };
  const save = () => localStorage.setItem(LKEY, JSON.stringify(sizes));
  s.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    s.setPointerCapture(e.pointerId);
    const start = vertical ? e.clientX : e.clientY;
    const base = sizes[which];
    const move = (ev) => setv(vertical ? base + (ev.clientX - start) : base - (ev.clientY - start));
    const up = () => { s.removeEventListener('pointermove', move); s.removeEventListener('pointerup', up); save(); };
    s.addEventListener('pointermove', move);
    s.addEventListener('pointerup', up);
  });
  s.addEventListener('keydown', (e) => {
    const d = { ArrowLeft: -16, ArrowRight: 16, ArrowUp: 16, ArrowDown: -16 }[e.key];
    if (d == null) return;
    e.preventDefault();
    setv(sizes[which] + (vertical ? d : d));
    save();
  });
  s.setAttribute('aria-valuenow', sizes[which]);
  return s;
}

const side = h('aside.side', { 'aria-label': 'Edits and probes' });
const tabs = h('div.tabs.main-tabs', { role: 'tablist', 'aria-label': 'Open items' });
const tools = h('div.tab-tools');
const variantEl = h('div.variant');
const tomlEl = h('div.toml-host', { hidden: true });
const center = h('section.center', { 'aria-label': 'Editor' }, h('div.tab-row', tabs, tools), variantEl, tomlEl);
const bottomEl = h('section.bottom', { 'aria-label': 'Results' });
const ideEl = h('div.ide-grid', side, splitter('side', 'Resize side panel'), center, splitter('bottom', 'Resize bottom panel'), bottomEl);
const trialEl = h('div.trial-host');
main.append(ideEl, trialEl);
applySizes();

/* ---------- ctx for main-panel variants ---------- */

let bottom;
const ctx = {
  pid,
  project: null,
  model: null,
  models: MODELS,
  loopBounds,
  store,
  api,
  jobs: {
    start: (kind, input, opts) => jobs.start(pid, kind, input, opts),
    run: (kind, input, opts) => jobs.run(pid, kind, input, opts),
    fraction: jobs.fraction,
    active: jobs.active,
    subscribe: jobs.subscribe,
  },
  tune: {
    async start(editId, method, total) {
      const prev = store.get().tune;
      if (prev?.job) prev.job.cancel();
      store.set({ tune: { editId, method, total, trials: [], front: [], status: 'running', chosen: null } });
      bottom?.show('tune');
      try {
        const stack = await store.flush();
        const job = await jobs.start(pid, 'tune', { stack, edit_id: editId, method, trials: total }, {
          onProgress: (s) => {
            const p = s.progress || {};
            const t = store.get().tune;
            if (t?.job === job) store.set({ tune: { ...t, trials: p.trials || t.trials, front: p.front || t.front } });
          },
        });
        store.set({ tune: { ...store.get().tune, job } });
        const r = await job.promise;
        store.set({ tune: { ...store.get().tune, trials: r.trials || [], front: r.front || [], status: 'done', job: null } });
      } catch (e) {
        const t = store.get().tune;
        store.set({ tune: { ...t, status: e.cancelled ? 'stopped' : 'error', error: e.cancelled ? null : e.message, job: null } });
      }
    },
    stop() {
      store.get().tune?.job?.cancel();
    },
    choose(i) {
      const t = store.get().tune;
      const tr = t?.trials?.[i];
      if (!tr || !store.get().edits.some((e) => e.id === t.editId)) return;
      store.updateEdit(t.editId, ui.clone(tr.params || {}));
      store.set({ tune: { ...store.get().tune, chosen: i } });
    },
  },
  controls: {
    ...C,
    editEditor: E.editEditor,
    directionEditor: E.directionEditor,
    expertEditor: E.expertEditor,
    structureEditor: E.structureEditor,
    mergeEditor: E.mergeEditor,
    probeEditor: E.probeEditor,
    benchEditor: E.benchEditor,
    galleryView: E.galleryView,
    probeResults: E.probeResults,
    tuneControl: E.tuneControl,
    tryIt: E.tryIt,
    mountEditor: E.mountEditor,
    editLabel: E.editLabel,
    editTitle: E.editTitle,
    editLayers: E.editLayers,
    miniScale: E.miniScale,
    probeName: E.probeName,
    itemFor: E.itemFor,
  },
  ui,
  refOf,
  parseRef,
  status,
  layout: {
    showBottom: (tab) => bottom?.show(tab),
    setTabsVisible: (v) => { center.querySelector('.tab-row').hidden = !v; },
  },
};

/* ---------- tabs ---------- */

function tabLabel(state, ref) {
  if (ref === 'toml') return ['text', 'Edits text'];
  const r = parseRef(ref);
  const item = E.itemFor(state, ref);
  if (!item) return [r.kind === 'edit' ? 'direction' : r.kind === 'bench' ? 'bench' : 'probe', r.id];
  if (r.kind === 'bench') return ['bench', item.name || item.id];
  if (r.kind === 'edit') return [item.type, E.editLabel(item, state)];
  return [r.kind === 'gallery' ? 'gallery' : 'probe', item.name || item.id];
}

let lastTabs = '';
function renderTabs(state) {
  const sig = JSON.stringify([state.open, state.active, state.open.map((r) => tabLabel(state, r))]);
  if (sig === lastTabs) return;
  lastTabs = sig;
  const hadFocus = tabs.contains(document.activeElement);
  clear(tabs);
  state.open.forEach((ref, i) => {
    const [ic, label] = tabLabel(state, ref);
    const on = ref === state.active;
    const t = h('div.tab-wrap', { class: on ? 'on' : '' },
      h('button.tab', { type: 'button', role: 'tab', 'aria-selected': String(on), tabIndex: on ? 0 : -1, onclick: () => store.select(ref) }, icon(ic), h('span.tab-label', label)),
      h('button.tab-x', { type: 'button', title: 'Close', 'aria-label': `Close ${label}`, onclick: () => store.close(ref) }, icon('close')));
    t.firstChild.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        const n = state.open[(i + (e.key === 'ArrowRight' ? 1 : state.open.length - 1)) % state.open.length];
        store.select(n);
        requestAnimationFrame(() => tabs.querySelector('[aria-selected="true"]')?.focus());
      } else if (e.key === 'Delete') store.close(ref);
    });
    tabs.append(t);
  });
  if (hadFocus) tabs.querySelector('[aria-selected="true"]')?.focus();
}

tools.append(
  iconKey('text', 'Edits text', () => store.open('toml')),
  iconKey('export', 'Export', () => { bottom?.show('exports'); bottomEl.querySelector('#ex-name')?.focus(); }),
);

/* ---------- mode ---------- */

let trial = null;
function setMode(m) {
  mode = m;
  modeSeg.set(m);
  setParam('mode', m);
  ideEl.hidden = m !== 'ide';
  trialEl.hidden = m !== 'trial';
  if (m === 'trial') {
    if (!trial) trial = mountTrial(trialEl, ctx);
    trial.show();
  }
}

/* ---------- keyboard ---------- */

document.addEventListener('keydown', (e) => {
  if (mode !== 'ide' || !(e.metaKey || e.ctrlKey)) return;
  const t = e.target;
  if (t.closest && t.closest('input, textarea, select, [contenteditable]')) return;
  const k = e.key.toLowerCase();
  if (k === 'z' && !e.shiftKey) { e.preventDefault(); store.undo(); }
  else if ((k === 'z' && e.shiftKey) || k === 'y') { e.preventDefault(); store.redo(); }
});

/* ---------- start ---------- */

async function start() {
  try {
    await store.load();
  } catch (e) {
    main.replaceChildren(h('div.page', h('p.err', e.message), h('a', { href: 'index.html' }, 'Projects')));
    return;
  }
  const st = store.get();
  ctx.project = { id: st.project.id, model: st.project.model, name: st.project.name };
  ctx.model = modelFacts(st.project.model);
  crumb.label = st.project.name;
  const crumbEl = frame.el.querySelector('.crumb');
  if (crumbEl) crumbEl.textContent = st.project.name || pid;
  document.title = `${st.project.name || 'Project'} | OMP`;

  ctx.bench = createResults(ctx);
  const sideCtl = mountSide(side, ctx);
  bottom = mountBottom(bottomEl, ctx);
  const toml = mountToml(tomlEl, ctx);

  let variant;
  try {
    const mod = await import(`../panels/${panelName}.js`);
    variant = mod.mount(variantEl, ctx);
  } catch (err) {
    console.warn(`panel ${panelName}:`, err.message);
    const mod = await import('../panels/plain.js');
    variant = mod.mount(variantEl, ctx);
  }

  let wasToml = false;
  const render = (state) => {
    sideCtl.update(state);
    renderTabs(state);
    const isToml = state.active === 'toml';
    variantEl.hidden = isToml;
    tomlEl.hidden = !isToml;
    if (isToml && !wasToml) toml.show();
    wasToml = isToml;
    toml.update(state);
    bottom.update(state);
    variant.update(state);
  };
  store.subscribe(render);
  onStatus((s) => store.set({ lease: s.lease, me: s.me }));
  if (st.edits[0]) store.open(refOf('edit', st.edits[0].id));
  else render(store.get());
  setMode(mode);
}

ideEl.hidden = mode !== 'ide';
trialEl.hidden = mode !== 'trial';
start();
