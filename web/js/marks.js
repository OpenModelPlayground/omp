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
  const W = 520, rows = 18, pitch = 15, H = 64 + rows * pitch, lift = 46;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  for (let r = 0; r < rows; r++) {
    const y = 56 + r * pitch;
    const sep = 0.15 + 0.85 * tent(r, 4, 15, 10);
    const c0 = 210 - sep * 30, c1 = 210 + sep * 90;
    let d = `M0 ${y}`;
    for (let x = 0; x <= W; x += 6) d += `L${x} ${f(y - lift * (0.9 * bell(x, c0, 34) + 0.75 * bell(x, c1, 30 + r)))}`;
    svg.append(s('path', { d: d + `L${W} ${y + pitch}L0 ${y + pitch}Z`, class: 'm-fill' }));
    svg.append(s('path', { d, class: 'm-line' }));
  }
}

// The layers as a column of slabs with edits as lanes running down them.
function lanes(svg) {
  const W = 168, pitch = 11, H = 24 + N * pitch + 3 * 6;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  const yOf = (l) => 12 + l * pitch + Math.floor(l / 6) * 6;
  for (let l = 0; l < N; l++) svg.append(s('rect', { x: 8, y: yOf(l), width: W - 16, height: pitch - 4, class: 'm-slab' }));
  for (const [x, lo, hi, pk] of [[44, 8, 14, 11], [92, 0, 23, 12], [132, 12, 12, 12]]) {
    let left = '', right = '';
    for (let l = lo; l <= hi; l++) {
      const w = 4 + 10 * tent(l, lo, hi, pk);
      left += `${left ? 'L' : 'M'}${f(x - w)} ${yOf(l)}L${f(x - w)} ${yOf(l) + pitch - 4}`;
      right = `L${f(x + w)} ${yOf(l) + pitch - 4}L${f(x + w)} ${yOf(l)}` + right;
    }
    svg.append(s('path', { d: left + right + 'Z', class: 'm-lane' }));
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
