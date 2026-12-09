// Ctrl+C and a closing window: whatever 2to2 is doing, it ends with 130 — at once before a session runs, after the
// session's own clean-up while one does.

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';

import { EXIT } from '../src/exitCodes.mjs';

const TERMINAL = pathToFileURL(fileURLToPath(new URL('../src/shared/terminal.mjs', import.meta.url))).href;
const MAIN = fileURLToPath(new URL('../src/main.mjs', import.meta.url));
const SIGNAL_DELAY_MS = 1_000;
const RUN_TIMEOUT_MS = 30_000;

/** Runs a module script that imports the terminal helpers; the signal is emitted in the process itself. */
function runScript(body) {
  const script = `import { onExitSignal, stopOnExitSignal } from '${TERMINAL}';\n${body}`;
  return spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: RUN_TIMEOUT_MS });
}

test('a stop signal before any session ends the process with 130 at once', () => {
  const run = runScript(`
    stopOnExitSignal();
    setTimeout(() => console.log('still running'), 5_000);
    process.emit('SIGINT', 'SIGINT');
  `);
  assert.equal(run.status, EXIT.STOPPED, run.stderr);
  assert.doesNotMatch(run.stdout, /still running/);
});

test("a session's handler takes over: its clean-up runs once and to the end, then 130", () => {
  const run = runScript(`
    stopOnExitSignal();
    onExitSignal(async () => {
      await new Promise(resolve => setTimeout(resolve, 100));
      console.log('cleaned up');
    });
    process.emit('SIGINT', 'SIGINT');
    process.emit('SIGHUP', 'SIGHUP');
  `);
  assert.equal(run.status, EXIT.STOPPED, run.stderr);
  assert.equal(run.stdout.match(/cleaned up/g)?.length, 1, run.stdout);
});

test('once the session removes its handler, a stop signal ends the process at once again', () => {
  const run = runScript(`
    stopOnExitSignal();
    const remove = onExitSignal(async () => console.log('cleaned up'));
    remove();
    process.emit('SIGTERM', 'SIGTERM');
  `);
  assert.equal(run.status, EXIT.STOPPED, run.stderr);
  assert.doesNotMatch(run.stdout, /cleaned up/);
});

// Windows has no way to send one process Ctrl+C from another (a kill there ends it outright), so the real signal is
// tried only where there is one.
test('Ctrl+C while connect waits for the portal ends with 130', { skip: process.platform === 'win32' }, async () => {
  const silent = createServer(() => {}); // takes the connection and never answers
  await new Promise(resolve => silent.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${silent.address().port}`;
  const payload = {
    v: 1,
    api: origin,
    portal: origin,
    tenant: '11111111-1111-1111-1111-111111111111',
    app: '22222222-2222-2222-2222-222222222222',
    agents: [{ id: '33333333-3333-3333-3333-333333333333', name: 'App Builder' }],
    token: 'dpat_NeverSentAnywhereInThisTest',
  };
  const code = `dpsc_${Buffer.from(JSON.stringify(payload)).toString('base64url')}`;
  try {
    const child = spawn(process.execPath, [MAIN, 'ai-creator', 'claude', 'connect', code], { stdio: 'ignore' });
    const timer = setTimeout(() => child.kill('SIGINT'), SIGNAL_DELAY_MS);
    const failsafe = setTimeout(() => child.kill('SIGKILL'), RUN_TIMEOUT_MS);
    const [exitCode, signal] = await new Promise(resolve => child.on('exit', (...result) => resolve(result)));
    clearTimeout(timer);
    clearTimeout(failsafe);
    assert.deepEqual({ exitCode, signal }, { exitCode: EXIT.STOPPED, signal: null });
  } finally {
    silent.closeAllConnections();
    silent.close();
  }
});
