import { signIn } from '../api.js';
import { setup, $, onSubmit, nextPage } from './auth-common.js';

setup();
const q = new URLSearchParams(location.search);
if (q.get('email')) $('email').value = q.get('email');
$('email').addEventListener('input', () => {
  $('reset-link').href = 'reset.html' + ($('email').value ? '?email=' + encodeURIComponent($('email').value) : '');
});

onSubmit($('f'), $('err'), async () => {
  const email = $('email').value.trim();
  try {
    await signIn(email, $('password').value);
  } catch (e) {
    if (e.type === 'UserNotConfirmedException') {
      location.href = 'signup.html?step=confirm&email=' + encodeURIComponent(email);
      return;
    }
    throw e;
  }
  location.href = nextPage();
});
