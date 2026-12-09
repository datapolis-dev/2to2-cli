// The release manifest from both ends: the build script that writes it from the published releases' SHA256SUMS, and
// the CLI module that downloads and checks it and picks this platform's binary.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import { formatSums } from '../build/build.mjs';
import { DEFAULT_BASE_URL, buildManifest, compareSemver, parseSums, readReleases } from '../build/manifest.mjs';
import {
  DEFAULT_DIST_URL,
  ManifestError,
  distUrl,
  fetchLatestVersion,
  fetchManifest,
  releaseFor,
  validateManifest,
} from '../src/release/manifest.mjs';
import { PLATFORM_NAMES, binaryFileName, platformName } from '../src/release/platforms.mjs';

const hashFor = (version, platform) => {
  const seed = [...`${version}/${platform}`].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % 0xffffff, 7);
  return seed.toString(16).padStart(6, '0').repeat(11).slice(0, 64);
};

/** SHA256SUMS text of a release with the given platforms (all of them by default). */
function sumsOf(version, platforms = PLATFORM_NAMES) {
  return formatSums(platforms.map(platform => ({ fileName: binaryFileName(platform), sha256: hashFor(version, platform) })));
}

// --- Building it ----------------------------------------------------------------------------------------------------

test('SHA256SUMS is written the way sha256sum writes it and read back', () => {
  const text = sumsOf('1.0.0');
  assert.match(text.split('\n')[0], /^[0-9a-f]{64} {2}2to2-windows-x64\.exe$/);
  assert.equal(parseSums(text)['2to2-linux-arm64'], hashFor('1.0.0', 'linux-arm64'));
  assert.equal(parseSums(`${'A'.repeat(64)} *2to2-linux-x64\r\n`)['2to2-linux-x64'], 'a'.repeat(64));
  assert.throws(() => parseSums('not a sum line'), /unreadable/);
});

test('every platform of a release gets its address and checksum', () => {
  const manifest = buildManifest([{ version: '1.0.0', sums: sumsOf('1.0.0') }]);
  assert.equal(manifest.schema, 1);
  assert.equal(manifest.latest, '1.0.0');
  assert.deepEqual(Object.keys(manifest.versions['1.0.0']), PLATFORM_NAMES);
  assert.deepEqual(manifest.versions['1.0.0']['windows-x64'], {
    url: 'https://github.com/datapolis-dev/2to2-cli/releases/download/v1.0.0/2to2-windows-x64.exe',
    sha256: hashFor('1.0.0', 'windows-x64'),
  });
  assert.equal(DEFAULT_BASE_URL.includes('{version}') && DEFAULT_BASE_URL.includes('{file}'), true);
});

test('the base address template decides where binaries are downloaded from', () => {
  const manifest = buildManifest([{ version: 'v2.0.0', sums: sumsOf('2.0.0') }], {
    baseUrl: 'http://localhost:9000/r/{version}/{file}',
  });
  assert.deepEqual(Object.keys(manifest.versions), ['2.0.0']);
  assert.equal(manifest.versions['2.0.0']['linux-x64'].url, 'http://localhost:9000/r/2.0.0/2to2-linux-x64');
});

test('the latest version is the highest release, not a pre-release', () => {
  const releases = ['1.2.0', '1.10.0', '1.9.3', '2.0.0-rc.1'].map(version => ({ version, sums: sumsOf(version) }));
  const manifest = buildManifest(releases);
  assert.equal(manifest.latest, '1.10.0');
  assert.deepEqual(Object.keys(manifest.versions), ['2.0.0-rc.1', '1.10.0', '1.9.3', '1.2.0']);
});

test('with only pre-releases the highest pre-release is the latest', () => {
  const releases = ['1.0.0-rc.2', '1.0.0-rc.10', '1.0.0-beta'].map(version => ({ version, sums: sumsOf(version) }));
  assert.equal(buildManifest(releases).latest, '1.0.0-rc.10');
});

test('semantic-version precedence', () => {
  assert.equal(compareSemver('1.0.0', '1.0.0'), 0);
  assert.equal(compareSemver('1.0.0-rc.1', '1.0.0'), -1);
  assert.equal(compareSemver('1.0.0-alpha', '1.0.0-alpha.1'), -1);
  assert.equal(compareSemver('1.0.0-alpha.beta', '1.0.0-alpha.1'), 1);
  assert.equal(compareSemver('0.10.0', '0.9.9'), 1);
});

test('a release missing a platform never enters the manifest', () => {
  const warnings = [];
  const manifest = buildManifest(
    [
      { version: '1.0.0', sums: sumsOf('1.0.0') },
      { version: '1.1.0', sums: sumsOf('1.1.0', PLATFORM_NAMES.filter(name => name !== 'darwin-x64')) },
      { version: '1.2.0', sums: 'garbage' },
      { version: 'nightly', sums: sumsOf('1.3.0') },
    ],
    { warn: message => warnings.push(message) },
  );
  assert.equal(manifest.latest, '1.0.0');
  assert.deepEqual(Object.keys(manifest.versions), ['1.0.0']);
  assert.equal(warnings.length, 3);
  assert.match(warnings.join('\n'), /1\.1\.0: 2to2-darwin-x64 is missing/);
});

test('no complete release at all is an error, not an empty manifest', () => {
  assert.throws(() => buildManifest([{ version: '1.0.0', sums: '' }]), /No complete release/);
});

test('releases are read from one folder per version', () => {
  const dir = mkdtempSync(join(tmpdir(), '2to2-releases-'));
  try {
    for (const version of ['1.0.0', 'v1.1.0']) {
      mkdirSync(join(dir, version));
      writeFileSync(join(dir, version, 'SHA256SUMS'), sumsOf(version.replace('v', '')));
    }
    mkdirSync(join(dir, '1.2.0'));
    const releases = readReleases(dir).sort((a, b) => a.version.localeCompare(b.version));
    assert.deepEqual(releases.map(release => release.version), ['1.0.0', '1.2.0', 'v1.1.0']);
    assert.equal(releases[1].sums, '');
    assert.equal(buildManifest(releases).latest, '1.1.0');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- Reading it -----------------------------------------------------------------------------------------------------

const validManifest = () => buildManifest([{ version: '1.0.0', sums: sumsOf('1.0.0') }]);

test('the platform names follow the system, with Windows on ARM running the x64 build', () => {
  assert.equal(platformName('win32', 'x64'), 'windows-x64');
  assert.equal(platformName('win32', 'arm64'), 'windows-x64');
  assert.equal(platformName('darwin', 'arm64'), 'darwin-arm64');
  assert.equal(platformName('darwin', 'x64'), 'darwin-x64');
  assert.equal(platformName('linux', 'x64'), 'linux-x64');
  assert.equal(platformName('linux', 'arm64'), 'linux-arm64');
  assert.equal(platformName('linux', 'ia32'), null);
  assert.equal(platformName('freebsd', 'x64'), null);
});

test('the manifest address is get.2to2.ai unless TWOTOTWO_DIST_URL says otherwise', () => {
  assert.equal(DEFAULT_DIST_URL, 'https://get.2to2.ai');
  assert.equal(distUrl({}), 'https://get.2to2.ai');
  assert.equal(distUrl({ TWOTOTWO_DIST_URL: 'http://localhost:8080/dist//' }), 'http://localhost:8080/dist');
});

test('a manifest of the wrong shape is refused with what is wrong', () => {
  assert.equal(validateManifest(validManifest()).latest, '1.0.0');
  const broken = [
    [null, /not a JSON object/],
    [{ ...validManifest(), schema: 2 }, /format 2/],
    [{ ...validManifest(), versions: [] }, /no versions/],
    [{ ...validManifest(), latest: '9.9.9' }, /no latest version/],
    [{ ...validManifest(), versions: { 'not-a-version': {} } }, /not a version/],
  ];
  for (const [document, message] of broken) {
    assert.throws(() => validateManifest(document), error => error instanceof ManifestError && message.test(error.message));
  }
  const badHash = validManifest();
  badHash.versions['1.0.0']['linux-x64'].sha256 = 'abc';
  assert.throws(() => validateManifest(badHash), /linux-x64 needs a url and a sha256/);
  const badUrl = validManifest();
  badUrl.versions['1.0.0']['darwin-arm64'].url = 'file:///etc/passwd';
  assert.throws(() => validateManifest(badUrl), /darwin-arm64 needs a url and a sha256/);
});

test('releaseFor picks one version for one platform', () => {
  const manifest = validManifest();
  assert.deepEqual(releaseFor(manifest, '1.0.0', 'linux-arm64'), {
    version: '1.0.0',
    platform: 'linux-arm64',
    url: manifest.versions['1.0.0']['linux-arm64'].url,
    sha256: hashFor('1.0.0', 'linux-arm64'),
  });
  assert.equal(releaseFor(manifest, '2.0.0', 'linux-arm64'), null);
  assert.equal(releaseFor(manifest, '1.0.0', null), null);
});

let server;
let serverUrl;
let answer = { status: 200, body: '' };

before(async () => {
  server = createServer((request, response) => {
    if (request.url !== '/dist/manifest.json') return response.writeHead(404).end();
    response.writeHead(answer.status, { 'Content-Type': 'application/json' }).end(answer.body);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  serverUrl = `http://127.0.0.1:${server.address().port}/dist`;
});

after(() => server.close());

test('the manifest is downloaded from TWOTOTWO_DIST_URL and checked', async () => {
  const env = { TWOTOTWO_DIST_URL: serverUrl };
  answer = { status: 200, body: JSON.stringify(validManifest()) };
  assert.equal((await fetchManifest({ env })).latest, '1.0.0');
  assert.equal(await fetchLatestVersion({ env }), '1.0.0');

  answer = { status: 500, body: '' };
  await assert.rejects(fetchManifest({ env }), /answered 500/);
  assert.equal(await fetchLatestVersion({ env }), null);

  answer = { status: 200, body: '<html>' };
  await assert.rejects(fetchManifest({ env }), /is not JSON/);

  answer = { status: 200, body: JSON.stringify({ schema: 1 }) };
  await assert.rejects(fetchManifest({ env }), ManifestError);
});

test('an unreachable address is a ManifestError, and an unknown latest version for doctor', async () => {
  const env = { TWOTOTWO_DIST_URL: 'http://127.0.0.1:1' };
  await assert.rejects(fetchManifest({ env }), error => error instanceof ManifestError && /Cannot reach/.test(error.message));
  assert.equal(await fetchLatestVersion({ env }), null);
});
