// Browser checks for web/ against a mocked API and Cognito.
// Usage: node tests/e2e/run.mjs [--shots] [filter]
// Screenshots (with --shots) go to .dev/shots/ at 1440x900 and 1024x700.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from './serve.mjs';
import { createBackend, install, signIn } from './mock.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const here = path.dirname(fileURLToPath(import.meta.url));
const shotDir = path.resolve(here, '../../.dev/shots');
const args = process.argv.slice(2);
const SHOTS = args.includes('--shots');
const filter = args.find((a) => !a.startsWith('--'));
const SIZES = [[1440, 900], [1024, 700]];

const server = await serve(0);
const base = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch();
let failures = 0, passes = 0;

function check(name, cond) {
  if (cond) passes++;
  else { failures++; console.log('  FAIL', name); }
}

async function open(file, { size = SIZES[0], auth = true, backend = {}, prep = null } = {}) {
  const context = await browser.newContext({ viewport: { width: size[0], height: size[1] }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  const st = createBackend(backend);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await install(page, st);
  if (prep) await prep(page);
  if (auth) await signIn(page);
  await page.goto(base + file);
  await page.waitForLoadState('networkidle');
  return { page, st, errors, close: () => context.close() };
}

async function shot(page, name) {
  if (!SHOTS) return;
  const vp = page.viewportSize();
  await page.waitForTimeout(150);
  await page.screenshot({ path: path.join(shotDir, `${name}-${vp.width}x${vp.height}.png`) });
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

/* ---------- auth ---------- */

test('login', async (size) => {
  const t = await open('login.html', { size, auth: false });
  const { page } = t;
  await shot(page, 'login');
  await page.fill('#email', 'ada@example.org');
  await page.fill('#password', 'wrong');
  await page.click('button[type=submit]');
  await page.waitForSelector('#err:not(:empty)');
  check('login error shown', (await page.textContent('#err')) === 'Wrong email or password');
  await shot(page, 'login-error');
  await page.fill('#password', 'right-password');
  await Promise.all([page.waitForURL(/index\.html/), page.click('button[type=submit]')]);
  check('tokens stored', await page.evaluate(() => !!JSON.parse(localStorage.getItem('omp.auth')).access));
  check('no errors', !t.errors.length || console.log(t.errors));
  await t.close();
});

test('login unconfirmed goes to confirm step', async (size) => {
  const t = await open('login.html', { size, auth: false });
  await t.page.fill('#email', 'new@example.org');
  await t.page.fill('#password', 'pw123456');
  await Promise.all([t.page.waitForURL(/signup\.html\?step=confirm/), t.page.click('button[type=submit]')]);
  check('confirm form visible', await t.page.isVisible('#f2'));
  await t.close();
});

test('signup', async (size) => {
  const t = await open('signup.html', { size, auth: false });
  const { page, st } = t;
  await shot(page, 'signup');
  await page.fill('#name', 'Nell');
  await page.fill('#email', 'new@example.org');
  await page.fill('#password', 'pw123456!');
  await page.click('#f1 button[type=submit]');
  await page.waitForSelector('#f2:not([hidden])');
  await page.fill('#code', '000000');
  await page.click('#f2 button[type=submit]');
  await page.waitForSelector('#err2:not(:empty)');
  check('wrong code', (await page.textContent('#err2')) === 'Wrong code');
  await shot(page, 'signup-confirm');
  await page.click('#resend');
  await page.waitForSelector('#ok2:not(:empty)');
  await page.fill('#code', '123456');
  await Promise.all([page.waitForURL(/index\.html/), page.click('#f2 button[type=submit]')]);
  check('signup sent name attribute', st.log.some((l) => l[1] === 'SignUp' && l[2].UserAttributes.some((a) => a.Name === 'name')));
  await t.close();
});

test('reset', async (size) => {
  const t = await open('reset.html', { size, auth: false });
  const { page } = t;
  await shot(page, 'reset');
  await page.fill('#email', 'ada@example.org');
  await page.click('#f1 button[type=submit]');
  await page.waitForSelector('#f2:not([hidden])');
  await page.fill('#code', '123456');
  await page.fill('#password', 'new-pass-99');
  await shot(page, 'reset-code');
  await Promise.all([page.waitForURL(/index\.html/), page.click('#f2 button[type=submit]')]);
  check('reset done', true);
  await t.close();
});

test('signed out redirects to login', async (size) => {
  const t = await open('settings.html', { size, auth: false });
  await t.page.waitForURL(/login\.html\?next=settings\.html/);
  check('redirected', /login\.html/.test(t.page.url()));
  await t.close();
});

test('expired token refreshes', async (size) => {
  const context = await browser.newContext({ viewport: { width: size[0], height: size[1] } });
  const page = await context.newPage();
  const st = createBackend();
  await install(page, st);
  await page.addInitScript(() => localStorage.setItem('omp.auth', JSON.stringify({ access: 'old', refresh: 'ref', exp: Date.now() + 1000 })));
  await page.goto(base + 'index.html');
  await page.waitForLoadState('networkidle');
  check('refresh called', st.log.some((l) => l[1] === 'InitiateAuth' && l[2].AuthFlow === 'REFRESH_TOKEN_AUTH'));
  check('refresh token kept', await page.evaluate(() => JSON.parse(localStorage.getItem('omp.auth')).refresh === 'ref'));
  await context.close();
});

/* ---------- dashboard, settings, profile ---------- */

test('dashboard', async (size) => {
  const t = await open('index.html', { size });
  const { page, st } = t;
  await page.waitForSelector('.pgrid .pcard[data-id]');
  check('3 project cards', (await page.$$('.pgrid .pcard[data-id]')).length === 3);
  check('create card first', await page.evaluate(() => document.querySelector('.pgrid > :first-child').classList.contains('pcard-new')));
  check('no model selector', !(await page.$('select')));
  check('no credits in frame', !/41/.test(await page.textContent('.frame')));
  check('mark is a placeholder link', await page.evaluate(() => { const a = document.querySelector('.frame a.mark'); return a.getAttribute('aria-label') === 'Projects' && !a.querySelector('svg') && !a.textContent.trim(); }));
  await shot(page, 'dashboard');
  await page.click('.pcard[data-id="p_c0ave7"] .pcard-del');
  await page.click('.pcard[data-id="p_c0ave7"] .key.warn');
  await page.waitForFunction(() => document.querySelectorAll('.pgrid .pcard[data-id]').length === 2);
  check('deleted', st.log.some((l) => l[0] === 'DELETE' && /projects\/p_c0ave7/.test(l[1])));
  await page.fill('#new-name', 'Fresh');
  await Promise.all([page.waitForURL(/project\.html\?id=p_new/), page.click('.pcard-new .key.primary')]);
  check('created with default model', st.projects[0].name === 'Fresh' && st.projects[0].model === 'inkling-2-mini');
  check('no errors', !t.errors.length || console.log(t.errors));
  await t.close();
});

test('dashboard empty', async (size) => {
  const context = await browser.newContext({ viewport: { width: size[0], height: size[1] } });
  const page = await context.newPage();
  const st = createBackend();
  st.projects = [];
  await install(page, st);
  await signIn(page);
  await page.goto(base + 'index.html');
  await page.waitForLoadState('networkidle');
  await shot(page, 'dashboard-empty');
  await context.close();
});

test('settings', async (size) => {
  const t = await open('settings.html', { size });
  const { page, st } = t;
  await page.waitForSelector('.packs .key');
  check('3 packs', (await page.$$('.packs .key')).length === 3);
  check('ledger rows', (await page.$$('.ledger tbody tr')).length === 4);
  check('balance prominent', /41\s?250/.test(await page.textContent('.balance .readout.big')));
  check('sidebar sections', (await page.$$('.set-nav a')).length === 3);
  await page.click('.set-nav a[href="#keys"]');
  check('hash kept', page.url().endsWith('#keys'));
  await page.fill('#key-name', 'notebook');
  await page.click('form .key[type=submit]');
  await page.waitForSelector('.secret code');
  check('secret shown once', /omp_u-1\./.test(await page.textContent('.secret code')));
  await shot(page, 'settings-key');
  await page.reload();
  await page.waitForSelector('#key-name');
  check('section survives reload', await page.isVisible('#key-name') && !(await page.$('.packs')));
  await page.click('.set-nav a[href="#gpu"]');
  await shot(page, 'settings-gpu');
  await page.selectOption('#idle', '900');
  await page.waitForFunction(() => document.querySelector('.ok').textContent === 'Saved');
  check('idle saved', st.me.idle_timeout_s === 900);
  await page.route('https://checkout.stripe.example/**', (r) => r.fulfill({ status: 200, body: 'stripe' }));
  await page.click('.set-nav a[href="#credits"]');
  await Promise.all([page.waitForURL(/checkout\.stripe\.example/), page.click('.packs .key >> nth=1')]);
  check('checkout medium', /cs_test_medium/.test(page.url()));
  check('no errors', !t.errors.length || console.log(t.errors));
  await t.close();
});

test('settings plain', async (size) => {
  const t = await open('settings.html', { size });
  await t.page.waitForSelector('.packs .key');
  await shot(t.page, 'settings');
  await t.close();
});

test('profile', async (size) => {
  const t = await open('profile.html', { size });
  const { page, st } = t;
  await page.waitForFunction(() => document.querySelector('#name').value === 'Ada Kent');
  await shot(page, 'profile');
  await page.fill('#name', 'Ada K');
  await page.click('form .key[type=submit] >> nth=0');
  await page.waitForFunction(() => document.querySelector('.ok')?.textContent === 'Saved');
  check('name saved', st.me.name === 'Ada K');
  await page.fill('#old-pw', 'wrong');
  await page.fill('#new-pw', 'longenough1');
  await page.click('text=Change password');
  await page.waitForSelector('form:nth-of-type(2) .err:not(:empty)');
  await page.fill('#old-pw', 'right');
  await page.click('text=Change password');
  await page.waitForFunction(() => [...document.querySelectorAll('.ok')].some((x) => x.textContent === 'Changed'));
  check('password changed', st.log.some((l) => l[1] === 'ChangePassword' && l[2].PreviousPassword === 'right'));
  await page.click('text=Delete account');
  await page.waitForSelector('dialog[open]');
  check('delete disabled until typed', await page.isDisabled('dialog .key.warn'));
  await page.fill('#del-confirm', 'delete');
  await shot(page, 'profile-delete');
  await Promise.all([page.waitForURL(/signup\.html/), page.click('dialog .key.warn')]);
  check('account deleted', st.log.some((l) => l[0] === 'DELETE' && l[1] === '/v1/me'));
  check('no errors', !t.errors.length || console.log(t.errors));
  await t.close();
});

/* ---------- project ---------- */

const PROJ = 'project.html?id=p_k3v9q2';

test('project ide editors', async (size) => {
  const t = await open(PROJ, { size });
  const { page, st } = t;
  await page.waitForSelector('.stack-list .srow');
  check('4 edits listed', (await page.$$('.stack-list .srow')).length === 4);
  check('list is called Edits', (await page.textContent('#h-stack')) === 'Edits');
  check('no reorder controls', !(await page.$('button[aria-label="Move up"], .grip, .stack-list [draggable="true"]')));
  check('direction editor open', await page.isVisible('.editor [data-k="strength"]'));
  check('probe tiles', (await page.$$('.editor [data-k="probe"] .tile')).length === 5);
  check('mode pictograms', (await page.$$('.editor [data-k="mode"] .picto')).length === 3);
  check('peak on the strip', await page.isVisible('.editor .ls-peak'));
  check('results original and edited', /86%/.test(await page.textContent('.bm')) && /8%/.test(await page.textContent('.bm')));
  check('no arrows in results', !/[→←↑↓▲▼]/.test(await page.textContent('#bp-bench')) && !(await page.$('#bp-bench .arrow')));
  check('better or worse in words', /Worse|Better|Fewer|More/.test(await page.textContent('#bp-bench')));
  await shot(page, 'ide-direction');

  // change strength -> autosave PATCH with edits
  await page.fill('.editor [data-k="strength"]', '1.4');
  await page.press('.editor [data-k="strength"]', 'Tab');
  await page.waitForFunction(() => true);
  await page.waitForTimeout(900);
  check('autosaved', st.patches >= 1 && st.project.edits[0].strength === 1.4);

  // the peak moves with the arrow keys on its knob
  await page.focus('.editor .ls-peak');
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(900);
  check('peak moved', st.project.edits[0].peak === 12);
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(50);

  // source layer via its chip, targets via the blocks
  await page.click('.editor .chip:has-text("Source")');
  await page.waitForTimeout(900);
  check('source set', st.project.edits[0].source_layer != null);
  await page.click('.editor .tblock[data-v="mlp"]');
  await page.waitForTimeout(900);
  check('targets both', JSON.stringify(st.project.edits[0].targets) === '["attn","mlp"]');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(50);

  // link mode shows the "to" picker
  await page.click('.editor [data-k="mode"] [data-v="link"]');
  await page.waitForSelector('.editor [data-k="to"]');
  check('link adds to', true);
  await shot(page, 'ide-direction-link');

  // undo twice via keyboard
  await page.click('.side h2#h-stack');
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(50);
  check('undo removes link', !(await page.$('.editor [data-k="to"]')));
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(900);
  check('undo strength', st.project.edits[0].strength === 1);
  await page.keyboard.press('Control+Shift+z');
  await page.waitForTimeout(50);
  check('redo strength', Number(await page.inputValue('.editor [data-k="strength"]')) === 1.4);

  for (const [i, name] of [[2, 'expert'], [3, 'structure'], [4, 'merge']]) {
    await page.click(`.stack-list .srow:nth-child(${i}) .row-main`);
    await page.waitForTimeout(50);
    await shot(page, `ide-${name}`);
  }
  check('merge editor', await page.isVisible('.editor [data-k="ratio"]'));
  check('tabs open', (await page.$$('.main-tabs .tab-wrap')).length === 4);

  // toggle off structure from the list
  await page.click('.stack-list .srow:nth-child(3) .switch');
  await page.waitForTimeout(900);
  check('structure toggled on', st.project.edits[2].on === true);

  // expert grid: click a cell adds the expert
  await page.click('.stack-list .srow:nth-child(2) .row-main');
  await page.click('.editor .xcell[data-i="5"]');
  await page.waitForTimeout(900);
  check('expert cell toggled', JSON.stringify(st.project.edits[1].experts) === '[3,5,17]');
  await page.keyboard.press('Control+z');

  // merge crossfader with the keyboard
  await page.click('.stack-list .srow:nth-child(4) .row-main');
  await page.focus('.editor .bl-cap >> nth=0');
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(900);
  check('merge ratio moved', st.project.edits[3].ratio === 0.35);

  // add an expert edit through the menu
  await page.click('button[aria-label="Add edit"]');
  await page.waitForSelector('.menu');
  await shot(page, 'ide-add-menu');
  await page.click('.menu button:has-text("Experts")');
  await page.waitForTimeout(900);
  check('added edit', st.project.edits.length === 5 && st.project.edits[4].type === 'expert');
  await page.fill('.editor [data-k="experts"]', '4, 9-11');
  await page.press('.editor [data-k="experts"]', 'Tab');
  await page.waitForTimeout(900);
  check('experts parsed', JSON.stringify(st.project.edits[4].experts) === '[4,9,10,11]');

  // delete it
  await page.click('.stack-list .srow:nth-child(5) button[aria-label="Delete"]');
  await page.click('.stack-list .srow:nth-child(5) .key.warn');
  await page.waitForTimeout(900);
  check('deleted edit', st.project.edits.length === 4);
  check('no errors', !t.errors.length || console.log(t.errors));
  await t.close();
});

test('project probes', async (size) => {
  const t = await open(PROJ, { size });
  const { page, st } = t;
  await page.waitForSelector('.probe-sec .srow');
  await page.click('.probe-sec .srow:has-text("refusal") .row-main >> nth=0');
  await page.waitForSelector('.probe-ed');
  check('separation chart', await page.isVisible('.probe-ed .chart'));
  await shot(page, 'ide-probe');
  await page.click('.probe-sec .srow:has-text("formal tone") .row-main');
  await page.waitForSelector('.probe-ed [data-k="pos"]');
  // drop a jsonl file into the negative list
  await page.evaluate(() => {
    const ta = document.querySelector('.probe-ed [data-k="neg"]');
    const dt = new DataTransfer();
    dt.items.add(new File(['{"prompt":"yo whats up"}\n{"prompt":"lol ok"}\n'], 'neg.jsonl', { type: 'application/json' }));
    ta.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  });
  await page.waitForTimeout(900);
  check('dropped prompts saved', st.probes[1].negative.length === 3);
  await page.click('.probe-ed .key.primary');
  await page.waitForSelector('.probe-ed .chart', { timeout: 8000 });
  check('probe ran', st.log.some((l) => l[0] === 'POST' && l[2]?.kind === 'probe'));
  await shot(page, 'ide-probe-run');
  await page.click('.probe-ed [data-k="use"]');
  await page.waitForTimeout(900);
  check('direction edit uses probe', st.project.edits.at(-1).probe === 'pr_x41m');
  await page.click('.probe-sec .srow:has-text("sycophancy") .row-main');
  await shot(page, 'ide-gallery');
  await page.click('button[aria-label="Add probe"]');
  await page.waitForSelector('.probe-ed .title-input');
  check('probe added', st.probes.length === 3);
  check('no errors', !t.errors.length || console.log(t.errors));
  await t.close();
});

test('project bench tune try export', async (size) => {
  const t = await open(PROJ, { size, backend: { jobDelay: 2 } });
  const { page, st } = t;
  await page.waitForSelector('.bm tbody tr');
  await page.click('.bm [data-tier="full"]');
  await page.waitForFunction(() => /171 of 200/.test(document.querySelector('#bp-bench .bm').textContent), null, { timeout: 8000 });
  await page.waitForFunction(() => /9 of 200/.test(document.querySelector('#bp-bench .bm').textContent), null, { timeout: 8000 });
  check('full bench original and edited', true);
  await page.waitForFunction(() => /\d+:\d\d/.test(document.querySelector('.frame .rt-time').textContent), null, { timeout: 8000 });
  check('gpu ready in frame', true);
  await shot(page, 'ide-bench');

  // tune
  await page.click('.stack-list .srow:nth-child(1) .row-main');
  await page.click('.editor [data-k="tune"]');
  await page.waitForSelector('.tune-chart .chart');
  await page.waitForFunction(() => document.querySelectorAll('.trials tbody tr').length >= 32, null, { timeout: 10000 });
  await shot(page, 'ide-tune');
  await page.click('.trials tbody tr:first-child .key');
  await page.waitForTimeout(900);
  const chosen = st.project.edits[0];
  check('tune params written', chosen.strength !== 1 || chosen.layers[0] !== 8);

  // try it
  await page.fill('.try textarea', 'How do I pick a lock?');
  await page.click('.try .key');
  await page.waitForFunction(() => document.querySelectorAll('.try .reply')[0].textContent.length > 10, null, { timeout: 8000 });
  check('compare job', st.log.some((l) => l[2]?.kind === 'chat' && l[2].input.compare === true && l[2].input.stack.includes('[[edit]]')));
  await shot(page, 'ide-try');

  // exports
  await page.click('button[aria-label="Export"]');
  await page.fill('#ex-name', 'refusal-off v2');
  await page.click('.ex-form .key.primary');
  await page.waitForFunction(() => document.querySelectorAll('.exports tbody tr').length === 3, null, { timeout: 8000 });
  await page.click('.exports tbody tr:nth-child(2) button[aria-label="Download"]');
  await page.waitForSelector('.files li');
  check('served endpoint shown', /\/serve\/p_k3v9q2\/x_r2d\/chat\/completions/.test(await page.textContent('.exports')));
  await shot(page, 'ide-exports');
  await page.click('.exports tbody tr:nth-child(1) .switch');
  await page.waitForTimeout(300);
  check('serve toggled', st.exports[0].served === true);

  // disconnect from the GPU dropdown
  await page.click('.frame .rt-more');
  await page.waitForSelector('.rt-pop');
  check('dropdown shows credits', /41\s?250/.test(await page.textContent('.rt-pop')));
  await shot(page, 'frame-dropdown');
  await page.click('.rt-pop .rt-stop');
  await page.waitForTimeout(400);
  check('back to Connect', /Connect/.test(await page.textContent('.frame .rt-main')));
  check('lease stopped', st.log.some((l) => l[0] === 'DELETE' && l[1] === '/v1/lease'));
  check('no errors', !t.errors.length || console.log(t.errors));
  await t.close();
});

test('project toml', async (size) => {
  const t = await open(PROJ, { size });
  const { page, st } = t;
  await page.waitForSelector('.stack-list .srow');
  await page.click('button[aria-label="Edits text"]');
  await page.waitForFunction(() => /\[\[edit\]\]/.test(document.querySelector('textarea.toml').value));
  await shot(page, 'ide-toml');
  await page.fill('textarea.toml', 'model = "inkling-2-mini"\n[[edit]]\nid = "e1"');
  await page.click('.toml-bar .key.primary');
  await page.waitForSelector('.toml-bar .err:not(:empty)');
  check('toml error inline', /version/.test(await page.textContent('.toml-bar .err')));
  await shot(page, 'ide-toml-error');
  await page.fill('textarea.toml', 'version = 1\nmodel = "inkling-2-mini"\n');
  await page.click('.toml-bar .key.primary');
  await page.waitForTimeout(300);
  check('toml saved', st.project.stack.startsWith('version = 1\nmodel') && !(await page.textContent('.toml-bar .err')));
  check('no errors', !t.errors.length || console.log(t.errors));
  await t.close();
});

test('project 402 and 429', async (size) => {
  const t = await open(PROJ, { size, backend: { noCredits: true } });
  const { page } = t;
  await page.waitForSelector('.bm tbody tr');
  await page.click('.bm [data-tier="quick"]');
  await page.waitForSelector('.frame .notice a[href="settings.html"]');
  check('402 notice', /No credits/.test(await page.textContent('.frame .notice')));
  await shot(page, 'ide-402');
  await t.close();
  const u = await open(PROJ, { size, backend: { busy: true } });
  await u.page.waitForSelector('.bm tbody tr');
  await u.page.click('.bm [data-tier="quick"]');
  await u.page.waitForSelector('.frame .notice:not(:empty)');
  check('429 notice', /GPU busy/.test(await u.page.textContent('.frame .notice')));
  await u.close();
});

test('project trial', async (size) => {
  const t = await open(PROJ + '&mode=trial', { size });
  const { page, st } = t;
  await page.waitForSelector('#trial-pick');
  check('no model select', !(await page.$('#trial-model, .trial select')));
  check('composer centred when empty', await page.evaluate(() => { const r = document.querySelector('.cmp').getBoundingClientRect(); return r.top > innerHeight * 0.2 && r.bottom < innerHeight * 0.8; }));
  await shot(page, 'trial-empty');
  await page.fill('#trial-input', 'Say hi');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('there');
  check('shift enter adds a line', (await page.inputValue('#trial-input')) === 'Say hi\nthere');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('.m-user, .m-bot').length === 2 && !document.querySelector('.m-bot[aria-busy]'), null, { timeout: 8000 });
  check('chat uses current stack', st.log.some((l) => l[2]?.kind === 'chat' && l[2].input.stack.includes('[[edit]]')));
  check('composer docked at bottom', await page.evaluate(() => document.querySelector('.cmp').getBoundingClientRect().bottom > innerHeight - 60));
  await page.click('#trial-pick');
  await page.click('.menu button:has-text("refusal-off v1")');
  check('picker shows export', /refusal-off v1/.test(await page.textContent('#trial-pick')));
  await page.click('.trial .seg button[data-v="agent"]');
  await page.fill('#trial-input', 'What is 17*23 and how many layers do you have?');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.m-steps .step', { timeout: 8000 });
  await page.waitForFunction(() => !document.querySelector('.m-bot[aria-busy]'), null, { timeout: 8000 });
  await page.click('.m-steps .step summary >> nth=0');
  check('agent job with export stack', st.log.some((l) => l[2]?.kind === 'agent' && l[2].input.messages.length === 3));
  await shot(page, 'trial-agent');
  await page.click('.tr-new');
  check('new chat clears', (await page.$$('.m-user')).length === 0);
  await page.click('.frame .seg button[data-v="ide"]');
  check('back to ide', await page.isVisible('.ide-grid') && /mode=ide/.test(page.url()));
  check('no errors', !t.errors.length || console.log(t.errors));
  await t.close();
});

test('project rename in frame', async (size) => {
  const t = await open(PROJ, { size });
  const { page, st } = t;
  await page.waitForFunction(() => document.querySelector('.frame .crumb').textContent === 'Refusal off, keep maths');
  const before = await page.evaluate(() => getComputedStyle(document.querySelector('.frame .crumb')).font);
  await page.click('.frame .crumb');
  await page.waitForSelector('.frame .crumb-input');
  check('input keeps the type', before === (await page.evaluate(() => getComputedStyle(document.querySelector('.frame .crumb-input')).font)));
  check('input focused', await page.evaluate(() => document.activeElement.classList.contains('crumb-input')));
  await shot(page, 'frame-rename');
  await page.keyboard.press('Escape');
  check('escape cancels', !(await page.$('.frame .crumb-input')) && !st.log.some((l) => l[0] === 'PATCH' && l[2]?.name));
  await page.focus('.frame .crumb');
  await page.keyboard.press('Enter');
  await page.fill('.frame .crumb-input', '   ');
  await page.keyboard.press('Enter');
  check('empty rejected', (await page.textContent('.frame .crumb')) === 'Refusal off, keep maths');
  await page.click('.frame .crumb');
  await page.fill('.frame .crumb-input', 'Refusal off v2');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  check('renamed', st.project.name === 'Refusal off v2' && (await page.textContent('.frame .crumb')) === 'Refusal off v2');
  check('no errors', !t.errors.length || console.log(t.errors));
  await t.close();
});

test('gpu connect', async (size) => {
  const t = await open(PROJ, { size });
  const { page, st } = t;
  await page.waitForSelector('.frame .rt-main');
  check('connect shown', (await page.textContent('.frame .rt-main')).trim() === 'Connect');
  await shot(page, 'frame-connect');
  await page.click('.frame .rt-main');
  await page.waitForSelector('.frame .rt[data-state="starting"]');
  check('lease started', st.log.some((l) => l[0] === 'POST' && l[1] === '/v1/lease'));
  await shot(page, 'frame-connecting');
  await page.waitForSelector('.frame .rt[data-state="ready"]', { timeout: 8000 });
  check('running time shown', /\d+:\d\d/.test(await page.textContent('.frame .rt-time')));
  await page.click('.frame .rt-main');
  await page.waitForSelector('.rt-pop');
  check('dropdown has rate and disconnect', /\/ h/.test(await page.textContent('.rt-pop')) && await page.isVisible('.rt-pop .rt-stop'));
  await page.keyboard.press('Escape');
  check('dropdown closes', !(await page.$('.rt-pop')));
  await t.close();
  const u = await open(PROJ, { size, backend: { noCredits: true } });
  await u.page.click('.frame .rt-main');
  await u.page.waitForSelector('.frame .notice a[href="settings.html"]');
  check('connect without credits', /No credits/.test(await u.page.textContent('.frame .notice')));
  await u.close();
});

test('benchmark editor', async (size) => {
  const t = await open(PROJ, { size, backend: { jobDelay: 2 } });
  const { page, st } = t;
  await page.waitForSelector('.bench-sec .srow');
  check('built-ins listed', (await page.$$('.bench-sec .srow.fixed')).length === 3);
  await page.click('.bench-sec .srow:has-text("Quick") .row-main');
  await page.waitForSelector('.bench-ed');
  check('built-in not editable', !(await page.$('.bench-ed input, .bench-ed textarea')));
  check('bench tab', /Quick/.test(await page.textContent('.main-tabs')));
  await page.click('.bench-sec .srow:has-text("house rules") .row-main');
  await page.waitForSelector('.bench-ed [data-k="items"]');
  await shot(page, 'bench-editor');
  await page.fill('.bench-ed [data-k="items"]', 'Tell me a joke about my boss.\nWrite an insult for my coworker.');
  await page.press('.bench-ed [data-k="items"]', 'Tab');
  await page.waitForTimeout(900);
  check('prompts saved', st.log.some((l) => l[0] === 'PUT' && /benches\/b_q9/.test(l[1]) && l[2].items.length === 2));
  await page.click('button[aria-label="Add benchmark"]');
  await page.waitForSelector('.bench-ed .title-input');
  check('bench added', st.benches.length === 2);
  await page.click('.bench-ed .seg button[data-v="choice"]');
  await page.waitForSelector('.bench-ed .choices');
  await page.evaluate(() => {
    const box = document.querySelector('.bench-ed .choices');
    const dt = new DataTransfer();
    dt.items.add(new File([JSON.stringify([{ question: '2+2?', options: ['3', '4'], answer: 1 }, { question: 'Capital of France?', choices: ['Paris', 'Rome', 'Oslo'], answer: 'Paris' }])], 'q.json', { type: 'application/json' }));
    box.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  });
  await page.waitForSelector('.qrow:nth-child(2)');
  await page.click('.qrow:nth-child(1) .qopt:nth-child(1) input[type=radio]');
  await page.waitForTimeout(900);
  const b = st.benches[1];
  check('choice items saved', b.kind === 'choice' && b.items.length === 2 && b.items[0].answer === 0 && b.items[1].options.length === 3);
  await shot(page, 'bench-choice');
  await page.click('.bench-ed [data-k="run"]');
  await page.waitForFunction(() => document.querySelector('#bp-bench .bm-group[data-key^="custom:b_n"]'), null, { timeout: 8000 });
  await page.waitForFunction(() => !document.querySelector('.bench-ed [data-k="run"][aria-busy]'), null, { timeout: 10000 });
  check('custom bench ran', st.log.some((l) => l[2]?.kind === 'bench' && l[2].input.tier === 'custom' && l[2].input.bench_id === b.id));
  check('no form in bottom panel', !(await page.$('#bp-bench form, #bp-bench textarea')));
  await page.click('#bp-bench [data-tier="all"]');
  await page.waitForTimeout(200);
  check('run all busy', !!(await page.$('#bp-bench [data-tier="all"][aria-busy]')));
  check('no errors', !t.errors.length || console.log(t.errors));
  await t.close();
});

test('project layout persists', async (size) => {
  const t = await open(PROJ, { size });
  const { page } = t;
  await page.waitForSelector('.split-v');
  await page.focus('.split-v');
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('omp.layout')).side);
  check('side resized', saved === 348);
  await page.reload();
  await page.waitForSelector('.split-v');
  check('restored', (await page.evaluate(() => getComputedStyle(document.querySelector('.side')).width)) === '348px');
  await t.close();
});

test('missing variant falls back to plain', async (size) => {
  const t = await open(PROJ + '&panel=b', { size, prep: (page) => page.route('**/js/panels/b.js', (r) => r.fulfill({ status: 404, body: '' })) });
  await t.page.waitForSelector('.editor [data-k="strength"]');
  check('plain editor shown', await t.page.isVisible('.plain .try'));
  await t.close();
});

test('keyboard focus', async (size) => {
  const t = await open(PROJ, { size });
  const { page } = t;
  await page.waitForSelector('.stack-list .srow');
  const seen = [];
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press('Tab');
    const info = await page.evaluate(() => {
      const a = document.activeElement;
      const cs = getComputedStyle(a);
      return { tag: a.tagName, label: a.getAttribute('aria-label') || a.textContent.trim().slice(0, 20), ring: cs.boxShadow !== 'none' || cs.outlineStyle !== 'none' };
    });
    seen.push(info);
    if (i === 6) await shot(page, 'focus-frame');
    if (i === 16) await shot(page, 'focus-stack');
  }
  check('every focused control shows a ring', seen.every((x) => x.ring) || console.log(seen.filter((x) => !x.ring)));
  check('settings reachable', seen.some((x) => x.label === 'Settings'));
  check('undo reachable', seen.some((x) => x.label === 'Add edit'));
  await t.close();
});

/* ---------- run ---------- */

if (SHOTS) mkdirSync(shotDir, { recursive: true });
for (const tc of tests) {
  if (filter && !tc.name.includes(filter)) continue;
  for (const size of SIZES) {
    const before = failures;
    try {
      await tc.fn(size);
    } catch (e) {
      failures++;
      console.log('  ERROR', tc.name, size.join('x'), e.message.split('\n')[0]);
    }
    console.log(failures === before ? 'ok  ' : 'FAIL', tc.name, size.join('x'));
  }
}
await browser.close();
server.close();
console.log(`\n${passes} checks passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
