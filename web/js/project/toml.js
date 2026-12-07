import { h, key, busy } from '../ui.js';

// Text view of the stack: shows the TOML from the API; Apply sends it back.
export function mountToml(el, ctx) {
  const { store } = ctx;
  const ta = h('textarea.toml', { spellcheck: false, 'aria-label': 'Edits text', autocapitalize: 'off', autocomplete: 'off', wrap: 'off' });
  const err = h('span.err', { role: 'alert' });
  const apply = key('Apply', null, 'primary');
  const reload = key('Reload', async () => {
    dirty = false;
    err.textContent = '';
    try { ta.value = await store.reloadStack(); } catch (e) { err.textContent = e.message; }
  });
  let dirty = false;
  let shown = null;
  ta.addEventListener('input', () => { dirty = true; ta.removeAttribute('aria-invalid'); });
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); apply.click(); }
    if (e.key === 'Tab' && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      ta.setRangeText('  ', ta.selectionStart, ta.selectionEnd, 'end');
    }
  });
  apply.addEventListener('click', () => busy(apply, async () => {
    err.textContent = '';
    try {
      await store.saveText(ta.value);
      dirty = false;
      ta.removeAttribute('aria-invalid');
      update(store.get(), true);
    } catch (e) {
      err.textContent = e.message;
      ta.setAttribute('aria-invalid', 'true');
    }
  }));
  el.append(h('section.toml-view', { 'aria-label': 'Edits text' }, h('div.keys.toml-bar', apply, reload, err), ta));

  function update(state, force) {
    const text = state.project?.stack ?? '';
    if ((dirty && !force) || text === shown) return;
    shown = text;
    ta.value = text;
  }
  return {
    update,
    async show() {
      if (!dirty) {
        try { await store.flush(); } catch { /* error shown in side panel */ }
        update(store.get());
      }
    },
  };
}
