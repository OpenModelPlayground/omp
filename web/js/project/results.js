// Benchmark results for the current edits and the original model, shared by the
// bottom panel and the benchmark editor. Keys: "instant" | "quick" | "full" | "custom:<bench_id>".
import * as api from '../api.js';
import { h, icon, fmt } from '../ui.js';

export const BUILTIN = ['instant', 'quick', 'full'];
export const GRACE_MS = 400;
export const keyOf = (b) => (b.builtin || BUILTIN.includes(b.id) ? b.id : `custom:${b.id}`);

// Normalise GET /results into {key: result}.
export function normResults(r) {
  const out = {};
  const list = Array.isArray(r) ? r : Array.isArray(r?.results) ? r.results : null;
  if (list) {
    for (const x of list) {
      const tier = String(x.tier || '');
      const k = tier === 'custom' && x.bench_id ? `custom:${x.bench_id}` : tier;
      out[k] = x.result ?? x;
    }
  } else if (r && typeof r === 'object') {
    Object.assign(out, r.results && typeof r.results === 'object' ? r.results : r);
  }
  return out;
}

const NAMES = { refusal: 'Refusals', refusals: 'Refusals', drift: 'Drift', accuracy: 'Accuracy', score: 'Score' };
// better: 'lower' | 'higher' | null (direction depends on the goal, e.g. refusals)
const BETTER = { drift: 'lower', accuracy: 'higher' };

function rateOf(r, k) {
  if (!r) return null;
  if (k === 'refusals') return typeof r.refusals === 'number' && r.total ? r.refusals / r.total : null;
  return typeof r[k] === 'number' ? r[k] : null;
}

function textOf(r, k, v) {
  if (v == null) return '--';
  if (k === 'refusals') return `${r.refusals} of ${r.total}`;
  if (k === 'drift') return fmt(v, 2);
  if (v >= 0 && v <= 1) return `${Math.round(v * 100)}%`;
  return fmt(v);
}

// Measures a benchmark reports, known before any result arrives.
function measureKeys(key, kind, rs) {
  if (key === 'instant') return ['refusal', 'drift'];
  if (key === 'quick') return ['accuracy'];
  if (key === 'full') return ['refusals'];
  const seen = new Set();
  for (const r of rs) for (const [k, v] of Object.entries(r || {})) {
    if (k === 'total') continue;
    if (typeof v === 'number') seen.add(k);
  }
  if (seen.has('refusal')) seen.delete('refusals');
  if (seen.size) return [...seen];
  return [kind === 'choice' ? 'accuracy' : 'refusal'];
}

// [{name, better, orig: {v, text}, edit: {v, text}, max}]
export function measures(key, kind, orig, edit) {
  return measureKeys(key, kind, [orig, edit]).map((k) => {
    const o = rateOf(orig, k), e = rateOf(edit, k);
    const isRate = k !== 'drift' && [o, e].every((x) => x == null || (x >= 0 && x <= 1));
    const max = isRate ? 1 : Math.max(0.1, (o || 0) * 1.25, (e || 0) * 1.25);
    return { key: k, name: NAMES[k] || k, better: BETTER[k] || null, orig: { v: o, text: textOf(orig, k, o) }, edit: { v: e, text: textOf(edit, k, e) }, max, isRate };
  });
}

// Plain-word verdict for edited against original. Never colour alone: the word carries it.
export function verdict(m) {
  const { v: o } = m.orig, { v: e } = m.edit;
  if (o == null || e == null) return null;
  const tol = m.isRate ? 0.005 : Math.max(1e-4, m.max * 0.01);
  if (Math.abs(e - o) <= tol) return { word: 'Same', cls: 'same' };
  if (!m.better) return { word: e < o ? 'Fewer' : 'More', cls: 'plain' };
  const good = m.better === 'lower' ? e < o : e > o;
  return { word: good ? 'Better' : 'Worse', cls: good ? 'good' : 'bad' };
}

export function createResults(ctx) {
  const { store, pid } = ctx;
  const cache = {}; // fp -> {key: result}
  let original = {};
  const fetched = new Set();
  const running = new Map(); // key -> fraction | null
  const runs = new Map(); // key -> {stopped, jobs}
  let allId = 0;
  const subs = new Set();
  const errors = {};
  const emit = () => { for (const fn of subs) fn(); };

  async function fetchFp(fp, target) {
    if (!fp || fetched.has(fp)) return;
    fetched.add(fp);
    try {
      const r = normResults(await api.getResults(pid, fp));
      Object.assign(target === 'orig' ? original : (cache[fp] ||= {}), r);
      emit();
    } catch { fetched.delete(fp); }
  }

  function sync(state) {
    if (!state.project) return;
    fetchFp(state.project.fp, 'edited');
    if (state.project.base_fp) fetchFp(state.project.base_fp, 'orig');
  }

  async function run(key) {
    if (running.has(key)) return;
    const [tier, benchId] = key.startsWith('custom:') ? ['custom', key.slice(7)] : [key, null];
    const me = { stopped: false, jobs: [], at: Date.now() };
    const stopped = () => Object.assign(new Error('Cancelled'), { cancelled: true });
    runs.set(key, me);
    running.set(key, null);
    delete errors[key];
    emit();
    const start = async (input, opts) => {
      const j = await ctx.jobs.start('bench', input, opts);
      me.jobs.push(j);
      if (me.stopped) j.cancel();
      return j.promise;
    };
    try {
      if (benchId) await store.flushBench?.(benchId);
      const toml = await store.flush();
      if (me.stopped) throw stopped();
      const fp = store.get().project.fp;
      const input = (s) => ({ tier, toml: s, ...(benchId ? { bench_id: benchId } : {}) });
      const onProgress = (s) => { const f = ctx.jobs.fraction(s); if (f != null && !me.stopped) { running.set(key, f); emit(); } };
      const jobs = [start(input(toml), { onProgress }).then((r) => { (cache[fp] ||= {})[key] = r; })];
      if (!original[key] || benchId) jobs.push(start(input(''), {}).then((r) => { original[key] = r; }));
      await Promise.all(jobs);
    } catch (e) {
      if (!e.cancelled) errors[key] = e.message;
    } finally {
      runs.delete(key);
      running.delete(key);
      emit();
    }
  }

  function stop(key) {
    const me = runs.get(key);
    // the second click of a double click on Run is not a Stop
    if (!me || Date.now() - me.at < GRACE_MS) return;
    allId++;
    me.stopped = true;
    for (const j of me.jobs) j.cancel();
  }

  function list(state = store.get()) {
    const out = BUILTIN.map((id) => ({ key: id, id, name: id[0].toUpperCase() + id.slice(1), kind: id === 'quick' ? 'choice' : 'refusal', builtin: true }));
    for (const b of state.benches || []) out.push({ key: `custom:${b.id}`, id: b.id, name: b.name || b.id, kind: b.kind || 'refusal', builtin: false });
    return out;
  }

  async function runAll() {
    const id = ++allId;
    for (const b of list()) {
      if (id !== allId) break;
      await run(b.key);
    }
  }

  return {
    sync,
    run,
    stop,
    runAll,
    list,
    get(key) {
      const fp = store.get().project?.fp;
      return { orig: original[key], edit: cache[fp]?.[key], running: running.has(key), fraction: running.get(key), error: errors[key] };
    },
    anyRunning: () => running.size > 0,
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
  };
}

/* ---------- shared view: one benchmark as rows of measures ---------- */

function bar(v, max, cls) {
  const w = v == null ? 0 : Math.max(0, Math.min(1, v / max));
  return h('span.bm-track', { class: cls, 'aria-hidden': 'true' }, h('span.bm-fill', { style: { transform: `scaleX(${w})` } }));
}

function valueCell(m, side) {
  const x = m[side];
  return h('td.bm-val', { class: side },
    h('span.bm-cell', h('span.bm-num', x.text), bar(x.v, m.max, side)));
}

function verdictCell(m) {
  const v = verdict(m);
  if (!v) return h('td.bm-verdict');
  const ic = v.cls === 'good' ? icon('check') : v.cls === 'bad' ? icon('close') : null;
  return h('td.bm-verdict', h('span.bm-tag', { class: v.cls }, ic, v.word));
}

// Rows (one tbody) for a benchmark. opts: {onOpen(b), runKey(b) -> Element}
export function benchGroup(results, b, opts = {}) {
  const r = results.get(b.key);
  const ms = measures(b.key, b.kind, r.orig, r.edit);
  const tb = h('tbody.bm-group', { 'data-key': b.key });
  ms.forEach((m, i) => {
    const tr = h('tr', { class: i ? '' : 'first' });
    if (i === 0) {
      const name = opts.onOpen
        ? h('button.bm-name', { type: 'button', onclick: () => opts.onOpen(b) }, b.name)
        : h('span.bm-name', b.name);
      tr.append(h('th.bm-bench', { scope: 'rowgroup', rowSpan: ms.length }, name, r.error ? h('span.err', r.error) : null));
    }
    tr.append(h('th.bm-measure', { scope: 'row' }, m.name), valueCell(m, 'orig'), valueCell(m, 'edit'), verdictCell(m));
    if (i === 0 && opts.runKey) tr.append(h('td.bm-run', { rowSpan: ms.length }, opts.runKey(b, r)));
    tb.append(tr);
  });
  return tb;
}

export function runKey(results, b, r) {
  const k = h('button.key', { type: 'button', 'data-tier': b.key, onclick: () => (r.running ? results.stop(b.key) : results.run(b.key)) },
    icon(r.running ? 'stop' : 'run'), r.running ? 'Stop' : 'Run');
  if (r.running) {
    k.setAttribute('aria-busy', 'true');
    if (r.fraction != null) k.style.setProperty('--p', Math.max(0.02, Math.min(1, r.fraction)));
  }
  return k;
}

export function benchHead(extra) {
  return h('thead', h('tr',
    h('th.bm-bench', { scope: 'col' }, 'Benchmark'),
    h('th.bm-measure', { scope: 'col' }, 'Measure'),
    h('th.bm-val.orig', { scope: 'col' }, 'Original'),
    h('th.bm-val.edit', { scope: 'col' }, 'Edited'),
    h('th.bm-verdict', { scope: 'col' }, h('span.sr', 'Change')),
    h('th.bm-run', { scope: 'col' }, extra || h('span.sr', 'Run'))));
}
