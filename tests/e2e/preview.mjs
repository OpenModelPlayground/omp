// Builds a backend-free copy of web/ for design review: node tests/e2e/preview.mjs [out dir]
// The fixture backend from mock.mjs runs in the page in place of the API.
import { cpSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(process.argv[2] || path.join(here, '../../.dev/preview'));
rmSync(out, { recursive: true, force: true });
cpSync(path.join(here, '../../web'), out, { recursive: true });

const fixtures = {};
for (const f of readdirSync(path.join(here, 'fixtures'))) {
  fixtures[f.replace('.json', '')] = JSON.parse(readFileSync(path.join(here, 'fixtures', f), 'utf8'));
}
// Sample humps that drift apart with each layer's separation, so the per-layer pictures differ.
const bell = (c) => Array.from({ length: 32 }, (_, i) => Math.round(40 * Math.exp(-((i - c) ** 2) / 18)));
for (const p of fixtures.probes.probes) {
  if (p.separation) p.hist = p.separation.map((sep) => ({ lo: -4, hi: 6, neg: bell(10), pos: bell(10 + 13 * sep) }));
}
const mock = readFileSync(path.join(here, 'mock.mjs'), 'utf8')
  .replace(/^import .*$/gm, '')
  .replace(/^const dir = .*$/m, '')
  .replace(/^const fx = .*$/m, 'const fx = (n) => structuredClone(FIXTURES[n]);')
  .replace(/^export /gm, '');

writeFileSync(path.join(out, 'preview.js'), `(() => {
const FIXTURES = ${JSON.stringify(fixtures)};
${mock}
try { localStorage.getItem('x'); } catch {
  const mem = new Map();
  Object.defineProperty(window, 'localStorage', { value: {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k),
  } });
}
if (!localStorage.getItem('omp.auth')) {
  localStorage.setItem('omp.auth', JSON.stringify({ access: 'acc', id: 'id', refresh: 'ref', exp: Date.now() + 3600e3 }));
}
const routes = [];
const st = createBackend({ jobDelay: 3 });
install({ route: async (pattern, fn) => routes.push([pattern.includes('cognito') ? /\\/cognito$/ : /\\/api\\//, fn]) }, st);
const real = window.fetch.bind(window);
window.fetch = (input, init = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url, location.href);
  const hit = routes.find(([re]) => re.test(url.pathname));
  if (!hit) return real(input, init);
  const headers = Object.fromEntries([...new Headers(init.headers || {})].map(([k, v]) => [k.toLowerCase(), v]));
  return new Promise((done) => {
    const req = { url: () => url.href, method: () => (init.method || 'GET').toUpperCase(), headers: () => headers, postData: () => init.body || null };
    const fulfill = ({ status, contentType, body }) =>
      setTimeout(() => done(new Response(status === 204 ? null : body, { status, headers: { 'Content-Type': contentType } })), 250);
    hit[1]({ request: () => req, fulfill });
  });
};
})();
`);

cpSync(path.join(here, 'picker.js'), path.join(out, 'picker.js'));
renameSync(path.join(out, 'index.html'), path.join(out, 'dashboard.html'));
renameSync(path.join(out, 'project.html'), path.join(out, 'index.html'));
const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
for (const f of walk(out).filter((f) => /\.(html|js)$/.test(f) && !/(preview|picker)\.js$/.test(f))) {
  let s = readFileSync(f, 'utf8');
  s = s.replaceAll('index.html', 'dashboard.html').replaceAll('project.html', 'index.html');
  s = s.replace("q.get('panel')) ? q.get('panel')", "q.get('panel') || localStorage.getItem('omp.panel')) ? (q.get('panel') || localStorage.getItem('omp.panel'))");
  s = s.replace("const pid = q.get('id');", `const pid = q.get('id') || '${fixtures.project.id}';`);
  s = s.replace('<script src="config.js"></script>', '<script src="config.js"></script>\n<script src="preview.js"></script>\n<script src="picker.js"></script>');
  writeFileSync(f, s);
}
console.log(out);
