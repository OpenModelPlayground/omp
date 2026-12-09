import * as api from '../api.js';
import { mountFrame } from '../frame.js';
import { h, icon, field, select, confirmIcon, iconKey, listOf, clear, fmt, busy, duration } from '../ui.js';
import { when, day } from './common.js';

mountFrame({ current: 'settings' });
const main = document.getElementById('main');
main.classList.remove('page');
main.classList.add('settings');

/* Credits */
const balance = h('span.v', '--');
const left = h('span.v', '--');
const leftUnit = h('span.u', 'CPU time');
const rates = h('tbody');
const packs = h('div.packs');
const plans = h('div.plans');
const ledger = h('tbody');
const creditErr = h('p.err', { role: 'alert' });

/* Keys */
const keyName = h('input', { id: 'key-name', autocomplete: 'off', spellcheck: false, placeholder: 'cli' });
const keyBody = h('tbody');
const secretSlot = h('div');
const keyErr = h('p.err', { role: 'alert' });
const KEY_SLOT = '<your key>';
const setupText = (key) => [
  'Connect to the OpenModelPlayground MCP server.',
  `URL: ${api.mcpUrl()}`,
  'Transport: HTTP, JSON-RPC',
  `Header: Authorization: Bearer ${key}`,
].join('\n');
const setup = h('textarea.setup-text', { id: 'mcp-prompt', readOnly: true, rows: 4, spellcheck: false, value: setupText(KEY_SLOT) });
const setupCopy = copyKey(() => setup.value);

/* Idle timeout */
const IDLE = [[60, '1 min'], [300, '5 min'], [900, '15 min'], [1800, '30 min'], [3600, '60 min']];
const idle = select(IDLE.map(([v, l]) => [String(v), l]), '300', saveIdle, { id: 'idle' });
const idleMsg = h('span.ok', { role: 'status' });
const idleErr = h('span.err', { role: 'alert' });

/* Profile */
const name = h('input', { id: 'name', autocomplete: 'name' });
const email = h('input', { id: 'email', type: 'email', disabled: true });
const nameMsg = h('span.ok', { role: 'status' });
const nameErr = h('p.err', { role: 'alert' });
const oldPw = h('input', { id: 'old-pw', type: 'password', autocomplete: 'current-password', required: true });
const newPw = h('input', { id: 'new-pw', type: 'password', autocomplete: 'new-password', required: true, minLength: 12 });
const pwMsg = h('span.ok', { role: 'status' });
const pwErr = h('p.err', { role: 'alert' });
const delDialog = buildDeleteDialog();

const SECTIONS = {
  credits: ['Credits', h('section.set-sec', { 'aria-labelledby': 'h-credits' },
    h('h2', { id: 'h-credits' }, 'Credits'),
    h('div.balance',
      h('div.readout.big', { role: 'status', 'aria-label': 'Balance' }, balance, h('span.u', 'credits')),
      h('div.readout.mid', { title: 'Time left' }, leftUnit, left)),
    h('table.tbl.rates', h('thead', h('tr', h('th', { scope: 'col' }, 'Compute'), h('th.n', { scope: 'col' }, 'Credits / hour'), h('th.n', { scope: 'col' }, 'Price / hour'))), rates),
    h('div.buy',
      h('div.buy-col', h('h3', 'Buy'), packs),
      h('div.buy-col.sub-col', h('h3', 'Subscription'), plans)),
    creditErr,
    h('h3', 'History'),
    h('table.tbl.ledger', h('thead', h('tr', h('th', { scope: 'col' }, 'Date'), h('th', { scope: 'col' }, 'Kind'), h('th.n', { scope: 'col' }, 'Credits'))), ledger))],
  gpu: ['Compute', h('section.set-sec', { 'aria-labelledby': 'h-gpu' },
    h('h2', { id: 'h-gpu' }, 'Compute'),
    h('div.keys.idle-row', field('Idle timeout', idle), idleMsg, idleErr))],
  keys: ['API keys', h('section.set-sec', { 'aria-labelledby': 'h-keys' },
    h('h2', { id: 'h-keys' }, 'API keys'),
    h('form.keys.key-form', { onsubmit: onCreateKey }, field('Name', keyName), h('button.key', { type: 'submit' }, 'Create key')),
    secretSlot,
    keyErr,
    h('table.tbl.keylist', h('thead', h('tr', h('th', { scope: 'col' }, 'Name'), h('th', { scope: 'col' }, 'Created'), h('th.act', h('span.sr', 'Actions')))), keyBody),
    h('div.field.setup', h('label', { for: 'mcp-prompt' }, 'Agent setup'), h('div.setup-box', setup, setupCopy)))],
  profile: ['Profile', h('section.set-sec', { 'aria-labelledby': 'h-profile' },
    h('h2', { id: 'h-profile' }, 'Profile'),
    h('form.stack-v.narrow', { onsubmit: saveName, 'aria-label': 'Name' },
      field('Email', email),
      field('Name', name),
      nameErr,
      h('div.keys', h('button.key', { type: 'submit' }, 'Save name'), nameMsg)),
    h('form.stack-v.narrow', { onsubmit: savePw, 'aria-labelledby': 'h-pw' },
      h('h3', { id: 'h-pw' }, 'Password'),
      field('Current', oldPw),
      field('New', newPw),
      pwErr,
      h('div.keys', h('button.key', { type: 'submit' }, 'Change password'), pwMsg)),
    h('div.keys.split-row.narrow.session-row',
      h('button.key', { type: 'button', onclick: (e) => busy(e.currentTarget, api.signOut) }, icon('signout'), 'Sign out'),
      h('button.key.text.danger', { type: 'button', onclick: () => delDialog.open() }, 'Delete account')),
    delDialog.el)],
};

const nav = h('nav.set-nav', { 'aria-label': 'Settings' },
  h('h1', 'Settings'),
  h('ul', ...Object.entries(SECTIONS).map(([id, [label]]) => h('li', h('a', { href: `#${id}`, 'data-s': id }, label)))));
const body = h('div.set-body');
main.append(nav, body);

function route() {
  const id = location.hash.slice(1);
  const cur = SECTIONS[id] ? id : 'credits';
  for (const a of nav.querySelectorAll('a')) {
    if (a.dataset.s === cur) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  body.replaceChildren(SECTIONS[cur][1]);
  document.title = `${SECTIONS[cur][0]} | Settings | OMP`;
}
window.addEventListener('hashchange', route);
route();

function copyKey(text) {
  const b = iconKey('copy', 'Copy', async () => {
    try {
      await navigator.clipboard.writeText(text());
      b.replaceChildren('Copied');
      b.classList.remove('icon');
      setTimeout(() => { b.replaceChildren(icon('copy')); b.classList.add('icon'); }, 2000);
    } catch { /* clipboard blocked */ }
  });
  return b;
}

/* ---------- credits ---------- */

const STATUS = { active: 'Active', canceling: 'Canceling', past_due: 'Past due' };

const deviceName = (d) => (d === 'gpu' ? 'GPU' : 'CPU');

async function loadCredits() {
  try {
    const c = await api.getCredits();
    const n = c.credits ?? c.balance;
    balance.textContent = fmt(n);
    left.textContent = typeof n === 'number' ? duration(n / (c.credits_per_second || 1)) : '--';
    leftUnit.textContent = `${deviceName(c.device)} time`;
    clear(rates);
    for (const r of listOf(c.rates, 'rates')) {
      const lo = money(r.cents_per_hour_min), hi = money(r.cents_per_hour_max);
      rates.append(h('tr', { 'data-device': r.device, 'aria-current': r.device === c.device ? 'true' : null },
        h('td', deviceName(r.device)),
        h('td.n', fmt(r.credits_per_second * 3600)),
        h('td.n', lo === hi ? lo : `${lo} to ${hi}`)));
    }
    clear(packs);
    for (const p of listOf(c.packs, 'packs')) {
      const cents = p.price_cents ?? p.price;
      const price = p.price_label || (cents != null ? money(cents, p.currency) : '');
      packs.append(buyKey(h('button.key.pack', { type: 'button', 'data-pack': p.id }, h('span.pack-n', fmt(p.credits)), h('span.pack-u', 'credits'), price ? h('span.pack-p', price) : null), () => api.checkout(p.id)));
    }
    renderPlans(listOf(c.plans, 'plans'), c.subscription || null);
    clear(ledger);
    for (const l of listOf(c.ledger, 'ledger').slice(0, 20)) {
      const v = Number(l.credits);
      ledger.append(h('tr',
        h('td.muted', when(l.time || l.created || l.at)),
        h('td', { purchase: 'Purchase', usage: 'Usage', grant: 'Grant', subscription: 'Subscription' }[l.kind] || l.kind),
        h('td.n', (v > 0 ? '+' : v < 0 ? '−' : '') + fmt(Math.abs(v)))));
    }
  } catch (e) { creditErr.textContent = e.message; }
}

function buyKey(b, go) {
  b.addEventListener('click', () => busy(b, async () => {
    creditErr.textContent = '';
    try {
      const r = await go();
      location.href = r.url;
    } catch (e) { creditErr.textContent = e.message; }
  }));
  return b;
}

const per = (iv) => ({ month: 'month', year: 'year', week: 'week' }[iv] || iv || 'month');

function renderPlans(list, sub) {
  clear(plans);
  if (sub) {
    const p = list.find((x) => x.id === sub.plan) || { id: sub.plan, name: sub.plan };
    const manage = buyKey(h('button.key', { type: 'button', 'data-k': 'portal' }, 'Manage'), () => api.portal());
    const state = sub.status || 'active';
    plans.append(h('div.subscr', { 'data-status': state },
      h('span.sub-name', p.name || p.id),
      p.credits != null ? h('span.sub-n', h('span.pack-n', fmt(p.credits)), h('span.pack-u', `credits / ${per(p.interval)}`)) : null,
      h('span.sub-state',
        h('span.sub-status', STATUS[state] || state),
        sub.renews ? h('span.muted', `${state === 'canceling' ? 'Ends' : 'Renews'} ${day(sub.renews)}`) : null),
      manage));
    return;
  }
  for (const p of list) {
    const price = p.price_cents != null ? money(p.price_cents, p.currency) : '';
    plans.append(buyKey(h('button.key.pack.plan', { type: 'button', 'data-plan': p.id, title: p.name || p.id },
      h('span.pack-n', fmt(p.credits)),
      h('span.pack-u', `credits / ${per(p.interval)}`),
      price ? h('span.pack-p', price) : null), () => api.subscribe(p.id)));
  }
}

function money(cents, cur = 'usd') {
  return (cents / 100).toLocaleString('en-US', { style: 'currency', currency: cur.toUpperCase() });
}

/* ---------- keys ---------- */

async function loadKeys() {
  try {
    clear(keyBody);
    for (const k of listOf(await api.listKeys(), 'keys')) {
      keyBody.append(h('tr',
        h('td', k.name || k.id || k.kid),
        h('td.muted', when(k.created)),
        h('td.act', confirmIcon('trash', 'Revoke', async () => {
          try { await api.deleteKey(k.id || k.kid); loadKeys(); } catch (e) { keyErr.textContent = e.message; }
        }))));
    }
  } catch (e) { keyErr.textContent = e.message; }
}

async function onCreateKey(ev) {
  ev.preventDefault();
  keyErr.textContent = '';
  const btn = ev.target.querySelector('[type=submit]');
  await busy(btn, async () => {
    try {
      const k = await api.createKey(keyName.value.trim() || 'key');
      const secret = k.key || k.secret || k.token;
      keyName.value = '';
      setup.value = setupText(secret);
      const hide = () => { secretSlot.replaceChildren(); setup.value = setupText(KEY_SLOT); };
      secretSlot.replaceChildren(h('div.secret', h('code', secret), copyKey(() => secret), iconKey('close', 'Hide', hide)));
      loadKeys();
    } catch (e) { keyErr.textContent = e.message; }
  });
}

/* ---------- GPU and profile ---------- */

async function loadMe() {
  try {
    const me = await api.getMe();
    const v = String(me.idle_timeout_s ?? 300);
    if (![...idle.options].some((o) => o.value === v)) idle.append(h('option', { value: v }, `${Math.round(v / 60)} min`));
    idle.value = v;
    name.value = me.name || '';
    email.value = me.email || '';
  } catch (e) { idleErr.textContent = e.message; nameErr.textContent = e.message; }
}

async function saveIdle(v) {
  idleMsg.textContent = '';
  idleErr.textContent = '';
  try {
    await api.updateMe({ idle_timeout_s: Number(v) });
    flash(idleMsg, 'Saved');
  } catch (e) { idleErr.textContent = e.message; }
}

function flash(el, text) {
  el.textContent = text;
  setTimeout(() => (el.textContent = ''), 2000);
}

async function saveName(ev) {
  ev.preventDefault();
  nameErr.textContent = '';
  await busy(ev.target.querySelector('[type=submit]'), async () => {
    try {
      await api.updateMe({ name: name.value.trim() });
      flash(nameMsg, 'Saved');
    } catch (e) { nameErr.textContent = e.message; }
  });
}

async function savePw(ev) {
  ev.preventDefault();
  pwErr.textContent = '';
  if (!oldPw.value || newPw.value.length < 12) {
    pwErr.textContent = newPw.value && newPw.value.length < 12 ? 'At least 12 characters' : 'Required';
    return;
  }
  await busy(ev.target.querySelector('[type=submit]'), async () => {
    try {
      await api.changePassword(oldPw.value, newPw.value);
      oldPw.value = newPw.value = '';
      flash(pwMsg, 'Changed');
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

loadCredits();
loadKeys();
loadMe();
