// The portal's HTTP API as the session driver and the wizard use it. Every call returns the parsed answer or throws
// a PortalError carrying the status and the body, so callers branch on `status` rather than on message text.

const DISCOVERY_PATH = '/.well-known/datapolis.json';
const DISCOVERY_TIMEOUT_MS = 8_000;
const REQUEST_TIMEOUT_MS = 30_000;
/** Above the server's longest wait for the next turn, so the server ends the wait, not the client. */
const LONG_POLL_SLACK_MS = 30_000;
const HEALTHY_BODY = 'Healthy';
const TOKEN_LIFETIME_MS = 24 * 60 * 60 * 1000;

export class PortalError extends Error {
  constructor(status, body, message) {
    super(message);
    this.name = 'PortalError';
    this.status = status;
    this.body = body;
  }
}

/** The server's own words for a refusal, when it sent any. */
export function serverMessage(error) {
  if (!(error instanceof PortalError)) return error?.message ?? String(error);
  const body = error.body;
  if (body && typeof body === 'object') return body.message ?? body.detail ?? body.title ?? error.message;
  return typeof body === 'string' && body.trim() ? body.trim() : error.message;
}

export function trimSlash(url) {
  return url.replace(/\/+$/, '');
}

/**
 * Where the portal's API lives, read from the portal's `/.well-known/datapolis.json`. An empty `portalApiUrl` means
 * the portal's own origin. Null when the portal publishes no such file.
 */
export async function discoverApiUrl(portalUrl) {
  const origin = new URL(portalUrl).origin;
  try {
    const response = await fetch(origin + DISCOVERY_PATH, { signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS) });
    if (!response.ok) return null;
    const body = await response.json();
    if (typeof body?.portalApiUrl !== 'string') return null;
    return body.portalApiUrl.trim() ? trimSlash(new URL(body.portalApiUrl, origin).href) : origin;
  } catch {
    return null;
  }
}

/**
 * The API's health probe: `healthy`, `unhealthy` (it answered, but not healthy), `not-api` (something answered that
 * is not the API — a portal page) or `unreachable`.
 */
export async function checkHealth(apiUrl) {
  try {
    const response = await fetch(`${apiUrl}/healthz`, { signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS) });
    const text = (await response.text()).trim();
    if (text === HEALTHY_BODY && response.ok) return 'healthy';
    if ((response.headers.get('content-type') ?? '').includes('text/html')) return 'not-api';
    return 'unhealthy';
  } catch {
    return 'unreachable';
  }
}

export class PortalClient {
  /** @param {{ apiUrl: string, bearer?: string }} options */
  constructor({ apiUrl, bearer }) {
    this.apiUrl = trimSlash(apiUrl);
    this.bearer = bearer ?? null;
  }

  async request(method, path, { body, query, signal, timeoutMs = REQUEST_TIMEOUT_MS, anonymous = false } = {}) {
    const url = new URL(`${this.apiUrl}/${path}`);
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
    }
    const headers = { Accept: 'application/json' };
    if (!anonymous && this.bearer) headers.Authorization = `Bearer ${this.bearer}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const timeout = AbortSignal.timeout(timeoutMs);
    const response = await fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    const text = await response.text();
    let parsed = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }
    if (!response.ok) {
      throw new PortalError(response.status, parsed, `${method} ${url.pathname} answered ${response.status}`);
    }
    return { status: response.status, body: parsed };
  }

  // --- Sign-in (the wizard) -------------------------------------------------------------------------------------

  async signInWithPassword(email, password) {
    const { body } = await this.request('POST', 'api/public/auth/password-session', {
      body: { email, password },
      anonymous: true,
    });
    return body;
  }

  /** A fresh session for a refresh token; the token is single-use, the answer carries the next one. */
  async refreshSession(refreshToken) {
    const { body } = await this.request('POST', 'api/public/auth/refresh', { body: { refreshToken }, anonymous: true });
    return body;
  }

  async signOut(refreshToken) {
    await this.request('POST', 'api/public/auth/logout', { body: { refreshToken }, anonymous: true });
  }

  async listTenants() {
    return (await this.request('GET', 'api/tenants')).body ?? [];
  }

  /** The apps the caller may edit; a super-admin outside the tenant edits none there and gets the full list. */
  async listEditableApps(tenantId) {
    const managed = (await this.request('GET', `api/tenants/${tenantId}/apps/manageable`, { query: { pageSize: 0 } }))
      .body;
    const editable = (managed?.items ?? []).filter(app => app.canEdit);
    if (editable.length > 0) return editable;
    try {
      return (await this.request('GET', `api/tenants/${tenantId}/apps`)).body ?? [];
    } catch (error) {
      if (error instanceof PortalError && error.status === 403) return [];
      throw error;
    }
  }

  async listAgents(tenantId, appId) {
    return (await this.request('GET', `api/tenants/${tenantId}/apps/${appId}/agents`)).body ?? [];
  }

  /** A personal access token for one day; the answer is `{ token: { id, … }, value }` — the value shown once. */
  async issueAccessToken(tenantId, name) {
    const expiresAt = new Date(Date.now() + TOKEN_LIFETIME_MS).toISOString();
    const { body } = await this.request('POST', `api/tenants/${tenantId}/me/access-tokens`, {
      body: { name, expiresAt },
    });
    return body;
  }

  async revokeAccessToken(tenantId, tokenId) {
    await this.request('DELETE', `api/tenants/${tenantId}/me/access-tokens/${tokenId}`);
  }
}

/** The routes of one (person, agent) pair: the agent's MCP endpoint and the external session beside it. */
export class AgentSessionClient extends PortalClient {
  /** @param {{ apiUrl: string, bearer: string, tenantId: string, appId: string, agentId: string }} options */
  constructor({ apiUrl, bearer, tenantId, appId, agentId }) {
    super({ apiUrl, bearer });
    this.agentPath = `api/tenants/${tenantId}/apps/${appId}/agents/${agentId}`;
  }

  get mcpUrl() {
    return `${this.apiUrl}/${this.agentPath}/mcp`;
  }

  /**
   * The caller's next turn with the agent, or null when none came within `wait` seconds. Every wait is readiness.
   * `active` names the turns this driver is working on; an open turn the portal handed out but the driver does not
   * name (an answer lost on the way, a restarted driver) is handed out again.
   */
  async nextTurn({ wait, model, active = [], signal }) {
    const { status, body } = await this.request('POST', `${this.agentPath}/external-session/turns/next`, {
      query: { wait, model, active: active.join(',') },
      signal,
      timeoutMs: wait * 1000 + LONG_POLL_SLACK_MS,
    });
    return status === 204 ? null : body;
  }

  async postMessage(turnId, text) {
    await this.request('POST', `${this.agentPath}/external-session/turns/${turnId}/messages`, { body: { text } });
  }

  /**
   * Ends the turn. `{ ended: true }`, or `{ wouldLose, message, hint }` when ending would lose unkept work (the turn
   * stays open), or `{ over: message }` when the turn is already gone — cancelled, expired, or ended by a survey.
   */
  async endTurn(turnId, { text, model, force }) {
    try {
      await this.request('POST', `${this.agentPath}/external-session/turns/${turnId}/end`, {
        body: { text: text ?? null, model: model ?? null, force: !!force },
      });
      return { ended: true };
    } catch (error) {
      if (!(error instanceof PortalError) || error.status !== 409) throw error;
      const body = error.body ?? {};
      return Array.isArray(body.wouldLose)
        ? { wouldLose: body.wouldLose, message: body.message, hint: body.hint }
        : { over: serverMessage(error) };
    }
  }

  async getPrompt() {
    return (await this.request('GET', `${this.agentPath}/external-session/prompt`)).body.prompt;
  }

  /** `{ enabled, kind, model }`; a 404 means the feature is switched off in that environment. */
  async getExecutor() {
    return (await this.request('GET', `${this.agentPath}/external-session/executor`)).body;
  }
}
