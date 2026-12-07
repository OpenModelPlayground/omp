import * as api from '../api.js';
import { mountFrame } from '../frame.js';
import { MODELS } from '../models.js';
import { h, confirmIcon, listOf } from '../ui.js';
import { measures } from '../project/results.js';
import { when } from './common.js';

const DEFAULT_MODEL = 'inkling-2-mini';

mountFrame({ current: 'home' });
const main = document.getElementById('main');

const name = h('input', { id: 'new-name', placeholder: 'Untitled', autocomplete: 'off', spellcheck: false, 'aria-label': 'Name' });
const create = h('button.key.primary', { type: 'submit' }, 'Create');
const err = h('p.err', { role: 'alert' });
const createCard = h('li.pcard.pcard-new',
  h('form.pnew', { onsubmit: onCreate, 'aria-label': 'New project' }, name, create));
const grid = h('ul.pgrid', { 'aria-label': 'Projects' }, createCard);

main.append(h('h1', 'Projects'), grid, err);

async function load() {
  try {
    const list = listOf(await api.listProjects(), 'projects')
      .sort((a, b) => num(b.updated ?? b.created) - num(a.updated ?? a.created));
    grid.replaceChildren(createCard, ...list.map(card));
  } catch (e) {
    err.textContent = e.message;
  }
}

const num = (t) => (typeof t === 'number' ? t * (t < 1e12 ? 1000 : 1) : Date.parse(t || '') || 0);

function card(p) {
  const href = 'project.html?id=' + encodeURIComponent(p.id);
  const del = confirmIcon('trash', 'Delete', async () => {
    try { await api.deleteProject(p.id); load(); } catch (e) { err.textContent = e.message; }
  });
  del.classList.add('pcard-del');
  return h('li.pcard', { 'data-id': p.id },
    h('a.pcard-link', { href }, h('span.pcard-name', p.name || p.id)),
    h('span.pcard-model', MODELS[p.model]?.name || p.model || ''),
    stats(p.stats),
    h('span.pcard-when', when(p.updated ?? p.created)),
    del);
}

// Refusals (instant) and accuracy (quick), original then edited, drawn like the results table.
function stats(s) {
  const rows = [['instant', 'refusal'], ['quick', 'accuracy']].flatMap(([tier, k]) => {
    const r = s?.[tier];
    if (!r?.original && !r?.edited) return [];
    return measures(tier, null, r.original, r.edited).filter((m) => m.key === k);
  });
  if (!rows.length) return null;
  const cell = (m, side, label) => h('span.ps-cell', { role: 'cell', class: side, title: `${label} ${m[side].text}`, 'aria-label': `${label} ${m[side].text}` },
    h('span.ps-num', m[side].text),
    h('span.ps-track', { 'aria-hidden': 'true' }, h('span.ps-fill', { style: { transform: `scaleX(${m[side].v == null ? 0 : Math.max(0, Math.min(1, m[side].v / m.max))})` } })));
  return h('div.pstats', { role: 'table', 'aria-label': 'Benchmarks' },
    ...rows.map((m) => h('div.ps-row', { role: 'row', 'data-m': m.key },
      h('span.ps-name', { role: 'rowheader' }, m.name),
      cell(m, 'orig', 'Original'),
      cell(m, 'edit', 'Edited'))));
}

async function onCreate(ev) {
  ev.preventDefault();
  err.textContent = '';
  create.setAttribute('aria-busy', 'true');
  create.disabled = true;
  try {
    const p = await api.createProject(name.value.trim() || 'Untitled', DEFAULT_MODEL);
    location.href = 'project.html?id=' + encodeURIComponent(p.id || p.project?.id);
  } catch (e) {
    err.textContent = e.message;
  } finally {
    create.removeAttribute('aria-busy');
    create.disabled = false;
  }
}

load();
