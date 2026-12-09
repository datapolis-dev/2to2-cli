// One Claude Code process in print mode with streaming JSON both ways: user messages go in on stdin, one JSON event
// per line comes out on stdout. The process is clean on purpose — no built-in tools, no MCP servers but the agent's,
// no user or project settings, the agent's prompt as its system prompt.

import { spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { createInterface } from 'node:readline';

/** The name the agent's MCP server goes by in mcp.json; Claude Code shows its tools as `mcp__<name>__<tool>`. */
export const MCP_SERVER_NAME = 'datapolis-agent';

/** Claude Code cuts MCP results above 25k tokens by default; agent tools (a whole workflow, a page) can be larger. */
export const DEFAULT_MAX_MCP_OUTPUT_TOKENS = 100_000;

const IS_WINDOWS = process.platform === 'win32';

/**
 * The executable to start: `claude` on PATH, or an explicit path. On Windows an npm install is a `.cmd` shim, which
 * Node starts only through the shell.
 */
export function resolveClaudeCommand(explicit) {
  if (explicit) return { file: explicit, shell: IS_WINDOWS && /\.(cmd|bat)$/i.test(explicit) };
  if (!IS_WINDOWS) return { file: 'claude', shell: false };
  for (const dir of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
    if (existsSync(join(dir, 'claude.exe'))) return { file: join(dir, 'claude.exe'), shell: false };
    if (existsSync(join(dir, 'claude.cmd'))) return { file: join(dir, 'claude.cmd'), shell: true };
  }
  return { file: 'claude', shell: false };
}

/** The arguments of a session process; paths are absolute so they do not depend on the working directory. */
export function buildClaudeArgs({ mcpConfigPath, promptPath, model }) {
  const args = [
    '-p',
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--verbose',
    // No built-in tool: the model has the agent's tools and nothing else.
    '--tools', '',
    '--strict-mcp-config',
    '--mcp-config', mcpConfigPath,
    // Print mode has nobody to answer a permission prompt; the agent's tools are allowed, everything else is denied.
    '--allowedTools', `mcp__${MCP_SERVER_NAME}`,
    '--permission-mode', 'dontAsk',
    // The session directory is empty, so the local source loads nothing; user and project settings stay out.
    '--setting-sources', 'local',
    '--disable-slash-commands',
    '--system-prompt-file', promptPath,
  ];
  if (model) args.push('--model', model);
  return args;
}

/** The command line as a person would type it, for logs and the dry run. */
export function formatCommand(file, args) {
  return [file, ...args].map(quoteForDisplay).join(' ');
}

function quoteForDisplay(arg) {
  return arg === '' || /[\s"']/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg;
}

/** An argument quoted for cmd.exe, which starts a `.cmd` shim. */
export function quoteForCmd(arg) {
  return `"${arg.replace(/"/g, '""')}"`;
}

/**
 * The user's words as the model reads them: their text, then the line the portal words for the files the message
 * arrived with — the same line the agent's model reads. A message of nothing but files is its line.
 *
 * @param {{ text?: string | null, attachmentsLine?: string | null }} turn
 */
export function turnText(turn) {
  return [turn.text, turn.attachmentsLine].filter(part => part && part.trim()).join('\n');
}

/**
 * The user's message as Claude Code reads it on stdin: the text, the screen the chat sent as a block of its own, and
 * the images the message arrived with as image blocks — base64, in the Messages API's shape, which is what the
 * streaming input takes. The portal hands the turn's images over in that shape already.
 *
 * @param {string} text
 * @param {string | null} [screenContextJson]
 * @param {{ mediaType: string, data: string }[]} [images]
 */
export function userMessageLine(text, screenContextJson, images = []) {
  const content = [{ type: 'text', text }];
  if (screenContextJson) {
    content.push({ type: 'text', text: `What the user was looking at when they sent this message:\n${prettyJson(screenContextJson)}` });
  }
  for (const image of images) {
    content.push({ type: 'image', source: { type: 'base64', media_type: image.mediaType, data: image.data } });
  }
  return `${JSON.stringify({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null })}\n`;
}

function prettyJson(json) {
  try {
    return JSON.stringify(JSON.parse(json), null, 2);
  } catch {
    return json;
  }
}

/**
 * A running session process. Emits `event` for every JSON line on stdout, `stderr` for every other line, and `exit`
 * once, with the code and signal.
 */
export class ClaudeProcess extends EventEmitter {
  constructor({ command, args, cwd, env, label }) {
    super();
    this.label = label;
    this.exited = false;
    this.child = command.shell
      ? spawn(quoteForCmd(command.file), args.map(quoteForCmd), { cwd, env, shell: true, windowsHide: true })
      : spawn(command.file, args, { cwd, env, windowsHide: true });
    this.child.stdin.on('error', () => {});
    this.child.on('error', error => this.#exit(null, null, error));
    this.child.on('exit', (code, signal) => this.#exit(code, signal));
    createInterface({ input: this.child.stdout }).on('line', line => this.#onLine(line));
    createInterface({ input: this.child.stderr }).on('line', line => line.trim() && this.emit('stderr', line));
  }

  /** Hands the process the next user message; it answers messages in the order they were sent. */
  send(text, screenContextJson = null, images = []) {
    if (this.exited) throw new Error(`The session process ${this.label} has already exited.`);
    this.child.stdin.write(userMessageLine(text, screenContextJson, images));
  }

  kill() {
    if (this.exited) return;
    this.child.stdin.end();
    if (IS_WINDOWS && this.child.pid) {
      // A shell-started process is a tree; taskkill takes all of it.
      spawnSync('taskkill', ['/pid', String(this.child.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true });
    } else {
      this.child.kill('SIGTERM');
    }
  }

  #onLine(line) {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      this.emit('event', JSON.parse(trimmed));
    } catch {
      this.emit('stderr', trimmed);
    }
  }

  #exit(code, signal, error) {
    if (this.exited) return;
    this.exited = true;
    this.emit('exit', { code, signal, error });
  }
}

/**
 * What a process's `system`/`init` event says it was started with — the tools it sees and its MCP servers — as lines
 * for the log, and the servers that did not connect.
 */
export function describeInit(event) {
  const servers = (event.mcp_servers ?? []).map(server => `${server.name} (${server.status})`);
  const failed = (event.mcp_servers ?? []).filter(server => server.status !== 'connected').map(server => server.name);
  return {
    lines: [
      `Model: ${event.model ?? 'unknown'}`,
      `MCP servers: ${servers.join(', ') || 'none'}`,
      `Tools: ${(event.tools ?? []).join(', ') || 'none'}`,
    ],
    failed,
  };
}

/** The model a result event says the turn ran on: the one that wrote the most, when several did. */
export function modelOfResult(result) {
  const usage = result?.modelUsage;
  if (!usage || typeof usage !== 'object') return null;
  const ranked = Object.entries(usage).sort(([, a], [, b]) => (b?.outputTokens ?? 0) - (a?.outputTokens ?? 0));
  return ranked[0]?.[0] ?? null;
}
