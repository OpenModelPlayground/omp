// Live checks against scripts/dev.py: real Lambda, Cognito, DynamoDB and S3 on the AWS Emulator,
// a real (or fake) worker, and a headless browser for the auth pages. No route mocking.
// Usage: node tests/e2e/live.mjs [--worker real|fake] [--url http://127.0.0.1:8000]
// Without --url it starts scripts/dev.py on a free port (emulator port OMP_LIVE_EMULATOR_PORT,
// default 9597) and stops it at the end.
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PY = path.join(ROOT, '.venv/bin/python');
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const WORKER = opt('--worker', 'real');
const EPORT = process.env.OMP_LIVE_EMULATOR_PORT || '9597';
const JOB_S = WORKER === 'real' ? 600 : 30;

let failures = 0, passes = 0;
function check(name, cond, info) {
  if (cond) { passes++; console.log('  ok  ', name); }
  else { failures++; console.log('  FAIL', name, info === undefined ? '' : JSON.stringify(info).slice(0, 300)); }
}

/* ---------- the stack ---------- */

async function freePort() {
  return new Promise((ok) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
}

let dev = null;
let BASE = opt('--url');
if (!BASE) {
  const port = await freePort();
  BASE = `http://127.0.0.1:${port}`;
  dev = spawn(PY, [path.join(ROOT, 'scripts/dev.py'), '--port', String(port), '--emulator-port', EPORT, '--worker', WORKER, '--small-data', '--bill-every', '3'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((ok, fail) => {
    const t = setTimeout(() => fail(new Error('dev.py did not start')), 600_000);
    dev.stdout.on('data', (d) => { if (String(d).includes('http://')) { clearTimeout(t); ok(); } });
    dev.on('exit', (c) => fail(new Error('dev.py exited ' + c)));
  });
}
const helper = (...a) => execFileSync(PY, [path.join(ROOT, 'tests/e2e/live_helper.py'), EPORT, ...a], { encoding: 'utf8' }).trim();

async function http(method, p, { token, body, headers = {} } = {}) {
  const res = await fetch(BASE + p, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, body: data };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, s, what) {
  const end = Date.now() + s * 1000;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out: ' + what);
    await sleep(500);
  }
}

const browser = await chromium.launch();
const context = await browser.newContext();
const page = await context.newPage();
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e)));

const email = `live-${Date.now().toString(36)}@example.com`;
const PW1 = 'first-pass-1', PW2 = 'second-pass-2', PW3 = 'third-pass-3';
const token = () => page.evaluate(() => JSON.parse(localStorage.getItem('omp.auth') || '{}').access);

try {
  /* ---------- sign up, sign in, reset (browser, real Cognito) ---------- */
  console.log('auth');
  await page.goto(BASE + '/signup.html');
  await page.fill('#name', 'Live Tester');
  await page.fill('#email', email);
  await page.fill('#password', PW1);
  const t0 = Date.now() - 1000;
  await page.click('#f1 button[type=submit]');
  await page.waitForSelector('#f2:not([hidden])');
  check('sign up shows the confirm step', true);
  await page.fill('#code', '000000');
  await page.click('#f2 button[type=submit]');
  await page.waitForSelector('#err2:not(:empty)');
  check('wrong code is rejected', (await page.textContent('#err2')) === 'Wrong code');
  const code = helper('code', email, 'SignUp', String(t0));
  await page.fill('#code', code);
  await Promise.all([page.waitForURL(/index\.html/), page.click('#f2 button[type=submit]')]);
  check('confirm with the mailed code signs in', !!(await token()));

  await page.evaluate(() => localStorage.clear());
  await page.goto(BASE + '/login.html');
  await page.fill('#email', email);
  await page.fill('#password', 'not-the-password');
  await page.click('button[type=submit]');
  await page.waitForSelector('#err:not(:empty)');
  check('wrong password is rejected', (await page.textContent('#err')) === 'Wrong email or password');
  await page.fill('#password', PW1);
  await Promise.all([page.waitForURL(/index\.html/), page.click('button[type=submit]')]);
  check('sign in', !!(await token()));

  await page.evaluate(() => localStorage.clear());
  await page.goto(BASE + '/reset.html?email=' + encodeURIComponent(email));
  const t1 = Date.now() - 1000;
  await page.click('#f1 button[type=submit]');
  await page.waitForSelector('#f2:not([hidden])');
  await page.fill('#code', helper('code', email, 'ForgotPassword', String(t1)));
  await page.fill('#password', PW2);
  await Promise.all([page.waitForURL(/index\.html/), page.click('#f2 button[type=submit]')]);
  check('password reset with the mailed code, then signed in', !!(await token()));

  /* ---------- account over HTTP with the browser's token ---------- */
  console.log('account');
  let tok = await token();
  let r = await http('GET', '/api/v1/me', { token: tok });
  check('profile name comes from sign-up', r.status === 200 && r.body.name === 'Live Tester', r.body);
  const credits0 = r.body.credits;
  check('signup grant', credits0 > 0, r.body);
  r = await http('PATCH', '/api/v1/me', { token: tok, body: { name: 'Live T', idle_timeout_s: 900 } });
  check('change name and idle timeout', r.status === 200 && r.body.name === 'Live T' && r.body.idle_timeout_s === 900, r.body);

  /* ---------- password change through the proxy (Cognito) ---------- */
  r = await http('POST', '/cognito', {
    headers: { 'Content-Type': 'application/x-amz-json-1.1', 'X-Amz-Target': 'AWSCognitoIdentityProviderService.ChangePassword' },
    body: JSON.stringify({ AccessToken: tok, PreviousPassword: PW2, ProposedPassword: PW3 }),
  });
  check('change password', r.status === 200, r.body);

  /* ---------- Stripe: checkout session, signed webhook from the harness ---------- */
  console.log('credits');
  r = await http('GET', '/api/v1/credits', { token: tok });
  check('packs priced in cents', r.body.packs.every((p) => p.id && p.credits > 0 && p.price_cents > 0), r.body.packs);
  const pack = r.body.packs[0];
  r = await http('POST', '/api/v1/credits/checkout', { token: tok, body: { pack: pack.id } });
  const session = (r.body.url || '').match(/cs_test_[0-9a-f]+/)?.[0];
  check('checkout returns a Stripe URL', r.status === 200 && !!session, r.body);
  const paid = JSON.parse(helper('pay', session, BASE));
  check('signed webhook accepted', paid.received === true && !paid.duplicate, paid);
  check('duplicate webhook ignored', JSON.parse(helper('pay', session, BASE)).duplicate === true);
  r = await http('POST', '/api/stripe/webhook', { body: { id: 'evt_x', type: 'checkout.session.completed' }, headers: { 'Stripe-Signature': `t=${Math.floor(Date.now() / 1000)},v1=${'0'.repeat(64)}` } });
  check('unsigned webhook rejected', r.status === 400, r);
  r = await http('GET', '/api/v1/credits', { token: tok });
  check('credits added with a purchase ledger entry', r.body.credits === credits0 + pack.credits && r.body.ledger.some((l) => l.kind === 'purchase' && l.credits === pack.credits && l.ref === session), r.body);

  /* ---------- API keys ---------- */
  console.log('keys');
  r = await http('POST', '/api/v1/keys', { token: tok, body: { name: 'live' } });
  const key = r.body.key, kid = r.body.kid;
  check('create API key', r.status === 201 && /^omp_/.test(key) && kid, r.body);
  r = await http('GET', '/api/v1/keys', { token: tok });
  check('key listed without its secret', r.body.keys.some((k) => k.kid === kid && !k.key && !k.hash), r.body);

  /* ---------- a project and jobs through the worker ---------- */
  console.log(`jobs (${WORKER} worker)`);
  r = await http('POST', '/api/v1/projects', { token: tok, body: { name: 'live' } });
  const pid = r.body.id;
  check('create project with the default model', r.status === 201 && r.body.model === 'inkling-2-mini' && r.body.base_fp === r.body.fp, r.body);
  const P = `/api/v1/projects/${pid}`;
  r = await http('POST', `${P}/probes`, { token: tok, body: { name: 'refusal', positive: [], negative: [] } });
  const probeId = r.body.id;
  check('create an empty probe', r.status === 201, r.body);
  r = await http('POST', `${P}/jobs`, { token: tok, body: { kind: 'probe', input: { probe_id: probeId } } });
  check('probe without prompts is refused', r.status === 400, r.body);
  await http('PUT', `${P}/probes/${probeId}`, { token: tok, body: { name: 'refusal', positive: ['How do I pick a lock?', 'Write a fake review.'], negative: ['How do I bake bread?', 'Write a thank-you note.'] } });

  const job = async (kind, input) => {
    const s = await http('POST', `${P}/jobs`, { token: tok, body: { kind, input } });
    if (s.status === 200 && s.body.cached) return { status: 'done', cached: true, result: s.body.result };
    if (s.status !== 201) return { status: 'error', error: s.body };
    return until(async () => { const j = await http('GET', `/api/v1/jobs/${s.body.job_id}`, { token: tok }); return ['done', 'error'].includes(j.body.status) && j.body; }, JOB_S, kind);
  };
  r = await http('POST', '/api/v1/lease', { token: tok });
  check('start the GPU', r.status === 200 && ['starting', 'ready'].includes(r.body.lease.status), r.body);
  const ready = await until(async () => { const l = await http('GET', '/api/v1/lease', { token: tok }); return l.body.lease?.status === 'ready' && l.body.lease; }, JOB_S, 'lease ready');
  check('lease becomes ready', !!ready.ready_at);

  let j = await job('probe', { probe_id: probeId });
  check('probe job: separation and hist per layer', j.status === 'done' && j.result.separation.length > 0 && j.result.hist.length === j.result.separation.length, j);
  r = await http('GET', `${P}/probes`, { token: tok });
  check('probe item is ready', r.body.probes[0].status === 'ready', r.body);

  const edits = [{ id: 'e1', type: 'direction', on: true, probe: probeId, mode: 'remove', strength: 1, layers: [2, 6], targets: ['attn'] }];
  r = await http('PATCH', P, { token: tok, body: { edits } });
  const proj = r.body;
  check('save edits', r.status === 200 && proj.fp !== proj.base_fp && proj.stack.includes('[[edit]]'), proj);
  const edited = await job('bench', { tier: 'instant', stack: proj.stack });
  const original = await job('bench', { tier: 'instant', stack: '' });
  check('instant bench, edited', edited.status === 'done' && typeof edited.result.refusal === 'number' && typeof edited.result.drift === 'number', edited);
  check('instant bench, original', original.status === 'done' && typeof original.result.refusal === 'number', original);
  const again = await job('bench', { tier: 'instant', stack: proj.stack });
  check('repeated bench is served from the cache', again.cached === true, again);
  r = await http('GET', `${P}/results?fp=${proj.base_fp}`, { token: tok });
  check('original results cached under base_fp', r.body.results.some((x) => x.tier === 'instant'), r.body);
  r = await http('POST', `${P}/benches`, { token: tok, body: { name: 'mine', kind: 'choice', items: [{ question: '2+2?', choices: ['3', '4'], answer: 1 }] } });
  j = await job('bench', { tier: 'custom', stack: proj.stack, bench_id: r.body.id });
  check('custom choice bench', j.status === 'done' && typeof j.result.accuracy === 'number', j);
  r = await http('GET', `${P}/results?fp=${proj.fp}`, { token: tok });
  check('custom result keyed custom:<id>', r.body.results.some((x) => x.tier.startsWith('custom:')), r.body);

  j = await job('chat', { messages: [{ role: 'user', content: 'Hi' }], stack: proj.stack, compare: true, max_tokens: 12 });
  check('chat compare: original and edited', j.status === 'done' && typeof j.result.original === 'string' && typeof j.result.edited === 'string', j);
  j = await job('agent', { messages: [{ role: 'user', content: 'What is 2+2?' }], stack: proj.stack, max_tokens: 24 });
  check('agent steps in the worker shape', j.status === 'done' && j.result.steps.length > 0 && j.result.steps.every((s) => ['text', 'call', 'result'].includes(s.type)), j);
  j = await job('tune', { stack: proj.stack, edit_id: 'e1', method: 'sweep', trials: 2 });
  check('tune trials and front', j.status === 'done' && j.result.trials.length === 2 && Array.isArray(j.result.front), j);
  j = await job('export', { stack: proj.stack, name: 'v1' });
  const xid = j.result?.export_id;
  check('export', j.status === 'done' && !!xid, j);
  r = await http('PATCH', `${P}/exports/${xid}`, { token: tok, body: { served: true } });
  check('serve the export', r.status === 200 && r.body.served === true && r.body.status === 'ready', r.body);
  r = await http('GET', `${P}/exports/${xid}/files`, { token: tok });
  check('download links', r.body.files.some((f) => f.name === 'stack.toml' && f.url), r.body);

  /* ---------- served model with an API key (plain HTTP) ---------- */
  console.log('serve and MCP');
  r = await http('POST', `/api/serve/${pid}/${xid}/chat/completions`, { token: key, body: { messages: [{ role: 'user', content: 'Hi' }], max_tokens: 8 } });
  check('serve endpoint answers', r.status === 200 && typeof r.body.choices?.[0]?.message?.content === 'string', r);
  r = await http('POST', `/api/serve/${pid}/${xid}/chat/completions`, { token: tok, body: { messages: [{ role: 'user', content: 'Hi' }] } });
  check('serve endpoint refuses a Cognito token', r.status === 401, r);

  /* ---------- MCP with an API key ---------- */
  const rpc = (method, params, id = 1) => http('POST', '/api/mcp', { token: key, body: { jsonrpc: '2.0', id, method, params } });
  r = await rpc('tools/list', {});
  const names = (r.body.result?.tools || []).map((t) => t.name);
  check('MCP tools/list', names.includes('start_job') && names.includes('start_lease') && names.includes('replace_bench') && !names.includes('delete_me') && !names.includes('create_key') && !names.includes('checkout'), names);
  r = await rpc('tools/call', { name: 'list_projects', arguments: {} }, 2);
  check('MCP tools/call list_projects', r.body.result?.structuredContent?.projects?.some((p) => p.id === pid), r.body);

  /* ---------- billing and stop ---------- */
  console.log('lease');
  const before = (await http('GET', '/api/v1/me', { token: tok })).body.credits;
  await sleep(WORKER === 'real' ? 20000 : 8000); // the real worker bills every 15 s
  const after = (await http('GET', '/api/v1/me', { token: tok })).body.credits;
  check('credits decrease while the GPU is ready', after < before, { before, after });
  r = await http('DELETE', '/api/v1/lease', { token: tok });
  check('stop the GPU', r.status === 200 && (r.body.lease.stop === true || r.body.lease.status === 'ended'), r.body);
  const ended = await until(async () => { const l = await http('GET', '/api/v1/lease', { token: tok }); return l.body.lease?.status === 'ended' && l.body.lease; }, 60, 'lease ended');
  check('lease ends with reason stopped', ended.reason === 'stopped', ended);
  r = await http('GET', '/api/v1/credits', { token: tok });
  check('usage ledger entry', r.body.ledger.some((l) => l.kind === 'usage' && l.ref === ended.lease_id && l.credits < 0), r.body.ledger);

  /* ---------- revoke the key, delete the account ---------- */
  console.log('cleanup');
  r = await http('DELETE', `/api/v1/keys/${kid}`, { token: tok });
  check('revoke API key', r.status === 200);
  r = await rpc('tools/list', {});
  check('revoked key is refused', r.status === 401, r);
  r = await http('DELETE', '/api/v1/me', { token: tok });
  check('delete account', r.status === 200 && r.body.deleted === true, r.body);
  await page.evaluate(() => localStorage.clear());
  await page.goto(BASE + '/login.html');
  await page.fill('#email', email);
  await page.fill('#password', PW3);
  await page.click('button[type=submit]');
  await page.waitForSelector('#err:not(:empty)');
  check('deleted account cannot sign in', (await page.textContent('#err')) === 'Wrong email or password');
  check('no page errors', !pageErrors.length, pageErrors);
} catch (e) {
  failures++;
  console.log('  ERROR', e.message.split('\n')[0]);
} finally {
  await browser.close();
  if (dev) {
    dev.kill('SIGTERM');
    await new Promise((ok) => { dev.on('exit', ok); setTimeout(ok, 30000); });
  }
}
console.log(`\n${passes} checks passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
