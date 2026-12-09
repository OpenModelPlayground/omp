import { mountAuthFrame } from '../frame.js';
import { mountScene } from '../scene.js';

export function setup() {
  mountAuthFrame();
  mountScene();
}

export const $ = (id) => document.getElementById(id);

// Run a form submit: validates required fields, shows the error inline, busies the key.
export function onSubmit(form, errEl, fn) {
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    errEl.textContent = '';
    for (const inp of form.querySelectorAll('input')) inp.removeAttribute('aria-invalid');
    const bad = [...form.querySelectorAll('input[required]')].find((i) => !i.value.trim() || !i.checkValidity());
    if (bad) {
      bad.setAttribute('aria-invalid', 'true');
      bad.focus();
      errEl.textContent = bad.validity.typeMismatch ? 'Check the email' : bad.validity.tooShort ? 'At least 12 characters' : 'Required';
      return;
    }
    const btn = form.querySelector('[type=submit]');
    btn.setAttribute('aria-busy', 'true');
    btn.disabled = true;
    try {
      await fn();
    } catch (e) {
      errEl.textContent = e.message || 'Request failed';
    } finally {
      btn.removeAttribute('aria-busy');
      btn.disabled = false;
    }
  });
}

export function nextPage() {
  const n = new URLSearchParams(location.search).get('next') || '';
  return /^[a-z]+\.html(\?[\w=&%.-]*)?$/.test(n) ? n : 'index.html';
}
