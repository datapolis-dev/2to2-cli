// What a session needs from this machine: Claude Code installed and signed in — the session runs on that account.
// One place for the check: `doctor` reports it, `connect` and `run` stop on it (saying how to fix it, for this
// system), and the guided start offers to sign in.

import { spawnSync } from 'node:child_process';

import { EXIT } from '../../exitCodes.mjs';
import { formatItems, isReady } from '../../shared/report.mjs';
import { dim, red, select, yellow } from '../../shared/terminal.mjs';
import { quoteForCmd, resolveClaudeCommand } from './claudeProcess.mjs';

const CHECK_TIMEOUT_MS = 30_000;
export const SIGN_IN_COMMAND = 'claude auth login --claudeai';
const CLAUDE_SUBSCRIPTION = 'claude.ai';

/** How to install Claude Code on this system. */
export function installCommand(platform = process.platform) {
  return platform === 'win32'
    ? 'irm https://claude.ai/install.ps1 | iex   (in PowerShell; then open a new terminal)'
    : 'curl -fsSL https://claude.ai/install.sh | bash   (then open a new terminal)';
}

/**
 * Runs Claude Code once and waits for it. Its stdin is closed — Claude Code reads stdin when it is not a terminal —
 * unless `interactive`, where it shares this terminal (signing in).
 */
export function runClaudeSync(command, args, { runProcess = spawnSync, interactive = false } = {}) {
  const file = command.shell ? quoteForCmd(command.file) : command.file;
  const argv = command.shell ? args.map(quoteForCmd) : args;
  const options = interactive
    ? { stdio: 'inherit', shell: command.shell }
    : { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], shell: command.shell, timeout: CHECK_TIMEOUT_MS, windowsHide: true };
  return runProcess(file, argv, options);
}

function firstLine(text) {
  return String(text ?? '').trim().split(/\r?\n/)[0] ?? '';
}

/**
 * What this machine's Claude Code is: `{ installed: false, found, problem }` (`found` false when there is no claude
 * command at all, true when there is one that does not run), or `{ installed: true, version, signedIn, email, plan,
 * authMethod }`.
 */
export function inspectClaudeCode({ claudePath, runProcess } = {}) {
  const command = resolveClaudeCommand(claudePath);
  const version = runClaudeSync(command, ['--version'], { runProcess });
  if (version.error?.code === 'ENOENT') {
    return { installed: false, found: false, problem: 'Claude Code is not installed (no claude command)' };
  }
  if (version.error || version.status !== 0) {
    const reason = version.error?.message ?? (firstLine(version.stderr) || `exit code ${version.status}`);
    return { installed: false, found: true, problem: `Claude Code does not run (${command.file} --version: ${reason})` };
  }

  let auth = {};
  const status = runClaudeSync(command, ['auth', 'status', '--json'], { runProcess });
  try {
    auth = JSON.parse(status.stdout) ?? {};
  } catch {
    // Not signed in, as far as anyone can tell.
  }
  const plan = auth.subscriptionType ? `plan ${auth.subscriptionType}` : auth.authMethod ?? 'signed in';
  return {
    installed: true,
    version: firstLine(version.stdout) || 'version unknown',
    signedIn: auth.loggedIn === true,
    email: auth.email ?? null,
    plan,
    authMethod: auth.authMethod ?? null,
  };
}

/** A note when the session is billed to something other than a Claude subscription. */
function billingNote(state) {
  return state.authMethod && state.authMethod !== CLAUDE_SUBSCRIPTION
    ? `Claude Code signs in with ${state.authMethod}, not a Claude subscription — the session is billed there.`
    : undefined;
}

/**
 * The provider's report for `doctor`: `{ title, items, ready, found, install }` — items as `formatItems` takes them,
 * `found` whether this machine has a claude command at all, `install` how to install Claude Code on this system.
 */
export function claudeCodeReport({ claudePath, runProcess, platform = process.platform } = {}) {
  const state = inspectClaudeCode({ claudePath, runProcess });
  const items = [];
  if (!state.installed) {
    items.push({ state: 'missing', text: state.problem, fix: `Install it with:  ${installCommand(platform)}` });
  } else {
    items.push({ state: 'ok', text: `Claude Code ${state.version}` });
    items.push(state.signedIn
      ? { state: 'ok', text: `Claude account${state.email ? ` ${state.email}` : ''} (${state.plan}) - the session runs on it`, note: billingNote(state) }
      : { state: 'missing', text: 'Claude Code is not signed in', fix: `Sign in with:  ${SIGN_IN_COMMAND}` });
  }
  return {
    title: 'Claude Code (2to2 ai-creator claude)',
    items,
    ready: isReady(items),
    found: state.installed || state.found,
    install: installCommand(platform),
  };
}

/**
 * The check before a session starts, asking nothing: EXIT.REQUIREMENTS (what is missing and how to fix it printed)
 * when Claude Code is not installed or not signed in, null when the session may start.
 */
export function requireClaudeCode({ claudePath, io, runProcess, platform } = {}) {
  const report = claudeCodeReport({ claudePath, runProcess, platform });
  if (report.ready) return null;
  io.err(['Claude Code is not ready for the session:', ...formatItems(report.items.filter(item => item.state === 'missing'))].join('\n'));
  return EXIT.REQUIREMENTS;
}

/**
 * The guided start's check: says whose Claude the session runs on, and offers to sign in when Claude Code is not.
 * False when the person cannot or will not go on (the reason printed).
 */
export async function checkClaudeInteractively(claudePath) {
  const command = resolveClaudeCommand(claudePath);
  while (true) {
    const state = inspectClaudeCode({ claudePath });
    if (!state.installed) {
      console.log(red(`${state.problem}. Install it with:  ${installCommand()}`));
      return false;
    }
    if (state.signedIn) {
      console.log(`Claude: ${state.email ?? 'signed in'} ${dim(`(${state.plan})`)}`);
      const note = billingNote(state);
      if (note) console.log(yellow(note));
      return true;
    }
    const choice = await select({
      title: 'Claude Code is not signed in.',
      items: [
        { label: 'Sign in to Claude now (opens the browser)', value: 'login' },
        { label: 'Exit', value: 'exit' },
      ],
      canGoBack: false,
    });
    if (choice === 'exit') return false;
    runClaudeSync(command, ['auth', 'login', '--claudeai'], { interactive: true });
  }
}
