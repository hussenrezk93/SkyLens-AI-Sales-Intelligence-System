/**
 * API client for the preview UI.
 *
 * The one thing worth getting right here is token rotation: access tokens live
 * fifteen minutes and refresh tokens rotate on every use, so a page left open
 * must swap them without the user noticing — and must store the new refresh
 * token, because presenting a spent one revokes every session.
 */

const PREFIX = '/api/v1';
const STORAGE_KEY = 'skylens.session';

let session = load();
const listeners = new Set();

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function save(next) {
  session = next;
  try {
    if (next) localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* a private window just means the session lasts one tab */
  }
  for (const listener of listeners) listener(next);
}

export const getSession = () => session;
export const onSessionChange = listener => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Thrown for any non-2xx response, carrying the API's stable error code. */
export class ApiError extends Error {
  constructor(status, body) {
    super(body?.error?.message ?? `Request failed with ${status}`);
    this.name = 'ApiError';
    this.status = status;
    this.code = body?.error?.code ?? 'UNKNOWN';
    this.details = body?.error?.details;
    this.messageAr = body?.error?.messageAr;
    this.requestId = body?.requestId;
  }
}

async function raw(path, { method = 'GET', body, token } = {}) {
  const response = await fetch(`${PREFIX}${path}`, {
    method,
    headers: {
      Accept: 'application/json',
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  const text = await response.text();
  let parsed = null;
  try {
    parsed = text.length > 0 ? JSON.parse(text) : null;
  } catch {
    parsed = { error: { message: text } };
  }

  if (!response.ok) throw new ApiError(response.status, parsed);
  return parsed;
}

let refreshing = null;

/**
 * Swaps an expired access token for a fresh pair.
 *
 * Concurrent 401s share one refresh: firing several would rotate the token
 * repeatedly, and the second attempt would present a value the first had
 * already spent — which the API treats as a leak and punishes by ending every
 * session.
 */
async function refresh() {
  if (refreshing) return refreshing;

  refreshing = (async () => {
    try {
      const result = await raw('/auth/refresh', {
        method: 'POST',
        body: { refreshToken: session.tokens.refreshToken },
      });
      save({ user: result.data.user, tokens: result.data.tokens });
      return result.data.tokens.accessToken;
    } catch (error) {
      save(null);
      throw error;
    } finally {
      refreshing = null;
    }
  })();

  return refreshing;
}

async function request(path, options = {}) {
  if (!session) throw new ApiError(401, { error: { code: 'UNAUTHENTICATED', message: 'Not signed in' } });

  try {
    return await raw(path, { ...options, token: session.tokens.accessToken });
  } catch (error) {
    if (error.status !== 401 || error.code === 'INVALID_CREDENTIALS') throw error;
    return raw(path, { ...options, token: await refresh() });
  }
}

// --- Auth -------------------------------------------------------------------

export async function login(email, password) {
  const result = await raw('/auth/login', { method: 'POST', body: { email, password } });
  save({ user: result.data.user, tokens: result.data.tokens });
  return result.data.user;
}

export async function logout() {
  try {
    await request('/auth/logout', { method: 'POST', body: { allDevices: false, refreshToken: session?.tokens?.refreshToken } });
  } catch {
    /* signing out locally matters more than the server acknowledging it */
  }
  save(null);
}

export const can = permission => Boolean(session?.user?.permissions?.includes(permission));

// --- Endpoints used by the preview -----------------------------------------

const qs = params => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params ?? {})) {
    if (value === undefined || value === null || value === '') continue;
    search.set(key, String(value));
  }
  const string = search.toString();
  return string ? `?${string}` : '';
};

export const api = {
  me: () => request('/auth/me'),

  company: () => request('/company'),
  readiness: () => request('/company/readiness'),
  brain: () => request('/company/brain'),
  saveBrain: body => request('/company/brain', { method: 'PUT', body }),
  // FR-CB-05: writes only the `structured` slot, never the user's own input.
  structureBrain: () => request('/company/brain/structure', { method: 'POST', body: {} }),
  services: () => request('/services'),
  connectors: () => request('/connectors'),

  campaigns: params => request(`/campaigns${qs(params)}`),
  campaign: id => request(`/campaigns/${id}`),
  createCampaign: body => request('/campaigns', { method: 'POST', body }),
  estimate: (id, params) => request(`/campaigns/${id}/estimate${qs(params)}`),
  generate: id => request(`/campaigns/${id}/generate`, { method: 'POST', body: {} }),
  jobs: campaignId => request(`/campaigns/${campaignId}/jobs`),
  job: id => request(`/jobs/${id}`),
  retryJob: id => request(`/jobs/${id}/retry`, { method: 'POST', body: {} }),
  stopJob: id => request(`/jobs/${id}/stop`, { method: 'POST', body: {} }),
  sourceRuns: id => request(`/jobs/${id}/source-runs`),

  leads: params => request(`/leads${qs(params)}`),
  campaignLeads: (campaignId, params) => request(`/campaigns/${campaignId}/leads${qs(params)}`),
  lead: id => request(`/leads/${id}`),
  updateLead: (id, body) => request(`/leads/${id}`, { method: 'PATCH', body }),
  copilot: (id, refreshIt) => request(`/leads/${id}/copilot${qs({ refresh: refreshIt })}`, { method: 'POST', body: {} }),

  recordOutcome: (leadId, body) => request(`/leads/${leadId}/outcomes`, { method: 'POST', body }),
  startFeedback: sessionId => request(`/feedback/${sessionId}/start`, { method: 'POST', body: {} }),
  answerFeedback: (sessionId, body) => request(`/feedback/${sessionId}/answer`, { method: 'POST', body }),

  /**
   * Sends a whole sheet of answers.
   *
   * Sequentially, not in parallel: the API completes the session on the last
   * unanswered question, and two answers landing together would race that
   * completion. The caller sees one action either way.
   */
  answerAllFeedback: async (sessionId, answers) => {
    let result = null;
    for (const [sequenceNo, answerText] of answers) {
      result = await request(`/feedback/${sessionId}/answer`, {
        method: 'POST',
        body: { sequenceNo, answerText },
      });
    }
    return result;
  },
  skipFeedback: sessionId => request(`/feedback/${sessionId}/skip`, { method: 'POST', body: {} }),
  followUps: params => request(`/follow-ups${qs(params)}`),

  budget: () => request('/budget'),
  calculator: params => request(`/budget/calculator${qs(params)}`),

  learningSummary: () => request('/learning/summary'),
  insights: params => request(`/learning/insights${qs(params)}`),
  insight: id => request(`/learning/insights/${id}`),
  decideInsight: (id, body) => request(`/learning/insights/${id}/decision`, { method: 'POST', body }),
  revertInsight: id => request(`/learning/insights/${id}/revert`, { method: 'POST', body: {} }),

  dashboard: params => request(`/dashboard${qs(params)}`),
  accuracy: params => request(`/dashboard/accuracy${qs(params)}`),
};
