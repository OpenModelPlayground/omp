import { forgotPassword, confirmForgotPassword, signIn } from '../api.js';
import { setup, $, onSubmit } from './auth-common.js';

setup();
const q = new URLSearchParams(location.search);
if (q.get('email')) $('email').value = q.get('email');

onSubmit($('f1'), $('err1'), async () => {
  await forgotPassword($('email').value.trim());
  $('f1').hidden = true;
  $('f2').hidden = false;
  $('code').focus();
});

onSubmit($('f2'), $('err2'), async () => {
  const email = $('email').value.trim();
  await confirmForgotPassword(email, $('code').value.trim(), $('password').value);
  await signIn(email, $('password').value);
  location.href = 'index.html';
});

$('resend').addEventListener('click', async () => {
  $('err2').textContent = '';
  try { await forgotPassword($('email').value.trim()); } catch (e) { $('err2').textContent = e.message; }
});
