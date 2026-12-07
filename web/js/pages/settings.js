import * as api from '../api.js';
import { mountFrame } from '../frame.js';
import { h, field, select, confirmIcon, iconKey, listOf, clear, fmt, busy } from '../ui.js';
import { when } from './common.js';

mountFrame({ current: 'settings' });
const main = document.getElementById('main');

/* Credits */
const balance = h('span.readout', h('span.v', '--'), h('span.u', 'credits'));
const packs = h('div.keys.packs');
const ledger = h('tbody');
const creditErr = h('p.err', { role: 'alert' });

/* Keys */
const keyName = h('input', { id: 'key-name', autocomplete: 'off', spellcheck: false, placeholder: 'cli' });
const keyBody = h('tbody');
const secretSlot = h('div');
const keyErr = h('p.err', { role: 'alert' });

/* Idle timeout */
const IDLE = [[60, '1 min'], [300, '5 min'], [900, '15 min'], [1800, '30 min'], [3600, '60 min']];
const idle = select(IDLE.map(([v, l]) => [String(v), l]), '300', saveIdle, { id: 'idle' });
const idleMsg = h('span.ok', { role: 'status' });
const idleErr = h('span.err', { role: 'alert' });

main.append(
  h('h1', 'Settings'),
  h('div.cols',
    h('section.stack-v', { 'aria-labelledby': 'h-credits' },
      h('header.keys', h('h2', { id: 'h-credits' }, 'Credits'), balance),
      packs,
      creditErr,
      h('table.tbl.ledger', h('thead', h('tr', h('th', { scope: 'col' }, 'Date'), h('th', { scope: 'col' }, 'Kind'), h('th.n', { scope: 'col' }, 'Credits'))), ledger)),
    h('div.stack-v',
      h('section.stack-v', { 'aria-labelledby': 'h-keys' },
        h('h2', { id: 'h-keys' }, 'API keys'),
        h('form.keys', { onsubmit: onCreateKey }, field('Name', keyName), h('button.key', { type: 'submit', style: { alignSelf: 'end' } }, 'Create key')),
        secretSlot,
        keyErr,
        h('table.tbl.keylist', h('thead', h('tr', h('th', { scope: 'col' }, 'Name'), h('th', { scope: 'col' }, 'Created'), h('th.act', h('span.sr', 'Actions')))), keyBody)),
      h('section.stack-v', { 'aria-labelledby': 'h-idle', style: { marginTop: '24px' } },
        h('h2', { id: 'h-idle' }, 'GPU'),
        h('div.keys', field('Idle timeout', idle), idleMsg, idleErr)))),
);

async function loadCredits() {
  try {
    const c = await api.getCredits();
    balance.querySelector('.v').textContent = fmt(c.credits ?? c.balance);
    clear(packs);
    for (const p of listOf(c.packs, 'packs')) {
      const label = `${fmt(p.credits)} credits`;
      const price = p.price_label || (p.price != null ? money(p.price, p.currency) : '');
      const b = h('button.key', { type: 'button', 'data-pack': p.id }, label, price ? h('span.muted', price) : null);
      b.addEventListener('click', () => busy(b, async () => {
        creditErr.textContent = '';
        try {
          const r = await api.checkout(p.id);
          location.href = r.url;
        } catch (e) { creditErr.textContent = e.message; }
      }));
      packs.append(b);
    }
    clear(ledger);
    for (const l of listOf(c.ledger, 'ledger').slice(0, 20)) {
      const n = Number(l.credits);
      ledger.append(h('tr',
        h('td.muted', when(l.time || l.created || l.at)),
        h('td', { purchase: 'Purchase', usage: 'GPU', grant: 'Grant' }[l.kind] || l.kind),
        h('td.n', (n > 0 ? '+' : n < 0 ? '−' : '') + fmt(Math.abs(n)))));
    }
  } catch (e) { creditErr.textContent = e.message; }
}

function money(cents, cur = 'usd') {
  return (cents / 100).toLocaleString('en-US', { style: 'currency', currency: cur.toUpperCase() });
}

async function loadKeys() {
  try {
    clear(keyBody);
    for (const k of listOf(await api.listKeys(), 'keys')) {
      keyBody.append(h('tr',
        h('td', k.name || k.id),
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
      const code = h('code', secret);
      const copy = iconKey('copy', 'Copy', async () => {
        try { await navigator.clipboard.writeText(secret); copy.replaceChildren('Copied'); copy.classList.remove('icon'); } catch { /* clipboard blocked */ }
      });
      secretSlot.replaceChildren(h('div.secret', code, copy, iconKey('close', 'Hide', () => secretSlot.replaceChildren())));
      loadKeys();
    } catch (e) { keyErr.textContent = e.message; }
  });
}

async function loadMe() {
  try {
    const me = await api.getMe();
    const v = String(me.idle_timeout_s ?? 300);
    if (![...idle.options].some((o) => o.value === v)) idle.append(h('option', { value: v }, `${Math.round(v / 60)} min`));
    idle.value = v;
  } catch (e) { idleErr.textContent = e.message; }
}

async function saveIdle(v) {
  idleMsg.textContent = '';
  idleErr.textContent = '';
  try {
    await api.updateMe({ idle_timeout_s: Number(v) });
    idleMsg.textContent = 'Saved';
    setTimeout(() => (idleMsg.textContent = ''), 2000);
  } catch (e) { idleErr.textContent = e.message; }
}

loadCredits();
loadKeys();
loadMe();
