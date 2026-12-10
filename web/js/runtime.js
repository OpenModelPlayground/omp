// Compute connection control for the frame, modelled on Colab's runtime control:
// one Connect key that allocates a worker, shows Connecting while it starts and a
// compact running-time readout once ready; a dropdown holds the resource readouts
// and Disconnect. Starting a job without a worker still connects on its own (API side).
import * as api from './api.js';
import { h, icon, duration, fmt } from './ui.js';

const toMs = (t) => {
  if (t == null) return null;
  if (typeof t === 'number') return t < 1e12 ? t * 1000 : t;
  const n = Date.parse(t);
  return Number.isNaN(n) ? null : n;
};

// A ready lease asked to stop runs until its worker sees the flag: 'stopping'.
export function leaseState(lease) {
  const s = lease && lease.status;
  if (s === 'ready' && lease.stop) return 'stopping';
  return s === 'starting' || s === 'ready' ? s : 'off';
}

// opts: { status, refresh(), notice(kind) }
// What a starting worker reports: nothing until its machine is up, then download and load.
export function stageLabel(stage) {
  const [name, pct] = String(stage || '').split(':');
  if (name === 'download') return pct ? `Model ${pct}%` : 'Model';
  if (name === 'load') return 'Loading';
  return 'Machine';
}

export function runtimeControl({ status, refresh, notice }) {
  const label = h('span.rt-label');
  const time = h('span.rt-time');
  const main = h('button.rt-main', { type: 'button', onclick: onMain }, label, time);
  const more = h('button.rt-more', { type: 'button', title: 'Compute', 'aria-label': 'Compute', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', onclick: () => (pop ? close() : openPop()) }, icon('chevron'));
  const el = h('div.rt', { role: 'group', 'aria-label': 'Compute' }, main, more);
  let pop = null, tick = null, prev = 'off', stopping = false;

  const rate = () => status.lease?.credits_per_second ?? status.me?.credits_per_second ?? 1;
  const device = () => (status.me?.device === 'gpu' ? 'GPU' : 'CPU');
  const credits = () => status.lease?.credits ?? status.me?.credits;
  const since = () => toMs(status.lease?.ready_at) || Date.now();

  function onMain() {
    const st = leaseState(status.lease);
    if (st === 'off') connect();
    else if (pop) close();
    else openPop();
  }

  async function connect() {
    main.disabled = true;
    try {
      const r = await api.startLease();
      const lease = r && r.lease !== undefined ? r.lease : r;
      if (lease) status.lease = lease;
      render();
    } catch (e) {
      notice(e.status === 402 ? 'credits' : e.status === 429 ? 'busy' : e.message);
    }
    main.disabled = false;
    refresh();
  }

  async function disconnect() {
    stopping = true;
    close();
    try {
      const r = await api.stopLease();
      status.lease = r && r.lease !== undefined ? r.lease : null;
      render();
    } catch (e) { notice(e.message); }
    refresh();
  }

  function render() {
    const st = leaseState(status.lease);
    el.dataset.state = st === 'stopping' ? 'starting' : st;
    if ((prev === 'ready' || prev === 'stopping') && st === 'off' && !stopping) notice('Disconnected');
    if (st === 'starting' || st === 'ready') stopping = false;
    prev = st;
    clearInterval(tick);
    if (st === 'off') {
      label.textContent = 'Connect';
      time.textContent = '';
      main.removeAttribute('aria-busy');
      main.setAttribute('aria-label', 'Connect');
      main.removeAttribute('aria-haspopup');
    } else if (st === 'stopping') {
      label.textContent = 'Stopping';
      time.textContent = '';
      main.setAttribute('aria-busy', 'true');
      main.setAttribute('aria-label', 'Stopping');
      main.setAttribute('aria-haspopup', 'dialog');
    } else if (st === 'starting') {
      main.setAttribute('aria-busy', 'true');
      main.setAttribute('aria-haspopup', 'dialog');
      const from = toMs(status.lease?.created) || Date.now();
      const upd = () => {
        label.textContent = stageLabel(status.lease?.stage);
        time.textContent = duration((Date.now() - from) / 1000);
        main.setAttribute('aria-label', `Connecting, ${label.textContent} ${time.textContent}`);
        if (pop) fill();
      };
      upd();
      tick = setInterval(upd, 1000);
    } else {
      label.textContent = device();
      main.removeAttribute('aria-busy');
      main.setAttribute('aria-haspopup', 'dialog');
      const upd = () => {
        time.textContent = duration((Date.now() - since()) / 1000);
        main.setAttribute('aria-label', `${device()} connected ${time.textContent}`);
        if (pop) fill();
      };
      upd();
      tick = setInterval(upd, 1000);
    }
    main.title = { off: 'Connect', starting: 'Connecting', stopping: 'Stopping', ready: 'Connected' }[st];
    if (pop) fill();
  }

  /* ---------- dropdown ---------- */

  const rows = {};
  function row(k, name) {
    const v = h('dd');
    rows[k] = v;
    return [h('dt', name), v];
  }

  function fill() {
    if (!pop) return;
    const st = leaseState(status.lease);
    const c = credits();
    const r = rate();
    rows.state.textContent = { off: 'Off', starting: { Machine: 'Starting machine', Loading: 'Loading model' }[stageLabel(status.lease?.stage)] || stageLabel(status.lease?.stage).replace('Model', 'Downloading model'), ready: 'Ready', stopping: 'Stopping' }[st];
    rows.time.textContent = st === 'ready' ? duration((Date.now() - since()) / 1000) : '--';
    rows.credits.textContent = fmt(typeof c === 'number' ? c : null);
    rows.rate.textContent = `${fmt(r * 3600)} / h`;
    rows.left.textContent = typeof c === 'number' && r > 0 ? duration(c / r) : '--';
    const idle = status.me?.idle_timeout_s;
    rows.idle.textContent = idle ? `${Math.round(idle / 60)} min` : '--';
    const act = pop.querySelector('.rt-act');
    act.replaceChildren(st === 'off'
      ? h('button.key.rt-key', { type: 'button', onclick: () => { close(); connect(); } }, 'Connect')
      : h('button.key.rt-key.rt-stop', { type: 'button', onclick: disconnect, disabled: st === 'stopping' }, icon('stop'), 'Disconnect'),
    h('a.rt-link', { href: 'settings.html#credits' }, 'Buy credits'));
  }

  function openPop() {
    closeAll();
    pop = h('div.rt-pop', { role: 'dialog', 'aria-label': 'Compute', tabIndex: -1 },
      h('dl.rt-dl', row('state', 'State'), row('time', 'Running'), row('credits', 'Credits'), row('rate', 'Rate'), row('left', 'Time left'), row('idle', 'Idle off')),
      h('div.rt-act'));
    fill();
    document.body.append(pop);
    const r = el.getBoundingClientRect();
    pop.style.top = `${r.bottom + 6}px`;
    pop.style.right = `${Math.max(8, innerWidth - r.right)}px`;
    more.setAttribute('aria-expanded', 'true');
    (pop.querySelector('.rt-act .key') || pop).focus();
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onDown, true);
  }

  function close() {
    if (!pop) return;
    pop.remove();
    pop = null;
    more.setAttribute('aria-expanded', 'false');
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('pointerdown', onDown, true);
  }
  function closeAll() { document.querySelectorAll('.rt-pop').forEach((p) => p.remove()); }
  function onKey(e) {
    if (e.key === 'Escape') { close(); more.focus(); }
    else if (e.key === 'Tab' && pop) {
      const f = [...pop.querySelectorAll('button, a')];
      const i = f.indexOf(document.activeElement);
      if (e.shiftKey ? i <= 0 : i === f.length - 1) { e.preventDefault(); f[e.shiftKey ? f.length - 1 : 0].focus(); }
    }
  }
  function onDown(e) { if (pop && !pop.contains(e.target) && !el.contains(e.target)) close(); }

  render();
  return { el, render };
}
