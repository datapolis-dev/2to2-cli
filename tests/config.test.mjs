// The CLI's own configuration file, ~/.2to2/config.json: the AI Creator wizard's remembered choices, taken over once
// from the file the earlier session scripts kept in ~/.datapolis/agent-session.json.

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { configPaths, loadAiCreatorSettings, saveAiCreatorSettings } from '../src/config.mjs';

let home;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), '2to2-config-test-'));
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

async function writeLegacy(text) {
  const { legacyFile } = configPaths(home);
  await mkdir(join(home, '.datapolis'), { recursive: true });
  await writeFile(legacyFile, text, 'utf8');
}

const readJson = async path => JSON.parse(await readFile(path, 'utf8'));

const LEGACY = {
  portalUrl: 'https://2to2.ai/',
  loginMethod: 'password',
  email: 'admin@example.com',
  tenantId: '11111111-1111-1111-1111-111111111111',
  appId: '22222222-2222-2222-2222-222222222222',
  agentIds: ['33333333-3333-3333-3333-333333333333'],
};

test('the file lives in .2to2 in the home directory', () => {
  assert.equal(configPaths(home).file, join(home, '.2to2', 'config.json'));
  assert.equal(configPaths(home).legacyFile, join(home, '.datapolis', 'agent-session.json'));
});

test('with neither file the settings are empty and nothing is written', async () => {
  assert.deepEqual(await loadAiCreatorSettings({ home }), {});
  assert.equal(existsSync(configPaths(home).file), false);
});

test('the earlier scripts\' choices are taken over once; their file stays as it was', async () => {
  const legacyText = `${JSON.stringify(LEGACY, null, 2)}\n`;
  await writeLegacy(legacyText);

  assert.deepEqual(await loadAiCreatorSettings({ home }), LEGACY);
  assert.deepEqual(await readJson(configPaths(home).file), { version: 1, aiCreator: LEGACY });
  assert.equal(await readFile(configPaths(home).legacyFile, 'utf8'), legacyText);

  // Taken over once: later changes of the old file no longer count.
  await writeLegacy(JSON.stringify({ ...LEGACY, email: 'someone@example.com' }));
  assert.equal((await loadAiCreatorSettings({ home })).email, LEGACY.email);
});

test('a damaged old file is ignored', async () => {
  for (const text of ['{ not json', '"a string"', '[1, 2]', 'null']) {
    await writeLegacy(text);
    assert.deepEqual(await loadAiCreatorSettings({ home }), {}, text);
    assert.equal(existsSync(configPaths(home).file), false, text);
  }
});

test('a damaged config file counts as empty, and the old file is not taken over again', async () => {
  await writeLegacy(JSON.stringify(LEGACY));
  await mkdir(join(home, '.2to2'), { recursive: true });
  for (const text of ['{ not json', '[]', '{"version":1,"aiCreator":"x"}']) {
    await writeFile(configPaths(home).file, text, 'utf8');
    assert.deepEqual(await loadAiCreatorSettings({ home }), {}, text);
  }
});

test('saving keeps the rest of the file and drops anything secret', async () => {
  await mkdir(join(home, '.2to2'), { recursive: true });
  await writeFile(configPaths(home).file, JSON.stringify({ version: 1, other: { kept: true } }), 'utf8');

  await saveAiCreatorSettings(
    {
      ...LEGACY,
      password: 'hunter2',
      token: 'dpat_secret',
      accessToken: 'abc',
      refreshToken: 'def',
      pastedCode: 'dpsc_secret',
      loginMethod: 'token',
    },
    { home },
  );
  const saved = await readJson(configPaths(home).file);
  assert.deepEqual(saved, { version: 1, other: { kept: true }, aiCreator: { ...LEGACY, loginMethod: 'token' } });
  assert.doesNotMatch(JSON.stringify(saved), /hunter2|dpat_|dpsc_|"abc"|"def"/);
});

test('saved settings are what the next load returns', async () => {
  await saveAiCreatorSettings(LEGACY, { home });
  assert.deepEqual(await loadAiCreatorSettings({ home }), LEGACY);
});
