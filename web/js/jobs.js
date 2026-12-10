import * as api from './api.js';

const POLL_MS = 1000;

// Jobs whose result only this page can show. One left from before a reload has nobody
// to show it to, and would hold the worker, so it is cancelled.
const ORPHANS = new Set(['tune', 'chat', 'agent', 'humps']);
const LIVE_KEY = 'omp.jobs';
const live = () => { try { return JSON.parse(sessionStorage.getItem(LIVE_KEY)) || []; } catch { return []; } };
const keep = (ids) => { try { sessionStorage.setItem(LIVE_KEY, JSON.stringify(ids)); } catch { /* storage blocked */ } };
for (const id of live()) api.cancelJob(id).catch(() => {});
keep([]);

// Start a job and poll it. Returns {id, kind, promise, cancel(), state}.
// onProgress(state) is called on every poll; state = {status, progress, result, error}.
export async function start(pid, kind, input, { onProgress } = {}) {
  let r;
  try {
    r = await api.startJob(pid, kind, input);
  } catch (e) {
    if (e.status === 402 || e.status === 429) notice(e.status === 402 ? 'credits' : 'busy');
    throw e;
  }
  if (r.cached) {
    const state = { status: 'done', result: r.result };
    onProgress?.(state);
    return { id: null, kind, state, cancelled: false, promise: Promise.resolve(r.result), cancel: async () => {} };
  }
  const id = r.job_id;
  const job = { id, kind, state: { status: r.status || 'queued', progress: r.progress || null }, cancelled: false };
  window.dispatchEvent(new CustomEvent('omp:job', { detail: { id, kind } }));
  if (ORPHANS.has(kind)) keep([...live(), id]);

  const cancelled = () => Object.assign(new Error('Cancelled'), { cancelled: true });
  job.promise = new Promise((resolve, reject) => {
    job.reject = reject;
    let fails = 0;
    const tick = async () => {
      if (job.cancelled) return reject(cancelled());
      try {
        const s = await api.getJob(id);
        fails = 0;
        job.state = s;
        onProgress?.(s);
        if (s.status === 'done') return resolve(s.result);
        if (s.status === 'error' || s.status === 'cancelled') return reject(new api.ApiError(500, s.error || 'Job failed'));
      } catch (e) {
        if (++fails > 5) return reject(e);
      }
      job.timer = setTimeout(tick, POLL_MS);
    };
    job.timer = setTimeout(tick, Math.min(POLL_MS, 400));
  });
  job.promise.catch(() => {}); // a cancelled job nobody waits on is not an error
  job.promise.finally(() => keep(live().filter((x) => x !== id))).catch(() => {});

  job.cancel = async () => {
    job.cancelled = true;
    clearTimeout(job.timer);
    job.reject(cancelled());
    try { await api.cancelJob(id); } catch { /* already finished */ }
  };
  return job;
}

// Start and wait for the result in one call.
export async function run(pid, kind, input, opts) {
  const job = await start(pid, kind, input, opts);
  return job.promise;
}

export function notice(kind) {
  window.dispatchEvent(new CustomEvent('omp:notice', { detail: { kind } }));
}

// 0..1 progress from a job state, or null if unknown.
export function fraction(state, total) {
  const p = state?.progress;
  if (!p) return null;
  if (typeof p.fraction === 'number') return p.fraction;
  if (typeof p.done === 'number' && typeof p.total === 'number' && p.total) return p.done / p.total;
  if (Array.isArray(p.trials) && total) return p.trials.length / total;
  return null;
}
