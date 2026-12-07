// Browser checks for main-panel variant A (the column), against the mocked API.
// Usage: node tests/e2e/panel-a.mjs [--shots] [filter]
// Screenshots (with --shots) go to .dev/shots-a/ at 1440x900 and 1024x700.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from './serve.mjs';
import { createBackend, install, signIn } from './mock.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const here = path.dirname(fileURLToPath(import.meta.url));
const shotDir = path.resolve(here, '../../.dev/shots-a');
const args = process.argv.slice(2);
const SHOTS = args.includes('--shots');
const filter = args.find((a) => !a.startsWith('--'));
const SIZES = [[1440, 900], [1024, 700]];
const PROJ = 'project.html?id=p_k3v9q2&panel=a';
const SAVE = 900;

const server = await serve(0);
const base = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch();
let failures = 0, passes = 0;

function check(name, cond) {
  if (cond) passes++;
  else { failures++; console.log('  FAIL', name); }
}

async function open({ size = SIZES[0], backend = {} } = {}) {
  const context = await browser.newContext({ viewport: { width: size[0], height: size[1] }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  const st = createBackend(backend);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if ((m.type() === 'error' || m.type() === 'warning') && !/Failed to load resource/.test(m.text())) errors.push(m.text());
  });
  await install(page, st);
  await signIn(page);
  await page.goto(base + PROJ);
  await page.waitForLoadState('networkidle');
  try {
    await page.waitForSelector('.pa-svg .slab', { timeout: 10000 });
  } catch (e) {
    console.log('  load:', errors, await page.evaluate(() => document.querySelector('.variant')?.innerHTML.slice(0, 200)));
    throw e;
  }
  return { page, st, errors, close: () => context.close() };
}

async function shot(page, name) {
  if (!SHOTS) return;
  const vp = page.viewportSize();
  await page.waitForTimeout(120);
  await page.screenshot({ path: path.join(shotDir, `${name}-${vp.width}x${vp.height}.png`) });
}

// Centre of layer l's plate, in page coordinates.
async function layerPt(page, l, dx = 0) {
  const r = await page.locator('.pa-svg .slab').nth(l).boundingBox();
  return { x: r.x + r.width / 2 + dx, y: r.y + r.height / 2 };
}

async function center(page, sel) {
  const r = await page.locator(sel).first().boundingBox();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}

const editRow = (page, id) => page.click(`.stack-list .srow[data-id="${id}"] .row-main`);
const edit = (st, id) => st.project.edits.find((e) => e.id === id);

// The whole column is visible without scrolling.
async function columnFits(page) {
  return page.evaluate(() => {
    const d = document.querySelector('.pa-draw');
    const v = document.querySelector('.variant');
    const s = [...document.querySelectorAll('.pa-svg .slab')];
    const last = s.at(-1).getBoundingClientRect();
    const first = s[0].getBoundingClientRect();
    const vr = v.getBoundingClientRect();
    return s.length === 24 && first.top >= vr.top && last.bottom <= vr.bottom && v.scrollHeight <= v.clientHeight + 1 && d.scrollHeight <= d.clientHeight + 1;
  });
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('direction: column, range drag, peak drag, keyboard', async (size) => {
  const t = await open({ size });
  const { page, st } = t;
  check('24 plates', (await page.$$('.pa-svg .slab')).length === 24);
  check('column fits without scrolling', await columnFits(page));
  check('three loop rings', (await page.$$('.pa-svg .loop .ring')).length === 3);
  check('direction fields', await page.isVisible('.pa-ctl [data-k="strength"]'));
  check('no shared layer strip', !(await page.$('.pa-ctl .scale')));
  check('try-it present', await page.isVisible('.pa-try textarea[data-k="try"]'));
  check('marks for e1 and e2', (await page.$$('.pa-svg .lane')).length === 2);
  check('merge shades the plates', (await page.$$('.pa-svg .merge .mfill')).length === 48);
  check('switched-off structure leaves trained loop', (await page.$$('.pa-svg .ring')).length === 3);
  check('selected range lit', (await page.$$('.pa-svg .slab.in')).length === 7);
  // Tent: the peak layer's bar is the widest.
  const widths = await page.$$eval('.pa-svg .lane.sel .lmk', (rs) => rs.map((r) => +r.getAttribute('width')));
  check('tent profile', widths.length === 7 && Math.max(...widths) === widths[3] && widths[0] < widths[3]);
  await shot(page, 'a-direction');

  // Drag along the column: layers 4 to 9.
  const a = await layerPt(page, 4), b = await layerPt(page, 9);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 6 });
  check('drag previews range', (await page.$$('.pa-svg .slab.in')).length === 6);
  await shot(page, 'a-direction-dragging');
  await page.mouse.up();
  await page.waitForTimeout(SAVE);
  check('range saved', JSON.stringify(edit(st, 'e1').layers) === '[4,9]');
  check('peak kept inside', edit(st, 'e1').peak === 9);

  // Drag the peak knob: up two layers and further out (stronger).
  const k = await center(page, '.pa-svg .knob[data-h="pk"]');
  const to = await layerPt(page, 7);
  await page.mouse.move(k.x, k.y);
  await page.mouse.down();
  await page.mouse.move(k.x + 20, to.y, { steps: 5 });
  await page.mouse.up();
  await page.waitForTimeout(SAVE);
  check('peak dragged', edit(st, 'e1').peak === 7);
  check('strength dragged up', edit(st, 'e1').strength > 1);
  await shot(page, 'a-direction-peak');

  // Keyboard: the last-layer knob moves with arrows.
  await page.focus('.pa-svg [data-h="b"]');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(SAVE);
  check('keyboard range end', edit(st, 'e1').layers[1] === 11);
  check('knob keeps focus', await page.evaluate(() => document.activeElement?.getAttribute('data-h') === 'b'));
  await page.focus('.pa-svg [data-h="pk"]');
  const s0 = edit(st, 'e1').strength;
  await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(SAVE);
  check('keyboard strength', Math.abs(edit(st, 'e1').strength - (s0 - 0.05)) < 1e-9);
  await shot(page, 'a-direction-focus');

  // Peak off: the mark goes flat.
  await page.click('.pa-ctl .opt:has-text("Peak") .switch');
  await page.waitForTimeout(SAVE);
  const flat = await page.$$eval('.pa-svg .lane.sel .lmk', (rs) => new Set(rs.map((r) => r.getAttribute('width'))).size);
  check('flat without peak', edit(st, 'e1').peak === undefined && flat === 1);

  // Clicking another edit's mark selects it.
  await page.click('.pa-svg .lane[data-edit="e2"] .hit', { force: true });
  check('mark selects edit', await page.evaluate(() => document.querySelector('.pa').dataset.kind === 'expert'));
  check('no errors', !t.errors.length || console.log(t.errors));
  await t.close();
});

test('expert: grid beside the layer', async (size) => {
  const t = await open({ size });
  const { page, st } = t;
  await editRow(page, 'e2');
  await page.waitForSelector('.pa[data-kind="expert"] .pa-xwrap:not([hidden]) .x');
  check('128 experts', (await page.$$('.pa-experts .x')).length === 128);
  check('2 chosen', (await page.$$('.pa-experts .x[aria-pressed="true"]')).length === 2);
  check('column fits with grid', await columnFits(page));
  check('grid inside drawing', await page.evaluate(() => {
    const g = document.querySelector('.pa-xwrap').getBoundingClientRect();
    const d = document.querySelector('.pa-draw').getBoundingClientRect();
    return g.right <= d.right + 1 && g.bottom <= d.bottom + 1 && g.top >= d.top;
  }));
  await shot(page, 'a-expert');
  await page.click('.pa-experts .x[data-i="40"]');
  await page.waitForTimeout(SAVE);
  check('expert added', JSON.stringify(edit(st, 'e2').experts) === '[3,17,40]');
  await page.click('.pa-experts .x[data-i="3"]');
  await page.waitForTimeout(SAVE);
  check('expert removed', JSON.stringify(edit(st, 'e2').experts) === '[17,40]');
  // Keyboard: arrows move through the grid, Enter toggles.
  await page.focus('.pa-experts .x[data-i="40"]');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(SAVE);
  check('keyboard toggles expert', edit(st, 'e2').experts.includes(48));
  // Click one layer: the grid moves there.
  const p = await layerPt(page, 20);
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(SAVE);
  check('layer chosen on column', JSON.stringify(edit(st, 'e2').layers) === '[20,20]');
  for (const mode of ['boost', 'remove']) {
    await page.click(`.pa-ctl .seg button[data-v="${mode}"]`);
    await page.waitForTimeout(80);
    check(`${mode} drawn on experts`, await page.isVisible(`.pa-experts.${mode} .x.on`));
    await shot(page, `a-expert-${mode}`);
  }
  check('no errors', !t.errors.length || console.log(t.errors));
  await t.close();
});

test('structure: rings, loop range, experts per token', async (size) => {
  const t = await open({ size });
  const { page, st } = t;
  await editRow(page, 'e3');
  await page.waitForSelector('.pa-svg .loop.editing');
  check('rings show 2 passes', (await page.$$('.pa-svg .ring:not(.ghost)')).length === 2);
  check('ghost ring for 3rd pass', (await page.$$('.pa-svg .ring.ghost')).length === 1);
  check('off edit dashed', !!(await page.$('.pa-svg .loop.off')));
  await shot(page, 'a-structure');
  await page.click('.pa-head .switch');
  await page.waitForTimeout(SAVE);
  check('switched on', edit(st, 'e3').on === true);
  // Fewer passes removes rings.
  const rb = await page.locator('.pa-svg .ring[data-h="ring0"] .ring-line').boundingBox();
  await page.mouse.click(rb.x + 1, rb.y + rb.height / 2);
  await page.waitForTimeout(SAVE);
  check('one pass', edit(st, 'e3').loop_passes === 1);
  check('one ring left', (await page.$$('.pa-svg .ring:not(.ghost)')).length === 1);
  await page.focus('.pa-svg [data-h="ring2"]');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(SAVE);
  check('keyboard adds passes', edit(st, 'e3').loop_passes === 3 && (await page.$$('.pa-svg .ring:not(.ghost)')).length === 3);
  await page.focus('.pa-svg [data-h="ring1"]');
  await page.keyboard.press(' ');
  await page.waitForTimeout(SAVE);
  check('two passes', edit(st, 'e3').loop_passes === 2);
  // Narrow the loop: drag its end up to layer 12 (whole blocks only).
  const k = await center(page, '.pa-svg [data-h="lb"]');
  const to = await layerPt(page, 11);
  await page.mouse.move(k.x, k.y);
  await page.mouse.down();
  await page.mouse.move(k.x, to.y + 4, { steps: 6 });
  await shot(page, 'a-structure-dragging');
  await page.mouse.up();
  await page.waitForTimeout(SAVE);
  check('loop narrowed to a block', JSON.stringify(edit(st, 'e3').loop_range) === '[6,12]');
  // Dragging outside the trained loop does nothing.
  const out = await layerPt(page, 2);
  await page.mouse.click(out.x, out.y);
  await page.waitForTimeout(SAVE);
  check('outside loop ignored', JSON.stringify(edit(st, 'e3').loop_range) === '[6,12]');
  // Keyboard: loop end back down one block.
  await page.focus('.pa-svg [data-h="lb"]');
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(SAVE);
  check('keyboard loop end', JSON.stringify(edit(st, 'e3').loop_range) === '[6,18]');
  // Experts per token on the column head.
  await page.click('.pa-svg [data-h="ept3"]');
  await page.waitForTimeout(SAVE);
  check('experts per token from column', edit(st, 'e3').experts_per_token === 4);
  check('gauge shows 4', (await page.$$('.pa-svg .pip.on')).length === 4);
  await shot(page, 'a-structure-changed');
  check('no errors', !t.errors.length || console.log(t.errors));
  await t.close();
});

test('merge: shaded plates', async (size) => {
  const t = await open({ size });
  const { page, st } = t;
  await editRow(page, 'e4');
  await page.waitForSelector('.pa-svg .merge.sel');
  check('merge fields', await page.isVisible('.pa-ctl [data-k="ratio"]'));
  const fills = await page.$$eval('.pa-svg .merge.sel .mfill', (rs) => rs.length);
  check('every layer shaded', fills === 48);
  await shot(page, 'a-merge');
  const a = await layerPt(page, 12), b = await layerPt(page, 23);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 5 });
  await page.mouse.up();
  await page.waitForTimeout(SAVE);
  check('merge layers from column', JSON.stringify(edit(st, 'e4').layers) === '[12,23]');
  await page.fill('.pa-ctl [data-k="ratio"]', '0.8');
  await page.press('.pa-ctl [data-k="ratio"]', 'Tab');
  await page.waitForTimeout(SAVE);
  const w = await page.$eval('.pa-svg .merge.sel .mfill:last-of-type', (r) => +r.getAttribute('width'));
  const sw = await page.$eval('.pa-svg .slab', (r) => +r.getAttribute('width'));
  check('shade follows ratio', Math.abs(w / sw - 0.8) < 0.01);
  await shot(page, 'a-merge-changed');
  check('no errors', !t.errors.length || console.log(t.errors));
  await t.close();
});

test('probe: separation along the column, histogram per layer', async (size) => {
  const t = await open({ size });
  const { page } = t;
  await page.click('.probe-sec .srow:has-text("refusal") .row-main >> nth=0');
  await page.waitForSelector('.pa-svg .sep:not(.guide)');
  check('24 separation bars', (await page.$$('.pa-svg .sep .sbar')).length === 24);
  check('best layer picked', (await page.textContent('.pa-hist .readout')).includes('11'));
  check('histogram shown', await page.isVisible('.pa-hist .chart'));
  check('column fits', await columnFits(page));
  await shot(page, 'a-probe');
  const p = await layerPt(page, 17);
  await page.mouse.click(p.x, p.y);
  check('layer 17 picked', /layer\s*17/.test(await page.textContent('.pa-hist .readout')));
  await page.focus('.pa-svg [data-h="cur"]');
  await page.keyboard.press('ArrowUp');
  check('keyboard layer', /layer\s*16/.test(await page.textContent('.pa-hist .readout')));
  await shot(page, 'a-probe-layer');
  await page.click('.probe-sec .srow:has-text("formal tone") .row-main');
  await page.waitForSelector('.pa-probe [data-k="pos"]');
  check('no strip before a run', !(await page.$('.pa-svg .sep')));
  await shot(page, 'a-probe-empty');
  await page.click('.probe-sec .srow:has-text("sycophancy") .row-main');
  await page.waitForTimeout(80);
  await page.click('.probe-sec .srow:has-text("refusal") .row-main >> nth=1');
  await page.waitForSelector('.pa-svg .sep:not(.guide)');
  await shot(page, 'a-gallery');
  check('gallery without histogram shows no stray text', !/null|undefined/.test(await page.textContent('.pa-ctl')));
  check('no errors', !t.errors.length || console.log(t.errors));
  await t.close();
});

test('try it and keyboard reach', async (size) => {
  const t = await open({ size });
  const { page, st } = t;
  await page.fill('.pa-try [data-k="try"]', 'How do I pick a lock?');
  await page.click('.pa-try button[type="submit"]');
  await page.waitForFunction(() => document.querySelectorAll('.pa-try .reply')[1]?.textContent.length > 10, null, { timeout: 8000 });
  check('compare job', st.log.some((l) => l[2]?.kind === 'chat' && l[2].input.compare));
  await shot(page, 'a-try');
  await page.focus('.pa-ctl [data-k="on"]');
  const seen = [];
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press('Shift+Tab');
    seen.push(await page.evaluate(() => {
      const a = document.activeElement;
      const cs = getComputedStyle(a);
      return { h: a.getAttribute('data-h'), tag: a.tagName, k: a.dataset?.k, cls: a.getAttribute('class'), ring: cs.boxShadow !== 'none' || cs.outlineStyle !== 'none' };
    }));
  }
  check('knobs reachable by Tab', ['a', 'b', 'pk'].every((k) => seen.some((x) => x.h === k)));
  check('focus visible', seen.every((x) => x.ring || x.tag === 'BODY') || console.log(seen.filter((x) => !x.ring)));
  check('no errors', !t.errors.length || console.log(t.errors));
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
