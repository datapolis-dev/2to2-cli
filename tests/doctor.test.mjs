// `2to2 doctor` and `2to2 ai-creator claude doctor` with a stand-in for running `claude`: what they report, and the
// exit code when something this machine needs is missing.

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';

import { claudeProvider } from '../src/aiCreator/claude/provider.mjs';
import { inspectClaudeCode, requireClaudeCode } from '../src/aiCreator/claude/check.mjs';
import { runDoctor } from '../src/doctor.mjs';
import { EXIT } from '../src/exitCodes.mjs';

const SIGNED_IN = { loggedIn: true, email: 'admin@example.com', subscriptionType: 'max', authMethod: 'claude.ai' };

/** A stand-in for spawnSync that plays a Claude Code in the given state, and records what it was asked. */
function fakeClaude({ installed = true, auth = SIGNED_IN } = {}) {
  const calls = [];
  const runProcess = (file, args, options) => {
    calls.push({ file, args, options });
    if (!installed) return { error: Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' }) };
    const joined = args.join(' ').replace(/"/g, '');
    if (joined === '--version') return { status: 0, stdout: '2.1.0 (Claude Code)\n', stderr: '' };
    if (joined === 'auth status --json') return { status: auth.loggedIn ? 0 : 1, stdout: JSON.stringify(auth), stderr: '' };
    return { status: 1, stdout: '', stderr: 'unexpected' };
  };
  return { runProcess, calls };
}

function capture() {
  const out = [];
  const err = [];
  return {
    io: { out: line => out.push(line), err: line => err.push(line) },
    out: () => out.join('\n'),
    err: () => err.join('\n'),
  };
}

let server;
let portalUrl;
let minVersion = null;

before(async () => {
  server = createServer((request, response) => {
    const body = minVersion ? { portalApiUrl: '', cli: { minVersion } } : { portalApiUrl: '' };
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  portalUrl = `http://127.0.0.1:${server.address().port}/`;
});

after(() => server.close());

test('a signed-in Claude Code is ready: version, account and plan', () => {
  const { runProcess, calls } = fakeClaude();
  const state = inspectClaudeCode({ claudePath: '/opt/claude', runProcess });
  assert.deepEqual(state, {
    installed: true,
    version: '2.1.0 (Claude Code)',
    signedIn: true,
    email: 'admin@example.com',
    plan: 'plan max',
    authMethod: 'claude.ai',
  });
  // Claude Code reads stdin when it is not a terminal; the check closes it so nothing waits.
  assert.ok(calls.every(call => call.options.stdio[0] === 'ignore'));
});

test('ai-creator claude doctor: ready → 0', async () => {
  const output = capture();
  const code = await claudeProvider.actions.doctor.run({ args: {}, values: {} }, { io: output.io, ...fakeClaude() });
  assert.equal(code, EXIT.OK);
  assert.match(output.out(), /\[ok\] +Claude Code 2\.1\.0/);
  assert.match(output.out(), /admin@example\.com \(plan max\)/);
  assert.match(output.out(), /Everything is in place/);
});

test('ai-creator claude doctor: not installed → 3, with the install line for this system', async () => {
  for (const [platform, install] of [['win32', /irm https:\/\/claude\.ai\/install\.ps1 \| iex/], ['darwin', /curl -fsSL https:\/\/claude\.ai\/install\.sh \| bash/], ['linux', /install\.sh/]]) {
    const output = capture();
    const code = await claudeProvider.actions.doctor.run(
      { args: {}, values: {} },
      { io: output.io, platform, ...fakeClaude({ installed: false }) });
    assert.equal(code, EXIT.REQUIREMENTS, platform);
    assert.match(output.out(), /\[missing\] Claude Code is not installed/);
    assert.match(output.out(), install, platform);
  }
});

test('ai-creator claude doctor: not signed in → 3, with the sign-in command', async () => {
  const output = capture();
  const code = await claudeProvider.actions.doctor.run(
    { args: {}, values: {} },
    { io: output.io, ...fakeClaude({ auth: { loggedIn: false } }) });
  assert.equal(code, EXIT.REQUIREMENTS);
  assert.match(output.out(), /\[missing\] Claude Code is not signed in/);
  assert.match(output.out(), /claude auth login/);
});

test('an unreadable auth status counts as not signed in', () => {
  const runProcess = (file, args) =>
    args.includes('--version') ? { status: 0, stdout: '2.1.0' } : { status: 0, stdout: 'not json' };
  assert.equal(inspectClaudeCode({ runProcess }).signedIn, false);
});

test('a session start that finds Claude Code missing stops with 3 and says how to fix it, asking nothing', () => {
  const output = capture();
  assert.equal(requireClaudeCode({ io: output.io, platform: 'linux', ...fakeClaude({ auth: { loggedIn: false } }) }), EXIT.REQUIREMENTS);
  assert.match(output.err(), /claude auth login --claudeai/);
  assert.equal(requireClaudeCode({ io: capture().io, ...fakeClaude() }), null);
});

test('2to2 doctor: version, unknown latest version, every provider → 0 when ready', async () => {
  const output = capture();
  const code = await runDoctor({ io: output.io, cliVersion: '1.0.0', ...fakeClaude() });
  assert.equal(code, EXIT.OK);
  assert.match(output.out(), /\[ok\] +2to2 1\.0\.0/);
  assert.match(output.out(), /Latest version: unknown/);
  assert.match(output.out(), /Claude Code \(2to2 ai-creator claude\)/);
});

test('2to2 doctor: an installed provider missing something → 3', async () => {
  const output = capture();
  assert.equal(await runDoctor({ io: output.io, ...fakeClaude({ auth: { loggedIn: false } }) }), EXIT.REQUIREMENTS);
  assert.match(output.out(), /\[missing\] Claude Code is not signed in/);
  assert.match(output.out(), /Fix what is missing, then run 2to2 doctor again/);
});

test('2to2 doctor: a claude command that does not run counts as installed and broken → 3', async () => {
  const output = capture();
  const runProcess = () => ({ status: 1, stdout: '', stderr: 'broken install' });
  assert.equal(await runDoctor({ io: output.io, runProcess }), EXIT.REQUIREMENTS);
  assert.match(output.out(), /\[missing\] Claude Code does not run/);
  assert.match(output.out(), /Fix what is missing/);
});

test('2to2 doctor: no provider installed → 3, saying how to install each one', async () => {
  const output = capture();
  const code = await runDoctor({ io: output.io, platform: 'linux', ...fakeClaude({ installed: false }) });
  assert.equal(code, EXIT.REQUIREMENTS);
  assert.match(output.out(), /\[missing\] Claude Code is not installed/);
  assert.match(output.out(), /Install it with: +curl -fsSL https:\/\/claude\.ai\/install\.sh \| bash/);
  assert.match(output.out(), /No provider is installed on this machine/);
});

test('2to2 doctor: a provider that is not installed is mentioned, and does not fail the run', async () => {
  const other = {
    name: 'other',
    check: async () => ({
      title: 'Other (2to2 ai-creator other)',
      items: [{ state: 'missing', text: 'Other is not installed', fix: 'Install it with:  install-other' }],
      ready: false,
      found: false,
      install: 'install-other',
    }),
  };
  const output = capture();
  const code = await runDoctor({ io: output.io, providers: [claudeProvider, other], ...fakeClaude() });
  assert.equal(code, EXIT.OK);
  assert.match(output.out(), /\[ok\] +Claude Code 2\.1\.0/);
  assert.match(output.out(), /Other \(2to2 ai-creator other\)\n {2}\[-\] +Not installed — install with: +install-other/);
  assert.doesNotMatch(output.out(), /\[missing\]/);
  assert.match(output.out(), /Everything is in place/);

  const neither = capture();
  const none = await runDoctor({ io: neither.io, providers: [claudeProvider, other], ...fakeClaude({ installed: false }) });
  assert.equal(none, EXIT.REQUIREMENTS);
  assert.match(neither.out(), /\[missing\] Other is not installed/);
  assert.match(neither.out(), /\[missing\] Claude Code is not installed/);
});

test('2to2 doctor: the latest version, when it can be looked up', async () => {
  const newer = capture();
  await runDoctor({ io: newer.io, cliVersion: '1.0.0', latestVersion: async () => '1.1.0', ...fakeClaude() });
  assert.match(newer.out(), /2to2 1\.1\.0 is available/);
  assert.match(newer.out(), /2to2 upgrade/);

  const same = capture();
  await runDoctor({ io: same.io, cliVersion: '1.1.0', latestVersion: async () => '1.1.0', ...fakeClaude() });
  assert.match(same.out(), /This is the latest version \(1\.1\.0\)/);

  const failing = capture();
  await runDoctor({ io: failing.io, latestVersion: async () => { throw new Error('offline'); }, ...fakeClaude() });
  assert.match(failing.out(), /Latest version: unknown/);
});

test('2to2 doctor --portal: compatible, too old (→ 5), no minimum, unreachable', async () => {
  minVersion = '1.0.0';
  const ok = capture();
  assert.equal(await runDoctor({ portal: portalUrl, io: ok.io, cliVersion: '1.0.0', ...fakeClaude() }), EXIT.OK);
  assert.match(ok.out(), /works with this 2to2 \(it needs 1\.0\.0 or newer\)/);

  const old = capture();
  assert.equal(await runDoctor({ portal: portalUrl, io: old.io, cliVersion: '0.9.0', ...fakeClaude({ installed: false }) }), EXIT.INCOMPATIBLE);
  assert.match(old.out(), /needs 2to2 1\.0\.0 or newer; this is 0\.9\.0/);
  assert.match(old.out(), /2to2 upgrade/);

  minVersion = null;
  const none = capture();
  assert.equal(await runDoctor({ portal: portalUrl, io: none.io, cliVersion: '0.9.0', ...fakeClaude() }), EXIT.OK);
  assert.match(none.out(), /names no minimum 2to2 version/);

  const unreachable = capture();
  const fetchImpl = async () => { throw new Error('connect ECONNREFUSED'); };
  assert.equal(await runDoctor({ portal: portalUrl, io: unreachable.io, fetchImpl, ...fakeClaude() }), EXIT.OK);
  assert.match(unreachable.out(), /\[\?\] +Cannot tell whether/);
});

test('2to2 doctor --portal with something that is not an address is a usage error', async () => {
  const output = capture();
  assert.equal(await runDoctor({ portal: 'not a url', io: output.io, ...fakeClaude() }), EXIT.USAGE);
});
