// The command tree: which words lead where, what each level's help says, and which code a wrong command line ends with.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { parseCommandLine } from '../src/commandLine.mjs';
import { main } from '../src/cli.mjs';
import { EXIT } from '../src/exitCodes.mjs';
import { CLI_VERSION } from '../src/version.mjs';

const MAIN = fileURLToPath(new URL('../src/main.mjs', import.meta.url));

/** Runs main in-process and keeps what it printed. */
async function runMain(argv) {
  const out = [];
  const err = [];
  const code = await main(argv, { io: { out: line => out.push(line), err: line => err.push(line) } });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

/** The options an action's help lists, by their long names. */
function optionsInHelp(text) {
  return [...text.matchAll(/^\s+(?:-\w, )?--([\w-]+)/gm)].map(match => match[1]);
}

test('--version prints the version alone', async () => {
  assert.deepEqual(parseCommandLine(['--version']), { kind: 'version' });
  const { code, out } = await runMain(['--version']);
  assert.equal(code, EXIT.OK);
  assert.equal(out, CLI_VERSION);
});

test('--help and -h print the help of their level and succeed', () => {
  for (const argv of [
    ['--help'],
    ['-h'],
    ['doctor', '--help'],
    ['upgrade', '-h'],
    ['ai-creator', '--help'],
    ['ai-creator', 'claude', '--help'],
    ['ai-creator', 'claude', 'connect', '--help'],
    ['ai-creator', 'claude', 'start', '-h'],
    ['ai-creator', 'claude', 'run', '--help'],
    ['ai-creator', 'claude', 'doctor', '--help'],
  ]) {
    const parsed = parseCommandLine(argv);
    assert.equal(parsed.kind, 'help', argv.join(' '));
    assert.match(parsed.text, /^Usage: 2to2/m, argv.join(' '));
  }
});

test('the top-level help names every command and the exit codes', () => {
  const { text } = parseCommandLine(['--help']);
  for (const word of ['ai-creator', 'doctor', 'upgrade', '--version', '--help']) assert.ok(text.includes(word), word);
  for (const code of Object.values(EXIT)) assert.match(text, new RegExp(`\\b${code} `), `exit code ${code}`);
});

test('a missing or unknown command is a usage error with the top-level help', () => {
  for (const argv of [[], ['frobnicate'], ['--frobnicate']]) {
    const parsed = parseCommandLine(argv);
    assert.equal(parsed.kind, 'usage', JSON.stringify(argv));
    assert.match(parsed.text, /Commands:/);
  }
});

test('ai-creator without a provider, or with an unknown one, lists the supported providers', async () => {
  for (const argv of [['ai-creator'], ['ai-creator', 'codex', 'start'], ['ai-creator', '--model', 'x']]) {
    const { code, out, err } = await runMain(argv);
    assert.equal(code, EXIT.USAGE, argv.join(' '));
    assert.equal(out, '');
    assert.match(err, /Providers:\s*\n\s+claude\b/, argv.join(' '));
  }
  assert.match(parseCommandLine(['ai-creator', 'codex', 'start']).message, /codex/);
});

test('a provider without an action, or with an unknown one, prints its help as a usage error', () => {
  for (const argv of [['ai-creator', 'claude'], ['ai-creator', 'claude', 'launch']]) {
    const parsed = parseCommandLine(argv);
    assert.equal(parsed.kind, 'usage', argv.join(' '));
    assert.match(parsed.text, /^Usage: 2to2 ai-creator claude <action>/m);
    for (const action of ['connect', 'start', 'run', 'doctor']) assert.match(parsed.text, new RegExp(`^\\s+${action}\\b`, 'm'));
  }
});

test('connect takes the code as an argument and its options after it', () => {
  const parsed = parseCommandLine(['ai-creator', 'claude', 'connect', 'dpsc_abc', '--model', 'opus', '--dry-run']);
  assert.equal(parsed.kind, 'action');
  assert.equal(parsed.provider.name, 'claude');
  assert.equal(parsed.actionName, 'connect');
  assert.deepEqual(parsed.args, { code: 'dpsc_abc' });
  assert.equal(parsed.values.model, 'opus');
  assert.equal(parsed.values['dry-run'], true);

  const before = parseCommandLine(['ai-creator', 'claude', 'connect', '--model', 'opus', 'dpsc_abc']);
  assert.deepEqual(before.args, { code: 'dpsc_abc' });
});

test('connect without a code, with two, or with an unknown option is a usage error', () => {
  for (const argv of [
    ['ai-creator', 'claude', 'connect'],
    ['ai-creator', 'claude', 'connect', 'dpsc_a', 'dpsc_b'],
    ['ai-creator', 'claude', 'connect', 'dpsc_a', '--tenant', 'x'],
    ['ai-creator', 'claude', 'connect', 'dpsc_a', '--model'],
  ]) {
    const parsed = parseCommandLine(argv);
    assert.equal(parsed.kind, 'usage', argv.join(' '));
    assert.match(parsed.text, /^Usage: 2to2 ai-creator claude connect/m);
  }
});

test('run takes --agent more than once', () => {
  const parsed = parseCommandLine([
    'ai-creator', 'claude', 'run', '--api', 'http://x', '--tenant', 't', '--app', 'a', '--agent', 'one', '--agent', 'two',
    '--token', 'dpat_x',
  ]);
  assert.equal(parsed.kind, 'action');
  assert.deepEqual(parsed.values.agent, ['one', 'two']);
});

test("every option of the former single-command driver has a counterpart under 2to2 ai-creator claude", () => {
  // The driver's options, and where each went: its two modes became actions, everything else an option.
  const formerOptions = [
    'wizard', 'connect', 'portal', 'api', 'tenant', 'app', 'agent', 'token', 'model', 'claude', 'max-mcp-output-tokens',
    'control-turn', 'dry-run', 'help',
  ];
  const becameAction = { wizard: 'start', connect: 'connect' };

  const providerHelp = parseCommandLine(['ai-creator', 'claude', '--help']).text;
  const actions = [...providerHelp.matchAll(/^ {2}(\w[\w-]*)/gm)].map(match => match[1]);
  const options = new Set(
    actions.flatMap(action => optionsInHelp(parseCommandLine(['ai-creator', 'claude', action, '--help']).text)));

  for (const option of formerOptions) {
    if (becameAction[option]) assert.ok(actions.includes(becameAction[option]), `--${option} → ${becameAction[option]}`);
    else assert.ok(options.has(option), `--${option}`);
  }
});

test('the real entry point runs: --version and a usage error, as a process', () => {
  const version = spawnSync(process.execPath, [MAIN, '--version'], { encoding: 'utf8' });
  assert.equal(version.status, EXIT.OK);
  assert.equal(version.stdout.trim(), CLI_VERSION);

  const unknown = spawnSync(process.execPath, [MAIN, 'ai-creator', 'codex', 'start'], { encoding: 'utf8' });
  assert.equal(unknown.status, EXIT.USAGE);
  assert.equal(unknown.stdout, '');
  assert.match(unknown.stderr, /claude/);
});
