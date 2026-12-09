// Whether this 2to2 is recent enough for a portal: the portal's /.well-known/datapolis.json names the oldest CLI it
// works with; anything short of a clear "too old" lets the session start.

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';

import { checkCompatibility, compareVersions, guardCompatibility, parseVersion } from '../src/compat.mjs';
import { EXIT } from '../src/exitCodes.mjs';

/** What the fake portal answers on /.well-known/datapolis.json, per test. */
let discovery = { status: 200, body: '{}' };
let server;
let portalUrl;

before(async () => {
  server = createServer((request, response) => {
    if (request.url !== '/.well-known/datapolis.json') {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(discovery.status, { 'Content-Type': 'application/json' }).end(discovery.body);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  portalUrl = `http://127.0.0.1:${server.address().port}/some/page`;
});

after(() => server.close());

function serve(status, body) {
  discovery = { status, body: typeof body === 'string' ? body : JSON.stringify(body) };
}

function capture() {
  const lines = [];
  return { io: { out: line => lines.push(line), err: line => lines.push(line) }, text: () => lines.join('\n') };
}

test('versions compare by major, minor and patch, as numbers', () => {
  assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
  assert.equal(compareVersions('1.2.0', '1.10.0'), -1);
  assert.equal(compareVersions('2.0.0', '1.99.99'), 1);
  assert.equal(compareVersions('v1.0.1', '1.0.0'), 1);
});

test('a pre-release ranks below its release; two pre-releases of one version rank the same', () => {
  assert.equal(compareVersions('1.0.0-rc.1', '1.0.0'), -1);
  assert.equal(compareVersions('1.0.0', '1.0.0-rc.1'), 1);
  assert.equal(compareVersions('1.0.0-rc.1', '1.0.0-rc.2'), 0);
  assert.equal(compareVersions('1.0.1-rc.1', '1.0.0'), 1);
});

test('anything that is not x.y.z is not a version', () => {
  for (const text of ['1.0', '1', 'latest', '', null, 1, '1.0.0.0', '01.a.0']) assert.equal(parseVersion(text), null, String(text));
  assert.equal(compareVersions('1.0', '1.0.0'), null);
});

test('a portal asking for a newer CLI stops the start with 2to2 upgrade and code 5', async () => {
  serve(200, { portalApiUrl: '', cli: { minVersion: '1.2.0' } });
  const { io, text } = capture();
  assert.equal(await guardCompatibility(portalUrl, { io, cliVersion: '1.1.9' }), EXIT.INCOMPATIBLE);
  assert.match(text(), /2to2 upgrade/);
  assert.match(text(), /1\.2\.0/);
  assert.match(text(), /1\.1\.9/);
});

test('a CLI at or above the minimum goes on, saying nothing', async () => {
  serve(200, { cli: { minVersion: '1.2.0' } });
  for (const cliVersion of ['1.2.0', '1.3.0', '2.0.0']) {
    const { io, text } = capture();
    assert.equal(await guardCompatibility(portalUrl, { io, cliVersion }), null, cliVersion);
    assert.equal(text(), '');
  }
});

test('no minimum, an unreadable file or an unreachable portal does not block', async () => {
  const cases = [
    [200, { portalApiUrl: '' }, 'none'],
    [200, { cli: {} }, 'none'],
    [200, { cli: { minVersion: 'soon' } }, 'unknown'],
    [200, 'not json', 'unknown'],
    [200, '[1, 2]', 'none'],
    [404, '', 'unknown'],
    [500, '{}', 'unknown'],
  ];
  for (const [status, body, state] of cases) {
    serve(status, body);
    assert.equal((await checkCompatibility(portalUrl, { cliVersion: '0.0.1' })).state, state, `${status} ${JSON.stringify(body)}`);
    assert.equal(await guardCompatibility(portalUrl, { io: capture().io, cliVersion: '0.0.1' }), null);
  }

  const closed = createServer();
  await new Promise(resolve => closed.listen(0, '127.0.0.1', resolve));
  const unreachable = `http://127.0.0.1:${closed.address().port}/`;
  await new Promise(resolve => closed.close(resolve));
  assert.equal((await checkCompatibility(unreachable, { cliVersion: '0.0.1' })).state, 'unknown');
  assert.equal(await guardCompatibility(unreachable, { io: capture().io, cliVersion: '0.0.1' }), null);
});

test('without a portal address there is nothing to check', async () => {
  assert.equal(await guardCompatibility(null, { io: capture().io, cliVersion: '0.0.1' }), null);
  assert.equal((await checkCompatibility(null, { cliVersion: '0.0.1' })).state, 'none');
});

test('the check reads the portal origin, whatever page the address names', async () => {
  serve(200, { cli: { minVersion: '0.1.0' } });
  const result = await checkCompatibility(portalUrl, { cliVersion: '0.1.0' });
  assert.equal(result.state, 'compatible');
  assert.equal(result.origin, new URL(portalUrl).origin);
  assert.equal(result.minVersion, '0.1.0');
});
