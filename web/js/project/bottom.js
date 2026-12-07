import * as api from '../api.js';
import { h, append as ui_append, icon, key, iconKey, confirmIcon, toggle, seg, busy, fmt, clear, listOf, parsePrompts } from '../ui.js';
import { tuneChart } from '../controls.js';
import { when } from '../pages/common.js';

const TIERS = [
  ['instant', 'Instant'],
  ['quick', 'Quick'],
  ['full', 'Full'],
];

// Normalise GET /results into {tierKey: result}. tierKey is the tier, or "custom:<bench_id>".
export function normResults(r) {
  const out = {};
  const list = Array.isArray(r) ? r : Array.isArray(r?.results) ? r.results : null;
  if (list) {
    for (const x of list) out[x.tier === 'custom' && x.bench_id ? `custom:${x.bench_id}` : x.tier] = x.result ?? x;
  } else if (r && typeof r === 'object') {
    Object.assign(out, r.results && typeof r.results === 'object' ? r.results : r);
  }
  return out;
}

// [label, value] pairs worth showing for a tier result.
function metrics(tier, r) {
  if (!r) return [];
  if (tier === 'instant') return [['refusal', r.refusal], ['drift', r.drift]];
  if (tier === 'quick') return [['accuracy', r.accuracy]];
  if (tier === 'full') return [['refused', r.refusals != null ? `${r.refusals}/${r.total}` : null]];
  return Object.entries(r).filter(([, v]) => typeof v === 'number');
}

export function mountBottom(el, ctx) {
  const { store, pid } = ctx;
  const tabs = [['bench', 'Benchmarks', 'bench'], ['tune', 'Tune', 'tune'], ['exports', 'Exports', 'export']];
  const strip = h('div.tabs.bottom-tabs', { role: 'tablist', 'aria-label': 'Results' });
  const panes = {};
  let current = localStorage.getItem('omp.bottom') || 'bench';
  for (const [id, label, ic] of tabs) {
    const t = h('button.tab', { type: 'button', role: 'tab', id: `bt-${id}`, 'aria-controls': `bp-${id}`, onclick: () => show(id) }, icon(ic), label);
    t.addEventListener('keydown', (e) => {
      const i = tabs.findIndex((x) => x[0] === id);
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        const n = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length][0];
        show(n);
        strip.querySelector(`#bt-${n}`).focus();
      }
    });
    strip.append(t);
    panes[id] = h('div.pane', { role: 'tabpanel', id: `bp-${id}`, 'aria-labelledby': `bt-${id}`, tabIndex: -1 });
  }
  el.append(strip, ...Object.values(panes));

  function show(id) {
    current = id;
    localStorage.setItem('omp.bottom', id);
    for (const [t] of tabs) {
      const on = t === id;
      strip.querySelector(`#bt-${t}`).setAttribute('aria-selected', String(on));
      strip.querySelector(`#bt-${t}`).tabIndex = on ? 0 : -1;
      panes[t].hidden = !on;
    }
    if (id === 'exports') exp.load();
  }

  const bench = benchPane(panes.bench, ctx);
  const tune = tunePane(panes.tune, ctx);
  const exp = exportPane(panes.exports, ctx);
  show(current);

  return {
    show,
    update(state) {
      bench.update(state);
      tune.update(state);
    },
  };

  /* ---------- benchmarks ---------- */

  function benchPane(pane, ctx) {
    const cache = {}; // fp -> {tierKey: result}
    const fetched = new Set();
    let original = {};
    const body = h('tbody');
    const err = h('p.err', { role: 'alert' });
    const table = h('table.tbl.bench', h('thead', h('tr',
      h('th', { scope: 'col' }, 'Benchmark'), h('th', { scope: 'col' }, 'Original → edited'), h('th.act', h('span.sr', 'Run')))), body);
    const newForm = benchForm();
    pane.append(h('div.bench-wrap', h('div.bench-main', table, err), newForm.el));

    async function fetchFp(fp, target) {
      if (!fp || fetched.has(fp)) return;
      fetched.add(fp);
      try {
        const r = normResults(await api.getResults(pid, fp));
        Object.assign(target === 'orig' ? original : (cache[fp] ||= {}), r);
        render(store.get());
      } catch { fetched.delete(fp); }
    }

    async function runTier(btn, tierKey) {
      const [tier, benchId] = tierKey.startsWith('custom:') ? ['custom', tierKey.slice(7)] : [tierKey, null];
      err.textContent = '';
      await busy(btn, async (prog) => {
        try {
          const stack = await store.flush();
          const fp = store.get().project.fp;
          const input = (s) => ({ tier, stack: s, ...(benchId ? { bench_id: benchId } : {}) });
          const onProgress = (s) => { const f = ctx.jobs.fraction(s); if (f != null) prog(f); };
          const jobs = [ctx.jobs.run('bench', input(stack), { onProgress }).then((r) => { (cache[fp] ||= {})[tierKey] = r; })];
          if (!original[tierKey]) jobs.push(ctx.jobs.run('bench', input(''), {}).then((r) => { original[tierKey] = r; }));
          await Promise.all(jobs);
        } catch (e) {
          if (!e.cancelled) err.textContent = e.message;
        }
        render(store.get());
      });
    }

    function row(label, tierKey, extra) {
      const fp = store.get().project?.fp;
      const ed = cache[fp]?.[tierKey];
      const or = original[tierKey];
      const tier = tierKey.startsWith('custom:') ? 'custom' : tierKey;
      const names = new Set([...metrics(tier, or).map((m) => m[0]), ...metrics(tier, ed).map((m) => m[0])]);
      if (!names.size) names.add(tier === 'quick' ? 'accuracy' : tier === 'full' ? 'refused' : tier === 'instant' ? 'refusal' : 'score');
      if (tier === 'instant') names.add('drift');
      const ov = Object.fromEntries(metrics(tier, or));
      const ev = Object.fromEntries(metrics(tier, ed));
      const cells = [...names].map((n) => h('span.readout.sm.pair', h('span.u', n), h('span.v', fmt(ov[n])), h('span.arrow', { 'aria-label': 'to' }, '→'), h('span.v', fmt(ev[n]))));
      const run = h('button.key', { type: 'button', 'data-tier': tierKey }, icon('run'), 'Run');
      run.addEventListener('click', () => runTier(run, tierKey));
      return h('tr', h('th', { scope: 'row' }, label, extra || ''), h('td', h('div.pairs', cells)), h('td.act', h('div.keys.nowrap', run, extra?.del || null)));
    }

    let last = '';
    function render(state) {
      if (!state.project) return;
      const sig = JSON.stringify([state.project.fp, state.benches, cache[state.project.fp], original]);
      if (sig === last) return;
      last = sig;
      clear(body);
      for (const [t, l] of TIERS) body.append(row(l, t));
      for (const b of state.benches) {
        const del = confirmIcon('trash', 'Delete', async () => {
          try { await api.deleteBench(pid, b.id); await store.reloadBenches(); } catch (e) { err.textContent = e.message; }
        });
        const tr = row(b.name || b.id, `custom:${b.id}`, null);
        tr.lastChild.firstChild.append(del);
        tr.firstChild.append(h('span.kind', b.kind === 'choice' ? 'choice' : 'refusal'));
        body.append(tr);
      }
    }

    function benchForm() {
      const name = h('input', { id: 'nb-name', placeholder: 'my bench', autocomplete: 'off', spellcheck: false });
      let kind = 'refusal';
      const items = h('textarea', { id: 'nb-items', rows: 4, spellcheck: false, 'aria-label': 'Items' });
      const ferr = h('span.err', { role: 'alert' });
      items.addEventListener('dragover', (e) => e.preventDefault());
      items.addEventListener('drop', async (e) => {
        e.preventDefault();
        let t = '';
        for (const f of e.dataTransfer.files) t += (t ? '\n' : '') + (await f.text());
        items.value = (items.value ? items.value + '\n' : '') + t.trim();
      });
      const submit = h('button.key', { type: 'submit' }, icon('plus'), 'Add');
      const el = h('form.bench-new', {
        'aria-label': 'New benchmark',
        onsubmit: async (ev) => {
          ev.preventDefault();
          ferr.textContent = '';
          const list = kind === 'choice' ? parseChoice(items.value) : parsePrompts(items.value);
          if (!list || !list.length) { ferr.textContent = 'Check items'; items.focus(); return; }
          await busy(submit, async () => {
            try {
              await api.createBench(pid, { name: name.value.trim() || 'bench', kind, items: list });
              name.value = items.value = '';
              await store.reloadBenches();
            } catch (e) { ferr.textContent = e.message; }
          });
        },
      },
      h('h3', 'New benchmark'),
      h('div.keys', h('label.sr', { for: 'nb-name' }, 'Name'), name, seg([['refusal', 'Refusal'], ['choice', 'Choice']], kind, (v) => { kind = v; }, 'Kind')),
      items,
      h('div.keys', submit, ferr));
      return { el };
    }

    return {
      update(state) {
        if (!state.project) return;
        fetchFp(state.project.fp, 'edited');
        if (state.project.base_fp) fetchFp(state.project.base_fp, 'orig');
        render(state);
      },
    };
  }

  /* ---------- tune ---------- */

  function tunePane(pane, ctx) {
    const chart = h('div.tune-chart');
    const body = h('tbody');
    const head = h('div.keys.tune-head');
    const table = h('table.tbl.trials', h('thead', h('tr',
      h('th.n', { scope: 'col' }, '#'), h('th', { scope: 'col' }, 'Parameters'), h('th.n', { scope: 'col' }, 'Refusal'), h('th.n', { scope: 'col' }, 'Drift'), h('th.act', h('span.sr', 'Use')))), body);
    const empty = h('div.tune-empty');
    pane.append(head, h('div.tune-wrap', chart, h('div.trial-list', table)), empty);
    let last = '';

    return {
      update(state) {
        const t = state.tune;
        const sig = JSON.stringify([t, state.edits.map((e) => e.id)]);
        if (sig === last) return;
        last = sig;
        clear(head); clear(chart); clear(body); clear(empty);
        const has = t && (t.trials?.length || t.status === 'running');
        pane.querySelector('.tune-wrap').hidden = !has;
        if (!t) {
          const dirs = state.edits.filter((e) => e.type === 'direction');
          if (dirs.length) empty.append(key('Open direction edit', () => store.open(`edit:${dirs[0].id}`)));
          return;
        }
        const edit = state.edits.find((e) => e.id === t.editId);
        ui_append(head, [
          h('span.readout.sm', h('span.u', 'trials'), h('span.v', `${t.trials.length}/${t.total}`)),
          h('span.readout.sm', h('span.u', 'front'), h('span.v', String(t.front?.length || 0))),
          edit ? key(ctx.controls.editLabel(edit, state), () => store.open(`edit:${edit.id}`), 'text') : null,
          t.status === 'running' ? key('Stop', () => ctx.tune.stop()) : null,
          t.error ? h('span.err', t.error) : null]);
        chart.append(tuneChart({ trials: t.trials, front: t.front, chosen: t.chosen, onPick: (i) => ctx.tune.choose(i) }));
        const front = new Set(t.front || []);
        const order = t.trials.map((_, i) => i).sort((a, b) => (front.has(b) - front.has(a)) || t.trials[a].drift - t.trials[b].drift);
        for (const i of order) {
          const tr = t.trials[i];
          body.append(h('tr', { class: [front.has(i) ? 'front' : '', i === t.chosen ? 'chosen' : ''].join(' ') },
            h('td.n', h('span.mk', { 'aria-label': front.has(i) ? 'front' : null }), String(i + 1)),
            h('td.params', Object.entries(tr.params || {}).map(([k, v]) => `${k} ${Array.isArray(v) ? v.join('-') : fmt(v)}`).join('  ')),
            h('td.n', fmt(tr.refusal)),
            h('td.n', fmt(tr.drift)),
            h('td.act', key(i === t.chosen ? 'Used' : 'Use', () => ctx.tune.choose(i), 'text', { disabled: !edit }))));
        }
      },
    };
  }

  /* ---------- exports ---------- */

  function exportPane(pane, ctx) {
    const name = h('input', { id: 'ex-name', placeholder: 'v1', autocomplete: 'off', spellcheck: false });
    const go = h('button.key.primary', { type: 'submit' }, icon('export'), 'Export');
    const err = h('span.err', { role: 'alert' });
    const body = h('tbody');
    pane.append(
      h('form.keys.ex-form', {
        onsubmit: async (ev) => {
          ev.preventDefault();
          err.textContent = '';
          await busy(go, async (prog) => {
            try {
              const stack = await store.flush();
              await ctx.jobs.run('export', { stack, name: name.value.trim() || 'export' }, { onProgress: (s) => { const f = ctx.jobs.fraction(s); if (f != null) prog(f); } });
              name.value = '';
              await load();
            } catch (e) { if (!e.cancelled) err.textContent = e.message; }
          });
        },
      }, h('label', { for: 'ex-name' }, 'Name'), name, go, err),
      h('table.tbl.exports', h('thead', h('tr',
        h('th', { scope: 'col' }, 'Name'), h('th', { scope: 'col' }, 'Created'), h('th', { scope: 'col' }, 'Served'), h('th', { scope: 'col' }, 'Endpoint'), h('th.act', h('span.sr', 'Actions')))), body));

    async function load() {
      try {
        const list = listOf(await api.listExports(pid), 'exports');
        ctx.store.set({ exports: list });
        clear(body);
        for (const x of list) body.append(row(x));
      } catch (e) { err.textContent = e.message; }
    }

    function row(x) {
      const url = api.serveUrl(pid, x.id);
      const files = h('ul.files');
      const ready = !x.status || x.status === 'ready' || x.status === 'done';
      const endpoint = x.served ? h('div.endpoint', h('code.mono', url), iconKey('copy', 'Copy', () => navigator.clipboard?.writeText(new URL(url, location.href).href))) : '';
      const tr = h('tr',
        h('td', h('span', x.name || x.id), ready ? '' : h('span.kind', x.status), files),
        h('td.muted', when(x.created)),
        h('td', toggle(null, !!x.served, async (on) => {
          try { await api.updateExport(pid, x.id, { served: on }); load(); } catch (e) { err.textContent = e.message; }
        }, { 'aria-label': `Serve ${x.name || x.id}`, disabled: !ready })),
        h('td', endpoint),
        h('td.act', h('div.keys.nowrap',
          iconKey('download', 'Download', async () => {
            try {
              const r = await api.exportFiles(pid, x.id);
              clear(files);
              for (const f of listOf(r, 'files')) files.append(h('li', h('a', { href: f.url, download: f.name || '' }, f.name || f.url)));
            } catch (e) { err.textContent = e.message; }
          }, { disabled: !ready }),
          confirmIcon('trash', 'Delete', async () => {
            try { await api.deleteExport(pid, x.id); load(); } catch (e) { err.textContent = e.message; }
          }))));
      return tr;
    }

    return { load };
  }
}

function parseChoice(text) {
  text = text.trim();
  try {
    const v = JSON.parse(text);
    if (Array.isArray(v) && v.every((x) => x && typeof x === 'object')) return v;
  } catch { /* try lines */ }
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const v = JSON.parse(line);
      if (!v || typeof v !== 'object') return null;
      out.push(v);
    } catch { return null; }
  }
  return out;
}
