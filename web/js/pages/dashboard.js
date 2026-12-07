import * as api from '../api.js';
import { mountFrame } from '../frame.js';
import { MODELS } from '../models.js';
import { h, icon, confirmIcon, listOf } from '../ui.js';
import { when } from './common.js';

const DEFAULT_MODEL = 'inkling-2-mini';

mountFrame({ current: 'home' });
const main = document.getElementById('main');

const name = h('input', { id: 'new-name', placeholder: 'Untitled', autocomplete: 'off', spellcheck: false, 'aria-label': 'Name' });
const create = h('button.key.primary', { type: 'submit' }, 'Create');
const err = h('p.err', { role: 'alert' });
const createCard = h('li.pcard.pcard-new',
  h('form.pnew', { onsubmit: onCreate, 'aria-label': 'New project' },
    h('label.pnew-plus', { for: 'new-name', title: 'New project' }, icon('plus')),
    name,
    create));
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
    h('span.pcard-when', when(p.updated ?? p.created)),
    del);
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
