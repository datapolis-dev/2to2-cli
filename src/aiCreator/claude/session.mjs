// The session itself, one per agent: a fresh empty directory with the agent's prompt and, per conversation process, an
// mcp.json naming the agent's MCP endpoint and the conversation its calls belong to; then a loop that waits for the
// person's next chat turn with that agent (each wait tells the portal the session is ready) and hands it to the
// conversation's Claude Code process. Several agents share the terminal, the token and the status line.

import { rmSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  buildClaudeArgs,
  ClaudeProcess,
  DEFAULT_MAX_MCP_OUTPUT_TOKENS,
  describeInit,
  formatCommand,
  MCP_SERVER_NAME,
  resolveClaudeCommand,
} from './claudeProcess.mjs';
import { ConversationPool } from './conversations.mjs';
import { resolveSessionModel } from './modelProbe.mjs';
import { AgentSessionClient, PortalError, serverMessage } from '../../shared/portalClient.mjs';
import { createStatusLine, onExitSignal } from '../../shared/terminal.mjs';

/** How long one wait for the next turn lasts; the portal caps it at its own maximum. */
const NEXT_WAIT_SECONDS = 50;
const RETRY_DELAYS_MS = [2_000, 5_000, 10_000, 30_000];
const CONTROL_TURN_TIMEOUT_MS = 5 * 60 * 1000;
const CONTROL_TURN_TEXT = [
  'This is a control turn before the session starts; nobody is waiting for an answer and no tool should be called.',
  'List every tool you can call, by its exact name. Then describe the instructions you were given: your system prompt',
  'in a few lines, and any other instructions or memory files (CLAUDE.md, user or project settings) you can see.',
  'Say plainly whether you see anything besides this agent\'s own tools and prompt.',
].join(' ');

/** What a refusal of the wait means for the person; these stop the session, anything else is retried. */
const FATAL_WAIT_STATUSES = {
  401: 'The portal does not accept the token (expired or revoked).',
  403: 'The account may not build this app: a session is for its Contributors and the organization\'s Owners.',
  404: 'External sessions are switched off in this environment, or the agent is not in this app.',
  409: 'This agent cannot be driven by a session (only an active App Builder or Analyst can).',
};

/** The token's prefix only — enough to recognise it, useless to anyone reading the output. */
function maskToken(token) {
  return `${token.slice(0, 5)}…(hidden)`;
}

/**
 * The header that binds a process's tool calls to its conversation: the portal records them into that conversation's
 * open turn, and refuses them (not run) when it has none. A client without it — the person's own Claude Code, the
 * control turn — gets plain MCP, recorded into no chat.
 */
const CONVERSATION_HEADER = 'X-Datapolis-Conversation';
const SAMPLE_CONVERSATION = '<conversation id>';

function mcpConfigFor(mcpUrl, token, conversationId = null) {
  const headers = { Authorization: `Bearer ${token}` };
  if (conversationId) headers[CONVERSATION_HEADER] = conversationId;
  return { mcpServers: { [MCP_SERVER_NAME]: { type: 'http', url: mcpUrl, headers } } };
}

/** The mcp.json of one process: `mcp-<conversation id>.json`, or `mcp-control.json` for the control turn. */
function mcpConfigName(conversationId) {
  return conversationId ? `mcp-${String(conversationId).replace(/[^\w<> -]/g, '_')}.json` : 'mcp-control.json';
}

/**
 * Prints what a session would run — the command and the mcp.json, the token masked — and touches neither the portal
 * nor Claude Code.
 */
export function printDryRun({ apiUrl, tenantId, appId, agents, token, model, claudePath, maxMcpOutputTokens }) {
  const command = resolveClaudeCommand(claudePath);
  const dir = join(tmpdir(), 'datapolis-agent-session-XXXXXX');
  const mcpConfigPath = join(dir, mcpConfigName(SAMPLE_CONVERSATION));
  const args = buildClaudeArgs({ mcpConfigPath, promptPath: join(dir, 'prompt.md'), model });
  let portal;
  for (const { agentId, agentName } of agents) {
    portal = new AgentSessionClient({ apiUrl, bearer: token, tenantId, appId, agentId });
    if (agents.length > 1) console.log(`\n${agentName}:`);
    console.log(`Portal API:        ${portal.apiUrl}`);
    console.log(`Session directory: ${dir} (a new empty directory per agent; working directory of every process)`);
    console.log(`prompt.md:         GET ${portal.apiUrl}/${portal.agentPath}/external-session/prompt`);
    console.log(`Turns:             POST ${portal.apiUrl}/${portal.agentPath}/external-session/turns/next?wait=${NEXT_WAIT_SECONDS}&active=<turns in progress>`);
  }
  console.log(`\n${mcpConfigName(SAMPLE_CONVERSATION)} (one per conversation process, removed when it closes):`);
  console.log(JSON.stringify(mcpConfigFor(portal.mcpUrl, maskToken(token), SAMPLE_CONVERSATION), null, 2));
  console.log(`\nCommand, one process per conversation (env MAX_MCP_OUTPUT_TOKENS=${maxMcpOutputTokens ?? DEFAULT_MAX_MCP_OUTPUT_TOKENS}):`);
  console.log(formatCommand(command.file, args));
}

/**
 * One agent's view of the shared status line. With several agents each keeps its own part of the line
 * (`App Builder: waiting · Analyst: turn in progress`) and its log lines carry its name; with one, nothing changes.
 */
function agentStatus(status, parts, name, several) {
  if (!several) return status;
  const render = () => status.set([...parts].map(([agent, text]) => `${agent}: ${text}`).join(' · '));
  return {
    set(text) {
      parts.set(name, text);
      render();
    },
    log: line => status.log(`[${name}] ${line}`),
    clear: () => status.clear(),
  };
}

/**
 * Says which model the session runs on before the first message, as far as Claude Code will tell, and returns its
 * exact name (null when Claude Code did not say). An alias such as `opus` means what this Claude Code and this
 * account make of it, so the name asked for alone does not answer "which Opus".
 */
async function announceModel({ model, claudePath }, status) {
  status.set('Asking Claude Code which model it will use');
  const dir = await mkdtemp(join(tmpdir(), 'datapolis-agent-session-probe-'));
  try {
    const resolved = await resolveSessionModel({ command: resolveClaudeCommand(claudePath), model, cwd: dir, env: process.env });
    if (!resolved) {
      status.log(`Model asked for: ${model ?? "Claude Code's default"} — the exact model is logged with the first message.`);
      return null;
    }
    const exact = `${resolved.label} — ${resolved.name}`;
    const asked = model ? (model === resolved.name ? '' : ` (asked for: ${model})`) : " (Claude Code's default)";
    status.log(`Model: ${exact}${asked}`);
    return resolved.name;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

function startFailure(error) {
  const reason = error instanceof PortalError ? FATAL_WAIT_STATUSES[error.status] : null;
  return `could not start: ${reason ?? ''}${reason ? ` (${serverMessage(error)})` : serverMessage(error)}`;
}

/**
 * Runs one session per agent in `options.agents` (`[{ agentId, agentName }]`, or a single `agentId`) in this terminal,
 * until the portal refuses them or the person stops them; `beforeExit` runs once at the end either way (the wizard
 * revokes its token there). An agent that cannot start is reported and the others go on. Returns the exit code.
 */
export async function runSession(options, { beforeExit } = {}) {
  const agents = options.agents ?? [{ agentId: options.agentId, agentName: 'the agent' }];
  const several = agents.length > 1;
  const status = createStatusLine();
  const parts = new Map();
  let sessions = [];
  let finished = null;
  const finish = () => (finished ??= Promise.resolve(beforeExit?.()).catch(error => console.error(error.message)));
  const removeHandlers = onExitSignal(async () => {
    status.clear();
    console.log(several ? '\nStopping the sessions…' : '\nStopping the session…');
    await Promise.all(sessions.map(session => session.stop()));
    await finish();
  });
  try {
    const announcedModel = await announceModel(options, status);
    const started = await Promise.allSettled(agents.map(agent =>
      startSession({ ...options, announcedModel, agentId: agent.agentId, status: agentStatus(status, parts, agent.agentName, several) })));
    const running = [];
    started.forEach((result, i) => {
      const name = agents[i].agentName;
      if (result.status === 'fulfilled') {
        running.push({ name, session: result.value });
        return;
      }
      status.clear();
      console.error(several ? `${name}: ${startFailure(result.reason)}` : `The session ${startFailure(result.reason)}`);
      parts.delete(name);
    });
    sessions = running.map(({ session }) => session);
    await Promise.all(running.map(({ name, session }) => session.done.then(reason => {
      parts.delete(name);
      status.clear();
      console.log(several ? `${name}: ${reason}` : reason);
    })));
    return 1;
  } finally {
    removeHandlers();
    await finish();
  }
}

/**
 * Starts the session and returns `{ done, stop }`: `done` settles with the reason the session ended, `stop()` ends it
 * — every process closed, the session directory removed.
 */
export async function startSession(options) {
  const { apiUrl, tenantId, appId, agentId, token, model, claudePath, controlTurn, status } = options;
  const portal = new AgentSessionClient({ apiUrl, bearer: token, tenantId, appId, agentId });
  const command = resolveClaudeCommand(claudePath);
  const maxMcpOutputTokens = process.env.MAX_MCP_OUTPUT_TOKENS ?? String(options.maxMcpOutputTokens ?? DEFAULT_MAX_MCP_OUTPUT_TOKENS);
  const stopping = new AbortController();
  // What the portal is told the session runs on: the exact name when Claude Code gave one up front, else the name
  // asked for, until a process reports its own.
  let reportedModel = options.announcedModel ?? model ?? null;
  const loggedModels = new Set(options.announcedModel ? [options.announcedModel] : []);

  status.set('Fetching the agent\'s prompt');
  const prompt = await portal.getPrompt();
  const dir = await mkdtemp(join(tmpdir(), 'datapolis-agent-session-'));
  const promptPath = join(dir, 'prompt.md');
  await writeFile(promptPath, prompt, 'utf8');
  status.log(`Session directory: ${dir}`);

  /** A process for one conversation (null: the control turn), with an mcp.json of its own that goes when it does. */
  const launch = conversationId => {
    const mcpConfigPath = join(dir, mcpConfigName(conversationId));
    const config = JSON.stringify(mcpConfigFor(portal.mcpUrl, token, conversationId), null, 2);
    writeFileSync(mcpConfigPath, config, { encoding: 'utf8', mode: 0o600 });
    const claude = new ClaudeProcess({
      command,
      args: buildClaudeArgs({ mcpConfigPath, promptPath, model }),
      cwd: dir,
      env: { ...process.env, MAX_MCP_OUTPUT_TOKENS: maxMcpOutputTokens },
      label: conversationId ?? 'control',
    });
    claude.once('exit', () => {
      try {
        rmSync(mcpConfigPath, { force: true });
      } catch {
        // The session directory goes at the end anyway.
      }
    });
    return claude;
  };
  const pool = new ConversationPool({
    portal,
    launch,
    log: line => status.log(line),
    status: line => status.set(line),
    // The name a process reports is the exact one — what an alias came to — so it replaces the name asked for,
    // here and in what the portal is told. Each name is said once (a process may report its model in two
    // spellings), and not at all when it is the one announced at the start.
    onModel: seen => {
      if (!loggedModels.has(seen)) status.log(`Model: ${seen}`);
      loggedModels.add(seen);
      reportedModel = seen;
    },
  });

  let cleaned = false;
  const cleanUp = async () => {
    if (cleaned) return;
    cleaned = true;
    stopping.abort();
    await pool.closeAll();
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  };

  const done = (async () => {
    try {
      if (controlTurn) await runControlTurn(launch, status, stopping.signal);
      return await waitForTurns(portal, pool, status, stopping.signal, () => reportedModel);
    } finally {
      await cleanUp();
    }
  })();

  return { done, stop: cleanUp };
}

async function waitForTurns(portal, pool, status, signal, currentModel) {
  let failures = 0;
  status.set('Waiting for a message in the chat');
  while (!signal.aborted) {
    try {
      const turn = await portal.nextTurn({ wait: NEXT_WAIT_SECONDS, model: currentModel(), active: pool.activeTurnIds, signal });
      if (failures > 0) status.set(pool.hasOpenTurn ? 'Turn in progress' : 'Waiting for a message in the chat');
      failures = 0;
      if (turn) pool.deliver(turn);
    } catch (error) {
      if (signal.aborted) break;
      if (error instanceof PortalError && FATAL_WAIT_STATUSES[error.status]) {
        return `${FATAL_WAIT_STATUSES[error.status]} (${serverMessage(error)})`;
      }
      const delay = RETRY_DELAYS_MS[Math.min(failures, RETRY_DELAYS_MS.length - 1)];
      failures += 1;
      status.set(`Portal unreachable (${serverMessage(error)}) — retrying in ${delay / 1000} s`);
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
  return 'Stopped.';
}

/** A first turn of no conversation: what the session sees, written to the log, before any real turn. */
async function runControlTurn(launch, status, signal) {
  status.set('Control turn: asking the session what it sees');
  const control = launch(null);
  try {
    await new Promise(resolve => {
      const timer = setTimeout(resolve, CONTROL_TURN_TIMEOUT_MS);
      signal.addEventListener('abort', resolve, { once: true });
      control.on('stderr', line => status.log(`[claude control] ${line}`));
      control.on('exit', resolve);
      control.on('event', event => {
        if (event.type === 'system' && event.subtype === 'init') {
          for (const line of describeInit(event).lines) status.log(`[control] ${line}`);
        } else if (event.type === 'assistant') {
          for (const block of event.message?.content ?? []) {
            if (block.type === 'text') status.log(`[control] ${block.text}`);
            if (block.type === 'tool_use') status.log(`[control] called a tool: ${block.name}`);
          }
        } else if (event.type === 'result') {
          clearTimeout(timer);
          resolve();
        }
      });
      control.send(CONTROL_TURN_TEXT);
    });
  } finally {
    control.kill();
  }
}
