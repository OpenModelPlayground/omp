import { icon } from '../icons/icons.js';

export { icon };

let uid = 0;
export const nextId = (p = 'u') => `${p}${++uid}`;

// h('div.cls', {attrs}, ...children). Strings become text nodes, never HTML.
export function h(sel, attrs, ...kids) {
  const [tag, ...cls] = sel.split('.');
  const el = document.createElement(tag || 'div');
  if (cls.length) el.className = cls.join(' ');
  if (attrs && (attrs instanceof Node || typeof attrs !== 'object' || Array.isArray(attrs))) {
    kids.unshift(attrs);
    attrs = null;
  }
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.className += (el.className ? ' ' : '') + v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'style' && typeof v === 'object') for (const [sk, sv] of Object.entries(v)) { if (sk.startsWith('--')) el.style.setProperty(sk, sv); else el.style[sk] = sv; }
    else if (k in el && !k.includes('-') && k !== 'list' && k !== 'form') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  append(el, kids);
  return el;
}

export function append(el, kids) {
  for (const k of kids.flat(Infinity)) {
    if (k == null || k === false) continue;
    el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
  return el;
}

export function clear(el) {
  while (el.firstChild) el.firstChild.remove();
  return el;
}

export function key(label, onclick, cls = '', attrs = {}) {
  return h(`button.key${cls ? '.' + cls.split(' ').join('.') : ''}`, { type: 'button', onclick, ...attrs }, label);
}

export function iconKey(name, label, onclick, attrs = {}) {
  return h('button.key.icon', { type: 'button', title: label, 'aria-label': label, onclick, ...attrs }, icon(name));
}

export function linkIcon(name, label, href, attrs = {}) {
  return h('a.key.icon', { href, title: label, 'aria-label': label, ...attrs }, icon(name));
}

// Two-step destructive key: first press arms it, second confirms.
export function confirmIcon(name, label, onconfirm) {
  const b = iconKey(name, label, () => {
    if (b.dataset.armed) {
      disarm();
      onconfirm();
      return;
    }
    b.dataset.armed = '1';
    b.classList.remove('icon');
    b.classList.add('warn');
    b.replaceChildren(label);
    t = setTimeout(disarm, 3000);
  });
  let t;
  function disarm() {
    clearTimeout(t);
    delete b.dataset.armed;
    b.classList.add('icon');
    b.classList.remove('warn');
    b.replaceChildren(icon(name));
  }
  b.addEventListener('blur', () => setTimeout(() => b.dataset.armed && disarm(), 150));
  return b;
}

export function field(label, control, cls = '') {
  const id = control.id || (control.id = nextId('f'));
  const wrap = h(`div.field${cls ? '.' + cls : ''}`);
  const isGroup = !['INPUT', 'SELECT', 'TEXTAREA'].includes(control.tagName);
  wrap.append(isGroup ? h('span.lbl', { id: id + '-l' }, label) : h('label', { for: id }, label), control);
  if (isGroup) control.setAttribute('aria-labelledby', id + '-l');
  return wrap;
}

export function input(attrs = {}) {
  return h('input', { type: 'text', ...attrs });
}

export function select(options, value, onchange, attrs = {}) {
  const s = h('select', { onchange: () => onchange(s.value), ...attrs });
  for (const o of options) {
    const [v, l] = Array.isArray(o) ? o : [o, o];
    s.append(h('option', { value: v, selected: v === value }, l));
  }
  s.value = value ?? '';
  return s;
}

export function toggle(label, checked, onchange, attrs = {}) {
  const inp = h('input', { type: 'checkbox', role: 'switch', checked: !!checked, onchange: () => onchange(inp.checked), ...attrs });
  const el = h('label.switch', inp, h('span.track', { 'aria-hidden': 'true' }));
  if (label) el.append(h('span', label));
  else inp.setAttribute('aria-label', attrs['aria-label'] || 'On');
  el.input = inp;
  return el;
}

export function seg(options, value, onchange, label) {
  const el = h('div.seg', { role: 'group', 'aria-label': label });
  const render = (v) => {
    for (const b of el.children) b.setAttribute('aria-pressed', String(b.dataset.v === v));
  };
  for (const o of options) {
    const [v, l] = Array.isArray(o) ? o : [o, o];
    el.append(h('button', { type: 'button', 'data-v': v, onclick: () => { render(v); onchange(v); } }, l));
  }
  render(value);
  el.set = render;
  return el;
}

export function readout(value, unit, cls = '') {
  const v = h('span.v', fmt(value));
  const el = h(`span.readout${cls ? '.' + cls : ''}`, v);
  if (unit) el.append(h('span.u', unit));
  el.set = (x) => { v.textContent = fmt(x); };
  return el;
}

export function fmt(x, digits) {
  if (x == null || x === '' || Number.isNaN(x)) return '--';
  if (typeof x !== 'number') return String(x);
  if (Number.isInteger(x) && digits == null) return x.toLocaleString('en-US').replace(/,/g, ' ');
  const d = digits ?? (Math.abs(x) >= 100 ? 0 : Math.abs(x) >= 10 ? 1 : 2);
  return x.toFixed(d);
}

export function duration(sec) {
  sec = Math.max(0, Math.floor(sec));
  const h_ = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h_ ? `${h_}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

// Mark a key busy while an async function runs. Returns the function's result.
export async function busy(btn, fn) {
  btn.setAttribute('aria-busy', 'true');
  btn.disabled = true;
  try {
    return await fn((p) => btn.style.setProperty('--p', Math.max(0.02, Math.min(1, p))));
  } finally {
    btn.removeAttribute('aria-busy');
    btn.style.removeProperty('--p');
    btn.disabled = false;
  }
}

// Popover menu anchored to a trigger. items: [{label, icon, onclick}]
export function menu(trigger, items) {
  closeMenus();
  const m = h('div.menu', { role: 'menu' });
  for (const it of items) {
    m.append(h('button', { type: 'button', role: 'menuitem', onclick: () => { close(); it.onclick(); } },
      it.icon ? icon(it.icon) : null, it.label));
  }
  const r = trigger.getBoundingClientRect();
  document.body.append(m);
  const mw = m.offsetWidth;
  const left = Math.min(r.left + scrollX, innerWidth - mw - 8);
  m.style.left = left + 'px';
  const up = r.bottom + 4 + m.offsetHeight > innerHeight - 8 && r.top - 4 - m.offsetHeight > 8;
  m.style.top = (up ? r.top - 4 - m.offsetHeight : r.bottom + 4) + scrollY + 'px';
  m.style.setProperty('--origin', `${up ? 'bottom' : 'top'} ${left < r.left ? 'right' : 'left'}`);
  trigger.setAttribute('aria-expanded', 'true');
  const btns = [...m.querySelectorAll('button')];
  btns[0]?.focus();
  function onKey(e) {
    const i = btns.indexOf(document.activeElement);
    if (e.key === 'Escape') { close(); trigger.focus(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); btns[(i + 1) % btns.length].focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); btns[(i - 1 + btns.length) % btns.length].focus(); }
    else if (e.key === 'Tab') close();
  }
  function onDown(e) { if (!m.contains(e.target) && e.target !== trigger) close(); }
  function close() {
    m.remove();
    trigger.setAttribute('aria-expanded', 'false');
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('pointerdown', onDown, true);
  }
  m.close = close;
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('pointerdown', onDown, true);
  return m;
}

export function closeMenus() {
  document.querySelectorAll('.menu').forEach((m) => (m.close ? m.close() : m.remove()));
}

export function debounce(fn, ms) {
  let t;
  const d = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
  d.cancel = () => clearTimeout(t);
  return d;
}

export const clone = (x) => (x == null ? x : JSON.parse(JSON.stringify(x)));

export function listOf(r, key) {
  if (Array.isArray(r)) return r;
  if (r && Array.isArray(r[key])) return r[key];
  if (r && Array.isArray(r.items)) return r.items;
  return [];
}

// Read dropped or pasted prompt files: .txt one per line, .json array, .jsonl one per line.
export function parsePrompts(text, name = '') {
  text = text.replace(/\r/g, '');
  const pick = (x) => (typeof x === 'string' ? x : x && (x.prompt ?? x.text ?? x.content ?? x.input));
  if (/\.json$/i.test(name) || /^\s*\[/.test(text)) {
    try {
      const arr = JSON.parse(text);
      if (Array.isArray(arr)) return arr.map(pick).filter(Boolean);
    } catch { /* fall through */ }
  }
  if (/\.jsonl$/i.test(name) || /^\s*\{/.test(text)) {
    const out = [];
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try { const v = pick(JSON.parse(line)); if (v) out.push(v); } catch { out.push(line); }
    }
    return out;
  }
  return text.split('\n').map((s) => s.trim()).filter(Boolean);
}
