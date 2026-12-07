// Variant C: the reply is the picture. Original and edited replies are set as
// two facing texts; the controls for the selected item sit in a narrow strip.
const CSS_ID = 'panel-c-css';
const MAX_HISTORY = 10;
const SAMPLES = 3; // per side
const RERUN_MS = 800;
const STEPS = 5; // shading steps each way

function loadCss() {
  let link = document.getElementById(CSS_ID);
  if (link) return Promise.resolve();
  link = document.createElement('link');
  link.id = CSS_ID;
  link.rel = 'stylesheet';
  link.href = new URL('../../css/panel-c.css', import.meta.url).href;
  const done = new Promise((ok) => { link.onload = ok; link.onerror = ok; });
  document.head.append(link);
  return done;
}

/* ---------- word diff ---------- */

const norm = (w) => w.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '') || w;

function words(s) {
  const out = [];
  for (const m of s.matchAll(/\S+/g)) out.push({ w: norm(m[0]), a: m.index, b: m.index + m[0].length });
  return out;
}

// Per-character flags (1 = differs) for both texts. Matches count only in runs of
// two or more consecutive words, so stray "the" or "a" in unrelated replies stay marked.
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
  // Join spaces between two marked words into the mark.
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

/* ---------- panel ---------- */

export function mount(el, ctx) {
  const { h, icon, iconKey, clear } = ctx.ui;
  const C = ctx.controls;
  el.style.visibility = 'hidden';
  loadCss().then(() => { el.style.visibility = ''; });

  /* strip: the shared editor for the active item */
  const edHost = h('div.pc-ed');
  const strip = h('aside.pc-strip', { 'aria-label': 'Controls' }, edHost);
  const editor = C.mountEditor(edHost, ctx);

  /* ask line */
  const input = h('input.pc-input', { type: 'text', 'aria-label': 'Prompt', autocomplete: 'off', spellcheck: true, 'data-k': 'c-prompt' });
  const runKey = h('button.key.primary.pc-run', { type: 'button', 'data-k': 'c-run', onclick: () => (running ? stop() : submit()) }, icon('run'), h('span', 'Run'));
  const prev = iconKey('up', 'Previous prompt', () => flip(cur - 1), { 'data-k': 'c-prev' });
  const next = iconKey('down', 'Next prompt', () => flip(cur + 1), { 'data-k': 'c-next' });
  const count = h('span.pc-count', { 'aria-live': 'polite' });
  const histEl = h('div.pc-hist', { role: 'group', 'aria-label': 'History' }, prev, count, next);
  const fold = iconKey('chevron', 'Hide controls', () => setFold(!folded), { class: 'pc-fold', 'aria-expanded': 'true' });
  const err = h('span.err.pc-err', { role: 'alert' });
  const form = h('form.pc-ask', { onsubmit: (ev) => { ev.preventDefault(); submit(); } },
    fold, h('div.pc-field', input, histEl), runKey);

  /* sample prompts */
  const chips = h('div.pc-chips', { role: 'group', 'aria-label': 'Samples' });
  const start = h('div.pc-start', { role: 'group', 'aria-label': 'Samples' });

  /* the two texts */
  const origText = h('div.pc-text', { 'data-k': 'c-orig' });
  const editText = h('div.pc-text', { 'data-k': 'c-edit' });
  const legend = scaleLegend();
  const origCol = h('article.pc-col.pc-orig', { 'aria-label': 'Original' }, h('header.pc-head', h('h3', 'Original')), origText);
  const editCol = h('article.pc-col.pc-edit', { 'aria-label': 'Edited' }, h('header.pc-head', h('h3', 'Edited'), h('span.grow'), legend), editText);
  const page = h('div.pc-page', origCol, editCol);
  const sheet = h('div.pc-sheet', start, page);

  editCol.insertBefore(err, editText);
  const read = h('section.pc-read', { 'aria-label': 'Replies' }, form, h('div.pc-sub', chips), sheet);
  const root = h('div.pc', strip, read);
  el.append(root);

  /* state */
  const hist = []; // {prompt, original, edited, tokens, sig}
  let cur = -1;
  let job = null;
  let runId = 0;
  let running = null; // {fresh} while a job is out
  let sig = null; // stack signature
  let folded = false;
  let samples = [[], []];
  let samplesSig = '';
  let timer = null;

  input.addEventListener('keydown', (e) => {
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      flip(cur + (e.key === 'ArrowUp' ? -1 : 1));
    }
  });

  function setFold(v) {
    folded = v;
    root.classList.toggle('folded', v);
    fold.setAttribute('aria-expanded', String(!v));
    fold.title = v ? 'Show controls' : 'Hide controls';
    fold.setAttribute('aria-label', fold.title);
  }

  function scaleLegend() {
    const cells = h('span.pc-cells', { 'aria-hidden': 'true' });
    for (let i = STEPS; i >= 1; i--) cells.append(h('i', { class: 'n' + i }));
    cells.append(h('i.zero'));
    for (let i = 1; i <= STEPS; i++) cells.append(h('i', { class: 's' + i }));
    return h('span.pc-legend', { role: 'img', 'aria-label': 'Shading: less likely to more likely' },
      h('span', 'less'), cells, h('span', 'more'));
  }

  /* ---------- running ---------- */

  function submit(text = input.value) {
    text = text.trim();
    if (!text) { input.focus(); return; }
    input.value = text;
    let i = hist.findIndex((e) => e.prompt === text);
    if (i < 0) {
      hist.push({ prompt: text, original: null, edited: null, tokens: null, sig: null });
      if (hist.length > MAX_HISTORY) hist.shift();
      i = hist.length - 1;
    }
    cur = i;
    const e = hist[i];
    if (e.original != null && e.sig === sig) { cancel(); render(); return; }
    go(e.original == null);
  }

  function flip(i) {
    if (i < 0 || i >= hist.length || i === cur) return;
    cur = i;
    err.textContent = '';
    input.value = hist[i].prompt;
    const e = hist[i];
    if (e.original == null || e.sig !== sig) go(e.original == null);
    else { cancel(); render(); }
  }

  function cancel() {
    runId++;
    clearTimeout(timer);
    job?.cancel();
    job = null;
    running = null;
  }

  function stop() {
    cancel();
    render();
  }

  async function go(fresh) {
    cancel();
    const my = runId;
    const e = hist[cur];
    running = { fresh };
    err.textContent = '';
    if (fresh) { e.streamO = ''; e.streamE = ''; }
    render();
    try {
      const stack = await ctx.store.flush();
      if (my !== runId) return;
      const at = sig;
      const j = await ctx.jobs.start('chat', { messages: [{ role: 'user', content: e.prompt }], stack, compare: true, max_tokens: 256 }, {
        onProgress: (s) => {
          if (my !== runId || !fresh) return;
          const p = s.progress || {};
          if (typeof p.original === 'string') e.streamO = p.original;
          if (typeof p.edited === 'string') e.streamE = p.edited;
          else if (typeof p.text === 'string') e.streamE = p.text;
          render();
        },
      });
      if (my !== runId) { j.cancel(); return; }
      job = j;
      const r = (await j.promise) || {};
      if (my !== runId) return;
      e.original = String(r.original ?? '');
      e.tokens = Array.isArray(r.tokens) && r.tokens.length ? r.tokens.map((t) => ({ text: String(t.text ?? ''), shift: Number(t.shift) || 0 })) : null;
      e.edited = e.tokens ? e.tokens.map((t) => t.text).join('') : String(r.edited ?? r.text ?? '');
      e.sig = at;
    } catch (x) {
      if (my !== runId || x.cancelled) return;
      if (x.status !== 402 && x.status !== 429) err.textContent = x.message;
    } finally {
      if (my === runId) {
        job = null;
        running = null;
        delete e.streamO;
        delete e.streamE;
        render();
      }
    }
  }

  /* ---------- rendering ---------- */

  function render() {
    const e = hist[cur];
    const fresh = running?.fresh;
    runKey.lastChild.textContent = running ? 'Stop' : 'Run';
    runKey.lastChild.previousSibling?.replaceWith(icon(running ? 'stop' : 'run'));
    if (running) runKey.setAttribute('aria-busy', 'true');
    else runKey.removeAttribute('aria-busy');
    count.textContent = hist.length > 1 ? `${cur + 1}/${hist.length}` : '';
    histEl.hidden = hist.length < 2;
    prev.disabled = cur <= 0;
    next.disabled = cur >= hist.length - 1;

    const empty = !e;
    start.hidden = !empty || !samples[0].length && !samples[1].length;
    page.hidden = empty && !start.hidden && !err.textContent;
    chips.hidden = empty;
    root.classList.toggle('has-reply', !empty);

    const stale = !!e && e.original != null && e.sig !== sig;
    editCol.classList.toggle('stale', stale || (!!running && !fresh));
    editCol.classList.toggle('busy', !!running);
    origCol.classList.toggle('busy', !!running && fresh);

    if (!e) { clear(origText); clear(editText); return; }
    if (fresh) {
      plain(origText, e.streamO);
      plain(editText, e.streamE);
      return;
    }
    if (e.original == null) { clear(origText); clear(editText); return; }
    const [fo, fe] = wordDiff(e.original, e.edited);
    // Mark differences only when the replies share enough to compare.
    const kept = (f, t) => t.replace(/\s/g, '').length && [...f].filter((x, i) => !x && /\S/.test(t[i])).length / t.replace(/\s/g, '').length;
    const marked = Math.max(kept(fo, e.original), kept(fe, e.edited)) >= 0.2;
    origText.classList.toggle('apart', !marked);
    editText.classList.toggle('apart', !marked);
    paintOriginal(e.original, fo);
    paintEdited(e, fe);
  }

  function plain(box, text) {
    box.classList.add('raw');
    box.replaceChildren(...String(text || '').split(/\n\s*\n/).map((t) => h('p', t)));
  }

  // Lay text out in paragraphs (blank lines), marking differing words with
  // `tag`; units are character ranges with an optional shading class.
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

  function paintOriginal(text, flags) {
    paint(origText, text, flags, 'del', [{ a: 0, b: text.length }]);
  }

  function paintEdited(e, flags) {
    if (!e.tokens) { paint(editText, e.edited, flags, 'ins', [{ a: 0, b: e.edited.length }]); return; }
    const max = Math.max(1, ...e.tokens.map((t) => Math.abs(t.shift)));
    let at = 0;
    const units = [];
    for (const t of e.tokens) {
      const a = at;
      at += t.text.length;
      const lvl = Math.min(STEPS, Math.floor((Math.abs(t.shift) / max) * STEPS + 0.5));
      if (!lvl) { units.push({ a, b: at }); continue; }
      // Shade the token's text, not the spaces around it.
      const lead = t.text.length - t.text.trimStart().length;
      const core = t.text.trim().length;
      if (!core) { units.push({ a, b: at }); continue; }
      if (lead) units.push({ a, b: a + lead });
      units.push({ a: a + lead, b: a + lead + core, cls: (t.shift > 0 ? 's' : 'n') + lvl, title: (t.shift > 0 ? '+' : '') + t.shift.toFixed(2) });
      if (a + lead + core < at) units.push({ a: a + lead + core, b: at });
    }
    paint(editText, e.edited, flags, 'ins', units);
  }

  /* ---------- samples ---------- */

  function probeFor(state) {
    const r = ctx.parseRef(state.active);
    const item = C.itemFor(state, state.active);
    const find = (ref) => state.probes.find((p) => p.id === ref) || state.gallery.find((p) => p.id === ref);
    if (r && item) {
      if (r.kind === 'probe' || r.kind === 'gallery') return item;
      if (item.type === 'direction' && item.probe) return find(item.probe);
    }
    const d = state.edits.find((x) => x.type === 'direction' && x.on && x.probe);
    return d ? find(d.probe) : null;
  }

  function renderSamples(state) {
    const p = probeFor(state);
    const pos = (p?.positive || []).filter(Boolean).slice(0, SAMPLES);
    const neg = (p?.negative || []).filter(Boolean).slice(0, SAMPLES);
    const s = JSON.stringify([pos, neg]);
    if (s === samplesSig) return false;
    samplesSig = s;
    samples = [pos, neg];
    const focusIdx = [chips, start].map((c) => [...c.querySelectorAll('button')].indexOf(document.activeElement));
    clear(chips);
    clear(start);
    [pos, neg].forEach((list, g) => {
      if (!list.length) return;
      const cg = h('div.pc-chipset', { class: g ? 'neg' : 'pos' });
      const sg = h('ul.pc-startset', { class: g ? 'neg' : 'pos' });
      for (const text of list) {
        cg.append(h('button.pc-chip', { type: 'button', title: text, onclick: () => submit(text) }, text));
        sg.append(h('li', h('button.pc-sample', { type: 'button', onclick: () => submit(text) }, icon('run'), h('span', text))));
      }
      chips.append(cg);
      start.append(sg);
    });
    [chips, start].forEach((c, k) => { if (focusIdx[k] >= 0) c.querySelectorAll('button')[focusIdx[k]]?.focus(); });
    return true;
  }

  /* ---------- update ---------- */

  function update(state) {
    editor.update(state);
    const item = C.itemFor(state, state.active);
    const kind = ctx.parseRef(state.active)?.kind;
    strip.hidden = !item;
    root.classList.toggle('no-strip', !item);
    root.classList.toggle('wide', kind === 'probe');
    fold.hidden = !item;

    const s = JSON.stringify(state.edits);
    let changed = renderSamples(state);
    if (sig === null) sig = s;
    else if (s !== sig) {
      sig = s;
      changed = true;
      // Re-run the prompt on screen once the stack settles; replies that never
      // arrived are only retried if their run was still out.
      if (cur >= 0 && (hist[cur].original != null || running)) {
        clearTimeout(timer);
        timer = setTimeout(() => {
          const e = hist[cur];
          if (e && (e.original == null || e.sig !== sig)) go(e.original == null);
        }, RERUN_MS);
      }
    }
    if (changed) render();
  }

  render();
  update(ctx.store.get());

  return {
    update,
    destroy() {
      cancel();
      editor.destroy();
      el.replaceChildren();
      el.style.visibility = '';
    },
  };
}
