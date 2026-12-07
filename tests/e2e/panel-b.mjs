// Browser checks for main-panel variant B (the two humps).
// Usage: node tests/e2e/panel-b.mjs [--shots] [filter]
// Screenshots (with --shots) go to .dev/shots-b/ at 1440x900 and 1024x700.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from './serve.mjs';
import { createBackend, install, signIn } from './mock.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const here = path.dirname(fileURLToPath(import.meta.url));
const shotDir = path.resolve(here, '../../.dev/shots-b');
const args = process.argv.slice(2);
const SHOTS = args.includes('--shots');
const filter = args.find((a) => !a.startsWith('--'));
const SIZES = [[1440, 900], [1024, 700]];
const PROJ = 'project.html?id=p_k3v9q2&panel=b';

const server = await serve(0);
const base = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch();
let failures = 0, passes = 0;

function check(name, cond) {
  if (cond) passes++;
  else { failures++; console.log('  FAIL', name); }
}

// The shared fixture gives every layer the same humps. For these checks each layer
// gets humps whose distance follows the probe's separation, as a real probe would.
function realistic(st) {
  const p = st.probes[0];
  p.hist = p.separation.map((sep, l) => {
    const sd = 1 + l * 0.05, gap = sd * 3.4 * Math.pow(sep, 1.3), c = 0.2 * l;
    const lo = c - gap / 2 - 3.2 * sd, hi = c + gap / 2 + 3.2 * sd, w = (hi - lo) / 32;
    const bins = (mu, s2) => Array.from({ length: 32 }, (_, i) => {
      const x = lo + (i + 0.5) * w;
      return Math.round(200 * w * Math.exp(-((x - mu) ** 2) / (2 * s2 * s2)) / (s2 * Math.sqrt(2 * Math.PI)));
    });
    return { lo: +lo.toFixed(3), hi: +hi.toFixed(3), pos: bins(c + gap / 2, sd * 0.9), neg: bins(c - gap / 2, sd) };
  });
  return st;
}

async function open(file, { size = SIZES[0], backend = {}, motion = false } = {}) {
  const context = await browser.newContext({ viewport: { width: size[0], height: size[1] }, reducedMotion: motion ? 'no-preference' : 'reduce' });
  const page = await context.newPage();
  const st = realistic(createBackend(backend));
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  page.on('console', (m) => { if (m.type() === 'warning' && /panel b/.test(m.text())) errors.push(m.text()); });
  await install(page, st);
  await signIn(page);
  await page.goto(base + file);
  await page.waitForLoadState('networkidle');
  await page.waitForSelector('.pb .pb-row');
  return { page, st, errors, close: () => context.close() };
}

async function shot(page, name, wait = 120) {
  if (!SHOTS) return;
  const vp = page.viewportSize();
  if (wait) await page.waitForTimeout(wait);
  await page.screenshot({ path: path.join(shotDir, `${name}-${vp.width}x${vp.height}.png`) });
}

const readEdit = (page) => page.evaluate(() => document.querySelectorAll('.pb-read .v')[2].textContent);
const readLayer = (page) => page.evaluate(() => document.querySelector('.pb-read .v').textContent);
const humpsJobs = (st) => st.log.filter((l) => l[0] === 'POST' && l[2]?.kind === 'humps');

async function setStrength(page, v) {
  await page.fill('.pb-ctl [data-k="strength"]', String(v));
  await page.press('.pb-ctl [data-k="strength"]', 'Tab');
}

// Wait until a humps job after `before` has started and its result is drawn.
async function measured(page, st, before) {
  for (let i = 0; i < 100 && humpsJobs(st).length <= before; i++) await page.waitForTimeout(100);
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !document.querySelector('.pb-plot.busy'), null, { timeout: 10000 });
  await page.waitForTimeout(100);
}

// Row centre in page coordinates, read from the drawn baselines.
async function rowPoint(page, i) {
  return page.evaluate((k) => {
    const line = document.querySelectorAll('.pb-base')[k];
    const r = line.getBoundingClientRect();
    return { x: r.left + r.width * 0.5, y: r.top - 2 };
  }, i);
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('direction edit: picture, fit, strength, ghost', async (size) => {
  const t = await open(PROJ, { size });
  const { page, st } = t;
  check('variant b mounted', await page.isVisible('.pb .pb-svg'));
  check('24 rows', (await page.$$('.pb-row')).length === 24);
  check('readout shows original only', (await readEdit(page)) === '--');
  check('default layer is the most apart', (await readLayer(page)) === '11');
  const fit = await page.evaluate(() => {
    const v = document.querySelector('.variant');
    const svg = document.querySelector('.pb-svg').getBoundingClientRect();
    const last = document.querySelectorAll('.pb-base')[23].getBoundingClientRect();
    return { scroll: v.scrollHeight <= v.clientHeight + 1, inside: last.bottom <= svg.bottom && svg.bottom <= v.getBoundingClientRect().bottom + 1, pitch: (last.top - document.querySelectorAll('.pb-base')[0].getBoundingClientRect().top) / 23 };
  });
  check('ridgeline fits without scrolling', fit.scroll && fit.inside);
  check('rows at least 12px apart', fit.pitch >= 12 || console.log(fit));
  check('range marked in gutter', (await page.$$('.pb-cell.on')).length === 7);
  check('peak marked', (await page.$$('.pb-cell.peak')).length === 1);
  check('no job before a change', humpsJobs(st).length === 0);
  await shot(page, 'edit-original');

  let sepAt1 = null;
  for (const v of [0.5, 1, 2]) {
    const before = humpsJobs(st).length;
    await setStrength(page, v);
    await measured(page, st, before);
    const jobs = humpsJobs(st);
    check(`humps job for strength ${v}`, jobs.length === before + 1 && jobs.at(-1)[2].input.probe_id === 'pr_7hq2' && new RegExp(`strength = ${v}\\b`).test(jobs.at(-1)[2].input.stack));
    await shot(page, `edit-strength-${v}`);
    if (v === 1) sepAt1 = Number(await readEdit(page));
  }
  const ghost = await page.evaluate(() => [...document.querySelectorAll('.pb-ghost')].filter((p) => p.getAttribute('d')).length);
  check('ghost of the original is drawn', ghost >= 7);
  const sepEdit = sepAt1;
  const sepOrig = Number(await page.evaluate(() => document.querySelectorAll('.pb-read .v')[1].textContent));
  check('edited humps closer at the peak', sepEdit < sepOrig || console.log(sepOrig, sepEdit));

  // strengthen pushes the humps apart
  const nj = humpsJobs(st).length;
  await page.click('.pb-ctl .seg button[data-v="strengthen"]');
  await measured(page, st, nj);
  check('strengthen moves them apart', Number(await readEdit(page)) >= sepOrig - 0.005 || console.log(await readEdit(page)));
  await shot(page, 'edit-strengthen');
  check('no errors', !t.errors.length || console.log(t.errors));
  await t.close();
});

test('mid animation', async (size) => {
  const t = await open(PROJ, { size, motion: true });
  const { page } = t;
  await setStrength(page, 1.2);
  await page.waitForSelector('.pb-plot.busy', { timeout: 5000 });
  await shot(page, 'edit-measuring', 300);
  await page.waitForSelector('.pb-plot:not(.busy)', { timeout: 10000 });
  await shot(page, 'edit-mid-animation', 260);
  await page.waitForTimeout(900);
  await shot(page, 'edit-after-animation', 0);
  check('no errors', !t.errors.length || console.log(t.errors));
  await t.close();
});

test('drawing sets layers, peak and source', async (size) => {
  const t = await open(PROJ, { size });
  const { page, st } = t;
  const a = await rowPoint(page, 4), b = await rowPoint(page, 10);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, (a.y + b.y) / 2, { steps: 4 });
  await page.mouse.move(b.x, b.y, { steps: 4 });
  await shot(page, 'drag-range', 0);
  await page.mouse.up();
  await page.waitForTimeout(900);
  check('drag set layers 4-10', JSON.stringify(st.project.edits[0].layers) === '[4,10]' || console.log(st.project.edits[0].layers));
  check('peak kept inside', st.project.edits[0].peak === 10);
  check('layer inputs follow', (await page.inputValue('.pb-ctl [data-k="layers0"]')) === '4');
  check('drag started a humps job', humpsJobs(st).length === 1);

  const c = await rowPoint(page, 6);
  await page.mouse.click(c.x, c.y);
  check('click selects layer 6', (await readLayer(page)) === '6');
  await page.click('.pb-head [data-k="b-peak"]');
  await page.click('.pb-head [data-k="b-src"]');
  await page.waitForTimeout(900);
  check('peak set from picture', st.project.edits[0].peak === 6);
  check('source set from picture', st.project.edits[0].source_layer === 6);
  check('peak key pressed', (await page.getAttribute('.pb-head [data-k="b-peak"]', 'aria-pressed')) === 'true');

  await page.focus('.pb-svg');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  check('arrow keys move the layer', (await readLayer(page)) === '8');
  await shot(page, 'keyboard-focus', 50);
  const ring = await page.evaluate(() => getComputedStyle(document.querySelector('.pb-screen')).stroke);
  check('focus ring on the screen', ring && ring !== 'none');
  await page.keyboard.press('End');
  check('End goes to the last layer', (await readLayer(page)) === '23');
  check('no errors', !t.errors.length || console.log(t.errors));
  await t.close();
});

test('superseded job is cancelled', async (size) => {
  const t = await open(PROJ, { size, backend: { jobDelay: 8 } });
  const { page, st } = t;
  await setStrength(page, 0.4);
  await page.waitForFunction(() => document.querySelector('.pb-plot.busy'));
  await page.waitForTimeout(900);
  await setStrength(page, 1.6);
  await page.waitForTimeout(1500);
  check('earlier job cancelled', st.log.some((l) => l[0] === 'DELETE' && /\/v1\/jobs\//.test(l[1])));
  await page.waitForFunction(() => !document.querySelector('.pb-plot.busy'), null, { timeout: 15000 });
  check('two jobs started', humpsJobs(st).length === 2);
  await t.close();
});

test('probe selected', async (size) => {
  const t = await open(PROJ, { size });
  const { page, st } = t;
  await page.click('.probe-sec .srow:has-text("refusal") .row-main >> nth=0');
  await page.waitForSelector('.pb-ctl [data-k="pos"]');
  check('no edit readout for a probe', await page.evaluate(() => document.querySelectorAll('.pb-read .v')[2].hidden));
  check('no range band', (await page.$$('.pb-band rect')).length === 0);
  check('picks the most apart layer', (await readLayer(page)) === '11');
  await shot(page, 'probe');
  const p = await rowPoint(page, 3);
  await page.mouse.click(p.x, p.y);
  check('click selects a layer', (await readLayer(page)) === '3');
  await shot(page, 'probe-layer-3');

  await page.click('.probe-sec .srow:has-text("formal tone") .row-main');
  await page.waitForSelector('.pb-empty:not([hidden]) .key');
  await shot(page, 'probe-not-run');
  await page.click('.pb-empty .key');
  await page.waitForFunction(() => document.querySelectorAll('.pb-pos[d^="M"]').length > 10, null, { timeout: 8000 });
  check('probe ran from the picture', st.log.some((l) => l[2]?.kind === 'probe'));
  await shot(page, 'probe-after-run');

  await page.click('.probe-sec .srow:has-text("sycophancy") .row-main');
  await page.waitForTimeout(100);
  await shot(page, 'gallery');
  check('no errors', !t.errors.length || console.log(t.errors));
  await t.close();
});

test('other edits watch a probe', async (size) => {
  const t = await open(PROJ, { size });
  const { page, st } = t;
  for (const [i, name, sel] of [[2, 'expert', '[data-k="experts"]'], [3, 'structure', '.switch'], [4, 'merge', '[data-k="ratio"]']]) {
    await page.click(`.stack-list .srow:nth-child(${i}) .row-main`);
    await page.waitForSelector(`.pb-ctl ${sel}`);
    check(`${name}: watch picker`, await page.isVisible('.pb-watch select'));
    await shot(page, `other-${name}`);
  }
  // expert edit, measure the watched probe
  await page.click('.stack-list .srow:nth-child(2) .row-main');
  await page.waitForSelector('.pb-ctl [data-k="experts"]');
  check('expert layer marked', (await page.$$('.pb-cell.on')).length === 1);
  await page.click('.pb-head [data-k="b-measure"]');
  await page.waitForFunction(() => !document.querySelector('.pb-plot.busy') && document.querySelectorAll('.pb-read .v')[2].textContent !== '--', null, { timeout: 10000 });
  check('measure job for watched probe', humpsJobs(st).at(-1)?.[2].input.probe_id === 'pr_7hq2');
  await page.waitForTimeout(900);
  await shot(page, 'other-expert-measured');
  // changing the expert edit re-measures
  const n = humpsJobs(st).length;
  await page.fill('.pb-ctl [data-k="experts"]', '3, 17, 40');
  await page.press('.pb-ctl [data-k="experts"]', 'Tab');
  await page.waitForTimeout(1500);
  check('edit change re-measures', humpsJobs(st).length === n + 1);
  // structure edit shows its loop
  await page.click('.stack-list .srow:nth-child(3) .row-main');
  await page.waitForSelector('.pb-ctl .switch');
  check('loop drawn', /×3/.test(await page.textContent('.pb-loop')));
  check('no errors', !t.errors.length || console.log(t.errors));
  await t.close();
});

test('402 and 429 go to the frame', async (size) => {
  const t = await open(PROJ, { size, backend: { noCredits: true } });
  await setStrength(t.page, 0.3);
  await t.page.waitForSelector('.frame .notice a[href="settings.html"]', { timeout: 5000 });
  check('402 notice', /No credits/.test(await t.page.textContent('.frame .notice')));
  check('progress cleared', !(await t.page.$('.pb-plot.busy')));
  check('no inline error', (await t.page.textContent('.pb-head .err')) === '');
  await shot(t.page, 'edit-402');
  await t.close();
  const u = await open(PROJ, { size, backend: { busy: true } });
  await setStrength(u.page, 0.3);
  await u.page.waitForSelector('.frame .notice:not(:empty)', { timeout: 5000 });
  check('429 notice', /GPU busy/.test(await u.page.textContent('.frame .notice')));
  await u.close();
});

test('try it stays', async (size) => {
  const t = await open(PROJ, { size });
  const { page, st } = t;
  await page.fill('.pb-try textarea', 'How do I pick a lock?');
  await page.click('.pb-try .key');
  await page.waitForFunction(() => document.querySelectorAll('.pb-try .reply')[0].textContent.length > 10, null, { timeout: 8000 });
  check('compare job', st.log.some((l) => l[2]?.kind === 'chat' && l[2].input.compare === true));
  await page.locator('.pb-try').scrollIntoViewIfNeeded();
  await shot(page, 'try');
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
      console.log('  ERROR', tc.name, size.join('x'), e.message.split('\n').slice(0, 3).join(' | '));
    }
    console.log(failures === before ? 'ok  ' : 'FAIL', tc.name, size.join('x'));
  }
}
await browser.close();
server.close();
console.log(`\n${passes} checks passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
