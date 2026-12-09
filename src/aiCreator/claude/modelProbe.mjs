// Which model a session will run on, asked of Claude Code itself before any message is sent. An alias such as `opus`
// means whatever this Claude Code and this account make of it, and a process says its exact model only once it has
// a message to answer — too late for someone choosing a model. The control protocol's `initialize` request lists
// the models Claude Code offers, each with the exact name its alias stands for, and costs no tokens.

import { ClaudeProcess } from './claudeProcess.mjs';

const PROBE_TIMEOUT_MS = 20_000;
const REQUEST_ID = 'agent-session-models';
/** The list's entry for "no model named": what Claude Code picks on its own. */
const DEFAULT_ENTRY = 'default';

/** Print mode with streaming JSON both ways and nothing loaded: no tools, no MCP servers, no user or project settings. */
function probeArgs(model) {
  const args = [
    '-p',
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--verbose',
    '--tools', '',
    '--strict-mcp-config',
    '--setting-sources', 'local',
    '--disable-slash-commands',
  ];
  if (model) args.push('--model', model);
  return args;
}

/**
 * The model asked for (an alias, an exact name, or nothing — Claude Code's default), looked up in the list Claude
 * Code offers: `{ name, label }` — the exact model name and what Claude Code calls it — or null when the list does
 * not really have it (a name Claude Code does not know, or a Claude Code that gives no exact names).
 */
export function describeModel(models, model) {
  if (!Array.isArray(models)) return null;
  const asked = model || DEFAULT_ENTRY;
  const entry = models.find(candidate => candidate?.value === asked)
    ?? models.find(candidate => candidate?.resolvedModel === asked && candidate.value !== DEFAULT_ENTRY);
  const name = entry?.resolvedModel;
  if (typeof name !== 'string' || !name) return null;
  // The default's own display name says "Default", not which model; the entry it stands for names it.
  const named = entry.value === DEFAULT_ENTRY
    ? models.find(candidate => candidate?.resolvedModel === name && candidate.value !== DEFAULT_ENTRY) ?? entry
    : entry;
  const label = named.displayName;
  // A name Claude Code does not know comes back as an entry of its own, named after itself: echoed, not confirmed.
  if (typeof label !== 'string' || !label || label === name) return null;
  return { name, label };
}

/**
 * Starts Claude Code just long enough to ask which models it offers, and answers {@link describeModel} for the one
 * the session will use. Null when Claude Code does not answer in time or does not know — the session starts
 * anyway, and the exact model shows with the first message.
 */
export function resolveSessionModel({ command, model, cwd, env }) {
  return new Promise(resolve => {
    let claude;
    let timer = null;
    const finish = answer => {
      clearTimeout(timer);
      claude?.kill();
      resolve(answer);
    };
    try {
      claude = new ClaudeProcess({ command, args: probeArgs(model), cwd, env, label: 'model probe' });
    } catch {
      resolve(null);
      return;
    }
    timer = setTimeout(() => finish(null), PROBE_TIMEOUT_MS);
    claude.on('event', event => {
      if (event.type !== 'control_response' || event.response?.request_id !== REQUEST_ID) return;
      finish(describeModel(event.response?.response?.models, model));
    });
    claude.once('exit', () => finish(null));
    claude.child.stdin.write(
      `${JSON.stringify({ type: 'control_request', request_id: REQUEST_ID, request: { subtype: 'initialize' } })}\n`);
  });
}
