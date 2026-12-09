// A connection code from the portal (AI Creator → "Connect Claude Code"): one string carrying everything a session
// needs — the API's address, the tenant, the app, its agents and the access token the person chose there. The portal
// knows all but the token for the person who is signed in there, so a session starts with one paste instead of ids
// looked up by hand; this is the start for an account that signs in with Microsoft or Google and has no password to
// give the wizard.

export const CONNECTION_CODE_PREFIX = 'dpsc_';

/** The payload's shape; a portal that changes it raises the number, and an older 2to2 says so instead of guessing. */
const CONNECTION_CODE_VERSION = 1;
const TOKEN_PREFIX = 'dpat_';
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const NOT_A_CODE = `That is not a connection code (they start with ${CONNECTION_CODE_PREFIX}).`;
const DAMAGED = 'The connection code is damaged or incomplete — copy it again from the portal.';
const NEWER_PORTAL =
  'This connection code comes from a newer portal than this 2to2 understands — update it with: 2to2 upgrade';

/** A code that cannot be used; the message is written for the person who pasted it. */
export class ConnectionCodeError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConnectionCodeError';
  }
}

/**
 * What a code carries: `{ apiUrl, portalUrl, tenantId, appId, appName, agents: [{ agentId, agentName }], token }`.
 * `portalUrl` is the origin of the portal the code was copied in, or null when the code does not name one (codes from
 * portals that predate the field) or names something that is not an http(s) address: it serves only the version
 * check, so its absence is no reason to refuse the code.
 * Throws a ConnectionCodeError for anything else. Whitespace is dropped first: a terminal wraps a long paste.
 */
export function parseConnectionCode(text) {
  const code = String(text ?? '').replace(/\s+/g, '');
  if (!code.startsWith(CONNECTION_CODE_PREFIX)) throw new ConnectionCodeError(NOT_A_CODE);

  let payload;
  try {
    payload = JSON.parse(Buffer.from(code.slice(CONNECTION_CODE_PREFIX.length), 'base64url').toString('utf8'));
  } catch {
    throw new ConnectionCodeError(DAMAGED);
  }
  if (!payload || typeof payload !== 'object') throw new ConnectionCodeError(DAMAGED);
  if (payload.v !== CONNECTION_CODE_VERSION) throw new ConnectionCodeError(NEWER_PORTAL);

  const agents = Array.isArray(payload.agents) ? payload.agents : [];
  const complete =
    isHttpUrl(payload.api) &&
    GUID.test(payload.tenant) &&
    GUID.test(payload.app) &&
    typeof payload.token === 'string' &&
    payload.token.startsWith(TOKEN_PREFIX) &&
    agents.length > 0 &&
    agents.every(agent => agent && GUID.test(agent.id));
  if (!complete) throw new ConnectionCodeError(DAMAGED);

  return {
    apiUrl: payload.api.replace(/\/+$/, ''),
    portalUrl: isHttpUrl(payload.portal) ? new URL(payload.portal).origin : null,
    tenantId: payload.tenant,
    appId: payload.app,
    appName: nameOr(payload.appName, 'the app'),
    agents: agents.map((agent, i) => ({
      agentId: agent.id,
      agentName: nameOr(agent.name, agents.length > 1 ? `agent ${i + 1}` : 'the agent'),
    })),
    token: payload.token,
  };
}

function isHttpUrl(value) {
  if (typeof value !== 'string') return false;
  try {
    return ['http:', 'https:'].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

function nameOr(value, fallback) {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}
