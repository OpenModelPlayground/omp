import * as api from './api.js';

const POLL_MS = 1000;
const listeners = new Set();
const running = new Map();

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
  running.set(id, job);
  emit();
  window.dispatchEvent(new CustomEvent('omp:job', { detail: { id, kind } }));

  job.promise = new Promise((resolve, reject) => {
    let fails = 0;
    const tick = async () => {
      if (job.cancelled) return finish(reject, Object.assign(new Error('Cancelled'), { cancelled: true }));
      try {
        const s = await api.getJob(id);
        fails = 0;
        job.state = s;
        onProgress?.(s);
        emit();
        if (s.status === 'done') return finish(resolve, s.result);
        if (s.status === 'error' || s.status === 'cancelled') return finish(reject, new api.ApiError(500, s.error || 'Job failed'));
      } catch (e) {
        if (++fails > 5) return finish(reject, e);
      }
      job.timer = setTimeout(tick, POLL_MS);
    };
    job.timer = setTimeout(tick, Math.min(POLL_MS, 400));
  });

  function finish(fn, v) {
    running.delete(id);
    emit();
    fn(v);
  }

  job.cancel = async () => {
    job.cancelled = true;
    clearTimeout(job.timer);
    try { await api.cancelJob(id); } catch { /* already finished */ }
    running.delete(id);
    emit();
  };
  return job;
}

// Start and wait for the result in one call.
export async function run(pid, kind, input, opts) {
  const job = await start(pid, kind, input, opts);
  return job.promise;
}

export function active() {
  return [...running.values()];
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function emit() {
  for (const fn of listeners) fn(active());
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
