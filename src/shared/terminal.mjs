// The terminal side of the wizard and the driver: arrow-key menus and text fields on a TTY (Enter selects, Esc goes
// back), numbered lists and plain lines without one, and a single status line that log lines scroll above.

import { createInterface, emitKeypressEvents } from 'node:readline';

import { EXIT } from '../exitCodes.mjs';

/** What a menu or a field returns when the person goes back (Esc, or 0 / "back" without a TTY). */
export const BACK = Symbol('back');

/** What a secret field shows for each character typed. */
const SECRET_MASK = '*';

export class Aborted extends Error {
  constructor() {
    super('Stopped by the user.');
    this.name = 'Aborted';
  }
}

const isTty = () => Boolean(process.stdin.isTTY && process.stdout.isTTY);
const color = (code, text) => (process.stdout.isTTY ? `\x1b[${code}m${text}\x1b[0m` : text);
export const dim = text => color(2, text);
export const bold = text => color(1, text);
export const cyan = text => color(36, text);
export const yellow = text => color(33, text);
export const red = text => color(31, text);
export const green = text => color(32, text);

// --- Without a TTY: one line at a time from stdin ---------------------------------------------------------------

let lineReader = null;
const bufferedLines = [];
const lineWaiters = [];
let inputEnded = false;

function nextLine() {
  if (!lineReader) {
    lineReader = createInterface({ input: process.stdin, terminal: false });
    lineReader.on('line', line => (lineWaiters.length ? lineWaiters.shift()(line) : bufferedLines.push(line)));
    lineReader.on('close', () => {
      inputEnded = true;
      while (lineWaiters.length) lineWaiters.shift()(null);
    });
  }
  if (bufferedLines.length) return Promise.resolve(bufferedLines.shift());
  if (inputEnded) return Promise.resolve(null);
  return new Promise(resolve => lineWaiters.push(resolve));
}

/** Releases stdin so the process can exit once the wizard no longer reads. */
export function releaseInput() {
  lineReader?.close();
  if (process.stdin.isTTY) process.stdin.setRawMode(false);
  process.stdin.pause();
}

async function readPlainLine(promptText) {
  process.stdout.write(promptText);
  const line = await nextLine();
  if (line === null) throw new Aborted();
  return line.trim();
}

// --- With a TTY: raw keypresses -----------------------------------------------------------------------------------

function withKeys(onKey) {
  return new Promise((resolve, reject) => {
    emitKeypressEvents(process.stdin);
    process.stdin.setRawMode(true);
    process.stdin.resume();
    const done = (settle, value) => {
      process.stdin.off('keypress', handler);
      process.stdin.setRawMode(false);
      process.stdin.pause();
      settle(value);
    };
    const handler = (text, key = {}) => {
      if (key.ctrl && key.name === 'c') return done(reject, new Aborted());
      onKey(text, key, value => done(resolve, value));
    };
    process.stdin.on('keypress', handler);
  });
}

/**
 * A choice from `items` ({ label, value, hint? }). Arrow keys and Enter on a TTY, a number otherwise; BACK on Esc
 * (TTY) or 0 (no TTY) when `canGoBack`.
 */
export async function select({ title, items, defaultIndex = 0, canGoBack = true }) {
  if (items.length === 0) throw new Error(`Nothing to choose from: ${title}`);
  console.log(`\n${bold(title)}`);
  if (!isTty()) return selectByNumber(items, canGoBack);

  let index = Math.min(Math.max(defaultIndex, 0), items.length - 1);
  const render = first => {
    if (!first) process.stdout.write(`\x1b[${items.length}A`);
    items.forEach((item, i) => {
      const line = `${i === index ? cyan('❯ ' + item.label) : '  ' + item.label}${item.hint ? '  ' + dim(item.hint) : ''}`;
      process.stdout.write(`\x1b[2K${line}\n`);
    });
  };
  console.log(dim(`↑/↓ to move, Enter to choose${canGoBack ? ', Esc to go back' : ''}`));
  render(true);
  return withKeys((_, key, finish) => {
    if (key.name === 'up') index = (index + items.length - 1) % items.length;
    else if (key.name === 'down') index = (index + 1) % items.length;
    else if (key.name === 'return') return finish(items[index].value);
    else if (key.name === 'escape' && canGoBack) return finish(BACK);
    else return;
    render(false);
  });
}

async function selectByNumber(items, canGoBack) {
  items.forEach((item, i) => console.log(`  [${i + 1}] ${item.label}${item.hint ? '  ' + item.hint : ''}`));
  if (canGoBack) console.log('  [0] Back');
  while (true) {
    const answer = await readPlainLine('Number: ');
    const number = Number.parseInt(answer, 10);
    if (canGoBack && (number === 0 || answer.toLowerCase() === 'back')) return BACK;
    if (number >= 1 && number <= items.length) return items[number - 1].value;
    console.log(yellow(`Enter a number from 1 to ${items.length}${canGoBack ? ', or 0 to go back' : ''}.`));
  }
}

/**
 * A line of text; `secret` shows a star per character on a TTY (nothing without one). BACK on Esc (TTY) or an empty
 * answer to a field with no default.
 */
export async function input({ label, defaultValue = '', secret = false, canGoBack = true }) {
  const shown = defaultValue && !secret ? dim(` [${defaultValue}]`) : '';
  if (!isTty()) {
    const answer = await readPlainLine(`${label}${shown}: `);
    if (answer === '' && defaultValue) return defaultValue;
    if (answer === '' && canGoBack) return BACK;
    return answer;
  }

  process.stdout.write(`${label}${shown}: `);
  let value = '';
  return withKeys((text, key, finish) => {
    if (key.name === 'return' || key.name === 'enter') {
      process.stdout.write('\n');
      return finish(value === '' ? defaultValue : value);
    }
    if (key.name === 'escape' && canGoBack) {
      process.stdout.write('\n');
      return finish(BACK);
    }
    if (key.name === 'backspace') {
      if (value.length > 0) process.stdout.write('\b \b');
      value = value.slice(0, -1);
      return;
    }
    if (text && !key.ctrl && !key.meta && text >= ' ') {
      value += text;
      // A secret shows a star per character — what is typed stays hidden, but that something was typed does not.
      process.stdout.write(secret ? SECRET_MASK.repeat([...text].length) : text);
    }
  });
}

/**
 * One status line at the bottom of the terminal. `set` replaces it; `log` prints a line above it. Without a TTY
 * every change of status is a line of its own.
 */
export function createStatusLine() {
  let current = '';
  const tty = process.stdout.isTTY;
  const draw = () => tty && current && process.stdout.write(`\r\x1b[2K${current}`);
  return {
    set(text) {
      if (text === current) return;
      current = text;
      if (tty) draw();
      else console.log(`[${new Date().toLocaleTimeString()}] ${text}`);
    },
    log(text) {
      if (tty) process.stdout.write('\r\x1b[2K');
      console.log(text);
      draw();
    },
    clear() {
      if (tty && current) process.stdout.write('\r\x1b[2K');
      current = '';
    },
  };
}

const EXIT_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP', ...(process.platform === 'win32' ? ['SIGBREAK'] : [])];

/** The handlers `onExitSignal` installed, newest last; only the newest one runs. */
const exitHandlers = [];
let routingSignals = false;

/**
 * From now on a stop signal — Ctrl+C, the window closing, a kill — ends the process with EXIT.STOPPED (130), at once
 * while no `onExitSignal` handler is installed, and through the newest one while one is. The command line's entry
 * point calls it first, so that a stop before a session starts (the version check, the Claude Code check, confirming
 * the code) ends with 130 like a stop during one. Calling it again changes nothing.
 */
export function stopOnExitSignal() {
  if (routingSignals) return;
  routingSignals = true;
  for (const signal of EXIT_SIGNALS) {
    process.on(signal, received => {
      const handler = exitHandlers.at(-1);
      if (handler) handler(received);
      else process.exit(EXIT.STOPPED);
    });
  }
}

/**
 * Runs `cleanUp` once when the process is told to stop — Ctrl+C, the window closing, a kill — then exits with
 * EXIT.STOPPED. While it is installed it replaces the immediate exit of `stopOnExitSignal`. Returns a function that
 * removes it again.
 */
export function onExitSignal(cleanUp) {
  stopOnExitSignal();
  let running = false;
  const handler = async signal => {
    if (running) return;
    running = true;
    try {
      await cleanUp(signal);
    } finally {
      process.exit(EXIT.STOPPED);
    }
  };
  exitHandlers.push(handler);
  return () => {
    const index = exitHandlers.lastIndexOf(handler);
    if (index !== -1) exitHandlers.splice(index, 1);
  };
}
