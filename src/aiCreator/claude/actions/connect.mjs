// `2to2 ai-creator claude connect <dpsc_…>`: a session from a connection code copied in the portal, asking nothing.
// The code's token is not revoked when the session ends — the person chose it, and may use it elsewhere.

import { guardCompatibility } from '../../../compat.mjs';
import { EXIT } from '../../../exitCodes.mjs';
import { requireClaudeCode } from '../check.mjs';
import { ConnectionCodeError, parseConnectionCode } from '../connectionCode.mjs';
import { printDryRun, runSession } from '../session.mjs';
import { confirmConnectionCode } from '../wizardTarget.mjs';
import { sessionOptions } from './options.mjs';

/**
 * Reads the code (4 when it cannot be read), then — unless it is a dry run, which only prints what would run —
 * checks that this 2to2 is recent enough for the code's portal (5), that Claude Code is ready (3), and that the portal
 * still takes the code (4 when it refuses it, 1 when it cannot say), and runs the session.
 */
export async function connect({ args, values }, { io }) {
  let target;
  try {
    target = parseConnectionCode(args.code);
  } catch (error) {
    if (!(error instanceof ConnectionCodeError)) throw error;
    io.err(error.message);
    return EXIT.CONNECTION_CODE;
  }
  const options = sessionOptions(values);
  if (values['dry-run']) {
    printDryRun({ ...target, ...options });
    return EXIT.OK;
  }

  const incompatible = await guardCompatibility(target.portalUrl, { io });
  if (incompatible !== null) return incompatible;
  const missing = requireClaudeCode({ claudePath: values.claude, io });
  if (missing !== null) return missing;
  const confirmation = await confirmConnectionCode(target);
  if (!confirmation.accepted) return confirmation.rejected ? EXIT.CONNECTION_CODE : EXIT.ERROR;

  const names = target.agents.map(agent => agent.agentName).join(' and ');
  console.log(`Connecting — ${names} in ${target.appName}. Leave this window open; Ctrl+C ends the session.`);
  return runSession({ ...target, ...options });
}
