import * as api from '../api.js';
import { mountFrame } from '../frame.js';
import { h, field, busy, icon } from '../ui.js';

mountFrame({ current: 'profile' });
const main = document.getElementById('main');

const name = h('input', { id: 'name', autocomplete: 'name' });
const email = h('input', { id: 'email', type: 'email', disabled: true });
const nameMsg = h('span.ok', { role: 'status' });
const nameErr = h('p.err', { role: 'alert' });

const oldPw = h('input', { id: 'old-pw', type: 'password', autocomplete: 'current-password', required: true });
const newPw = h('input', { id: 'new-pw', type: 'password', autocomplete: 'new-password', required: true, minLength: 8 });
const pwMsg = h('span.ok', { role: 'status' });
const pwErr = h('p.err', { role: 'alert' });

const delDialog = buildDeleteDialog();

main.append(
  h('h1', 'Profile'),
  h('div.narrow.stack-v',
    h('form.section.stack-v', { onsubmit: saveName, 'aria-label': 'Name' },
      field('Email', email),
      field('Name', name),
      nameErr,
      h('div.keys', h('button.key', { type: 'submit' }, 'Save name'), nameMsg)),
    h('form.section.stack-v', { onsubmit: savePw, 'aria-labelledby': 'h-pw' },
      h('h2', { id: 'h-pw' }, 'Password'),
      field('Current', oldPw),
      field('New', newPw),
      pwErr,
      h('div.keys', h('button.key', { type: 'submit' }, 'Change password'), pwMsg)),
    h('section.section.keys', { 'aria-label': 'Session' },
      h('button.key', { type: 'button', onclick: (e) => busy(e.currentTarget, api.signOut) }, icon('signout'), 'Sign out'),
      h('span.grow', { style: { flex: '1' } }),
      h('button.key.text.danger', { type: 'button', onclick: () => delDialog.open() }, 'Delete account'))),
  delDialog.el,
);

async function load() {
  try {
    const me = await api.getMe();
    name.value = me.name || '';
    email.value = me.email || '';
  } catch (e) { nameErr.textContent = e.message; }
}

async function saveName(ev) {
  ev.preventDefault();
  nameErr.textContent = '';
  await busy(ev.target.querySelector('[type=submit]'), async () => {
    try {
      await api.updateMe({ name: name.value.trim() });
      nameMsg.textContent = 'Saved';
      setTimeout(() => (nameMsg.textContent = ''), 2000);
    } catch (e) { nameErr.textContent = e.message; }
  });
}

async function savePw(ev) {
  ev.preventDefault();
  pwErr.textContent = '';
  if (!oldPw.value || newPw.value.length < 8) {
    pwErr.textContent = newPw.value && newPw.value.length < 8 ? 'At least 8 characters' : 'Required';
    return;
  }
  await busy(ev.target.querySelector('[type=submit]'), async () => {
    try {
      await api.changePassword(oldPw.value, newPw.value);
      oldPw.value = newPw.value = '';
      pwMsg.textContent = 'Changed';
      setTimeout(() => (pwMsg.textContent = ''), 2500);
    } catch (e) { pwErr.textContent = e.message; }
  });
}

function buildDeleteDialog() {
  const typed = h('input', { id: 'del-confirm', autocomplete: 'off', spellcheck: false });
  const err = h('p.err', { role: 'alert' });
  const go = h('button.key.warn', { type: 'submit', disabled: true }, 'Delete account');
  typed.addEventListener('input', () => { go.disabled = typed.value.trim() !== 'delete'; });
  const d = h('dialog', { 'aria-labelledby': 'del-h' },
    h('form.stack-v', { method: 'dialog', onsubmit: onDelete },
      h('h2', { id: 'del-h' }, 'Delete account'),
      field('Type delete', typed),
      err,
      h('div.keys', go, h('button.key', { type: 'button', onclick: () => d.close() }, 'Cancel'))));
  async function onDelete(ev) {
    ev.preventDefault();
    if (typed.value.trim() !== 'delete') return;
    await busy(go, async () => {
      try {
        await api.deleteMe();
        api.clearTokens();
        location.href = 'signup.html';
      } catch (e) { err.textContent = e.message; }
    });
  }
  return { el: d, open: () => { typed.value = ''; go.disabled = true; err.textContent = ''; d.showModal(); typed.focus(); } };
}

load();
