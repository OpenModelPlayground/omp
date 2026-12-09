import * as api from '../api.js';
import { h, append as ui_append, icon, key, iconKey, confirmIcon, toggle, busy, fmt, clear, listOf, duration } from '../ui.js';
import { benchGroup, benchHead, runKey } from './results.js';
import { mountEvals } from './evals.js';
import { tuneChart } from '../controls.js';
import { editLabel } from '../editors.js';
import { when } from '../pages/common.js';
import { markArt } from '../marks.js';

export { normResults } from './results.js';

export function mountBottom(el, ctx) {
  const { store, pid } = ctx;
  const tabs = [['bench', 'Benchmarks', 'bench'], ['evals', 'Evals', 'chat'], ['tune', 'Tune', 'tune'], ['exports', 'Exports', 'export']];
  const strip = h('div.tabs.bottom-tabs', { role: 'tablist', 'aria-label': 'Results' });
  const panes = {};
  let current = localStorage.getItem('omp.bottom');
  if (!tabs.some((t) => t[0] === current)) current = 'bench';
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
    panes[id] = h('div.pane', { role: 'tabpanel', id: `bp-${id}`, 'aria-labelledby': `bt-${id}`, tabIndex: -1 }, markArt('strip', 'pane-mark'));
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
    evals.show(id === 'evals');
  }

  const bench = benchPane(panes.bench, ctx);
  const evals = mountEvals(panes.evals, ctx);
  const tune = tunePane(panes.tune, ctx);
  const exp = exportPane(panes.exports, ctx);
  show(current);

  return {
    show,
    update(state) {
      bench.update(state);
      evals.update(state);
      tune.update(state);
    },
  };

  /* ---------- benchmarks: results only ---------- */

  function benchPane(pane, ctx) {
    const R = ctx.bench;
    const all = h('button.key', { type: 'button', 'data-tier': 'all', onclick: () => R.runAll() }, icon('run'), 'Run all');
    const table = h('table.bm');
    pane.append(table);
    pane.classList.add('bm-pane');
    let last = '';
    function render() {
      const state = store.get();
      if (!state.project) return;
      const list = R.list(state);
      const sig = JSON.stringify([state.project.fp, list, list.map((b) => R.get(b.key))]);
      if (sig === last) return;
      last = sig;
      const busy = R.anyRunning();
      all.disabled = busy;
      if (busy) all.setAttribute('aria-busy', 'true'); else all.removeAttribute('aria-busy');
      table.replaceChildren(benchHead(all), ...list.map((b) => benchGroup(R, b, {
        onOpen: (x) => store.open(`bench:${x.id}`),
        runKey: (x, r) => runKey(R, x, r),
      })));
    }
    R.subscribe(render);
    return { update(state) { R.sync(state); render(); } };
  }

  /* ---------- tune ---------- */

  // Stage, elapsed time and time left of a running tune, ticking once a second.
  function running(t, STAGES = { queued: 'Queued', prepare: 'Preparing', baseline: 'Baseline', trials: 'Running' }) {
    clearInterval(running.clock);
    if (t.status !== 'running') return [];
    const elapsed = h('span.v'), left = h('span.v');
    const upd = () => {
      elapsed.textContent = duration((Date.now() - t.started) / 1000);
      const n = t.trials.length;
      left.textContent = n && t.trialsAt ? duration(((Date.now() - t.trialsAt) / n) * (t.total - n) / 1000) : '--';
    };
    upd();
    running.clock = setInterval(upd, 1000);
    return [
      h('span.readout.sm.tune-stage', h('span.u', 'stage'), h('span.v', STAGES[t.stage] || 'Queued')),
      h('span.readout.sm', h('span.u', 'elapsed'), elapsed),
      h('span.readout.sm', h('span.u', 'left'), left)];
  }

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
        pane.classList.toggle('is-empty', !t);
        if (!t) {
          const dirs = state.edits.filter((e) => e.type === 'direction');
          if (dirs.length) empty.append(key('Open edit', () => store.open(`edit:${dirs[0].id}`)));
          return;
        }
        const edit = state.edits.find((e) => e.id === t.editId);
        ui_append(head, [
          h('span.readout.sm', h('span.u', 'trials'), h('span.v', `${t.trials.length}/${t.total}`)),
          h('span.readout.sm', h('span.u', 'front'), h('span.v', String(t.front?.length || 0))),
          ...running(t),
          edit ? key(editLabel(edit, state), () => store.open(`edit:${edit.id}`), 'text') : null,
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
            h('td.n', fmt(tr.refusal, 3)),
            h('td.n', fmt(tr.drift, 4)),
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
              const toml = await store.flush();
              await ctx.jobs.run('export', { toml, name: name.value.trim() || 'export' }, { onProgress: (s) => { const f = ctx.jobs.fraction(s); if (f != null) prog(f); } });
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
        pane.classList.toggle('is-empty', !list.length);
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
