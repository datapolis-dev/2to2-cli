// The guided start (`2to2 ai-creator claude start`): Claude Code's sign-in, the portal's address, the portal sign-in,
// then tenant, app and agent — or all of the app's agents, a session each — from menus; it issues the token itself
// and revokes it when the session ends.

import { hostname } from 'node:os';

import { guardCompatibility } from '../../compat.mjs';
import { loadAiCreatorSettings, saveAiCreatorSettings } from '../../config.mjs';
import { EXIT } from '../../exitCodes.mjs';
import { checkClaudeInteractively } from './check.mjs';
import { runSession } from './session.mjs';
import { Aborted, BACK, bold, dim, green, input, red, releaseInput, select, yellow } from '../../shared/terminal.mjs';
import { chooseTarget, StopWizard } from './wizardTarget.mjs';
import { checkHealth, discoverApiUrl, trimSlash } from '../../shared/portalClient.mjs';

const DEFAULT_PORTAL_URL = 'https://2to2.ai/';

/** The wizard's whole run; returns the process exit code. `io` takes the messages that stop it before a session. */
export async function runWizard({ model, claudePath, maxMcpOutputTokens, controlTurn, io }) {
  const settings = await loadAiCreatorSettings();
  let target;
  try {
    console.log(bold('Datapolis — external agent session'));
    if (!(await checkClaudeInteractively(claudePath))) return stopBefore(EXIT.REQUIREMENTS);
    const portal = await choosePortal(settings);
    if (!portal) return stopBefore(EXIT.ERROR);
    const incompatible = await guardCompatibility(portal.portalUrl, { io });
    if (incompatible !== null) return stopBefore(incompatible);
    target = await chooseTarget({ ...portal, settings, tokenName: `agent-session ${hostname()} ${today()}`, io });
    if (!target) return stopBefore(EXIT.ERROR);
  } catch (error) {
    releaseInput();
    if (error instanceof StopWizard) return error.exitCode;
    if (error instanceof Aborted) {
      console.log(`\n${error.message}`);
      return EXIT.STOPPED;
    }
    throw error;
  }
  releaseInput();

  await saveSettings(target.settings);
  const names = target.agents.map(agent => agent.agentName).join(' and ');
  console.log(`\n${green('Connecting')} — ${names} in ${target.appName}. Leave this window open; Ctrl+C ends the session.`);
  return runSession(
    {
      apiUrl: target.apiUrl,
      tenantId: target.tenantId,
      appId: target.appId,
      agents: target.agents,
      token: target.token,
      model,
      claudePath,
      maxMcpOutputTokens,
      controlTurn,
    },
    { beforeExit: target.revoke },
  );
}

/** Ends the wizard before any session: stdin released so the process can exit. */
function stopBefore(exitCode) {
  releaseInput();
  return exitCode;
}

// --- Portal address --------------------------------------------------------------------------------------------

function normalizePortalUrl(text) {
  const trimmed = text.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return /^(localhost|127\.|\[::1\])/i.test(trimmed) ? `http://${trimmed}` : `https://${trimmed}`;
}

/**
 * The portal's address, and its API's: read from the portal, or asked when the portal does not publish it. Null when
 * the API cannot be reached and the person chooses to exit: an error they acknowledged, not a stop.
 */
async function choosePortal(settings) {
  let typed = null;
  while (true) {
    typed ??= await input({
      label: '\nPortal address (e.g. https://2to2.ai/ or http://localhost:5173/)',
      defaultValue: settings.portalUrl ?? DEFAULT_PORTAL_URL,
      canGoBack: false,
    });
    let portalUrl;
    try {
      portalUrl = new URL(normalizePortalUrl(typed)).href;
    } catch {
      console.log(red(`"${typed}" is not an address.`));
      typed = null;
      continue;
    }

    let apiUrl = await discoverApiUrl(portalUrl);
    let apiTyped = false;
    if (!apiUrl) {
      console.log(yellow(`${portalUrl} does not say where its API is (no /.well-known/datapolis.json).`));
      const answer = await input({ label: 'Portal API address', defaultValue: settings.apiUrl ?? '' });
      if (answer === BACK || !answer) {
        typed = null;
        continue;
      }
      apiUrl = trimSlash(normalizePortalUrl(answer));
      apiTyped = true;
    }

    const health = await checkHealth(apiUrl);
    if (health === 'healthy') {
      console.log(`${green('API is up')} ${dim(apiUrl)}`);
      return { portalUrl, apiUrl, apiTyped };
    }
    if (health === 'not-api') {
      console.log(yellow(`${apiUrl} answers, but not with the API's health probe — continuing; sign-in will tell.`));
      return { portalUrl, apiUrl, apiTyped };
    }
    console.log(red(health === 'unhealthy' ? `The API at ${apiUrl} reports it is not healthy.` : `Cannot reach the API at ${apiUrl}.`));
    const next = await select({
      title: 'What now?',
      items: [
        { label: 'Try again', value: 'retry' },
        { label: 'Another address', value: 'change' },
        { label: 'Exit', value: 'exit' },
      ],
      canGoBack: false,
    });
    if (next === 'exit') return null;
    if (next === 'change') typed = null;
  }
}

// --- Last choices -------------------------------------------------------------------------------------------------

/** The last choices — addresses, e-mail, ids — never a password or a token. */
async function saveSettings(settings) {
  try {
    await saveAiCreatorSettings(settings);
  } catch (error) {
    console.log(dim(`(Could not remember these choices: ${error.message})`));
  }
}

function today() {
  return new Date().toISOString().slice(0, 10);
}
