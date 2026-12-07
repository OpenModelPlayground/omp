// The sign-in pages' backdrop: the product's pictures set in one slow 3D scene.
// A ridgeline of two humps per layer, the layer scale on the floor beside it,
// lanes over the layer axis and an expert grid, under a drifting camera, with
// the humps parting and closing as if an edit were being tuned.
const N = 24; // layers
const PITCH = 0.62; // depth between layers
const XS = 96; // samples across a ridge row
const X0 = -6, X1 = 6;
const LO = 6, HI = 17, PEAK = 11; // the edit's layers

const tent = (l) => (l < LO || l > HI ? 0 : l <= PEAK ? (l - LO + 1) / (PEAK - LO + 1) : (HI + 1 - l) / (HI + 1 - PEAK));
const zOf = (l) => (l - (N - 1) / 2) * PITCH;
const bell = (x, c, s) => Math.exp(-((x - c) ** 2) / (2 * s * s));
// Each layer separates its prompt sets a little more than the one before, then less.
const base = (l) => 0.3 + 1.1 * Math.sin((Math.PI * (l + 2)) / (N + 6));

export function mountScene(host = document.body) {
  const canvas = document.createElement('canvas');
  canvas.className = 'scene';
  canvas.setAttribute('aria-hidden', 'true');
  host.append(canvas);
  const g = canvas.getContext('2d');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const state = { frames: 0 };
  canvas.scene = state;

  let col = {};
  function colors() {
    const cs = getComputedStyle(document.documentElement);
    const v = (n, f) => cs.getPropertyValue(n).trim() || f;
    col = { ink: v('--fg', '#1d2227'), panel: v('--panel', '#d6dadd'), edge: v('--edge', '#72787d'), line: v('--line', '#b7bbbf'), accent: v('--accent', '#00619b') };
  }

  let W = 0, H = 0, dpr = 1;
  function size() {
    const r = canvas.getBoundingClientRect();
    dpr = Math.min(2, window.devicePixelRatio || 1);
    W = Math.max(1, Math.round(r.width));
    H = Math.max(1, Math.round(r.height));
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
  }

  // Camera: orbit about a target; returns [sx, sy, depth] or null behind the eye.
  let cam;
  function camera(t) {
    const yaw = -0.55 + 0.2 * Math.sin(t * 0.045);
    const pitch = 0.5 + 0.05 * Math.sin(t * 0.031 + 1);
    const dist = 25 + 0.8 * Math.sin(t * 0.027);
    cam = { cy: Math.cos(yaw), sy: Math.sin(yaw), cp: Math.cos(pitch), sp: Math.sin(pitch), dist, f: Math.min(W * 0.92, H * 1.4), cx: W * 0.5, cy0: H * 0.6 };
  }
  function P(x, y, z) {
    const c = cam;
    const ty = y - 1;
    const x1 = c.cy * x - c.sy * z;
    const z1 = c.sy * x + c.cy * z;
    const y2 = c.cp * ty - c.sp * z1;
    const z2 = c.sp * ty + c.cp * z1 + c.dist;
    if (z2 < 0.5) return null;
    return [c.cx + (c.f * x1) / z2, c.cy0 - (c.f * y2) / z2, z2];
  }

  function quad(pts, fill, stroke, a = 1) {
    const s = pts.map((p) => P(...p));
    if (s.some((p) => !p)) return;
    g.beginPath();
    g.moveTo(s[0][0], s[0][1]);
    for (let i = 1; i < s.length; i++) g.lineTo(s[i][0], s[i][1]);
    g.closePath();
    g.globalAlpha = a;
    if (fill) { g.fillStyle = fill; g.fill(); }
    if (stroke) { g.strokeStyle = stroke; g.stroke(); }
    g.globalAlpha = 1;
  }

  function draw(t) {
    camera(t);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    g.lineWidth = 1;
    g.lineJoin = 'round';
    // The edit's strength, swept slowly from nothing to full and back.
    const k = 0.5 - 0.5 * Math.cos(t * 0.21);

    // Expert grid: an upright plate behind the layers.
    const zb = zOf(0) - 3.2;
    const cols = 16, rows = 4, cw = 0.46, gx = -3.2, gy = 2.6;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        const x = gx + c * cw, y = gy + (rows - 1 - r) * cw;
        const lit = i === 3 || i === 17 || i === 42;
        const pts = [[x, y, zb], [x + cw * 0.84, y, zb], [x + cw * 0.84, y + cw * 0.84, zb], [x, y + cw * 0.84, zb]];
        if (lit) quad(pts, col.accent, null, 0.18 + 0.3 * k * (i === 17 ? 1 : 0.6));
        else quad(pts, null, col.edge, 0.22);
      }
    }

    // Layer scale on the floor, left of the ridge: one cell per layer.
    for (let l = 0; l < N; l++) {
      const z = zOf(l), x = X0 - 1.5;
      const pts = [[x, 0, z - PITCH * 0.4], [x + 0.7, 0, z - PITCH * 0.4], [x + 0.7, 0, z + PITCH * 0.4], [x, 0, z + PITCH * 0.4]];
      const on = l >= LO && l <= HI;
      quad(pts, l === PEAK ? col.accent : on ? col.ink : null, on ? null : col.edge, l === PEAK ? 0.55 : on ? 0.22 : 0.3);
    }

    // Lanes over the layer axis, right of the ridge: slabs, and the edit as a ribbon
    // whose width follows its weight per layer.
    for (let l = 0; l < N; l++) {
      const z = zOf(l), d = PITCH * 0.34;
      quad([[X1 + 0.9, 0, z - d], [X1 + 3.4, 0, z - d], [X1 + 3.4, 0, z + d], [X1 + 0.9, 0, z + d]], null, col.edge, 0.2);
      const w = tent(l);
      if (w > 0) {
        const hw = 0.08 + 0.42 * w * (0.35 + 0.65 * k);
        quad([[X1 + 1.7 - hw, 0.01, z - d], [X1 + 1.7 + hw, 0.01, z - d], [X1 + 1.7 + hw, 0.01, z + d], [X1 + 1.7 - hw, 0.01, z + d]], col.accent, null, 0.32);
      }
      quad([[X1 + 2.8 - 0.07, 0.01, z - d], [X1 + 2.8 + 0.07, 0.01, z - d], [X1 + 2.8 + 0.07, 0.01, z + d], [X1 + 2.8 - 0.07, 0.01, z + d]], col.ink, null, 0.2);
    }

    // The ridgeline, back to front; each row hides what is behind it.
    for (let l = 0; l < N; l++) {
      const z = zOf(l);
      const sep = base(l) + 2.6 * tent(l) * k;
      const cN = -0.6 - sep / 2, cP = -0.6 + sep / 2;
      const neg = [], pos = [];
      let ok = true;
      for (let i = 0; i < XS; i++) {
        const x = X0 + ((X1 - X0) * i) / (XS - 1);
        const yn = 1.55 * bell(x, cN, 0.85);
        const yp = 1.35 * bell(x, cP, 0.8 + 0.01 * l);
        const a = P(x, yn, z), b = P(x, yp, z);
        if (!a || !b) { ok = false; break; }
        neg.push(a);
        pos.push(b);
      }
      if (!ok) continue;
      const fl = P(X1, 0, z), fr = P(X0, 0, z);
      if (!fl || !fr) continue;
      // Occluding fill: the upper envelope of both humps down to the floor line.
      g.beginPath();
      g.moveTo(neg[0][0], Math.min(neg[0][1], pos[0][1]));
      for (let i = 1; i < XS; i++) g.lineTo(neg[i][0], Math.min(neg[i][1], pos[i][1]));
      g.lineTo(fl[0], fl[1] + 1);
      g.lineTo(fr[0], fr[1] + 1);
      g.closePath();
      g.fillStyle = col.panel;
      g.fill();
      const near = 0.45 + 0.55 * (l / (N - 1));
      g.globalAlpha = 0.48 * near;
      g.strokeStyle = col.ink;
      line(neg);
      g.globalAlpha = (0.4 + 0.4 * tent(l)) * near;
      g.strokeStyle = col.accent;
      g.lineWidth = 1.25;
      line(pos);
      g.lineWidth = 1;
      g.globalAlpha = 1;
    }
    state.frames++;
  }

  function line(pts) {
    g.beginPath();
    g.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
    g.stroke();
  }

  // A fixed moment for the still frame: the humps well apart.
  const STILL = Math.PI / 0.21;
  let raf = 0, t0 = performance.now(), offset = 0;

  function tick(now) {
    draw(offset + (now - t0) / 1000);
    raf = requestAnimationFrame(tick);
  }

  function apply() {
    cancelAnimationFrame(raf);
    raf = 0;
    const still = reduce.matches;
    const hidden = document.hidden;
    canvas.dataset.motion = still ? 'still' : hidden ? 'paused' : 'on';
    if (still) { draw(STILL); return; }
    if (hidden) { offset += (performance.now() - t0) / 1000; return; }
    t0 = performance.now();
    raf = requestAnimationFrame(tick);
  }

  colors();
  size();
  offset = STILL - 6;
  new ResizeObserver(() => { size(); if (!raf) draw(reduce.matches ? STILL : offset); }).observe(canvas);
  document.addEventListener('visibilitychange', apply);
  reduce.addEventListener('change', apply);
  apply();
  return canvas;
}
