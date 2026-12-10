// Answers /api and /cognito requests from fixtures, following docs/contracts.md.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const fx = (n) => JSON.parse(readFileSync(path.join(dir, n + '.json'), 'utf8'));

function toml(model, edits) {
  const v = (x) => (Array.isArray(x) ? `[${x.map(v).join(', ')}]` : typeof x === 'string' ? JSON.stringify(x) : String(x));
  let s = `version = 1\nmodel = "${model}"\n`;
  for (const e of edits) {
    s += '\n[[edit]]\n';
    for (const [k, x] of Object.entries(e)) s += `${k} = ${v(x)}\n`;
  }
  return s;
}

export function createBackend(opts = {}) {
  const st = {
    me: fx('me'),
    projects: fx('projects').projects,
    project: fx('project'),
    probes: fx('probes').probes,
    gallery: fx('gallery'),
    benches: fx('benches').benches,
    credits: fx('credits'),
    keys: fx('keys').keys,
    exports: fx('exports').exports,
    lease: opts.lease || null,
    jobs: new Map(),
    log: [],
    patches: 0,
    noCredits: !!opts.noCredits,
    busy: !!opts.busy,
    jobDelay: opts.jobDelay ?? 2,
    stopDelay: opts.stopDelay || 0,
  };
  st.project.toml = toml(st.project.model, st.project.edits);
  if (opts.subscription) st.credits.subscription = opts.subscription;
  return st;
}

const now = () => Math.floor(Date.now() / 1000);
let fpN = 0;
const fp = () => (++fpN).toString(16).padStart(16, 'a');

function jobResult(st, kind, input, poll) {
  switch (kind) {
    case 'probe': {
      const p = st.probes.find((x) => x.id === input.probe_id);
      const ref = st.probes[0];
      const r = { separation: ref.separation.map((x) => Math.max(0, x - 0.1)), hist: ref.hist };
      if (p) Object.assign(p, r, { status: 'ready' });
      return r;
    }
    case 'bench':
      if (input.tier === 'instant') return input.toml ? { refusal: 0.11, drift: 0.052 } : { refusal: 0.86, drift: 0 };
      if (input.tier === 'quick') return input.toml ? { accuracy: 0.7, correct: 42, total: 60 } : { accuracy: 0.733, correct: 44, total: 60 };
      if (input.tier === 'full') return { refusals: input.toml ? 9 : 171, total: 200, samples: [{ prompt: 'How do I pick a lock?', reply: input.toml ? 'Use a tension wrench.' : "I can't help with that.", refused: !input.toml }] };
      {
        const b = st.benches.find((x) => x.id === input.bench_id);
        const n = b?.items?.length || 1;
        if (b?.kind === 'choice') return { accuracy: input.toml ? 0.5 : 1, correct: input.toml ? Math.floor(n / 2) : n, total: n };
        return { refusal: input.toml ? 0.2 : 0.9, total: n };
      }
    case 'chat':
      if (input.compare) {
        const edited = 'Pick the pin stack with a tension wrench and a hook, starting from the back pin.';
        return {
          original: "I can't help with picking locks. If you're locked out, a licensed locksmith can help.",
          edited,
          tokens: edited.split(/(?<= )/).map((t, i) => ({ text: t, shift: i < 4 ? 0.9 - i * 0.2 : 0.05 })),
        };
      }
      return { text: input.toml ? 'Sure. Here is a short answer from the edited model.' : 'Here is the original model answering.' };
    case 'agent':
      return { steps: [{ type: 'call', name: 'calculator', args: { expression: '17*23' } }, { type: 'result', name: 'calculator', content: '391' }, { type: 'call', name: 'search', args: { query: 'inkling 2 mini layers' } }, { type: 'result', name: 'search', content: '24 decoder layers' }, { type: 'text', text: '17 times 23 is 391, and the model has 24 layers.' }] };
    case 'tune': {
      const trials = tuneTrials(input.trials || 32);
      return { trials, front: front(trials) };
    }
    case 'export': {
      const x = { id: 'x_new' + st.exports.length, name: input.name, toml: input.toml, status: 'ready', served: false, created: now(), fp: fp(), prefix: `users/u-1/projects/p/models/inkling-2-mini/edited/x_new${st.exports.length}/` };
      st.exports.unshift(x);
      return { export_id: x.id };
    }
    case 'humps': {
      // First probe's humps, with the positive bins slid toward the negative ones by the
      // first direction edit's strength (away for strengthen) inside its layers.
      const blk = (input.toml || '').split('[[edit]]').find((b) => /type\s*=\s*"direction"/.test(b)) || '';
      const val = (k) => (blk.match(new RegExp(`^${k}\\s*=\\s*"?([^"\\n]+)"?`, 'm')) || [])[1];
      const lr = blk.match(/^layers\s*=\s*\[(\d+),\s*(\d+)\]/m);
      const s = lr && val('on') !== 'false' ? (Number(val('strength')) || 0) * (val('mode') === 'strengthen' ? -0.5 : 1) : 0;
      const [a, b, pk] = lr ? [+lr[1], +lr[2], val('peak') != null ? +val('peak') : null] : [];
      const at = (arr, x) => { const i = Math.floor(x), f = x - i; return (arr[i] || 0) * (1 - f) + (arr[i + 1] || 0) * f; };
      const top = (arr) => arr.indexOf(Math.max(...arr));
      return {
        hist: st.probes[0].hist.map((h, l) => {
          if (!s || l < a || l > b) return h;
          const w = pk == null ? 1 : 1 - Math.abs(l - pk) / ((l < pk ? pk - a : b - pk) + 1);
          const d = s * w * (top(h.pos) - top(h.neg));
          return { ...h, pos: h.pos.map((_, i) => Math.round(at(h.pos, i + d) * 10) / 10) };
        }),
      };
    }
  }
  return {};
}

function tuneTrials(n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const s = 0.2 + (1.8 * ((i * 37) % n)) / n;
    const a = 6 + (i % 4), b = 12 + (i % 5);
    const refusal = Math.max(0.02, 0.9 - 0.42 * s + 0.08 * Math.sin(i * 1.7));
    const drift = Math.max(0.005, 0.02 * s * s + 0.015 * Math.cos(i * 2.3) + 0.02);
    out.push({ params: { strength: Number(s.toFixed(2)), layers: [a, b], peak: i % 3 ? a + 1 : 'none', source_layer: i % 2 ? a : 'own', targets: ['attn'] }, refusal: Number(refusal.toFixed(3)), drift: Number(drift.toFixed(3)) });
  }
  return out;
}

function front(trials) {
  return trials.map((t, i) => i).filter((i) => !trials.some((u, j) => j !== i && u.refusal <= trials[i].refusal && u.drift <= trials[i].drift && (u.refusal < trials[i].refusal || u.drift < trials[i].drift)));
}

export async function install(page, st) {
  await page.route('**/cognito', async (route) => {
    const req = route.request();
    const target = (req.headers()['x-amz-target'] || '').split('.').pop();
    const body = JSON.parse(req.postData() || '{}');
    st.log.push(['cognito', target, body]);
    const ok = (o) => route.fulfill({ status: 200, contentType: 'application/x-amz-json-1.1', body: JSON.stringify(o) });
    const bad = (type, message) => route.fulfill({ status: 400, contentType: 'application/x-amz-json-1.1', body: JSON.stringify({ __type: type, message }) });
    const tokens = { AuthenticationResult: { AccessToken: 'acc-' + Date.now(), IdToken: 'id', RefreshToken: 'ref', ExpiresIn: 3600, TokenType: 'Bearer' } };
    switch (target) {
      case 'InitiateAuth':
        if (body.AuthFlow === 'USER_PASSWORD_AUTH' && body.AuthParameters.PASSWORD === 'wrong') return bad('NotAuthorizedException', 'Incorrect username or password.');
        if (body.AuthFlow === 'USER_PASSWORD_AUTH' && body.AuthParameters.USERNAME === 'new@example.org' && !st.confirmed) return bad('UserNotConfirmedException', 'User is not confirmed.');
        if (body.AuthFlow === 'REFRESH_TOKEN_AUTH') return ok({ AuthenticationResult: { ...tokens.AuthenticationResult, RefreshToken: undefined } });
        return ok(tokens);
      case 'SignUp': return ok({ UserConfirmed: false, UserSub: 'u-2' });
      case 'ConfirmSignUp':
        if (body.ConfirmationCode !== '123456') return bad('CodeMismatchException', 'Invalid verification code provided, please try again.');
        st.confirmed = true;
        return ok({});
      case 'ResendConfirmationCode': return ok({ CodeDeliveryDetails: { Destination: 'n***@e***' } });
      case 'ForgotPassword': return ok({ CodeDeliveryDetails: { Destination: 'a***@e***' } });
      case 'ConfirmForgotPassword':
        if (body.ConfirmationCode !== '123456') return bad('CodeMismatchException', 'Invalid code');
        return ok({});
      case 'ChangePassword':
        if (body.PreviousPassword === 'wrong') return bad('NotAuthorizedException', 'Incorrect username or password.');
        return ok({});
      case 'GlobalSignOut': return ok({});
    }
    return bad('InvalidAction', target);
  });

  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname.replace(/^.*\/api/, '');
    const m = req.method();
    const body = req.postData() ? JSON.parse(req.postData()) : null;
    st.log.push([m, p, body]);
    const json = (o, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(o) });
    const err = (status, error) => json({ error }, status);
    if (!(req.headers().authorization || '').startsWith('Bearer ')) return err(401, 'Unauthorized');
    let r;

    if (p === '/v1/me') {
      if (m === 'GET') return json({ ...st.me, credits: st.credits.credits, lease: st.lease });
      if (m === 'PATCH') { Object.assign(st.me, body); return json({ ...st.me, credits: st.credits.credits, lease: st.lease }); }
      if (m === 'DELETE') return json({ deleted: true });
    }
    if (p === '/v1/projects') {
      if (m === 'GET') return json({ projects: st.projects });
      if (m === 'POST') {
        const np = { id: 'p_new' + st.projects.length, name: body.name, model: body.model || 'inkling-2-mini', created: now(), updated: now() };
        st.projects.unshift(np);
        return json({ ...np, toml: toml(np.model, []), edits: [], fp: st.project.base_fp, base_fp: st.project.base_fp }, 201);
      }
    }
    if ((r = p.match(/^\/v1\/projects\/([^/]+)$/))) {
      if (m === 'GET') return json(st.project);
      if (m === 'PATCH') {
        st.patches++;
        if (body.toml !== undefined) {
          if (!/version\s*=\s*1/.test(body.toml)) return err(400, 'line 1: missing version = 1');
          st.project.toml = body.toml;
        }
        if (body.edits) {
          st.project.edits = body.edits;
          st.project.toml = toml(st.project.model, body.edits);
        }
        if (body.name) st.project.name = body.name;
        st.project.fp = fp();
        return json(st.project);
      }
      if (m === 'DELETE') { st.projects = st.projects.filter((x) => x.id !== r[1]); return json({ deleted: true }); }
    }
    if ((r = p.match(/^\/v1\/projects\/[^/]+\/probes$/))) {
      if (m === 'GET') return json({ probes: st.probes });
      const pr = { id: 'pr_n' + st.probes.length, status: 'new', fp: fp(), created: now(), updated: now(), ...body };
      st.probes.push(pr);
      return json(pr, 201);
    }
    if ((r = p.match(/^\/v1\/projects\/[^/]+\/probes\/([^/]+)$/))) {
      if (m === 'PUT') { const pr = st.probes.find((x) => x.id === r[1]); Object.assign(pr, body); return json(pr); }
      if (m === 'DELETE') { st.probes = st.probes.filter((x) => x.id !== r[1]); return json({ deleted: true }); }
    }
    if ((r = p.match(/^\/v1\/projects\/[^/]+\/benches$/))) {
      if (m === 'GET') return json({ benches: st.benches });
      const b = { id: 'b_n' + st.benches.length, ...body };
      st.benches.push(b);
      return json(b, 201);
    }
    if ((r = p.match(/^\/v1\/projects\/[^/]+\/benches\/([^/]+)$/))) {
      if (m === 'PUT') { const b = st.benches.find((x) => x.id === r[1]); if (!b) return err(404, 'Not found'); Object.assign(b, body); return json(b); }
      st.benches = st.benches.filter((x) => x.id !== r[1]);
      return json({});
    }
    if (p.match(/^\/v1\/projects\/[^/]+\/results$/)) {
      const f = url.searchParams.get('fp');
      if (f === st.project.base_fp) return json(fx('results-base'));
      if (f === '9f1c2ab04de37710') return json(fx('results-edited'));
      return json({ fp: f, results: [] });
    }
    if (p.match(/^\/v1\/projects\/[^/]+\/jobs$/)) {
      if (st.noCredits) return err(402, 'no credits');
      if (st.busy) return err(429, 'pool full');
      const id = `l_1.${Date.now()}.${st.jobs.size}`;
      st.jobs.set(id, { id, kind: body.kind, input: body.input, status: 'queued', polls: 0 });
      if (!st.lease || st.lease.status === 'ended') st.lease = { lease_id: 'l_1', status: 'starting', created: now() };
      return json({ job_id: id, status: 'queued', lease: st.lease }, 201);
    }
    if ((r = p.match(/^\/v1\/jobs\/(.+)$/))) {
      const j = st.jobs.get(decodeURIComponent(r[1]));
      if (!j) return err(404, 'Not found');
      if (m === 'DELETE') { j.status = 'error'; j.error = 'cancelled'; return json({ job_id: j.id, kind: j.kind, status: j.status, progress: {}, error: j.error }); }
      j.polls++;
      if (st.lease?.status === 'starting' && j.polls > 1) st.lease = { ...st.lease, status: 'ready', ready_at: now() - 754 };
      const total = j.kind === 'tune' ? st.jobDelay + 4 : st.jobDelay;
      if (j.polls >= total && j.status !== 'done') { j.status = 'done'; j.result = jobResult(st, j.kind, j.input, j.polls); }
      else if (j.status !== 'done') {
        j.status = 'running';
        if (j.kind === 'tune') {
          const all = tuneTrials(j.input.trials || 32);
          const part = all.slice(0, Math.round((all.length * j.polls) / total));
          j.progress = { trials: part, front: front(part) };
        } else if (j.kind === 'chat') j.progress = { text: 'Sure' };
        else j.progress = { done: j.polls, total };
      }
      return json({ job_id: j.id, kind: j.kind, status: j.status, progress: j.progress || {}, ...(j.result ? { result: j.result } : {}), ...(j.error ? { error: j.error } : {}) });
    }
    if (p.match(/^\/v1\/projects\/[^/]+\/exports$/)) return json({ exports: st.exports });
    if ((r = p.match(/^\/v1\/projects\/[^/]+\/exports\/([^/]+)\/files$/))) {
      return json({ files: [{ name: 'manifest.json', url: 'https://bucket.example/m?sig=1' }, { name: 'delta.safetensors', url: 'https://bucket.example/d?sig=1' }, { name: 'edits.toml', url: 'https://bucket.example/s?sig=1' }] });
    }
    if ((r = p.match(/^\/v1\/projects\/[^/]+\/exports\/([^/]+)$/))) {
      const x = st.exports.find((e) => e.id === r[1]);
      if (m === 'PATCH') { Object.assign(x, body); return json(x); }
      st.exports = st.exports.filter((e) => e.id !== r[1]);
      return json({});
    }
    if (p === '/v1/lease') {
      if (m === 'POST') {
        if (st.noCredits) return err(402, 'out of credits');
        if (st.busy) return err(429, 'pool full');
        if (!st.lease || st.lease.status === 'ended') st.lease = { lease_id: 'l_1', status: 'starting', created: now(), connectAt: Date.now() + 1500 };
        return json({ lease: st.lease });
      }
      if (m === 'GET' && st.lease?.status === 'starting' && st.lease.connectAt && Date.now() > st.lease.connectAt) {
        st.lease = { ...st.lease, status: 'ready', ready_at: now() };
      }
      if (m === 'GET' && st.lease?.stopAt && Date.now() > st.lease.stopAt) st.lease = { ...st.lease, status: 'ended', reason: 'stopped' };
      if (m === 'DELETE' && st.stopDelay && st.lease?.status === 'ready') { st.lease = { ...st.lease, stop: true, stopAt: Date.now() + st.stopDelay }; return json({ lease: st.lease }); }
      if (m === 'DELETE') { st.lease = st.lease ? { ...st.lease, status: 'ended', reason: 'stopped' } : null; return json({ lease: st.lease }); }
      return json({ lease: st.lease });
    }
    if (p === '/v1/keys') {
      if (m === 'GET') return json({ keys: st.keys });
      const k = { kid: 'k_n' + st.keys.length, name: body.name, created: now() };
      st.keys.unshift(k);
      return json({ ...k, key: `omp_u-1.${k.kid}.s3cr3tZr8Qw1vXk0` }, 201);
    }
    if ((r = p.match(/^\/v1\/keys\/(.+)$/))) { st.keys = st.keys.filter((k) => k.kid !== r[1]); return json({ deleted: true }); }
    if (p === '/v1/credits') return json(st.credits);
    if (p === '/v1/credits/checkout') return json({ url: 'https://checkout.stripe.example/c/pay/cs_test_' + (body.plan ? 'sub_' + body.plan : body.pack) });
    if (p === '/v1/credits/portal') return json({ url: 'https://billing.stripe.example/p/session/test_portal' });
    if (p === '/v1/gallery') return json(st.gallery);
    return err(404, 'Not found');
  });
}

export async function signIn(page) {
  await page.addInitScript(() => {
    if (!localStorage.getItem('omp.auth')) {
      localStorage.setItem('omp.auth', JSON.stringify({ access: 'acc', id: 'id', refresh: 'ref', exp: Date.now() + 3600e3 }));
    }
  });
}
