// The CLI's configuration file, ~/.2to2/config.json: `{ "version": 1, "aiCreator": { … } }`, where `aiCreator` holds
// the wizard's remembered choices — addresses, e-mail, ids, how the person signed in — and never a password or a
// token. The first time there is no such file, the choices the earlier session scripts kept in
// ~/.datapolis/agent-session.json are taken over (that file is left as it was). A damaged file counts as empty.

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const CONFIG_VERSION = 1;

/** Keys that never go into the file, whatever a caller hands over. */
const SECRET_KEY = /password|secret|token/i;
/** Values that are an access token or a connection code, under whatever key. */
const SECRET_VALUE = /^(dpat_|dpsc_)/;

/** The configuration file, and the earlier scripts' file it takes over; `home` is the home directory to use. */
export function configPaths(home = homedir()) {
  return {
    file: join(home, '.2to2', 'config.json'),
    legacyFile: join(home, '.datapolis', 'agent-session.json'),
  };
}

const isPlainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** `{ exists, value }`: value is the parsed object, or null when the file is not a JSON object. */
async function readJsonObject(path) {
  let text;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    return { exists: error.code !== 'ENOENT', value: null };
  }
  try {
    const value = JSON.parse(text);
    return { exists: true, value: isPlainObject(value) ? value : null };
  } catch {
    return { exists: true, value: null };
  }
}

/** The settings without anything that looks like a password, a token or a connection code. */
function withoutSecrets(settings) {
  return Object.fromEntries(
    Object.entries(settings ?? {}).filter(
      ([key, value]) => !SECRET_KEY.test(key) && !(typeof value === 'string' && SECRET_VALUE.test(value))));
}

async function writeConfig(file, config) {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
}

/** The whole configuration; never throws for a missing or damaged file. */
export async function loadConfig({ home } = {}) {
  const { file, legacyFile } = configPaths(home);
  const current = await readJsonObject(file);
  if (current.exists) {
    const aiCreator = isPlainObject(current.value?.aiCreator) ? current.value.aiCreator : {};
    return { ...(current.value ?? {}), version: CONFIG_VERSION, aiCreator };
  }

  const legacy = await readJsonObject(legacyFile);
  if (!legacy.value) return { version: CONFIG_VERSION, aiCreator: {} };
  const imported = { version: CONFIG_VERSION, aiCreator: withoutSecrets(legacy.value) };
  // Taken over even when it cannot be written: the choices still apply to this run.
  await writeConfig(file, imported).catch(() => {});
  return imported;
}

/** The wizard's remembered choices (an empty object when there are none). */
export async function loadAiCreatorSettings({ home } = {}) {
  return (await loadConfig({ home })).aiCreator;
}

/** Replaces the wizard's remembered choices, keeping the rest of the file. Throws when the file cannot be written. */
export async function saveAiCreatorSettings(settings, { home } = {}) {
  const { file } = configPaths(home);
  const current = await readJsonObject(file);
  await writeConfig(file, { ...(current.value ?? {}), version: CONFIG_VERSION, aiCreator: withoutSecrets(settings) });
}
