// `2to2 upgrade` on dummy files: a fake installed binary in a temporary folder, a local server playing the release
// manifest and the download, and the replacement done the POSIX way and the Windows way.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, test } from 'node:test';

import { EXIT } from '../src/exitCodes.mjs';
import { OLD_SUFFIX, progressReporter, removeLeftoverBinary, runUpgrade } from '../src/release/upgrade.mjs';

const OLD_BINARY = 'the installed 2to2 0.0.1';
const NEW_BINARY = 'the released 2to2 0.0.2 '.repeat(4096);
const sha256 = text => createHash('sha256').update(text).digest('hex');

let server;
let serverUrl;
let served;

before(async () => {
  server = createServer((request, response) => {
    if (request.url === '/manifest.json') {
      return response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(served.manifest));
    }
    if (request.url === '/files/2to2-new') {
      if (served.download === 'missing') return response.writeHead(404).end();
      if (served.download === 'cut') {
        response.writeHead(200, { 'Content-Length': String(NEW_BINARY.length) });
        response.write(NEW_BINARY.slice(0, 1000));
        return response.destroy();
      }
      return response.writeHead(200, { 'Content-Length': String(NEW_BINARY.length) }).end(NEW_BINARY);
    }
    response.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  serverUrl = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

function manifestWith({ latest = '0.0.2', sum = sha256(NEW_BINARY), platforms = ['windows-x64', 'linux-x64'] } = {}) {
  const files = Object.fromEntries(platforms.map(platform => [platform, { url: `${serverUrl}/files/2to2-new`, sha256: sum }]));
  return { schema: 1, latest, versions: { [latest]: files } };
}

let dir;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), '2to2-upgrade-'));
  served = { manifest: manifestWith(), download: 'ok' };
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function capture() {
  const out = [];
  const err = [];
  return { io: { out: line => out.push(line), err: line => err.push(line) }, out: () => out.join('\n'), err: () => err.join('\n') };
}

const silentStream = { isTTY: false, write: () => true };

/** Runs the upgrade of a fake installed binary; returns its exit code, messages and folder. */
async function upgrade({ platform = 'linux', name = '2to2', ...options } = {}) {
  const execPath = join(dir, name);
  writeFileSync(execPath, OLD_BINARY);
  const output = capture();
  const code = await runUpgrade({
    io: output.io,
    cliVersion: '0.0.1',
    compiled: true,
    execPath,
    platform,
    arch: 'x64',
    env: { TWOTOTWO_DIST_URL: serverUrl },
    progressStream: silentStream,
    ...options,
  });
  return { code, execPath, ...output };
}

test('run from the sources with Node, upgrade refuses and says how to get the binary', async () => {
  const { code, execPath, err } = await upgrade({ compiled: false });
  assert.equal(code, EXIT.ERROR);
  assert.match(err(), /runs from its sources with Node/);
  assert.match(err(), /get\.2to2\.ai\/install\.sh/);
  assert.equal(readFileSync(execPath, 'utf8'), OLD_BINARY);
});

test('already the latest version: nothing is downloaded', async () => {
  served.download = 'missing';
  const { code, execPath, out } = await upgrade({ cliVersion: '0.0.2' });
  assert.equal(code, EXIT.OK);
  assert.match(out(), /0\.0\.2 is the latest version/);
  assert.equal(readFileSync(execPath, 'utf8'), OLD_BINARY);
});

test('a build newer than the latest release stays as it is', async () => {
  const { code, out } = await upgrade({ cliVersion: '0.1.0' });
  assert.equal(code, EXIT.OK);
  assert.match(out(), /newer than the latest release \(0\.0\.2\)/);
});

test('POSIX: the new binary is renamed over the old one, executable, with no files left behind', async () => {
  const { code, execPath, out } = await upgrade();
  assert.equal(code, EXIT.OK, out());
  assert.match(out(), /upgraded from 0\.0\.1 to 0\.0\.2/);
  assert.equal(readFileSync(execPath, 'utf8'), NEW_BINARY);
  if (process.platform !== 'win32') assert.equal(statSync(execPath).mode & 0o111, 0o111);
  assert.deepEqual(readdirSync(dir), ['2to2']);
});

test('Windows: the running binary becomes .old, the new one takes its name, the next start removes .old', async () => {
  const { code, execPath, out } = await upgrade({ platform: 'win32', name: '2to2.exe' });
  assert.equal(code, EXIT.OK, out());
  assert.equal(readFileSync(execPath, 'utf8'), NEW_BINARY);
  assert.equal(readFileSync(execPath + OLD_SUFFIX, 'utf8'), OLD_BINARY);
  assert.deepEqual(readdirSync(dir).sort(), ['2to2.exe', '2to2.exe.old']);

  removeLeftoverBinary(execPath);
  assert.deepEqual(readdirSync(dir), ['2to2.exe']);
});

test('Windows: an .old left by an earlier upgrade does not stop the next one', async () => {
  writeFileSync(join(dir, '2to2.exe.old'), 'an even older 2to2');
  const { code, execPath } = await upgrade({ platform: 'win32', name: '2to2.exe' });
  assert.equal(code, EXIT.OK);
  assert.equal(readFileSync(execPath + OLD_SUFFIX, 'utf8'), OLD_BINARY);
});

test('a wrong checksum aborts: the installed binary is untouched and the download removed', async () => {
  served.manifest = manifestWith({ sum: 'f'.repeat(64) });
  for (const [platform, name] of [['linux', '2to2'], ['win32', '2to2.exe']]) {
    const { code, execPath, err } = await upgrade({ platform, name });
    assert.equal(code, EXIT.ERROR);
    assert.match(err(), /SHA-256/);
    assert.match(err(), /\(0\.0\.1\) is unchanged/);
    assert.equal(readFileSync(execPath, 'utf8'), OLD_BINARY);
    assert.deepEqual(readdirSync(dir), [name]);
    rmSync(execPath);
  }
});

test('a failed or cut-off download aborts and leaves the installed binary untouched', async () => {
  for (const download of ['missing', 'cut']) {
    served.download = download;
    const { code, execPath, err } = await upgrade();
    assert.equal(code, EXIT.ERROR, download);
    assert.match(err(), /was not upgraded/);
    assert.equal(readFileSync(execPath, 'utf8'), OLD_BINARY);
    assert.deepEqual(readdirSync(dir), ['2to2']);
  }
});

test('Windows: when the new binary cannot take the name, the old one gets it back', async () => {
  let renames = 0;
  const fs = {
    ...fsPromises,
    rename: async (from, to) => {
      renames += 1;
      if (renames === 2) throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
      return fsPromises.rename(from, to);
    },
  };
  const { code, execPath } = await upgrade({ platform: 'win32', name: '2to2.exe', fs });
  assert.equal(code, EXIT.ERROR);
  assert.equal(readFileSync(execPath, 'utf8'), OLD_BINARY);
  assert.deepEqual(readdirSync(dir), ['2to2.exe']);
});

test('an unreadable manifest or a platform without a binary is an error, nothing downloaded', async () => {
  served.manifest = { schema: 1 };
  const broken = await upgrade();
  assert.equal(broken.code, EXIT.ERROR);
  assert.match(broken.err(), /Cannot tell which version is the latest/);

  served.manifest = manifestWith({ platforms: ['windows-x64'] });
  rmSync(join(dir, '2to2'));
  const missing = await upgrade({ platform: 'linux' });
  assert.equal(missing.code, EXIT.ERROR);
  assert.match(missing.err(), /no binary for linux-x64/);

  rmSync(join(dir, '2to2'));
  const unsupported = await upgrade({ platform: 'freebsd' });
  assert.equal(unsupported.code, EXIT.ERROR);
  assert.match(unsupported.err(), /not released for freebsd-x64/);
});

test('removing a leftover .old is silent when it is still in use or absent', () => {
  const execPath = join(dir, '2to2.exe');
  removeLeftoverBinary(execPath);
  assert.equal(existsSync(execPath + OLD_SUFFIX), false);
  removeLeftoverBinary(execPath, () => {
    throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
  });
  let removed = null;
  removeLeftoverBinary(`${execPath}.old`, file => {
    removed = file;
  });
  assert.equal(removed, null);
});

test('progress: in place on a terminal, in steps of 10% otherwise', () => {
  const written = [];
  const terminal = progressReporter('Downloading', { isTTY: true, write: text => written.push(text) });
  terminal.update(50 * 1024 * 1024, 100 * 1024 * 1024);
  terminal.done();
  assert.deepEqual(written, ['\rDownloading: 50% (50.0 of 100.0 MB)   ', '\n']);

  const lines = [];
  const log = progressReporter('Downloading', { isTTY: false, write: text => lines.push(text) });
  for (let received = 0; received <= 100; received += 1) log.update(received, 100);
  assert.equal(lines.length, 11);
  assert.equal(lines.at(-1), 'Downloading: 100%\n');
});

test('a newer pre-release of the same version is an upgrade', async () => {
  served.manifest = manifestWith({ latest: '1.0.0-rc.2' });
  const { code, execPath, out } = await upgrade({ cliVersion: '1.0.0-rc.1' });
  assert.equal(code, EXIT.OK);
  assert.match(out(), /upgraded from 1\.0\.0-rc\.1 to 1\.0\.0-rc\.2/);
  assert.equal(readFileSync(execPath, 'utf8'), NEW_BINARY.toString());
});

test('Windows: a stop between the two renames puts the old binary back and leaves no download', async () => {
  let stopCleanUp = null;
  let handlerRemoved = false;
  const onStop = cleanUp => {
    stopCleanUp = cleanUp;
    return () => (handlerRemoved = true);
  };
  let renames = 0;
  const fs = {
    ...fsPromises,
    rename: async (from, to) => {
      renames += 1;
      await fsPromises.rename(from, to);
      if (renames === 1) {
        // The window closes right after the running binary became .old: the stop handler runs, then the process ends.
        await stopCleanUp();
        throw Object.assign(new Error('stopped'), { code: 'STOPPED' });
      }
    },
  };
  const { code, execPath } = await upgrade({ platform: 'win32', name: '2to2.exe', fs, onStop });
  assert.equal(code, EXIT.ERROR);
  assert.equal(readFileSync(execPath, 'utf8'), OLD_BINARY);
  assert.deepEqual(readdirSync(dir), ['2to2.exe']);
  assert.equal(handlerRemoved, true);
});
