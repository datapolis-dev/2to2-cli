// The real `2to2` process against a stand-in portal and a stand-in Claude Code: connect (dry run and for real) and the
// guided start, end to end. Whatever happens, the access token and the password never show in the output or in the
// configuration file.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmod, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';

import { parseConnectionCode } from '../src/aiCreator/claude/connectionCode.mjs';
import { EXIT } from '../src/exitCodes.mjs';

const MAIN = fileURLToPath(new URL('../src/main.mjs', import.meta.url));
const RUN_TIMEOUT_MS = 60_000;

const TENANT = '11111111-1111-1111-1111-111111111111';
const APP = '22222222-2222-2222-2222-222222222222';
const AGENT = '33333333-3333-3333-3333-333333333333';
const ISSUED_TOKEN = 'dpat_IssuedByTheWizard0123456789abcdef';
const CODE_TOKEN = 'dpat_FromTheConnectionCode0123456789abcdef';
const REFUSED_TOKEN = 'dpat_RefusedByThePortal0123456789abcdef';
const PASSWORD = 'Correct-Horse-Battery-Staple-42';
const EMAIL = 'admin@example.com';

/** A Claude Code that is installed and signed in, and answers the control protocol's model list. */
const FAKE_CLAUDE = `
import { createInterface } from 'node:readline';
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('9.9.9 (Claude Code)'); process.exit(0); }
if (args[0] === 'auth') {
  console.log(JSON.stringify({ loggedIn: true, email: 'claude@example.com', subscriptionType: 'max', authMethod: 'claude.ai' }));
  process.exit(0);
}
createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line);
  if (message.type !== 'control_request') return;
  const models = [{ value: 'default', resolvedModel: 'claude-test-1', displayName: 'Default' },
                  { value: 'test', resolvedModel: 'claude-test-1', displayName: 'Test model' }];
  console.log(JSON.stringify({ type: 'control_response', response: { request_id: message.request_id, response: { models } } }));
});
`;

let server;
let portalUrl;
/** A second portal: it needs a newer 2to2 than any, and its API reports it is not healthy. */
let otherServer;
let otherPortalUrl;
let workDir;
let claudePath;
let minCliVersion = '0.0.1';
const revoked = [];

function portalRoute(method, path, bearer) {
  const agentPath = `/api/tenants/${TENANT}/apps/${APP}/agents/${AGENT}`;
  if (path === '/.well-known/datapolis.json') return [200, { portalApiUrl: '', cli: { minVersion: minCliVersion } }];
  if (path === '/healthz') return [200, 'Healthy'];
  if (path === '/api/public/auth/password-session') return [200, { accessToken: 'access-1', refreshToken: 'refresh-1' }];
  if (path === '/api/public/auth/refresh') return [200, { accessToken: 'access-2', refreshToken: 'refresh-2' }];
  if (path === '/api/public/auth/logout') return [204, null];
  if (bearer === REFUSED_TOKEN) return [401, { message: 'The token was revoked.' }];
  if (path === '/api/tenants') return [200, [{ tenant: { id: TENANT, name: 'Acme', slug: 'acme' }, membership: { role: 'Owner' } }]];
  if (path === `/api/tenants/${TENANT}/apps/manageable`) return [200, { items: [{ id: APP, name: 'Shop', canEdit: true }] }];
  if (path === `/api/tenants/${TENANT}/apps/${APP}/agents`) {
    return [200, [{ id: AGENT, name: 'App Builder', kind: 'AppBuilder', isActive: true }]];
  }
  if (path === `/api/tenants/${TENANT}/me/access-tokens` && method === 'POST') return [200, { token: { id: 'token-1' }, value: ISSUED_TOKEN }];
  if (path === `/api/tenants/${TENANT}/me/access-tokens/token-1` && method === 'DELETE') {
    revoked.push('token-1');
    return [204, null];
  }
  if (path === `${agentPath}/external-session/executor`) return [200, { enabled: true, kind: 'externalSession', model: null }];
  if (path === `${agentPath}/external-session/prompt`) return [200, { prompt: 'You are a test agent.' }];
  // The first wait for a turn ends the session: the portal no longer takes the token.
  if (path === `${agentPath}/external-session/turns/next`) return [401, { message: 'Token expired.' }];
  return [404, { message: `No route ${method} ${path}` }];
}

before(async () => {
  server = createServer((request, response) => {
    const path = new URL(request.url, 'http://localhost').pathname;
    const bearer = (request.headers.authorization ?? '').replace(/^Bearer /, '');
    request.resume().on('end', () => {
      const [status, body] = portalRoute(request.method, path, bearer);
      if (body === null) return response.writeHead(status).end();
      const isText = typeof body === 'string';
      response.writeHead(status, { 'Content-Type': isText ? 'text/plain' : 'application/json' });
      response.end(isText ? body : JSON.stringify(body));
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  portalUrl = `http://127.0.0.1:${server.address().port}/`;

  otherServer = createServer((request, response) => {
    const path = new URL(request.url, 'http://localhost').pathname;
    if (path === '/.well-known/datapolis.json') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ portalApiUrl: '', cli: { minVersion: '99.0.0' } }));
    } else response.writeHead(503, { 'Content-Type': 'text/plain' }).end('Unhealthy');
  });
  await new Promise(resolve => otherServer.listen(0, '127.0.0.1', resolve));
  otherPortalUrl = `http://127.0.0.1:${otherServer.address().port}/`;

  workDir = await mkdtemp(join(tmpdir(), '2to2-privacy-test-'));
  const script = join(workDir, 'fake-claude.mjs');
  await writeFile(script, FAKE_CLAUDE, 'utf8');
  if (process.platform === 'win32') {
    claudePath = join(workDir, 'claude.cmd');
    await writeFile(claudePath, `@echo off\r\n"${process.execPath}" "%~dp0fake-claude.mjs" %*\r\n`, 'utf8');
  } else {
    claudePath = join(workDir, 'claude');
    await writeFile(claudePath, `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/fake-claude.mjs" "$@"\n`, 'utf8');
    await chmod(claudePath, 0o755);
  }
});

after(async () => {
  server.close();
  otherServer.close();
  await rm(workDir, { recursive: true, force: true });
});

/** A code as the portal makes it; `options.portal` replaces (or, set to undefined, leaves out) the portal's address. */
function connectionCode(token, options = {}) {
  const portal = 'portal' in options ? options.portal : portalUrl;
  const payload = { v: 1, api: portalUrl, portal, tenant: TENANT, app: APP, appName: 'Shop', agents: [{ id: AGENT, name: 'App Builder' }], token };
  return `dpsc_${Buffer.from(JSON.stringify(payload)).toString('base64url')}`;
}

/** Runs `node main.mjs …` with its own home directory; the portal in this process keeps answering meanwhile. */
async function runCli(args, { input = '' } = {}) {
  const home = await mkdtemp(join(workDir, 'home-'));
  const child = spawn(process.execPath, [MAIN, ...args], {
    env: { ...process.env, HOME: home, USERPROFILE: home },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', chunk => (stdout += chunk));
  child.stderr.on('data', chunk => (stderr += chunk));
  child.stdin.end(input);
  const timer = setTimeout(() => child.kill(), RUN_TIMEOUT_MS);
  const code = await new Promise(resolve => child.on('close', resolve));
  clearTimeout(timer);
  return { code, stdout, stderr, home };
}

/** Every file the run left in its home directory (the configuration, if any), as text. */
async function filesUnder(dir) {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const files = entries.filter(entry => entry.isFile()).map(entry => join(entry.parentPath ?? entry.path, entry.name));
  return Promise.all(files.map(async file => ({ file, text: await readFile(file, 'utf8') })));
}

async function assertNothingLeaks(run, secrets) {
  const files = await filesUnder(run.home);
  for (const secret of secrets) {
    assert.ok(!run.stdout.includes(secret), `stdout shows ${secret}:\n${run.stdout}`);
    assert.ok(!run.stderr.includes(secret), `stderr shows ${secret}:\n${run.stderr}`);
    for (const { file, text } of files) assert.ok(!text.includes(secret), `${file} holds ${secret}`);
  }
}

test('a connection code names its portal, when the portal put it there', () => {
  assert.equal(parseConnectionCode(connectionCode(CODE_TOKEN)).portalUrl, new URL(portalUrl).origin);
  assert.equal(parseConnectionCode(connectionCode(CODE_TOKEN, { portal: undefined })).portalUrl, null);
  assert.equal(parseConnectionCode(connectionCode(CODE_TOKEN, { portal: 'javascript:alert(1)' })).portalUrl, null);
});

test('connect --dry-run prints the session with the token masked', async () => {
  const run = await runCli(['ai-creator', 'claude', 'connect', connectionCode(CODE_TOKEN), '--dry-run', '--claude', claudePath]);
  assert.equal(run.code, EXIT.OK, run.stderr);
  assert.match(run.stdout, /"Authorization": "Bearer dpat_…\(hidden\)"/);
  await assertNothingLeaks(run, [CODE_TOKEN]);
});

test('connect with an unreadable code ends with 4, dry run or not', async () => {
  for (const extra of [['--dry-run'], []]) {
    const run = await runCli(['ai-creator', 'claude', 'connect', 'dpsc_notacode', '--claude', claudePath, ...extra]);
    assert.equal(run.code, EXIT.CONNECTION_CODE, extra.join(' '));
    assert.match(run.stderr, /damaged or incomplete/);
  }
});

test('connect with a code the portal refuses ends with 4', async () => {
  const run = await runCli(['ai-creator', 'claude', 'connect', connectionCode(REFUSED_TOKEN), '--claude', claudePath]);
  assert.equal(run.code, EXIT.CONNECTION_CODE, run.stdout + run.stderr);
  assert.match(run.stdout, /no longer accepts this connection code/);
  await assertNothingLeaks(run, [REFUSED_TOKEN]);
});

test('connect to a portal that needs a newer 2to2 ends with 5 and names 2to2 upgrade', async () => {
  minCliVersion = '99.0.0';
  try {
    const run = await runCli(['ai-creator', 'claude', 'connect', connectionCode(CODE_TOKEN), '--claude', claudePath]);
    assert.equal(run.code, EXIT.INCOMPATIBLE, run.stdout + run.stderr);
    assert.match(run.stderr, /2to2 upgrade/);
  } finally {
    minCliVersion = '0.0.1';
  }
});

test('connect runs the session until the portal ends it, never showing the token', async () => {
  const run = await runCli(['ai-creator', 'claude', 'connect', connectionCode(CODE_TOKEN), '--claude', claudePath]);
  assert.equal(run.code, EXIT.ERROR, run.stdout + run.stderr);
  assert.match(run.stdout, /Connection code accepted/);
  assert.match(run.stdout, /Connecting — App Builder in Shop/);
  assert.match(run.stdout, /does not accept the token/);
  await assertNothingLeaks(run, [CODE_TOKEN]);
});

test('start: signs in, issues and revokes its token; remembers the choices, never the password or the token', async () => {
  revoked.length = 0;
  const answers = [portalUrl, '1', EMAIL, PASSWORD].join('\n');
  const run = await runCli(['ai-creator', 'claude', 'start', '--claude', claudePath], { input: `${answers}\n` });

  assert.equal(run.code, EXIT.ERROR, run.stdout + run.stderr);
  assert.match(run.stdout, /Claude: claude@example\.com/);
  assert.match(run.stdout, /Connecting — App Builder in Shop/);
  assert.match(run.stdout, /Session token revoked/);
  assert.deepEqual(revoked, ['token-1']);

  const config = JSON.parse(await readFile(join(run.home, '.2to2', 'config.json'), 'utf8'));
  assert.equal(config.version, 1);
  assert.equal(config.aiCreator.email, EMAIL);
  assert.equal(config.aiCreator.portalUrl, portalUrl);
  assert.deepEqual(config.aiCreator.agentIds, [AGENT]);
  await assertNothingLeaks(run, [ISSUED_TOKEN, PASSWORD]);
});

test('start: a pasted connection code is checked against its own portal, as connect does → 5', async () => {
  const code = connectionCode(CODE_TOKEN, { portal: otherPortalUrl });
  const answers = [portalUrl, '3', code].join('\n');
  const run = await runCli(['ai-creator', 'claude', 'start', '--claude', claudePath], { input: `${answers}\n` });

  assert.equal(run.code, EXIT.INCOMPATIBLE, run.stdout + run.stderr);
  assert.match(run.stderr, new RegExp(`${new URL(otherPortalUrl).origin.replace(/\./g, '\.')} needs 2to2 99\.0\.0 or newer`));
  assert.match(run.stderr, /2to2 upgrade/);
  assert.doesNotMatch(run.stdout, /Connection code accepted/);
  await assertNothingLeaks(run, [CODE_TOKEN]);
});

test('start: choosing Exit when the portal API cannot be reached ends with 1, not as a stop', async () => {
  const answers = [otherPortalUrl, '3'].join('\n');
  const run = await runCli(['ai-creator', 'claude', 'start', '--claude', claudePath], { input: `${answers}\n` });

  assert.equal(run.code, EXIT.ERROR, run.stdout + run.stderr);
  assert.match(run.stdout, /reports it is not healthy/);
  assert.doesNotMatch(run.stdout, /Stopped by the user/);
});
