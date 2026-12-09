// `2to2 ai-creator claude run`: a session with everything given on the command line — the portal (or its API), the
// tenant, the app, one or more agents and an access token the person issued themselves.

import { guardCompatibility } from '../../../compat.mjs';
import { EXIT } from '../../../exitCodes.mjs';
import { discoverApiUrl, trimSlash } from '../../../shared/portalClient.mjs';
import { requireClaudeCode } from '../check.mjs';
import { printDryRun, runSession } from '../session.mjs';
import { sessionOptions } from './options.mjs';

const REQUIRED = ['tenant', 'app', 'agent', 'token'];

function isHttpUrl(text) {
  try {
    return ['http:', 'https:'].includes(new URL(text).protocol);
  } catch {
    return false;
  }
}

/**
 * 2 when something is missing or the API cannot be found; a dry run prints what would run. Otherwise checks that this
 * 2to2 is recent enough for the portal (5; skipped when only --api names the API) and that Claude Code is ready (3),
 * then runs the session.
 */
export async function run({ values, help }, { io }) {
  const missing = REQUIRED.filter(name => !values[name]);
  if (!values.portal && !values.api) missing.unshift('portal');
  if (missing.length > 0) {
    io.err(`Missing: ${missing.map(name => `--${name}`).join(', ')}\n\n${help}`);
    return EXIT.USAGE;
  }
  for (const name of ['portal', 'api']) {
    if (values[name] !== undefined && !isHttpUrl(values[name])) {
      io.err(`--${name}: "${values[name]}" is not an http:// or https:// address.`);
      return EXIT.USAGE;
    }
  }

  const dryRun = values['dry-run'];
  const apiUrl = await resolveApiUrl(values, dryRun, io);
  if (!apiUrl) return EXIT.USAGE;

  const session = {
    apiUrl,
    tenantId: values.tenant,
    appId: values.app,
    agents: values.agent.map(agentId => ({ agentId, agentName: agentId.slice(0, 8) })),
    token: values.token,
    ...sessionOptions(values),
  };
  if (dryRun) {
    printDryRun(session);
    return EXIT.OK;
  }

  const incompatible = await guardCompatibility(values.portal, { io });
  if (incompatible !== null) return incompatible;
  const notReady = requireClaudeCode({ claudePath: values.claude, io });
  if (notReady !== null) return notReady;
  return runSession(session);
}

async function resolveApiUrl(values, dryRun, io) {
  if (values.api) return trimSlash(values.api);
  const discovered = await discoverApiUrl(values.portal);
  if (discovered) return discovered;
  const origin = new URL(values.portal).origin;
  if (dryRun) {
    io.out(`(${origin}/.well-known/datapolis.json not readable — the dry run assumes the API is on the portal's origin.)\n`);
    return origin;
  }
  io.err(`${origin} publishes no /.well-known/datapolis.json; pass the API's address with --api.`);
  return null;
}
