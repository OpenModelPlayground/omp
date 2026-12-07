const cfg = () => window.OMP || {};
const AUTH_KEY = 'omp.auth';
const REFRESH_MARGIN_MS = 120_000;

export class ApiError extends Error {
  constructor(status, message, type) {
    super(message || `Error ${status}`);
    this.status = status;
    this.type = type;
  }
}

/* ---------- Cognito ---------- */

async function cognito(action, body) {
  let res;
  try {
    res = await fetch(cfg().cognitoEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-amz-json-1.1',
        'X-Amz-Target': `AWSCognitoIdentityProviderService.${action}`,
      },
      body: JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'No connection');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const type = String(data.__type || '').split('#').pop();
    throw new ApiError(res.status, cognitoMessage(type, data.message), type);
  }
  return data;
}

function cognitoMessage(type, msg) {
  switch (type) {
    case 'NotAuthorizedException': return /refresh/i.test(msg || '') ? 'Signed out' : 'Wrong email or password';
    case 'UserNotFoundException': return 'Wrong email or password';
    case 'UserNotConfirmedException': return 'Email not confirmed';
    case 'UsernameExistsException': return 'Email already registered';
    case 'CodeMismatchException': return 'Wrong code';
    case 'ExpiredCodeException': return 'Code expired';
    case 'LimitExceededException':
    case 'TooManyRequestsException': return 'Too many attempts, try later';
    case 'InvalidPasswordException': return (msg || 'Password too weak').replace(/^Password did not conform with policy:\s*/i, '');
    case 'InvalidParameterException': return (msg || 'Invalid input').replace(/^\d+ validation errors? detected:\s*/i, '');
    default: return msg || 'Request failed';
  }
}

function saveTokens(r, prevRefresh) {
  const a = r.AuthenticationResult || r;
  const t = {
    access: a.AccessToken,
    id: a.IdToken,
    refresh: a.RefreshToken || prevRefresh,
    exp: Date.now() + (a.ExpiresIn || 3600) * 1000,
  };
  localStorage.setItem(AUTH_KEY, JSON.stringify(t));
  return t;
}

export function tokens() {
  try { return JSON.parse(localStorage.getItem(AUTH_KEY)) || null; } catch { return null; }
}

export function clearTokens() {
  localStorage.removeItem(AUTH_KEY);
}

export function signedIn() {
  const t = tokens();
  return !!(t && t.refresh);
}

export async function signIn(email, password) {
  const r = await cognito('InitiateAuth', {
    AuthFlow: 'USER_PASSWORD_AUTH',
    ClientId: cfg().userPoolClientId,
    AuthParameters: { USERNAME: email, PASSWORD: password },
  });
  if (!r.AuthenticationResult) throw new ApiError(400, r.ChallengeName ? 'Unsupported sign-in step' : 'Sign-in failed');
  return saveTokens(r);
}

let refreshing = null;
export function refresh() {
  if (refreshing) return refreshing;
  const t = tokens();
  if (!t?.refresh) return Promise.reject(new ApiError(401, 'Signed out'));
  refreshing = cognito('InitiateAuth', {
    AuthFlow: 'REFRESH_TOKEN_AUTH',
    ClientId: cfg().userPoolClientId,
    AuthParameters: { REFRESH_TOKEN: t.refresh },
  })
    .then((r) => saveTokens(r, t.refresh))
    .finally(() => { refreshing = null; });
  return refreshing;
}

export async function accessToken() {
  let t = tokens();
  if (!t?.refresh) return signedOut();
  if (!t.access || t.exp - Date.now() < REFRESH_MARGIN_MS) {
    try { t = await refresh(); } catch (e) {
      if (e.status === 0) throw e;
      return signedOut();
    }
  }
  return t.access;
}

export function signedOut() {
  clearTokens();
  const here = location.pathname.split('/').pop() + location.search;
  location.href = 'login.html' + (here && !here.startsWith('login') ? '?next=' + encodeURIComponent(here) : '');
  return new Promise(() => {});
}

export function requireAuth() {
  if (!signedIn()) signedOut();
}

export const signUp = (email, password, name) =>
  cognito('SignUp', {
    ClientId: cfg().userPoolClientId,
    Username: email,
    Password: password,
    UserAttributes: [{ Name: 'email', Value: email }, ...(name ? [{ Name: 'name', Value: name }] : [])],
  });

export const confirmSignUp = (email, code) =>
  cognito('ConfirmSignUp', { ClientId: cfg().userPoolClientId, Username: email, ConfirmationCode: code });

export const resendCode = (email) =>
  cognito('ResendConfirmationCode', { ClientId: cfg().userPoolClientId, Username: email });

export const forgotPassword = (email) =>
  cognito('ForgotPassword', { ClientId: cfg().userPoolClientId, Username: email });

export const confirmForgotPassword = (email, code, password) =>
  cognito('ConfirmForgotPassword', { ClientId: cfg().userPoolClientId, Username: email, ConfirmationCode: code, Password: password });

export async function changePassword(previous, proposed) {
  return cognito('ChangePassword', { AccessToken: await accessToken(), PreviousPassword: previous, ProposedPassword: proposed });
}

export async function signOut() {
  try { await cognito('GlobalSignOut', { AccessToken: await accessToken() }); } catch { /* signed out locally anyway */ }
  clearTokens();
  location.href = 'login.html';
}

/* ---------- HTTP API ---------- */

async function call(method, path, body, retried = false) {
  const token = await accessToken();
  let res;
  try {
    res = await fetch(cfg().api + path, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'No connection');
  }
  if (res.status === 401 && !retried) {
    try { await refresh(); } catch { return signedOut(); }
    return call(method, path, body, true);
  }
  if (res.status === 401) return signedOut();
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!res.ok) throw new ApiError(res.status, (data && data.error) || shortStatus(res.status));
  return data;
}

function shortStatus(s) {
  if (s === 402) return 'No credits';
  if (s === 429) return 'GPU busy';
  if (s === 404) return 'Not found';
  if (s >= 500) return 'Server error';
  return 'Request failed';
}

const e = encodeURIComponent;
const P = (pid) => `/v1/projects/${e(pid)}`;

export const getMe = () => call('GET', '/v1/me');
export const updateMe = (patch) => call('PATCH', '/v1/me', patch);
export const deleteMe = () => call('DELETE', '/v1/me');

export const listProjects = () => call('GET', '/v1/projects');
export const createProject = (name, model) => call('POST', '/v1/projects', { name, model });
export const getProject = (pid) => call('GET', P(pid));
export const updateProject = (pid, patch) => call('PATCH', P(pid), patch);
export const deleteProject = (pid) => call('DELETE', P(pid));

export const listProbes = (pid) => call('GET', `${P(pid)}/probes`);
export const createProbe = (pid, probe) => call('POST', `${P(pid)}/probes`, probe);
export const putProbe = (pid, id, probe) => call('PUT', `${P(pid)}/probes/${e(id)}`, probe);
export const deleteProbe = (pid, id) => call('DELETE', `${P(pid)}/probes/${e(id)}`);

export const listBenches = (pid) => call('GET', `${P(pid)}/benches`);
export const createBench = (pid, bench) => call('POST', `${P(pid)}/benches`, bench);
export const deleteBench = (pid, id) => call('DELETE', `${P(pid)}/benches/${e(id)}`);
export const putBench = (pid, id, bench) => call('PUT', `${P(pid)}/benches/${e(id)}`, bench);

export const getResults = (pid, fp) => call('GET', `${P(pid)}/results?fp=${e(fp)}`);

export const startJob = (pid, kind, input) => call('POST', `${P(pid)}/jobs`, { kind, input });
export const getJob = (jid) => call('GET', `/v1/jobs/${e(jid)}`);
export const cancelJob = (jid) => call('DELETE', `/v1/jobs/${e(jid)}`);

export const listExports = (pid) => call('GET', `${P(pid)}/exports`);
export const updateExport = (pid, id, patch) => call('PATCH', `${P(pid)}/exports/${e(id)}`, patch);
export const deleteExport = (pid, id) => call('DELETE', `${P(pid)}/exports/${e(id)}`);
export const exportFiles = (pid, id) => call('GET', `${P(pid)}/exports/${e(id)}/files`);

export const getLease = () => call('GET', '/v1/lease');
export const startLease = () => call('POST', '/v1/lease');
export const stopLease = () => call('DELETE', '/v1/lease');

export const listKeys = () => call('GET', '/v1/keys');
export const createKey = (name) => call('POST', '/v1/keys', { name });
export const deleteKey = (kid) => call('DELETE', `/v1/keys/${e(kid)}`);

export const getCredits = () => call('GET', '/v1/credits');
export const checkout = (pack) => call('POST', '/v1/credits/checkout', { pack });
export const subscribe = (plan) => call('POST', '/v1/credits/checkout', { plan });
export const portal = () => call('POST', '/v1/credits/portal');

export const getGallery = () => call('GET', '/v1/gallery');

export const serveUrl = (pid, xid) => `${cfg().api}/serve/${e(pid)}/${e(xid)}/chat/completions`;
export const mcpUrl = () => new URL(`${cfg().api}/mcp`, location.href).href;
