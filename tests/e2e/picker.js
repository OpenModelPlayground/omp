// Review-only element picker for the design preview. Not part of the product.
(() => {
  const KEY = 'omp.feedback';
  const page = location.pathname.split('/').pop() || 'index.html';
  let notes = [];
  try { notes = JSON.parse(localStorage.getItem(KEY)) || []; } catch {}
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(notes)); } catch {} };
  let picking = false, hover = null;

  const css = document.createElement('style');
  css.textContent = `
    #fb, #fb * { box-sizing: border-box; font: 13px/1.4 system-ui, sans-serif; }
    #fb { position: fixed; right: 12px; bottom: 12px; z-index: 99999; width: 420px; color: #111; }
    #fb button { cursor: pointer; border: 1px solid #111; background: #fff; color: #111; padding: 5px 10px; }
    #fb button.on { background: #111; color: #fff; }
    #fb .bar { display: flex; gap: 6px; justify-content: flex-end; }
    #fb ol { margin: 6px 0 0; padding: 8px 8px 8px 28px; background: #fff; border: 1px solid #111; max-height: 240px; overflow: auto; }
    #fb li { margin-bottom: 6px; } #fb li small { display: block; color: #555; word-break: break-all; }
    #fb li a { color: #a00; cursor: pointer; margin-left: 6px; }
    #fb-box { position: fixed; z-index: 99999; background: #fff; border: 1px solid #111; padding: 6px; display: flex; gap: 6px; }
    #fb-box input { width: 260px; border: 1px solid #111; padding: 4px 6px; font: 13px system-ui, sans-serif; }
    .fb-hover { outline: 2px solid #d00 !important; outline-offset: 1px; cursor: crosshair !important; }`;
  document.head.append(css);

  const el = (tag, props = {}, ...kids) => {
    const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n;
  };
  const root = el('div', { id: 'fb' });
  const pick = el('button', { textContent: 'Pick' });
  const copy = el('button', { textContent: 'Copy all' });
  const clear = el('button', { textContent: 'Clear' });
  const list = el('ol');
  const bar = el('div', { className: 'bar' }, pick, copy, clear);
  if (page === 'index.html') {
    let cur = 'plain';
    try { cur = localStorage.getItem('omp.panel') || 'plain'; } catch {}
    for (const v of ['c', 'b', 'a', 'plain']) {
      const b = el('button', { textContent: v === 'plain' ? 'Plain' : v.toUpperCase(), className: v === cur ? 'on' : '' });
      b.onclick = () => { try { localStorage.setItem('omp.panel', v); } catch {} location.reload(); };
      bar.prepend(b);
    }
  }
  root.append(bar, list);

  function describe(t) {
    const parts = [];
    for (let n = t; n && n.nodeType === 1 && n !== document.body && parts.length < 5; n = n.parentElement) {
      let s = n.tagName.toLowerCase();
      if (n.id) { parts.unshift(s + '#' + n.id); break; }
      const cls = [...n.classList].filter((c) => c !== 'fb-hover').slice(0, 2).join('.');
      if (cls) s += '.' + cls;
      const sibs = n.parentElement ? [...n.parentElement.children].filter((c) => c.tagName === n.tagName) : [];
      if (sibs.length > 1) s += `:nth-of-type(${sibs.indexOf(n) + 1})`;
      parts.unshift(s);
    }
    const label = (t.getAttribute('aria-label') || t.getAttribute('title') || t.innerText || t.value || '').trim().replace(/\s+/g, ' ').slice(0, 60);
    return { selector: parts.join(' > '), label };
  }

  function render() {
    list.replaceChildren(...notes.map((n, i) => {
      const li = el('li', {}, n.note, el('small', { textContent: `${n.page} · ${n.label || n.selector}` }));
      const x = el('a', { textContent: 'remove' });
      x.onclick = () => { notes.splice(i, 1); save(); render(); };
      li.querySelector('small').append(x);
      return li;
    }));
    list.style.display = notes.length ? '' : 'none';
    copy.textContent = `Copy all (${notes.length})`;
  }

  function setPicking(on) {
    picking = on; pick.classList.toggle('on', on);
    if (!on && hover) { hover.classList.remove('fb-hover'); hover = null; }
  }
  pick.onclick = () => setPicking(!picking);
  clear.onclick = () => { notes = []; save(); render(); };
  copy.onclick = async () => {
    const text = notes.map((n, i) => `${i + 1}. [${n.page}] ${n.selector}${n.label ? ` ("${n.label}")` : ''}\n   ${n.note}`).join('\n');
    try { await navigator.clipboard.writeText(text); copy.textContent = 'Copied'; }
    catch {
      const ta = el('textarea', { value: text, readOnly: true });
      ta.style.cssText = 'width:100%;height:160px;margin-top:6px';
      root.append(ta); ta.select();
    }
  };

  const inside = (t) => t.closest && (t.closest('#fb') || t.closest('#fb-box'));
  document.addEventListener('mousemove', (e) => {
    if (!picking || inside(e.target)) return;
    if (hover !== e.target) { hover?.classList.remove('fb-hover'); hover = e.target; hover.classList.add('fb-hover'); }
  }, true);
  for (const type of ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup']) {
    document.addEventListener(type, (e) => {
      if (!picking || inside(e.target)) return;
      e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
      if (type !== 'click') return;
      const target = e.target, d = describe(target);
      setPicking(false);
      document.getElementById('fb-box')?.remove();
      const input = el('input', { placeholder: 'Feedback' });
      const ok = el('button', { textContent: 'Add' });
      const box = el('div', { id: 'fb-box' }, input, ok);
      box.style.left = Math.min(e.clientX, innerWidth - 340) + 'px';
      box.style.top = Math.min(e.clientY + 8, innerHeight - 50) + 'px';
      const done = () => {
        if (input.value.trim()) { notes.push({ page, ...d, note: input.value.trim() }); save(); render(); }
        box.remove();
      };
      ok.onclick = done;
      input.onkeydown = (k) => { if (k.key === 'Enter') done(); if (k.key === 'Escape') box.remove(); };
      document.body.append(box); input.focus();
    }, true);
  }
  const start = () => { document.body.append(root); render(); };
  document.body ? start() : addEventListener('DOMContentLoaded', start);
})();
