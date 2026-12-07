import * as api from './api.js';
import { h, linkIcon, fmt } from './ui.js';
import { runtimeControl, leaseState } from './runtime.js';
import { inlineRename } from './rename.js';

const listeners = new Set();
export const status = { me: null, lease: null };

export { leaseState };

// Render the bezel frame. opts: {crumbs: [{label, href, onRename}], middle: Element, current: 'settings'|'profile'|'home'}
// A crumb with onRename(name) -> Promise is renamed in place.
export function mountFrame(opts = {}) {
  api.requireAuth();
  const rt = runtimeControl({ status, refresh: () => poll(), notice: (k) => showNotice(k) });
  const notice = h('span.notice', { role: 'status', 'aria-live': 'polite' });

  const left = [h('a.mark', { href: 'index.html', title: 'Projects', 'aria-label': 'Projects' }, h('span.mark-box', { 'aria-hidden': 'true' }))];
  for (const c of opts.crumbs || []) {
    left.push(h('span.sep', { 'aria-hidden': 'true' }));
    const el = c.href ? h('a.crumb', { href: c.href }, c.label) : h('span.crumb', c.label);
    if (c.onRename && !c.href) inlineRename(el, c.onRename);
    left.push(el);
  }
  const bar = h('header.frame', { role: 'banner' },
    ...left,
    opts.middle ? h('span.sep', { 'aria-hidden': 'true' }) : null,
    opts.middle || null,
    h('span.grow'),
    notice,
    h('div.cluster', rt.el),
    h('span.sep', { 'aria-hidden': 'true' }),
    h('nav.cluster', { 'aria-label': 'Account' },
      linkIcon('settings', 'Settings', 'settings.html', opts.current === 'settings' ? { 'aria-current': 'page' } : {}),
      linkIcon('profile', 'Profile', 'profile.html', opts.current === 'profile' ? { 'aria-current': 'page' } : {})),
  );
  document.body.prepend(bar);

  let timer, noticeTimer;

  function render() {
    rt.render();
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
    h('a.mark', { href: 'login.html', title: 'Sign in', 'aria-label': 'Sign in' }, h('span.mark-box', { 'aria-hidden': 'true' }))));
}

export { fmt };
