import * as api from './api.js';
import { modelFacts } from './models.js';
import { clone, debounce, listOf } from './ui.js';

const SAVE_MS = 600;
const HISTORY = 200;

export const TYPES = ['direction', 'expert', 'structure', 'merge'];
// The API applies edits in this fixed order by type and returns them in it.
export const ORDER = ['merge', 'direction', 'expert', 'structure'];

// Built-in benchmark tiers: listed with custom benchmarks, run the same way, not editable.
export const TIERS = [
  { id: 'instant', name: 'Instant', builtin: true },
  { id: 'quick', name: 'Quick', builtin: true },
  { id: 'full', name: 'Full', builtin: true },
];

export function refOf(kind, id) {
  return kind === 'toml' ? 'toml' : `${kind}:${id}`;
}

export function parseRef(ref) {
  if (!ref) return null;
  if (ref === 'toml') return { kind: 'toml' };
  const i = ref.indexOf(':');
  return { kind: ref.slice(0, i), id: ref.slice(i + 1) };
}

// Gallery probe refs look like "gallery:refusal"; they share the "gallery" kind.
export function probeRefOf(p) {
  return p.gallery ? p.id : refOf('probe', p.id);
}

function normGallery(g) {
  return listOf(g, 'probes').map((p) => {
    const name = p.name || String(p.id || p.ref || '').replace(/^gallery:/, '');
    return { ...p, id: p.ref || (String(p.id || '').startsWith('gallery:') ? p.id : `gallery:${name}`), name, gallery: true };
  });
}

export function createStore(pid) {
  let state = {
    project: null,
    edits: [],
    probes: [],
    gallery: [],
    benches: [],
    open: [],
    active: null,
    saving: false,
    saveError: null,
    canUndo: false,
    canRedo: false,
    tune: null,
    results: {},
    loaded: false,
  };
  const subs = new Set();
  const past = [];
  const future = [];
  let version = 0; // bumps on every local stack change
  let saved = 0; // version the server has confirmed
  let inflight = null;

  const get = () => state;
  function set(patch) {
    state = { ...state, ...patch, canUndo: past.length > 0, canRedo: future.length > 0 };
    for (const fn of subs) fn(state);
  }
  const subscribe = (fn) => { subs.add(fn); return () => subs.delete(fn); };

  async function load() {
    const [project, probes, gallery, benches] = await Promise.all([
      api.getProject(pid),
      api.listProbes(pid).catch(() => []),
      api.getGallery().catch(() => []),
      api.listBenches(pid).catch(() => []),
    ]);
    const p = project.project || project;
    set({
      project: { id: p.id || pid, name: p.name, model: p.model, stack: p.stack, fp: p.fp, base_fp: p.base_fp },
      edits: clone(p.edits || []),
      probes: listOf(probes, 'probes'),
      gallery: normGallery(gallery),
      benches: listOf(benches, 'benches'),
      loaded: true,
    });
    return state;
  }

  /* ---- stack edits ---- */

  function commit(edits) {
    past.push(clone(state.edits));
    if (past.length > HISTORY) past.shift();
    future.length = 0;
    version++;
    set({ edits });
    scheduleSave();
  }

  function newId() {
    const used = new Set(state.edits.map((e) => e.id));
    let n = state.edits.length + 1;
    while (used.has(`e${n}`)) n++;
    return `e${n}`;
  }

  function defaults(type) {
    const m = modelFacts(state.project?.model);
    const firstProbe = state.probes[0]?.id || state.gallery[0]?.id || '';
    switch (type) {
      case 'direction':
        return { type, on: true, probe: firstProbe, mode: 'remove', strength: 1, layers: [8, 14], targets: ['attn'] };
      case 'expert':
        return { type, on: true, layers: [12, 12], experts: [0], mode: 'mute', amount: 1 };
      case 'structure':
        return { type, on: true, loop_passes: m.loop.passes, loop_range: [m.loop.start, m.loop.end], experts_per_token: m.expertsPerToken };
      case 'merge': {
        const other = ['caveling-2-mini', 'inkling-2-mini'].find((x) => x !== state.project?.model) || 'caveling-2-mini';
        return { type, on: true, with: other, ratio: 0.3 };
      }
      default:
        throw new Error('unknown edit type ' + type);
    }
  }

  function addEdit(type, extra = {}) {
    const id = newId();
    const e = { id, ...defaults(type), ...extra };
    const rank = (t) => ORDER.indexOf(t);
    const edits = state.edits.slice();
    let at = edits.length;
    while (at > 0 && rank(edits[at - 1].type) > rank(e.type)) at--;
    edits.splice(at, 0, e);
    commit(edits);
    openRef(refOf('edit', id));
    return id;
  }

  // patch values of undefined remove the key (optional fields)
  function updateEdit(id, patch) {
    const edits = state.edits.map((e) => {
      if (e.id !== id) return e;
      const n = { ...e, ...patch };
      for (const k of Object.keys(patch)) if (patch[k] === undefined) delete n[k];
      return n;
    });
    commit(edits);
  }

  function removeEdit(id) {
    commit(state.edits.filter((e) => e.id !== id));
    closeRef(refOf('edit', id));
  }

  // Order is fixed by type on the API side; kept so older callers do not break.
  function moveEdit() {}

  const toggleEdit = (id) => {
    const e = state.edits.find((x) => x.id === id);
    if (e) updateEdit(id, { on: !e.on });
  };

  function undo() {
    if (!past.length) return;
    future.push(clone(state.edits));
    version++;
    set({ edits: past.pop() });
    scheduleSave();
  }

  function redo() {
    if (!future.length) return;
    past.push(clone(state.edits));
    version++;
    set({ edits: future.pop() });
    scheduleSave();
  }

  const scheduleSave = debounce(() => save().catch(() => {}), SAVE_MS);

  async function save() {
    if (inflight) await inflight.catch(() => {});
    if (saved === version) return;
    const v = version;
    set({ saving: true });
    inflight = api.updateProject(pid, { edits: state.edits });
    try {
      const r = await inflight;
      const p = r && (r.project || r);
      saved = v;
      const patch = { saving: false, saveError: null };
      if (p && v === version) patch.project = { ...state.project, stack: p.stack ?? state.project.stack, fp: p.fp ?? state.project.fp };
      set(patch);
    } catch (e) {
      set({ saving: false, saveError: e.message });
      throw e;
    } finally {
      inflight = null;
    }
  }

  // Wait for every pending change to reach the server; returns the current TOML.
  async function flush() {
    scheduleSave.cancel();
    await save();
    return state.project.stack;
  }

  async function saveText(text) {
    scheduleSave.cancel();
    await save().catch(() => {});
    const r = await api.updateProject(pid, { stack: text });
    const p = r.project || r;
    past.push(clone(state.edits));
    future.length = 0;
    version++;
    saved = version;
    set({
      edits: clone(p.edits || state.edits),
      project: { ...state.project, stack: p.stack ?? text, fp: p.fp ?? state.project.fp },
      saveError: null,
    });
  }

  async function reloadStack() {
    const p = await api.getProject(pid);
    const q = p.project || p;
    set({ project: { ...state.project, stack: q.stack, fp: q.fp } });
    return q.stack;
  }

  async function rename(name) {
    await api.updateProject(pid, { name });
    set({ project: { ...state.project, name } });
  }

  /* ---- probes ---- */

  const probeSaves = new Map();

  async function addProbe(extra = {}) {
    const n = state.probes.length + 1;
    const body = { name: `probe ${n}`, positive: [], negative: [], ...extra };
    const r = await api.createProbe(pid, body);
    const p = { ...body, ...(r.probe || r) };
    set({ probes: [...state.probes, p] });
    openRef(refOf('probe', p.id));
    return p;
  }

  function updateProbe(id, patch) {
    const probes = state.probes.map((p) => (p.id === id ? { ...p, ...patch } : p));
    set({ probes });
    let d = probeSaves.get(id);
    if (!d) {
      d = debounce(() => saveProbe(id), SAVE_MS);
      probeSaves.set(id, d);
    }
    d();
  }

  async function saveProbe(id) {
    const p = state.probes.find((x) => x.id === id);
    if (!p) return;
    try {
      await api.putProbe(pid, id, { name: p.name, positive: p.positive, negative: p.negative });
      set({ saveError: null });
    } catch (e) {
      set({ saveError: e.message });
    }
  }

  async function flushProbe(id) {
    probeSaves.get(id)?.cancel();
    await saveProbe(id);
  }

  async function removeProbe(id) {
    await api.deleteProbe(pid, id);
    set({ probes: state.probes.filter((p) => p.id !== id) });
    closeRef(refOf('probe', id));
  }

  function setProbe(id, patch) {
    set({ probes: state.probes.map((p) => (p.id === id ? { ...p, ...patch } : p)) });
  }

  async function reloadProbes() {
    set({ probes: listOf(await api.listProbes(pid), 'probes') });
  }

  /* ---- benches ---- */

  async function reloadBenches() {
    set({ benches: listOf(await api.listBenches(pid), 'benches') });
  }

  const benchSaves = new Map();

  async function addBench(extra = {}) {
    const n = state.benches.length + 1;
    const body = { name: `bench ${n}`, kind: 'refusal', items: [], ...extra };
    const r = await api.createBench(pid, body);
    const b = { ...body, ...(r.bench || r) };
    set({ benches: [...state.benches, b] });
    openRef(refOf('bench', b.id));
    return b;
  }

  function updateBench(id, patch) {
    set({ benches: state.benches.map((b) => (b.id === id ? { ...b, ...patch } : b)) });
    let d = benchSaves.get(id);
    if (!d) {
      d = debounce(() => saveBench(id), SAVE_MS);
      benchSaves.set(id, d);
    }
    d();
  }

  async function saveBench(id) {
    const b = state.benches.find((x) => x.id === id);
    if (!b) return;
    try {
      await api.putBench(pid, id, { name: b.name, kind: b.kind, items: b.items });
      set({ saveError: null });
    } catch (e) {
      set({ saveError: e.message });
    }
  }

  async function flushBench(id) {
    benchSaves.get(id)?.cancel();
    await saveBench(id);
  }

  async function removeBench(id) {
    await api.deleteBench(pid, id);
    set({ benches: state.benches.filter((b) => b.id !== id) });
    closeRef(refOf('bench', id));
  }

  /* ---- tabs ---- */

  function openRef(ref) {
    const open = state.open.includes(ref) ? state.open : [...state.open, ref];
    set({ open, active: ref });
  }

  function closeRef(ref) {
    const i = state.open.indexOf(ref);
    if (i < 0) return;
    const open = state.open.filter((r) => r !== ref);
    const active = state.active === ref ? open[Math.min(i, open.length - 1)] || null : state.active;
    set({ open, active });
  }

  return {
    get, set, subscribe, load,
    addEdit, updateEdit, removeEdit, moveEdit, toggleEdit, undo, redo, flush, saveText, reloadStack, rename,
    addProbe, updateProbe, flushProbe, removeProbe, setProbe, reloadProbes, reloadBenches,
    addBench, updateBench, flushBench, removeBench,
    open: openRef, close: closeRef, select: openRef,
  };
}
