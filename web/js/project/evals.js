// Evals: prompts kept for the project, each read as the original reply beside
// the edited one. Replies go stale when the edits change and are run again.
import { h, icon, iconKey, clear } from '../ui.js';
import { GRACE_MS } from './results.js';

const RERUN_MS = 800;
const STEPS = 5; // shading steps each way
const KEY = (pid) => `omp.evals.${pid}`;

/* ---------- word diff ---------- */

const norm = (w) => w.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '') || w;

function words(s) {
  const out = [];
  for (const m of s.matchAll(/\S+/g)) out.push({ w: norm(m[0]), a: m.index, b: m.index + m[0].length });
  return out;
}

// Per-character flags (1 = differs) for both texts. Matches count only in runs of
// two or more consecutive words, so a stray "the" in unrelated replies stays marked.
export function wordDiff(x, y) {
  const A = words(x), B = words(y);
  const n = A.length, m = B.length;
  const fx = new Uint8Array(x.length), fy = new Uint8Array(y.length);
  for (const w of A) fx.fill(1, w.a, w.b);
  for (const w of B) fy.fill(1, w.a, w.b);
  if (!n || !m) return [fx, fy];
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      L[i][j] = A[i].w === B[j].w ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    }
  }
  const pairs = [];
  for (let i = 0, j = 0; i < n && j < m;) {
    if (A[i].w === B[j].w) { pairs.push([i, j]); i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) i++;
    else j++;
  }
  const short = n <= 2 || m <= 2;
  for (let k = 0; k < pairs.length;) {
    let e = k;
    while (e + 1 < pairs.length && pairs[e + 1][0] === pairs[e][0] + 1 && pairs[e + 1][1] === pairs[e][1] + 1) e++;
    if (e > k || short) {
      for (let q = k; q <= e; q++) {
        const [i, j] = pairs[q];
        fx.fill(0, A[i].a, A[i].b);
        fy.fill(0, B[j].a, B[j].b);
      }
    }
    k = e + 1;
  }
  for (const [s, f] of [[x, fx], [y, fy]]) {
    for (const m2 of s.matchAll(/\s+/g)) {
      const a = m2.index, b = a + m2[0].length;
      if (a > 0 && b < s.length && f[a - 1] && f[b]) f.fill(1, a, b);
    }
  }
  return [fx, fy];
}

function runs(s, flags, a = 0, b = s.length) {
  const out = [];
  let i = a;
  while (i < b) {
    let j = i;
    while (j < b && flags[j] === flags[i]) j++;
    out.push([s.slice(i, j), flags[i]]);
    i = j;
  }
  return out;
}

function plain(box, text) {
  box.classList.add('raw');
  box.replaceChildren(...String(text || '').split(/\n\s*\n/).map((t) => h('p', t)));
}

// Lay text out in paragraphs, marking differing words with `tag`; units are
// character ranges with an optional shading class.
function paint(box, text, flags, tag, units) {
  box.classList.remove('raw');
  const brks = [...text.matchAll(/\n\s*\n/g)].map((m) => [m.index, m.index + m[0].length]);
  let bi = 0;
  let p = h('p');
  const out = [p];
  for (const u of units) {
    let pos = u.a;
    let host = null;
    while (pos < u.b) {
      while (bi < brks.length && brks[bi][1] <= pos) bi++;
      const br = brks[bi];
      if (br && pos >= br[0]) {
        if (pos === br[0]) { p = h('p'); out.push(p); host = null; }
        pos = Math.min(u.b, br[1]);
        continue;
      }
      const end = br ? Math.min(u.b, br[0]) : u.b;
      if (!host) {
        host = u.cls ? h('span.tk', { class: u.cls, title: u.title }) : p;
        if (host !== p) p.append(host);
      }
      for (const [s, d] of runs(text, flags, pos, end)) host.append(d ? h(tag, s) : document.createTextNode(s));
      pos = end;
    }
  }
  box.replaceChildren(...out);
}

function editedUnits(e) {
  if (!e.tokens) return [{ a: 0, b: e.edited.length }];
  const max = Math.max(1, ...e.tokens.map((t) => Math.abs(t.shift)));
  let at = 0;
  const units = [];
  for (const t of e.tokens) {
    const a = at;
    at += t.text.length;
    const lvl = Math.min(STEPS, Math.floor((Math.abs(t.shift) / max) * STEPS + 0.5));
    const lead = t.text.length - t.text.trimStart().length;
    const core = t.text.trim().length;
    if (!lvl || !core) { units.push({ a, b: at }); continue; }
    // Shade the token's text, not the spaces around it.
    if (lead) units.push({ a, b: a + lead });
    units.push({ a: a + lead, b: a + lead + core, cls: (t.shift > 0 ? 's' : 'n') + lvl, title: (t.shift > 0 ? '+' : '') + t.shift.toFixed(2) });
    if (a + lead + core < at) units.push({ a: a + lead + core, b: at });
  }
  return units;
}

function legend() {
  const cells = h('span.ev-cells', { 'aria-hidden': 'true' });
  for (let i = STEPS; i >= 1; i--) cells.append(h('i', { class: 'n' + i }));
  cells.append(h('i.zero'));
  for (let i = 1; i <= STEPS; i++) cells.append(h('i', { class: 's' + i }));
  return h('span.ev-legend', { role: 'img', 'aria-label': 'Shading: less likely to more likely' },
    h('span', 'less'), cells, h('span', 'more'));
}

/* ---------- pane ---------- */

export function mountEvals(pane, ctx) {
  const { pid, store } = ctx;
  const load = () => {
    try {
      return (JSON.parse(localStorage.getItem(KEY(pid))) || [])
        .filter((e) => e && typeof e.prompt === 'string')
        .map((e) => ({ prompt: e.prompt, original: e.original ?? null, edited: e.edited ?? null, tokens: e.tokens || null, sig: e.sig ?? null }));
    } catch { return []; }
  };
  const list = load();
  const save = () => {
    try {
      localStorage.setItem(KEY(pid), JSON.stringify(list.map(({ prompt, original, edited, tokens, sig }) => ({ prompt, original, edited, tokens, sig }))));
    } catch { /* storage full or blocked */ }
  };

  const runKey = h('button.key.ev-run', { type: 'button', 'data-k': 'ev-run', onclick: () => (running() ? Date.now() - startedAt > GRACE_MS && stop() : runAll()) }, icon('run'), h('span', 'Run'));
  const head = h('div.ev-head',
    h('span.ev-h', 'Prompt'),
    h('span.ev-h', 'Original'),
    h('span.ev-h.ev-h-edit', 'Edited', h('span.grow'), legend(), runKey));
  const rows = h('ol.ev-list', { 'aria-label': 'Prompts' });
  const input = h('input.ev-input', { type: 'text', id: 'ev-input', 'aria-label': 'Add prompt', placeholder: 'Prompt', autocomplete: 'off', spellcheck: true });
  const add = iconKey('plus', 'Add prompt', null, { type: 'submit' });
  const form = h('form.ev-add', { onsubmit: (ev) => { ev.preventDefault(); addPrompt(input.value); } }, h('div.ev-field', input, add));
  const root = h('div.ev', head, rows, form);
  pane.append(root);
  pane.classList.add('ev-pane');

  let sig = null;
  let visible = false;
  let pending = false; // edits changed while hidden
  let queue = [];
  let cur = null; // {e, job, fresh}
  let runId = 0;
  let startedAt = 0;
  let timer = null;
  const views = new Map(); // entry -> row parts

  const running = () => !!cur || queue.length > 0;

  function addPrompt(text) {
    text = text.trim();
    if (!text) { input.focus(); return; }
    input.value = '';
    let e = list.find((x) => x.prompt === text);
    if (!e) {
      e = { prompt: text, original: null, edited: null, tokens: null, sig: null };
      list.push(e);
      save();
    }
    render();
    enqueue([e]);
    rows.lastElementChild?.scrollIntoView?.({ block: 'nearest' });
  }

  function remove(e) {
    const i = list.indexOf(e);
    if (i < 0) return;
    list.splice(i, 1);
    queue = queue.filter((x) => x !== e);
    if (cur?.e === e) cancelCur();
    views.delete(e);
    save();
    render();
    pump();
    (rows.children[Math.min(i, rows.children.length - 1)]?.querySelector('.ev-del') || input).focus();
  }

  function enqueue(entries) {
    for (const e of entries) if (!queue.includes(e) && cur?.e !== e) queue.push(e);
    render();
    pump();
  }

  function runAll() {
    startedAt = Date.now();
    clearTimeout(timer);
    enqueue(list.slice());
  }

  // A cancelled job's promise never settles, so a run also waits on its abort.
  function cancelCur() {
    if (!cur) return;
    runId++;
    cur.job?.cancel();
    cur.abort();
    delete cur.e.streamO;
    delete cur.e.streamE;
    cur = null;
  }

  function stop() {
    clearTimeout(timer);
    queue = [];
    cancelCur();
    render();
  }

  let pumping = false;
  async function pump() {
    if (pumping) return;
    pumping = true;
    try {
      while (queue.length) await runOne(queue.shift());
    } finally {
      pumping = false;
    }
  }

  async function runOne(e) {
    const my = ++runId;
    const fresh = e.original == null;
    let abort;
    const aborted = new Promise((_, no) => { abort = () => no(Object.assign(new Error('Cancelled'), { cancelled: true })); });
    aborted.catch(() => {});
    cur = { e, job: null, fresh, abort };
    e.error = null;
    if (fresh) { e.streamO = ''; e.streamE = ''; }
    render();
    try {
      const toml = await Promise.race([store.flush(), aborted]);
      const at = sig;
      const started = ctx.jobs.start('chat', { messages: [{ role: 'user', content: e.prompt }], toml, compare: true, max_tokens: 256 }, {
        onProgress: (s) => {
          if (my !== runId || !fresh) return;
          const p = s.progress || {};
          if (typeof p.original === 'string') e.streamO = p.original;
          if (typeof p.edited === 'string') e.streamE = p.edited;
          else if (typeof p.text === 'string') e.streamE = p.text;
          paintRow(e);
        },
      });
      started.then((j) => { if (my !== runId) j.cancel(); }, () => {});
      const j = await Promise.race([started, aborted]);
      cur.job = j;
      const r = (await Promise.race([j.promise, aborted])) || {};
      e.original = String(r.original ?? '');
      e.tokens = Array.isArray(r.tokens) && r.tokens.length ? r.tokens.map((t) => ({ text: String(t.text ?? ''), shift: Number(t.shift) || 0 })) : null;
      e.edited = e.tokens ? e.tokens.map((t) => t.text).join('') : String(r.edited ?? r.text ?? '');
      e.sig = at;
      save();
    } catch (x) {
      if (my !== runId || x.cancelled) return;
      // The frame reports 402 and 429; nothing else will run either.
      if (x.status === 402 || x.status === 429) queue = [];
      else e.error = x.message;
    } finally {
      if (my === runId) {
        delete e.streamO;
        delete e.streamE;
        cur = null;
        render();
      }
    }
  }

  /* ---------- rendering ---------- */

  function rowFor(e) {
    let v = views.get(e);
    if (v) return v;
    const orig = h('div.ev-text', { 'data-k': 'ev-orig' });
    const edit = h('div.ev-text', { 'data-k': 'ev-edit' });
    const err = h('p.err', { role: 'alert' });
    const del = iconKey('trash', 'Remove prompt', () => remove(e), { class: 'ev-del' });
    const origCol = h('div.ev-col.ev-orig', { 'aria-label': 'Original' }, orig);
    const editCol = h('div.ev-col.ev-edit', { 'aria-label': 'Edited' }, err, edit);
    const li = h('li.ev-row', h('div.ev-prompt', h('p.ev-q', e.prompt), del), origCol, editCol);
    v = { li, orig, edit, err, origCol, editCol, key: '' };
    views.set(e, v);
    return v;
  }

  function paintRow(e) {
    const v = rowFor(e);
    const busy = cur?.e === e;
    const fresh = busy && cur.fresh;
    const stale = e.original != null && e.sig !== sig;
    v.li.classList.toggle('queued', queue.includes(e));
    v.editCol.classList.toggle('stale', stale || (busy && !fresh));
    v.editCol.classList.toggle('busy', busy);
    v.origCol.classList.toggle('busy', fresh);
    v.err.textContent = e.error || '';
    if (fresh) {
      plain(v.orig, e.streamO);
      plain(v.edit, e.streamE);
      v.key = '';
      return;
    }
    const key = JSON.stringify([e.original, e.edited, e.tokens]);
    if (key === v.key) return;
    v.key = key;
    if (e.original == null) { clear(v.orig); clear(v.edit); return; }
    const [fo, fe] = wordDiff(e.original, e.edited);
    // Mark differences only when the replies share enough to compare.
    const kept = (f, t) => t.replace(/\s/g, '').length && [...f].filter((x, i) => !x && /\S/.test(t[i])).length / t.replace(/\s/g, '').length;
    const marked = Math.max(kept(fo, e.original), kept(fe, e.edited)) >= 0.2;
    v.orig.classList.toggle('apart', !marked);
    v.edit.classList.toggle('apart', !marked);
    paint(v.orig, e.original, fo, 'del', [{ a: 0, b: e.original.length }]);
    paint(v.edit, e.edited, fe, 'ins', editedUnits(e));
  }

  function render() {
    const busy = running();
    runKey.lastChild.textContent = busy ? 'Stop' : 'Run';
    runKey.firstChild.replaceWith(icon(busy ? 'stop' : 'run'));
    if (busy) runKey.setAttribute('aria-busy', 'true'); else runKey.removeAttribute('aria-busy');
    head.hidden = !list.length;
    pane.classList.toggle('is-empty', !list.length);
    const want = list.map((e) => rowFor(e).li);
    if (want.length !== rows.children.length || want.some((li, i) => rows.children[i] !== li)) rows.replaceChildren(...want);
    for (const e of list) paintRow(e);
  }

  function rerun() {
    clearTimeout(timer);
    // Only replies that arrived, or whose run was still out, run again.
    timer = setTimeout(() => {
      const out = cur?.e;
      const due = list.filter((e) => (e.original != null && e.sig !== sig) || e === out || queue.includes(e));
      if (!due.length) return;
      queue = [];
      cancelCur();
      enqueue(due);
    }, RERUN_MS);
  }

  render();

  return {
    update(state) {
      const s = JSON.stringify(state.edits);
      if (sig === null) { sig = s; render(); return; }
      if (s === sig) return;
      sig = s;
      render();
      if (visible) rerun();
      else pending = true;
    },
    show(on) {
      visible = on;
      if (on && pending) { pending = false; rerun(); }
    },
    focus: () => input.focus(),
  };
}
