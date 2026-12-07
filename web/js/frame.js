import * as api from './api.js';
import { h, icon, iconKey, linkIcon, readout, duration, fmt } from './ui.js';

const listeners = new Set();
export const status = { me: null, lease: null };

function toMs(t) {
  if (t == null) return null;
  if (typeof t === 'number') return t < 1e12 ? t * 1000 : t;
  const n = Date.parse(t);
  return Number.isNaN(n) ? null : n;
}

export function leaseState(lease) {
  const s = lease && lease.status;
  if (s === 'starting' || s === 'ready') return s;
  return 'off';
}

// Render the bezel frame. opts: {crumbs: [{label, href}], middle: Element, current: 'settings'|'profile'|'home'}
export function mountFrame(opts = {}) {
  api.requireAuth();
  const gpu = readout('off', 'GPU', 'off');
  gpu.setAttribute('role', 'status');
  gpu.setAttribute('aria-label', 'GPU');
  const stop = h('button.key.stop', { type: 'button', title: 'Stop GPU', 'aria-label': 'Stop GPU', hidden: true, onclick: onStop }, icon('stop'), 'Stop');
  const credits = readout(null, 'credits');
  const creditsLink = h('a', { href: 'settings.html', title: 'Credits', 'aria-label': 'Credits' }, credits);
  const notice = h('span.notice', { role: 'status', 'aria-live': 'polite' });

  const left = [h('a.mark', { href: 'index.html', title: 'Projects', 'aria-label': 'Projects' }, icon('mark'), 'OMP')];
  for (const c of opts.crumbs || []) {
    left.push(h('span.sep', { 'aria-hidden': 'true' }));
    left.push(c.href ? h('a.crumb', { href: c.href }, c.label) : h('span.crumb', c.label));
  }
  const bar = h('header.frame', { role: 'banner' },
    ...left,
    opts.middle ? h('span.sep', { 'aria-hidden': 'true' }) : null,
    opts.middle || null,
    h('span.grow'),
    notice,
    h('div.cluster', gpu, stop, creditsLink),
    h('span.sep', { 'aria-hidden': 'true' }),
    h('nav.cluster', { 'aria-label': 'Account' },
      linkIcon('settings', 'Settings', 'settings.html', opts.current === 'settings' ? { 'aria-current': 'page' } : {}),
      linkIcon('profile', 'Profile', 'profile.html', opts.current === 'profile' ? { 'aria-current': 'page' } : {})),
  );
  document.body.prepend(bar);

  let timer, tick, noticeTimer;

  function render() {
    const st = leaseState(status.lease);
    gpu.classList.toggle('off', st === 'off');
    stop.hidden = st === 'off';
    clearInterval(tick);
    if (st === 'ready') {
      const since = toMs(status.lease.ready_at) || Date.now();
      const upd = () => gpu.set(duration((Date.now() - since) / 1000));
      upd();
      tick = setInterval(upd, 1000);
      gpu.title = 'GPU ready';
    } else {
      gpu.set(st === 'starting' ? 'starting' : 'off');
      gpu.title = st === 'starting' ? 'GPU starting' : 'GPU off';
    }
    const c = status.lease?.credits ?? status.me?.credits;
    credits.set(typeof c === 'number' ? c : null);
    for (const fn of listeners) fn(status);
  }

  async function poll() {
    clearTimeout(timer);
    try {
      const [lease, me] = await Promise.all([
        api.getLease().catch((e) => (e.status === 404 ? null : Promise.reject(e))),
        leaseState(status.lease) === 'ready' || !status.me ? api.getMe() : Promise.resolve(status.me),
      ]);
      status.lease = lease && lease.lease !== undefined ? lease.lease : lease;
      status.me = me;
      render();
    } catch { /* keep last state */ }
    const st = leaseState(status.lease);
    timer = setTimeout(poll, st === 'starting' ? 3000 : st === 'ready' ? 10000 : 30000);
  }

  async function onStop() {
    stop.disabled = true;
    try { await api.stopLease(); } catch (e) { showNotice(e.message); }
    stop.disabled = false;
    poll();
  }

  function showNotice(kind) {
    clearTimeout(noticeTimer);
    notice.replaceChildren();
    if (kind === 'credits') notice.append('No credits', h('a', { href: 'settings.html' }, 'Buy'));
    else if (kind === 'busy') notice.append('GPU busy');
    else notice.append(kind);
    noticeTimer = setTimeout(() => notice.replaceChildren(), 10000);
  }

  window.addEventListener('omp:job', () => setTimeout(poll, 300));
  window.addEventListener('omp:notice', (e) => showNotice(e.detail.kind));
  window.addEventListener('omp:credits', () => { status.me = null; poll(); });
  render();
  poll();
  return { el: bar, refresh: poll, notice: showNotice };
}

export function onStatus(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function mountAuthFrame() {
  document.body.prepend(h('header.frame', { role: 'banner' },
    h('a.mark', { href: 'login.html' }, icon('mark'), 'OMP')));
}

export { fmt };
