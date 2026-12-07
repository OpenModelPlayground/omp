// Faint, static drawings from the product's own pictures, set behind empty areas.
const NS = 'http://www.w3.org/2000/svg';
const N = 24;

function s(tag, attrs = {}) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

const f = (x) => Math.round(x * 10) / 10;
const tent = (l, lo, hi, peak) => (l < lo || l > hi ? 0 : l <= peak ? (l - lo + 1) / (peak - lo + 1) : (hi + 1 - l) / (hi + 1 - peak));
const bell = (x, c, w) => Math.exp(-((x - c) ** 2) / (2 * w * w));

// Two humps per layer, stacked as a ridgeline; they part where an edit acts.
function ridge(svg) {
  const W = 520, rows = 14, pitch = 15, lift = 44, top = lift * 1.15 + 4, H = top + rows * pitch + 2;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  for (let r = 0; r < rows; r++) {
    const y = top + r * pitch;
    const sep = 0.1 + 0.9 * tent(r, 3, 12, 8);
    const c0 = 214 - sep * 30, c1 = 214 + sep * 150;
    let d = `M0 ${y}`;
    for (let x = 0; x <= W; x += 4) d += `L${x} ${f(y - lift * Math.max(bell(x, c0, 30), 0.85 * bell(x, c1, 28)))}`;
    svg.append(s('path', { d: d + `L${W} ${y + pitch}L0 ${y + pitch}Z`, class: 'm-fill' }));
    svg.append(s('path', { d, class: 'm-line' }));
  }
}

// The layer axis laid across, with edits as lanes along it whose width follows their weight.
function lanes(svg) {
  const cw = 12, W = N * cw + 3 * 6, H = 132;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  const xOf = (l) => l * cw + Math.floor(l / 6) * 6;
  for (let l = 0; l < N; l++) svg.append(s('rect', { x: xOf(l) + 0.5, y: 0.5, width: cw - 4, height: H - 1, class: 'm-slab' }));
  for (const [y, lo, hi, pk] of [[34, 8, 14, 11], [72, 0, 23, 12], [104, 12, 12, 12]]) {
    let top = '', bot = '';
    for (let l = lo; l <= hi; l++) {
      const w = 3 + 9 * tent(l, lo, hi, pk);
      top += `${top ? 'L' : 'M'}${xOf(l)} ${f(y - w)}L${xOf(l) + cw - 4} ${f(y - w)}`;
      bot = `L${xOf(l) + cw - 4} ${f(y + w)}L${xOf(l)} ${f(y + w)}` + bot;
    }
    svg.append(s('path', { d: top + bot + 'Z', class: 'm-lane' }));
  }
}

// The layer scale: one cell per layer, the touched ones set, a weight trace above.
function strip(svg) {
  const cw = 14, W = N * cw, H = 64;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  let d = '';
  for (let l = 0; l < N; l++) {
    const on = l >= 7 && l <= 15;
    svg.append(s('rect', { x: l * cw + 1, y: H - 14, width: cw - 2, height: 12, class: on ? 'm-on' : 'm-slab' }));
    d += `${d ? 'L' : 'M'}${l * cw + cw / 2} ${f(H - 22 - 34 * tent(l, 7, 15, 11))}`;
  }
  svg.append(s('path', { d, class: 'm-line' }));
}

const KINDS = { ridge, lanes, strip };

export function markArt(kind, cls = '') {
  const svg = s('svg', { class: `mark-art ${kind} ${cls}`.trim(), 'aria-hidden': 'true', focusable: 'false', preserveAspectRatio: 'xMidYMax meet' });
  KINDS[kind](svg);
  return svg;
}
