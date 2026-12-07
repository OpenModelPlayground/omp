import * as api from '../api.js';
import { mountFrame } from '../frame.js';
import { MODELS } from '../models.js';
import { h, select, confirmIcon, listOf, clear } from '../ui.js';
import { when } from './common.js';

mountFrame({ current: 'home' });
const main = document.getElementById('main');

const name = h('input', { id: 'new-name', placeholder: 'Untitled', autocomplete: 'off', spellcheck: false, 'aria-label': 'Name' });
const model = select(Object.values(MODELS).map((m) => [m.id, m.name]), 'inkling-2-mini', () => {}, { 'aria-label': 'Model', id: 'new-model' });
const create = h('button.key.primary', { type: 'submit' }, 'Create');
const err = h('p.err', { role: 'alert' });
const body = h('tbody');

const form = h('form', { onsubmit: onCreate },
  h('table.tbl.projects',
    h('thead', h('tr', h('th', { scope: 'col' }, 'Name'), h('th', { scope: 'col' }, 'Model'), h('th.n', { scope: 'col' }, 'Updated'), h('th.act', h('span.sr', 'Actions')))),
    h('tbody.new', h('tr', h('td', name), h('td', model), h('td'), h('td.act', create))),
    body));

main.append(h('h1', 'Projects'), form, err);

async function load() {
  try {
    const list = listOf(await api.listProjects(), 'projects')
      .sort((a, b) => String(b.updated || b.created || '').localeCompare(String(a.updated || a.created || '')));
    clear(body);
    for (const p of list) body.append(row(p));
  } catch (e) {
    err.textContent = e.message;
  }
}

function row(p) {
  const href = 'project.html?id=' + encodeURIComponent(p.id);
  return h('tr',
    h('td', h('a.row-link', { href }, p.name || p.id)),
    h('td', MODELS[p.model]?.name || p.model || ''),
    h('td.n.muted', when(p.updated || p.created)),
    h('td.act', confirmIcon('trash', 'Delete', async () => {
      try { await api.deleteProject(p.id); load(); } catch (e) { err.textContent = e.message; }
    })));
}

async function onCreate(ev) {
  ev.preventDefault();
  err.textContent = '';
  create.setAttribute('aria-busy', 'true');
  create.disabled = true;
  try {
    const p = await api.createProject(name.value.trim() || 'Untitled', model.value);
    location.href = 'project.html?id=' + encodeURIComponent(p.id || p.project?.id);
  } catch (e) {
    err.textContent = e.message;
  } finally {
    create.removeAttribute('aria-busy');
    create.disabled = false;
  }
}

load();
