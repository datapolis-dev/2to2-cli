// One session process per chat conversation. A turn's user message goes to its conversation's process; what the
// process writes back is relayed to the portal: text between tool calls as notes, the last text as the answer that
// ends the turn. The tool calls themselves need no relaying — they reach the portal over MCP and are recorded there,
// into the open turn of the conversation the process was started for (its mcp.json names that conversation); once
// that turn is over, the portal refuses the process's further calls, so a process outliving its turn is harmless and
// is kept for the conversation's next turn.

import { describeInit, modelOfResult, turnText } from './claudeProcess.mjs';
import { serverMessage } from '../../shared/portalClient.mjs';

/** A process without an open turn is closed after this long — the idle limit of the portal's MCP sessions. */
export const IDLE_PROCESS_LIMIT_MS = 30 * 60 * 1000;
const IDLE_CHECK_INTERVAL_MS = 60 * 1000;

const PROCESS_STOPPED_TEXT = 'The external session stopped before it finished this turn.';
const SHUTDOWN_GRACE_MS = 5_000;

/** The agent's own tool name, without the `mcp__<server>__` prefix Claude Code shows it under. */
function toolName(name) {
  return String(name).split('__').at(-1);
}

/** How a turn that is gone (cancelled, past its limit, ended by a survey) is reported once. */
function describeOver(turnId, message) {
  return `Turn ${turnId} is already over: ${message}`;
}

export class ConversationPool {
  /**
   * @param {{ portal: import('../../shared/portalClient.mjs').AgentSessionClient,
   *           launch: (conversationId: string) => import('./claudeProcess.mjs').ClaudeProcess,
   *           log: (line: string) => void, status: (line: string) => void, onModel: (model: string) => void }} options
   */
  constructor({ portal, launch, log, status, onModel }) {
    this.portal = portal;
    this.launch = launch;
    this.log = log;
    this.status = status;
    this.onModel = onModel;
    /** @type {Map<string, { process: any, queue: any[], lastActivity: number, model: string | null }>} */
    this.conversations = new Map();
    /** Turns handed to a process and not yet ended (or found over) — what the portal must not hand out again. */
    this.openTurns = new Set();
    /** Turns being ended because their process stopped — awaited on shutdown. */
    this.closing = [];
    this.idleTimer = setInterval(() => this.#closeIdle(), IDLE_CHECK_INTERVAL_MS);
    this.idleTimer.unref();
  }

  get hasOpenTurn() {
    return [...this.conversations.values()].some(entry => entry.queue.length > 0);
  }

  /** The ids of the turns this driver is working on, sent with every wait for the next turn. */
  get activeTurnIds() {
    return [...this.openTurns];
  }

  /**
   * Hands a turn the portal gave out to its conversation's process, starting one when the conversation has none. A
   * turn handed out again (its first answer was lost, or the driver restarted) is treated like any other: it goes to
   * the conversation's live process, or starts one without the conversation's earlier history.
   */
  deliver(turn) {
    if (this.openTurns.has(turn.turnId)) {
      this.log(`Turn ${turn.turnId} was handed out again while it is in progress here; ignored.`);
      return;
    }
    let entry = this.conversations.get(turn.conversationId);
    if (!entry) {
      if (!turn.conversationIsNew) {
        this.log(`Conversation ${turn.conversationId} began before this session; its earlier messages are not in the session's context.`);
      }
      entry = this.#start(turn.conversationId);
    }
    entry.lastActivity = Date.now();
    this.openTurns.add(turn.turnId);
    this.#enqueue(entry, { turn, reminded: false, pendingText: null, lastPosted: null, over: false, chain: Promise.resolve() });
    entry.process.send(turnText(turn), turn.screenContextJson, turn.images ?? []);
    this.status(`Turn in progress (${turn.agentName})`);
  }

  /** Stops every process; a turn still open is ended with what it has, within a short grace period. */
  async closeAll() {
    clearInterval(this.idleTimer);
    const entries = [...this.conversations.values()];
    const exited = entries.map(entry => new Promise(resolve => {
      if (entry.process.exited) resolve();
      else entry.process.once('exit', () => setImmediate(resolve));
    }));
    for (const entry of entries) entry.process.kill();
    const grace = new Promise(resolve => setTimeout(resolve, SHUTDOWN_GRACE_MS).unref());
    await Promise.race([Promise.all(exited).then(() => Promise.all(this.closing)), grace]);
  }

  #start(conversationId) {
    const process = this.launch(conversationId);
    const entry = { process, queue: [], lastActivity: Date.now(), model: null };
    this.conversations.set(conversationId, entry);
    process.on('event', event => this.#onEvent(entry, event));
    process.on('stderr', line => this.log(`[claude ${conversationId.slice(0, 8)}] ${line}`));
    process.on('exit', ({ code, error }) => this.#onExit(conversationId, entry, code, error));
    return entry;
  }

  #enqueue(entry, work) {
    entry.queue.push(work);
  }

  #onEvent(entry, event) {
    entry.lastActivity = Date.now();
    if (event.type === 'system' && event.subtype === 'init') this.#onInit(entry, event);
    const work = entry.queue[0];
    if (!work) return;
    if (event.type === 'assistant') this.#onAssistant(entry, work, event.message);
    if (event.type === 'result') {
      entry.queue.shift();
      this.#later(work, () => this.#finish(entry, work, event));
    }
  }

  /** A process that could not reach the agent's MCP server would answer without the agent's tools: said at once. */
  #onInit(entry, event) {
    if (event.model) this.#model(entry, event.model);
    const { failed } = describeInit(event);
    if (failed.length > 0) this.log(`The session process could not connect to: ${failed.join(', ')} — the agent's tools are missing.`);
  }

  #onAssistant(entry, work, message) {
    if (message?.model) this.#model(entry, message.model);
    for (const block of message?.content ?? []) {
      if (block.type === 'text' && block.text?.trim()) {
        this.#flushNote(work);
        work.pendingText = block.text;
      } else if (block.type === 'tool_use') {
        this.#flushNote(work);
        this.status(`Turn in progress: ${toolName(block.name)}`);
      }
    }
  }

  /** A text followed by more work is a note: it goes to the chat at once, in order. */
  #flushNote(work) {
    const text = work.pendingText;
    if (!text) return;
    work.pendingText = null;
    work.lastPosted = text;
    this.#later(work, async () => {
      if (work.over) return;
      try {
        await this.portal.postMessage(work.turn.turnId, text);
      } catch (error) {
        this.#report(work, error);
      }
    });
  }

  async #finish(entry, work, result) {
    if (work.over) return this.#release(work);
    const model = modelOfResult(result) ?? entry.model;
    if (model) this.#model(entry, model);
    let text = work.pendingText;
    if (!text && result.result?.trim() && result.result !== work.lastPosted) text = result.result;
    if (!text && result.is_error) text = `The external session could not finish this turn (${result.subtype ?? 'error'}).`;
    try {
      const ended = await this.portal.endTurn(work.turn.turnId, { text, model, force: work.reminded });
      if (ended.wouldLose) return this.#remind(entry, work, ended);
      if (ended.ended) {
        this.status('Answer sent — waiting for a message in the chat');
      } else {
        this.log(describeOver(work.turn.turnId, ended.over));
        this.status('Waiting for a message in the chat');
      }
    } catch (error) {
      this.#report(work, error);
    }
    // Released whatever the outcome: a turn the portal could not be told about is handed out again on a later wait.
    this.#release(work);
  }

  #release(work) {
    this.openTurns.delete(work.turn.turnId);
  }

  /** Ending would lose unkept work: the model is told once, and its next answer ends the turn whatever it did. */
  #remind(entry, work, refusal) {
    const lines = [refusal.message, ...refusal.wouldLose.map(item => `- ${item}`), refusal.hint].filter(Boolean);
    this.log(`Turn ${work.turn.turnId}: ending would lose work; reminding the model once.`);
    this.#enqueue(entry, { ...work, reminded: true, pendingText: null, lastPosted: null, chain: Promise.resolve() });
    entry.process.send(lines.join('\n'));
  }

  #report(work, error) {
    if (error?.status === 409 || error?.status === 404) {
      work.over = true;
      this.#release(work);
      this.log(describeOver(work.turn.turnId, serverMessage(error)));
      return;
    }
    this.log(`Turn ${work.turn.turnId}: ${serverMessage(error)}`);
  }

  /** Posts of one turn run one after another, so the chat gets them in the order the model wrote them. */
  #later(work, step) {
    work.chain = work.chain.then(step, step);
    return work.chain;
  }

  #model(entry, model) {
    entry.model = model;
    this.onModel(model);
  }

  #onExit(conversationId, entry, code, error) {
    if (this.conversations.get(conversationId) === entry) this.conversations.delete(conversationId);
    const unfinished = entry.queue.splice(0);
    if (error) this.log(`The session process for ${conversationId} could not run: ${error.message}`);
    else if (unfinished.length > 0) this.log(`The session process for ${conversationId} exited (code ${code}).`);
    for (const work of unfinished) {
      this.closing.push(this.#later(work, async () => {
        if (work.over) return;
        try {
          await this.portal.endTurn(work.turn.turnId, { text: work.pendingText ?? PROCESS_STOPPED_TEXT, model: entry.model, force: true });
        } catch (failure) {
          this.#report(work, failure);
        }
      }).finally(() => this.#release(work)));
    }
  }

  #closeIdle() {
    const now = Date.now();
    for (const [conversationId, entry] of this.conversations) {
      if (entry.queue.length === 0 && now - entry.lastActivity > IDLE_PROCESS_LIMIT_MS) {
        this.log(`Closing the idle session process of conversation ${conversationId}.`);
        this.conversations.delete(conversationId);
        entry.process.kill();
      }
    }
  }
}
