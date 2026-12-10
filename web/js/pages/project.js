import * as jobs from '../jobs.js';
import * as ui from '../ui.js';
import * as E from '../editors.js';
import { mountFrame, onStatus } from '../frame.js';
import { modelFacts } from '../models.js';
import { createStore, parseRef, refOf } from '../store.js';
import { mountSide } from '../project/side.js';
import { mountBottom } from '../project/bottom.js';
import { mountTrial } from '../project/trial.js';
import { mountToml } from '../project/toml.js';
import { createResults, GRACE_MS } from '../project/results.js';
import { markArt } from '../marks.js';

const { h, icon, iconKey, seg, clear } = ui;

const q = new URLSearchParams(location.search);
const pid = q.get('id');
if (!pid) location.replace('index.html');
let mode = q.get('mode') === 'trial' ? 'trial' : 'ide';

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
const editorEl = h('div.main-ed');
const mainEl = h('div.main-host', editorEl, markArt('ridge', 'main-mark'));
const tomlEl = h('div.toml-host', { hidden: true });
const center = h('section.center', { 'aria-label': 'Editor' }, h('div.tab-row', tabs, tools), mainEl, tomlEl);
const bottomEl = h('section.bottom', { 'aria-label': 'Results' });
const ideEl = h('div.ide-grid', side, splitter('side', 'Resize side panel'), center, splitter('bottom', 'Resize bottom panel'), bottomEl);
const trialEl = h('div.trial-host');
main.append(ideEl, trialEl);
applySizes();

/* ---------- ctx shared by the panels ---------- */

let bottom;
const ctx = {
  pid,
  project: null,
  model: null,
  store,
  jobs: {
    start: (kind, input, opts) => jobs.start(pid, kind, input, opts),
    run: (kind, input, opts) => jobs.run(pid, kind, input, opts),
    fraction: jobs.fraction,
  },
  tune: {
    async start(editId, method, total) {
      const prev = store.get().tune;
      if (prev?.job) prev.job.cancel();
      const started = Date.now();
      const mine = () => store.get().tune?.started === started;
      store.set({ tune: { editId, method, total, trials: [], front: [], status: 'running', chosen: null, started, stage: 'queued' } });
      bottom?.show('tune');
      try {
        const toml = await store.flush();
        const job = await jobs.start(pid, 'tune', { toml, edit_id: editId, method, trials: total }, {
          onProgress: (s) => {
            const p = s.progress || {};
            const t = store.get().tune;
            if (t?.job !== job) return;
            const stage = s.status === 'queued' ? 'queued' : p.stage || 'prepare';
            const trialsAt = t.trialsAt || (stage === 'trials' ? Date.now() : null);
            store.set({ tune: { ...t, stage, trialsAt, trials: p.trials || t.trials, front: p.front || t.front } });
          },
        });
        // stopped or replaced while the job was being created
        if (!mine() || store.get().tune.status !== 'running') { job.cancel(); return; }
        store.set({ tune: { ...store.get().tune, job } });
        const r = await job.promise;
        if (!mine()) return;
        store.set({ tune: { ...store.get().tune, trials: r.trials || [], front: r.front || [], status: 'done', job: null } });
      } catch (e) {
        if (!mine()) return;
        const t = store.get().tune;
        store.set({ tune: { ...t, status: e.cancelled ? 'stopped' : 'error', error: e.cancelled ? null : e.message, job: null } });
      }
    },
    stop() {
      const t = store.get().tune;
      if (t?.status !== 'running' || Date.now() - t.started < GRACE_MS) return;
      if (t.job) t.job.cancel();
      else store.set({ tune: { ...t, status: 'stopped', job: null } });
    },
    choose(i) {
      const t = store.get().tune;
      const tr = t?.trials?.[i];
      if (!tr || !store.get().edits.some((e) => e.id === t.editId)) return;
      const params = ui.clone(tr.params || {});
      // a trial with each layer's own direction, or the same weight on every layer, clears the field
      for (const k of ['source_layer', 'peak']) if (typeof params[k] !== 'number') params[k] = undefined;
      store.updateEdit(t.editId, params);
      store.set({ tune: { ...store.get().tune, chosen: i } });
    },
  },
  layout: {
    showBottom: (tab) => bottom?.show(tab),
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

  const editor = E.mountEditor(editorEl, ctx);

  let wasToml = false;
  const render = (state) => {
    sideCtl.update(state);
    renderTabs(state);
    const isToml = state.active === 'toml';
    mainEl.hidden = isToml;
    mainEl.classList.toggle('is-empty', !state.active);
    tomlEl.hidden = !isToml;
    if (isToml && !wasToml) toml.show();
    wasToml = isToml;
    toml.update(state);
    bottom.update(state);
    editor.update(state);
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
