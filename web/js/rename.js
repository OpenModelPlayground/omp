// In-place rename: the element looks unchanged at rest; a click (or Enter/F2 when
// focused) swaps in a text input with the same type and a live caret at the click
// point. Enter or blur saves through onSave(name); Escape cancels; empty reverts.
import { h } from './ui.js';

export function inlineRename(el, onSave) {
  el.tabIndex = 0;
  el.setAttribute('role', 'button');
  el.title = 'Rename';
  el.classList.add('renamable');

  function caretFrom(e) {
    if (!e || e.clientX == null) return null;
    const r = document.caretRangeFromPoint?.(e.clientX, e.clientY);
    if (r && el.contains(r.startContainer)) return r.startOffset;
    const p = document.caretPositionFromPoint?.(e.clientX, e.clientY);
    if (p && el.contains(p.offsetNode)) return p.offset;
    return null;
  }

  function start(e) {
    if (el.hidden) return;
    const old = el.textContent;
    const at = caretFrom(e);
    const inp = h('input.crumb-input', { type: 'text', value: old, spellcheck: false, autocomplete: 'off', 'aria-label': 'Name', maxLength: 120 });
    const cs = getComputedStyle(el);
    inp.style.font = cs.font;
    inp.style.letterSpacing = cs.letterSpacing;
    inp.style.color = cs.color;
    const size = () => {
      const m = sizer || (sizer = h('span.crumb-sizer', { 'aria-hidden': 'true' }));
      m.style.font = cs.font;
      m.style.letterSpacing = cs.letterSpacing;
      m.textContent = inp.value || ' ';
      document.body.append(m);
      inp.style.width = `${Math.ceil(m.getBoundingClientRect().width) + 2}px`;
      m.remove();
    };
    let sizer = null;
    let done = false;
    el.hidden = true;
    el.after(inp);
    size();
    inp.focus();
    const pos = at ?? old.length;
    inp.setSelectionRange(pos, pos);
    inp.addEventListener('input', size);
    const finish = async (save) => {
      if (done) return;
      done = true;
      const name = inp.value.trim();
      inp.remove();
      el.hidden = false;
      if (save && name && name !== old) {
        el.textContent = name;
        try { await onSave(name); } catch { el.textContent = old; }
      }
      if (document.activeElement === document.body || !document.activeElement) el.focus();
    };
    inp.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); finish(true); }
      else if (ev.key === 'Escape') { ev.preventDefault(); finish(false); }
    });
    inp.addEventListener('blur', () => finish(true));
  }

  el.addEventListener('click', start);
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === 'F2' || e.key === ' ') { e.preventDefault(); start(null); }
  });
}
