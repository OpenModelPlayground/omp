import { signUp, confirmSignUp, resendCode, signIn } from '../api.js';
import { setup, $, onSubmit } from './auth-common.js';

setup();
let password = '';
const q = new URLSearchParams(location.search);

function toConfirm(email) {
  $('f1').hidden = true;
  $('f2').hidden = false;
  $('email2').value = email;
  $('code').focus();
}

if (q.get('step') === 'confirm') toConfirm(q.get('email') || '');

onSubmit($('f1'), $('err1'), async () => {
  const email = $('email').value.trim();
  password = $('password').value;
  await signUp(email, password, $('name').value.trim());
  toConfirm(email);
});

onSubmit($('f2'), $('err2'), async () => {
  const email = $('email2').value.trim();
  await confirmSignUp(email, $('code').value.trim());
  if (password) {
    await signIn(email, password);
    location.href = 'index.html';
  } else {
    location.href = 'login.html?email=' + encodeURIComponent(email);
  }
});

$('resend').addEventListener('click', async () => {
  $('err2').textContent = '';
  $('ok2').textContent = '';
  try {
    await resendCode($('email2').value.trim());
    $('ok2').textContent = 'Code sent';
  } catch (e) {
    $('err2').textContent = e.message;
  }
});
