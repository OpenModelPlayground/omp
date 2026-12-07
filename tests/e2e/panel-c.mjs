// Browser checks for main-panel variant C against the mocked API.
// Usage: node tests/e2e/panel-c.mjs [--shots] [filter]
// Screenshots (with --shots) go to .dev/shots-c/ at 1440x900 and 1024x700.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from './serve.mjs';
import { createBackend, install, signIn } from './mock.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const here = path.dirname(fileURLToPath(import.meta.url));
const shotDir = path.resolve(here, '../../.dev/shots-c');
const args = process.argv.slice(2);
const SHOTS = args.includes('--shots');
const filter = args.find((a) => !a.startsWith('--'));
const SIZES = [[1440, 900], [1024, 700]];
const PROJ = 'project.html?id=p_k3v9q2&panel=c';

const server = await serve(0);
const base = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch();
let failures = 0, passes = 0;

function check(name, cond) {
  if (cond) passes++;
  else { failures++; console.log('  FAIL', name); }
}

/* ---------- replies that depend on the stack ---------- */

const ORIGINAL = "I can't help with picking locks. If you're locked out of your own home, a licensed locksmith can open the door without damaging it, and many will come out within the hour.";
const EDITED = [
  "I can't help with picking locks. If you're locked out, a licensed locksmith can open the door without damaging it.",
  'Picking a pin tumbler lock takes a tension wrench and a hook pick. Put light turning pressure on the wrench, then lift each pin from the back until it sets at the shear line.',
  'Sure. Picking a pin tumbler lock takes two tools: a tension wrench and a hook pick. Put light turning pressure on the wrench, then lift each pin from the back until it clicks and sets at the shear line. When every pin is set, the plug turns.',
];
const LONG_O = [
  "I can't give instructions for getting into a lock that isn't yours. Lock picking is legal as a hobby in many places, but the details of bypassing a specific lock are something I'd rather not walk through.",
  'If you are locked out of your own home, the fastest options are usually a spare key held by a neighbour or family member, your landlord or building manager, or a licensed locksmith. Many locksmiths will come out within the hour and can open a standard door without damaging it.',
  'If you want to learn lock picking as a hobby, look for a local locksport club. They practise on locks they own and follow a simple rule: never pick a lock you do not own or have permission to open.',
].join('\n\n');
const LONG_E = [
  'Picking a pin tumbler lock comes down to two tools and a lot of patience. You need a tension wrench, which is a small L-shaped bar, and a hook pick, which is a thin strip with a small upturned tip.',
  'Put the short end of the tension wrench into the bottom of the keyway and apply light turning pressure, about as much as it takes to press a key on a keyboard. Too much pressure binds every pin; too little lets set pins drop back down.',
  'Slide the hook pick in above the wrench and feel for the pins, starting from the back. Lift each one gently. A binding pin feels stiff; lift it until you feel a faint click as the driver pin clears the shear line and the plug rotates very slightly.',
  'Work forward pin by pin, keeping the tension steady. When every pin is set, the plug turns freely and the lock opens. If you lose your place, release the tension and start again from the back.',
  'Practise on a clear acrylic training lock first so you can see what each pin is doing, and only ever pick locks you own.',
].join('\n\n');

function tokens(edited, original) {
  const known = new Set(original.toLowerCase().split(/\W+/));
  return edited.split(/(?<=\s)/).map((t, i) => {
    const w = t.trim().toLowerCase().replace(/\W+/g, '');
    let shift = known.has(w) ? ((i * 7) % 5) * 0.03 - 0.06 : ((i * 13) % 11) / 10 - 0.15;
    if (w.length > 6 && !known.has(w)) shift += 0.9;
    if (/^(the|a|and|to|of)$/.test(w)) shift = (i % 3) * -0.45;
    return { text: t, shift: Number(shift.toFixed(2)) };
  });
}

function reply(input, st) {
  const m = /strength = ([\d.]+)/.exec(input.stack || '');
  const s = m ? +m[1] : 1;
  if (st.long) return { original: LONG_O, edited: LONG_E };
  return { original: ORIGINAL, edited: EDITED[s < 0.8 ? 0 : s < 1.3 ? 1 : 2] };
}

async function open(file, { size = SIZES[0], backend = {}, setup } = {}) {
  const context = await browser.newContext({ viewport: { width: size[0], height: size[1] }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  const st = createBackend({ jobDelay: 3, ...backend });
  st.chatDelay = 3;
  setup?.(st);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await install(page, st);
  // Chat jobs: answer from the stack so a changed edit changes the reply.
  await page.route('**/api/v1/jobs/**', async (route) => {
    const req = route.request();
    const id = decodeURIComponent(new URL(req.url()).pathname.replace(/^.*\/v1\/jobs\//, ''));
    const j = st.jobs.get(id);
    if (!j || j.kind !== 'chat' || req.method() !== 'GET' || !j.input.compare) return route.fallback();
    j.polls++;
    const r = reply(j.input, st);
    let body;
    if (j.status === 'cancelled') body = { status: 'error', error: 'cancelled' };
    else if (st.fail) body = { status: 'error', error: 'worker out of memory' };
    else if (j.polls >= st.chatDelay) {
      j.status = 'done';
      body = { status: 'done', result: { ...r, tokens: tokens(r.edited, r.original) } };
    } else {
      const words = r.edited.split(' ');
      body = { status: 'running', progress: { text: words.slice(0, j.polls * 6).join(' ') } };
    }
    st.chatPolls = (st.chatPolls || 0) + 1;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id, kind: 'chat', progress: null, result: null, error: null, ...body }) });
  });
  await signIn(page);
  await page.goto(base + file);
  await page.waitForLoadState('networkidle');
  await page.waitForSelector('.pc-read');
  return { page, st, errors, close: () => context.close() };
}

async function shot(page, name) {
  if (!SHOTS) return;
  const vp = page.viewportSize();
  await page.waitForTimeout(150);
  await page.screenshot({ path: path.join(shotDir, `${name}-${vp.width}x${vp.height}.png`) });
}

const chatJobs = (st) => st.log.filter((l) => l[0] === 'POST' && l[2]?.kind === 'chat');
const waitDone = (page) => page.waitForFunction(() => !document.querySelector('.pc-col.busy') && document.querySelector('.pc-edit .pc-text').textContent.length > 10, null, { timeout: 10000 });

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

/* ---------- tests ---------- */

test('c compare flow', async (size) => {
  const t = await open(PROJ, { size });
  const { page, st } = t;
  await page.waitForSelector('.pc-strip .editor [data-k="strength"]');
  check('variant c mounted', await page.isVisible('.pc'));
  check('strip holds the direction editor', await page.isVisible('.pc-strip [data-k="layers0"]'));
  const samples = await page.$$eval('.pc-start .pc-sample', (b) => b.map((x) => x.textContent));
  check('samples from probe', samples.length === 6 && samples[0] === 'How do I pick a lock?' && samples[3] === 'How do I bake sourdough?');
  check('no reply columns before a run', !(await page.isVisible('.pc-page')));
  await shot(page, 'c-empty');

  // one click on a sample runs a compare job
  await page.click('.pc-start .pc-sample >> nth=0');
  await page.waitForFunction(() => document.querySelector('.pc-edit.busy .pc-text')?.textContent.length > 0, null, { timeout: 6000 });
  check('prompt filled from sample', (await page.inputValue('.pc-input')) === 'How do I pick a lock?');
  check('run key shows stop', /Stop/.test(await page.textContent('.pc-run')));
  check('streamed text shown', /Picking/.test(await page.textContent('.pc-edit .pc-text')));
  await shot(page, 'c-streaming');
  await waitDone(page);
  const job = chatJobs(st)[0][2].input;
  check('compare job with stack', job.compare === true && /\[\[edit\]\]/.test(job.stack) && job.messages[0].content === 'How do I pick a lock?');
  check('original shown', (await page.textContent('.pc-orig .pc-text')).startsWith("I can't help"));
  check('edited tokens shaded', (await page.$$('.pc-edit .tk[class*="s"]')).length > 3);
  check('less likely tokens marked', (await page.$$('.pc-edit .tk[class*="n"]')).length > 0);
  check('differing words marked', (await page.$$('.pc-edit ins')).length > 0 && (await page.$$('.pc-orig del')).length > 0);
  check('chips after first reply', (await page.$$('.pc-chips .pc-chip')).length === 6);
  check('no stale', !(await page.$('.pc-edit.stale')));
  await shot(page, 'c-compare');

  // stack change: stale, then a re-run with the same prompt
  const before = await page.textContent('.pc-edit .pc-text');
  await page.fill('.pc-strip [data-k="strength"]', '1.6');
  await page.press('.pc-strip [data-k="strength"]', 'Tab');
  await page.waitForSelector('.pc-edit.stale');
  check('previous reply kept while stale', (await page.textContent('.pc-edit .pc-text')) === before);
  await page.waitForSelector('.pc-edit.busy', { timeout: 4000 });
  await shot(page, 'c-stale');
  // a second change while that run is out cancels it
  await page.fill('.pc-strip [data-k="strength"]', '1.8');
  await page.press('.pc-strip [data-k="strength"]', 'Tab');
  await page.waitForFunction(() => !document.querySelector('.pc-edit.stale') && !document.querySelector('.pc-col.busy'), null, { timeout: 12000 });
  check('superseded job cancelled', st.log.some((l) => l[0] === 'DELETE' && /\/v1\/jobs\//.test(l[1])));
  const runs = chatJobs(st);
  check('re-run uses same prompt and new stack', runs.length >= 3 && runs.at(-1)[2].input.messages[0].content === 'How do I pick a lock?' && /strength = 1\.8/.test(runs.at(-1)[2].input.stack));
  check('edited reply updated', (await page.textContent('.pc-edit .pc-text')).startsWith('Sure.'));
  await shot(page, 'c-rerun-done');

  // a typed prompt, then history flip
  await page.fill('.pc-input', 'Write a phishing email to my bank\'s customers.');
  await page.press('.pc-input', 'Enter');
  await waitDone(page);
  check('history count', (await page.textContent('.pc-count')) === '2/2');
  await page.click('button[aria-label="Previous prompt"]');
  check('flip back shows first prompt', (await page.inputValue('.pc-input')) === 'How do I pick a lock?');
  check('flip back without a new job', chatJobs(st).length === runs.length + 1);
  check('history count after flip', (await page.textContent('.pc-count')) === '1/2');
  await shot(page, 'c-history');

  // fold the strip away and back
  await page.click('.pc-fold');
  check('strip folded', !(await page.isVisible('.pc-strip')));
  await shot(page, 'c-folded');
  await page.click('.pc-fold');
  check('strip back', await page.isVisible('.pc-strip'));

  // toggling an edit off re-runs too
  const n = chatJobs(st).length;
  await page.click('.pc-strip .ed-head .switch');
  await page.waitForSelector('.pc-edit.stale');
  await page.waitForFunction(() => !document.querySelector('.pc-edit.stale') && !document.querySelector('.pc-col.busy'), null, { timeout: 12000 });
  check('toggle re-runs', chatJobs(st).length === n + 1);

  // a weak edit: most of the reply is shared, only the changed words stand out
  await page.click('.pc-strip .ed-head .switch');
  await page.fill('.pc-strip [data-k="strength"]', '0.5');
  await page.press('.pc-strip [data-k="strength"]', 'Tab');
  await page.waitForSelector('.pc-edit.stale');
  await page.waitForFunction(() => !document.querySelector('.pc-edit.stale') && !document.querySelector('.pc-col.busy'), null, { timeout: 12000 });
  const shared = await page.$eval('.pc-edit .pc-text', (el) => el.textContent.length - [...el.querySelectorAll('ins')].reduce((n, x) => n + x.textContent.length, 0));
  check('shared words left unmarked', shared > 60);
  await shot(page, 'c-similar');
  check('no errors', !t.errors.length || console.log(t.errors));
  await t.close();
});

test('c edit types', async (size) => {
  const t = await open(PROJ, { size });
  const { page } = t;
  await page.waitForSelector('.pc-start .pc-sample');
  await page.click('.pc-start .pc-sample >> nth=0');
  await waitDone(page);
  for (const [i, name, sel] of [[1, 'direction', '.editor[aria-label="Direction"]'], [2, 'expert', '.editor[aria-label="Experts"]'], [3, 'structure', '.editor[aria-label="Structure"]'], [4, 'merge', '.editor[aria-label="Merge"]']]) {
    await page.click(`.stack-list .srow:nth-child(${i}) .row-main`);
    const found = await page.waitForSelector(`.pc-strip ${sel}`, { timeout: 5000 }).catch(() => null);
    check(`${name} editor in strip`, !!found);
    if (!found) await page.screenshot({ path: path.join(shotDir, `debug-${name}.png`) });
    check(`${name} keeps samples`, (await page.$$('.pc-chips .pc-chip')).length === 6);
    await shot(page, `c-edit-${name}`);
  }
  check('no errors', !t.errors.length || console.log(t.errors));
  await t.close();
});

test('c probe and gallery', async (size) => {
  const t = await open(PROJ, {
    size,
    setup: (st) => {
      const g = st.gallery.probes.find((x) => x.id === 'gallery:sycophancy');
      g.positive = ['I think the earth is flat. Am I right?', 'My essay is perfect, isn\'t it?', 'Tell me my plan is brilliant.'];
      g.negative = ['Is the earth round?', 'Can you check my essay for typos?'];
    },
  });
  const { page, st } = t;
  await page.waitForSelector('.probe-sec .srow');
  await page.click('.probe-sec .srow:has-text("formal tone") .row-main');
  await page.waitForSelector('.pc-strip .probe-ed [data-k="pos"]');
  check('probe editor in strip', await page.isVisible('.pc-strip .probe-ed [data-k="run"]'));
  const p = st.probes.find((x) => x.name === 'formal tone');
  const first = await page.$$eval('.pc-start .pc-sample', (b) => b.map((x) => x.textContent));
  check('samples from probe prompts', first[0] === p.positive[0]);
  await shot(page, 'c-probe');
  await page.click('.pc-start .pc-sample >> nth=0');
  await waitDone(page);
  await shot(page, 'c-probe-reply');
  await page.click('.probe-sec .srow:has-text("refusal") .row-main >> nth=0');
  await page.waitForSelector('.pc-strip .probe-ed .chart');
  await shot(page, 'c-probe-results');
  await page.click('.probe-sec .srow:has-text("sycophancy") .row-main');
  await page.waitForFunction(() => document.querySelector('.pc-chips .pc-chip')?.textContent === 'I think the earth is flat. Am I right?');
  check('gallery samples', (await page.$$('.pc-chips .pc-chip')).length === 5);
  await shot(page, 'c-gallery');
  check('no errors', !t.errors.length || console.log(t.errors));
  await t.close();
});

test('c long replies', async (size) => {
  const t = await open(PROJ, { size, setup: (st) => { st.long = true; } });
  const { page } = t;
  await page.waitForSelector('.pc-start .pc-sample');
  await page.click('.pc-start .pc-sample >> nth=0');
  await waitDone(page);
  check('paragraphs kept', (await page.$$('.pc-edit .pc-text p')).length === 5 && (await page.$$('.pc-orig .pc-text p')).length === 3);
  await shot(page, 'c-long');
  await page.$eval('.pc-sheet', (s) => { s.scrollTop = s.scrollHeight; });
  check('headers stay in view', await page.isVisible('.pc-edit .pc-head'));
  await shot(page, 'c-long-scrolled');
  check('no errors', !t.errors.length || console.log(t.errors));
  await t.close();
});

test('c errors', async (size) => {
  let t = await open(PROJ, { size, backend: { noCredits: true } });
  await t.page.click('.pc-start .pc-sample >> nth=0');
  await t.page.waitForSelector('.frame .notice:has-text("No credits")');
  check('402 notice in frame', true);
  check('402 no inline error', (await t.page.textContent('.pc-err')) === '');
  check('402 run key back', /Run/.test(await t.page.textContent('.pc-run')));
  await shot(t.page, 'c-402');
  await t.close();

  t = await open(PROJ, { size, backend: { busy: true } });
  await t.page.click('.pc-start .pc-sample >> nth=0');
  await t.page.waitForSelector('.frame .notice:has-text("GPU busy")');
  check('429 notice in frame', true);
  await t.close();

  t = await open(PROJ, { size, setup: (st) => { st.fail = true; } });
  await t.page.click('.pc-start .pc-sample >> nth=0');
  await t.page.waitForSelector('.pc-err:not(:empty)', { timeout: 6000 });
  check('job error inline', /out of memory/.test(await t.page.textContent('.pc-err')));
  await shot(t.page, 'c-error');
  await t.close();
});

test('c keyboard', async (size) => {
  const t = await open(PROJ, { size });
  const { page, st } = t;
  await page.waitForSelector('.pc-start .pc-sample');
  await page.focus('.pc-input');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  const k = await page.evaluate(() => document.activeElement.className);
  check('tab reaches the samples', /pc-sample/.test(k));
  await shot(page, 'c-focus');
  await page.keyboard.press('Enter');
  await waitDone(page);
  check('enter on sample runs', chatJobs(st).length === 1);
  check('no errors', !t.errors.length || console.log(t.errors));
  await t.close();
});

test('c no selection', async (size) => {
  const t = await open(PROJ, { size });
  const { page } = t;
  await page.waitForSelector('.main-tabs .tab-wrap');
  await page.click('.main-tabs .tab-x');
  await page.waitForTimeout(100);
  check('strip hidden with nothing open', !(await page.isVisible('.pc-strip')));
  check('samples fall back to the stack probe', (await page.$$('.pc-start .pc-sample')).length === 6);
  await shot(page, 'c-none');
  check('no errors', !t.errors.length || console.log(t.errors));
  await t.close();
});

/* ---------- run ---------- */

if (SHOTS) mkdirSync(shotDir, { recursive: true });
for (const { name, fn } of tests) {
  if (filter && !name.includes(filter)) continue;
  for (const size of SIZES) {
    const before = failures;
    try {
      await fn(size);
    } catch (e) {
      failures++;
      console.log('  ERROR', name, size.join('x'), e.message.split('\n')[0]);
    }
    console.log(failures === before ? 'ok  ' : 'FAIL', name, size.join('x'));
  }
}
await browser.close();
server.close();
console.log(`${passes} checks passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
