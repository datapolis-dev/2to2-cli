// The wizard's middle: the portal sign-in, then tenant → app → agent(s) from menus (Esc steps back), the check that the
// environment has external sessions on, and the session's own token — issued here, revoked when the session ends.
// A connection code from the portal carries all of that already and skips the menus.

import { guardCompatibility } from '../../compat.mjs';
import { ConnectionCodeError, parseConnectionCode } from './connectionCode.mjs';
import { AgentSessionClient, PortalClient, PortalError, serverMessage } from '../../shared/portalClient.mjs';
import { BACK, dim, green, input, red, select, yellow } from '../../shared/terminal.mjs';

const SESSION_AGENT_KINDS = { AppBuilder: 'App Builder', Analyst: 'Analyst' };
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN_PREFIX = 'dpat_';
const MAY_NOT_BUILD_APP =
  'Your account may not build this app. An external session is for the app\'s Contributors and the organization\'s Owners — ask an Owner to make you a Contributor of the app.';
const NOT_A_MEMBER = 'Your account is not an active member of this workspace, so it cannot hold a token there.';
const FEATURE_OFF =
  'External sessions are switched off in this environment (setting ExternalAgentSession__Enabled). Ask whoever runs it to switch them on.';
const CODE_NOT_ACCEPTED =
  'The portal no longer accepts this connection code (its access token has expired or was revoked). Generate a new one in the portal.';
/** The sign-in menu's entries in order — the remembered one is the default next time. */
const SIGN_IN_METHODS = ['password', 'token', 'code'];

/** Ends the wizard before any session with `exitCode`; the reason has been printed. */
export class StopWizard extends Error {
  constructor(exitCode) {
    super(`The wizard stops with exit code ${exitCode}.`);
    this.name = 'StopWizard';
    this.exitCode = exitCode;
  }
}

/** A signed-in portal session: the client, kept fresh with the refresh token, which also ends it. */
class Account {
  constructor(apiUrl, session) {
    this.client = new PortalClient({ apiUrl, bearer: session.accessToken });
    this.refreshToken = session.refreshToken;
  }

  /** Runs `call`, refreshing the session once when its 15-minute access token has run out. */
  async use(call) {
    try {
      return await call(this.client);
    } catch (error) {
      if (!(error instanceof PortalError) || error.status !== 401) throw error;
      await this.refresh();
      return call(this.client);
    }
  }

  async refresh() {
    const session = await this.client.refreshSession(this.refreshToken);
    this.client.bearer = session.accessToken;
    this.refreshToken = session.refreshToken;
  }

  async signOut() {
    await this.client.signOut(this.refreshToken).catch(() => {});
  }
}

/** One candidate is taken without asking (and skipped again on the way back); several are a menu. */
async function pick(title, items, defaultValue) {
  if (items.length === 1) {
    console.log(`${title}: ${items[0].label} ${dim('(the only one)')}`);
    return { value: items[0].value, asked: false };
  }
  const defaultIndex = Math.max(items.findIndex(item => item.value === defaultValue), 0);
  return { value: await select({ title, items, defaultIndex }), asked: true };
}

/**
 * Everything the session needs: `{ apiUrl, tenantId, appId, agents: [{ agentId, agentName }], token, appName, revoke,
 * settings }`, or null when the person cannot go on (a message has been printed). Throws StopWizard when a pasted
 * connection code names a portal that needs a newer 2to2; `io` takes that message.
 */
export async function chooseTarget({ portalUrl, apiUrl, apiTyped, settings, tokenName, io }) {
  const remembered = { portalUrl, apiUrl: apiTyped ? apiUrl : undefined };
  while (true) {
    const method = await select({
      title: 'Sign in to the portal',
      items: [
        { label: 'E-mail and password', value: 'password' },
        { label: 'I have no password (Microsoft / Google sign-in) — paste a token from my profile', value: 'token' },
        { label: 'Paste a connection code from the portal (AI Creator → Connect Claude Code)', value: 'code' },
      ],
      defaultIndex: Math.max(SIGN_IN_METHODS.indexOf(settings.loginMethod), 0),
      canGoBack: false,
    });
    let target;
    if (method === 'password') target = await withPassword(apiUrl, settings, tokenName);
    else if (method === 'code') target = await withPastedCode(io);
    else target = await withPastedToken(apiUrl, settings);
    if (target === BACK) continue;
    if (target) target.settings = { ...remembered, loginMethod: method, ...target.settings };
    return target;
  }
}

// --- E-mail and password ------------------------------------------------------------------------------------------

async function signIn(apiUrl, settings) {
  while (true) {
    const email = await input({ label: 'E-mail', defaultValue: settings.email ?? '' });
    if (email === BACK) return BACK;
    const password = await input({ label: 'Password', secret: true });
    if (password === BACK) continue;
    try {
      const session = await new PortalClient({ apiUrl }).signInWithPassword(email, password);
      return { account: new Account(apiUrl, session), email };
    } catch (error) {
      if (!(error instanceof PortalError) || error.status !== 403) throw error;
      console.log(red('Sign-in failed — wrong e-mail or password. An account that signs in with Microsoft or Google has no password: go back and choose the token instead.'));
    }
  }
}

async function withPassword(apiUrl, settings, tokenName) {
  const signedIn = await signIn(apiUrl, settings);
  if (signedIn === BACK) return BACK;
  const { account, email } = signedIn;
  try {
    const chosen = await chooseAppAgent(account, settings);
    if (!chosen || chosen === BACK) {
      await account.signOut();
      return chosen;
    }
    const { tenant, app, agents } = chosen;

    const issued = await account.use(client => client.issueAccessToken(tenant.id, tokenName)).catch(error => {
      if (error instanceof PortalError && error.status === 403) console.log(red(NOT_A_MEMBER));
      else console.log(red(`The portal did not issue a token for the session: ${serverMessage(error)}`));
      return null;
    });
    if (!issued) return null;
    console.log(dim(`Token "${tokenName}" issued for one day; it is revoked when the session ends.`));

    const revoke = async () => {
      try {
        await account.refresh();
        await account.client.revokeAccessToken(tenant.id, issued.token.id);
        console.log('Session token revoked.');
      } catch (error) {
        console.log(yellow(`Could not revoke the session token (it expires on its own within a day): ${serverMessage(error)}`));
      } finally {
        await account.signOut();
      }
    };
    return {
      apiUrl,
      tenantId: tenant.id,
      appId: app.id,
      agents: agents.map(agent => ({ agentId: agent.id, agentName: agent.name })),
      token: issued.value,
      appName: app.name,
      revoke,
      settings: { email, tenantId: tenant.id, appId: app.id, agentIds: agents.map(agent => agent.id) },
    };
  } catch (error) {
    await account.signOut();
    throw error;
  }
}

/** Tenant, then app, then agent; BACK from the first menu that asked something. Null when there is nothing to pick. */
async function chooseAppAgent(account, settings) {
  const asked = [];
  let step = 'tenant';
  const chosen = {};
  while (true) {
    let result;
    // Coming back to a menu, the choice made there before is the default; the first time, the last session's.
    const preferred = chosen[step]?.id ?? settings[`${step}Id`];
    if (step === 'tenant') result = await chooseTenant(account, preferred);
    else if (step === 'app') result = await chooseApp(account, chosen.tenant, preferred);
    else if (step === 'agents') result = await chooseAgents(account, chosen.tenant, chosen.app, rememberedAgentIds(chosen, settings));
    else return (await featureIsOn(account, chosen)) ? chosen : null;

    if (result === null) return null;
    if (result.value === BACK) {
      while (asked.length && asked.at(-1) === step) asked.pop();
      if (asked.length === 0) return BACK;
      step = asked.pop();
      continue;
    }
    if (result.asked) asked.push(step);
    chosen[step] = result.value;
    step = { tenant: 'app', app: 'agents', agents: 'check' }[step];
  }
}

/** The agents chosen before on the way back, else the last session's (an older settings file names one). */
function rememberedAgentIds(chosen, settings) {
  return chosen.agents?.map(agent => agent.id) ?? settings.agentIds ?? (settings.agentId ? [settings.agentId] : []);
}

async function chooseTenant(account, preferredId) {
  const tenants = await account.use(client => client.listTenants());
  if (tenants.length === 0) {
    console.log(red('Your account belongs to no workspace in this environment.'));
    return null;
  }
  const items = tenants.map(({ tenant, membership }) => ({ label: tenant.name || tenant.slug, hint: membership?.role, value: tenant }));
  return pick('Workspace (tenant)', items, tenants.find(({ tenant }) => tenant.id === preferredId)?.tenant);
}

async function chooseApp(account, tenant, preferredId) {
  const apps = await account.use(client => client.listEditableApps(tenant.id));
  if (apps.length === 0) {
    console.log(yellow(`No app in ${tenant.name} you may edit.`));
    return { value: BACK, asked: false };
  }
  const items = apps.map(app => ({ label: app.name, value: app }));
  return pick('App', items, apps.find(app => app.id === preferredId));
}

/** The agents the session serves — every one of them first when there are several, then each alone. */
async function chooseAgents(account, tenant, app, preferredIds) {
  const agents = (await account.use(client => client.listAgents(tenant.id, app.id)))
    .filter(agent => agent.isActive && SESSION_AGENT_KINDS[agent.kind]);
  if (agents.length === 0) {
    console.log(yellow(`${app.name} has no active App Builder or Analyst. Open the app's chat once in the portal — it sets them up.`));
    return { value: BACK, asked: false };
  }
  const items = agents.map(agent => ({ label: agent.name, hint: SESSION_AGENT_KINDS[agent.kind], value: [agent] }));
  if (agents.length > 1) {
    items.unshift({ label: `All: ${agents.map(agent => agent.name).join(' + ')}`, hint: 'one session each', value: agents });
  }
  const preferred = new Set(preferredIds ?? []);
  const sameAgents = item => item.value.length === preferred.size && item.value.every(agent => preferred.has(agent.id));
  return pick('Agent', items, items.find(sameAgents)?.value);
}

/** Asked before any token is issued: the route answers 404 while the feature is off, 403 to anyone who may not build the app. */
async function featureIsOn(account, { tenant, app, agents }) {
  try {
    await account.use(client =>
      new AgentSessionClient({ apiUrl: client.apiUrl, bearer: client.bearer, tenantId: tenant.id, appId: app.id, agentId: agents[0].id })
        .getExecutor());
    return true;
  } catch (error) {
    if (!(error instanceof PortalError) || (error.status !== 404 && error.status !== 403)) throw error;
    console.log(red(error.status === 404 ? FEATURE_OFF : MAY_NOT_BUILD_APP));
    return false;
  }
}

// --- A token pasted from the profile ------------------------------------------------------------------------------

/**
 * A token works only on the session's own routes, so it cannot list workspaces, apps or agents: their ids are asked
 * for instead (remembered for next time).
 */
async function withPastedToken(apiUrl, settings) {
  const token = await input({ label: 'Personal access token from your profile (dpat_…)', secret: true });
  if (token === BACK) return BACK;
  if (!token.startsWith(TOKEN_PREFIX)) {
    console.log(red(`That is not a personal access token (they start with ${TOKEN_PREFIX}).`));
    return BACK;
  }
  console.log(dim('A token cannot list workspaces or apps; enter the ids (they are remembered for next time).'));
  const ids = {};
  for (const [key, label] of [['tenantId', 'Workspace (tenant) id'], ['appId', 'App id']]) {
    const value = await input({ label, defaultValue: settings[key] ?? '' });
    if (value === BACK) return BACK;
    if (!GUID.test(value)) {
      console.log(red(`"${value}" is not an id.`));
      return BACK;
    }
    ids[key] = value;
  }
  const agentIds = await inputAgentIds(settings);
  if (agentIds === BACK) return BACK;

  const session = new AgentSessionClient({ apiUrl, bearer: token, ...ids, agentId: agentIds[0] });
  try {
    await session.getExecutor();
  } catch (error) {
    if (!(error instanceof PortalError)) throw error;
    const reasons = {
      401: 'The portal does not accept this token for that workspace (another workspace, expired or revoked).',
      404: FEATURE_OFF,
    };
    console.log(red(reasons[error.status] ?? serverMessage(error)));
    return BACK;
  }
  console.log(green('Token accepted.'));
  const agents = agentIds.map((agentId, i) => ({ agentId, agentName: agentIds.length > 1 ? `agent ${i + 1}` : 'the agent' }));
  return { apiUrl, ...ids, agents, token, appName: 'the app', revoke: null, settings: { ...ids, agentIds } };
}

/** One agent id, or several separated by commas — one session each. */
async function inputAgentIds(settings) {
  const remembered = settings.agentIds?.join(', ') ?? settings.agentId ?? '';
  const value = await input({ label: 'Agent id (several: separated by commas)', defaultValue: remembered });
  if (value === BACK) return BACK;
  const agentIds = value.split(',').map(id => id.trim()).filter(Boolean);
  const wrong = agentIds.find(id => !GUID.test(id));
  if (agentIds.length === 0 || wrong !== undefined) {
    console.log(red(`"${wrong ?? value}" is not an id.`));
    return BACK;
  }
  return agentIds;
}

// --- A connection code from the portal ----------------------------------------------------------------------------

async function withPastedCode(io) {
  const code = await input({ label: 'Connection code from the portal (dpsc_…)', secret: true });
  if (code === BACK) return BACK;
  return (await withConnectionCode(code, { io })) ?? BACK;
}

/**
 * The session a connection code describes, once the portal has accepted its token; null when the code or the portal
 * says no (the reason has been printed). The code names its own API, so nothing else is asked. As `connect` does, it
 * first checks that this 2to2 is recent enough for the portal the code names (its `portal` field, which may be
 * another portal than the one typed earlier), and throws StopWizard(EXIT.INCOMPATIBLE) when it is not.
 */
export async function withConnectionCode(code, { io }) {
  let target;
  try {
    target = parseConnectionCode(code);
  } catch (error) {
    if (!(error instanceof ConnectionCodeError)) throw error;
    console.log(red(error.message));
    return null;
  }
  const incompatible = await guardCompatibility(target.portalUrl, { io });
  if (incompatible !== null) throw new StopWizard(incompatible);
  return (await confirmConnectionCode(target)).accepted ? { ...target, revoke: null, settings: {} } : null;
}

/**
 * Asks the portal whether it takes a parsed code's token: `{ accepted: true }`, or `{ accepted: false, rejected }`
 * with the reason printed — `rejected` when the portal refuses the token itself (expired, revoked) or its owner
 * (who may not build the app), not when the feature is off or the portal cannot be reached.
 */
export async function confirmConnectionCode({ apiUrl, tenantId, appId, agents, token }) {
  try {
    await new AgentSessionClient({ apiUrl, bearer: token, tenantId, appId, agentId: agents[0].agentId }).getExecutor();
  } catch (error) {
    if (error instanceof PortalError) {
      const reasons = { 401: CODE_NOT_ACCEPTED, 403: MAY_NOT_BUILD_APP, 404: FEATURE_OFF };
      console.log(red(reasons[error.status] ?? serverMessage(error)));
      return { accepted: false, rejected: error.status === 401 || error.status === 403 };
    }
    console.log(red(`Cannot reach the portal API at ${apiUrl}: ${error.message}`));
    return { accepted: false, rejected: false };
  }
  console.log(green('Connection code accepted.'));
  return { accepted: true };
}
