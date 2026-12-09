// Builds manifest.json, the list of released versions that the install scripts and `2to2 upgrade` read, from the
// releases that are published. It keeps no state of its own: every run rebuilds the whole list.
//
//   node build/manifest.mjs --releases <dir> [--base-url <template>] [--out <file>]
//
// <dir> holds one folder per release, named after its version (1.2.3 or v1.2.3), with that release's SHA256SUMS.
// The binary addresses come from the template, where {version} and {file} are replaced; the default points at the
// GitHub release of the version. The latest version is the highest one that is not a pre-release (or the highest
// pre-release when there is nothing else). A release that lacks a platform, or whose SHA256SUMS cannot be read, is
// left out with a warning: a half release never reaches the people installing 2to2.

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import { MANIFEST_SCHEMA } from '../src/release/manifest.mjs';
import { PLATFORM_NAMES, binaryFileName } from '../src/release/platforms.mjs';
import { compareReleases } from '../src/release/versionOrder.mjs';
import { isEntryPoint } from './entryPoint.mjs';

export const DEFAULT_BASE_URL = 'https://github.com/datapolis-dev/2to2-cli/releases/download/v{version}/{file}';
const VERSION_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;
const SUMS_LINE = /^([0-9a-fA-F]{64}) [ *](.+)$/;

function parse(version) {
  const match = VERSION_PATTERN.exec(version);
  if (!match) return null;
  return { core: match.slice(1, 4).map(Number), prerelease: match[4] ? match[4].split('.') : [] };
}

/** Semantic-version precedence of two x.y.z[-pre] versions: -1, 0 or 1 (the same order the CLI uses). */
export const compareSemver = compareReleases;

/** `{ fileName: sha256 }` from SHA256SUMS text; throws on a line that is not `<hex>  <file>`. */
export function parseSums(text) {
  const sums = {};
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === '') continue;
    const match = SUMS_LINE.exec(line);
    if (!match) throw new Error(`unreadable SHA256SUMS line "${line}"`);
    sums[match[2]] = match[1].toLowerCase();
  }
  return sums;
}

/** One release's manifest entry, `{ <platform>: { url, sha256 } }`; throws when a platform's binary is not listed. */
function releaseEntry(version, sumsText, baseUrl) {
  const sums = parseSums(sumsText);
  const entry = {};
  for (const platform of PLATFORM_NAMES) {
    const fileName = binaryFileName(platform);
    if (!sums[fileName]) throw new Error(`${fileName} is missing`);
    const url = baseUrl.replaceAll('{version}', version).replaceAll('{file}', encodeURIComponent(fileName));
    entry[platform] = { url, sha256: sums[fileName] };
  }
  return entry;
}

/**
 * The manifest for the given releases (`[{ version, sums }]`, `sums` being SHA256SUMS text). Releases that cannot
 * enter it are passed to `warn` and left out; throws when no release is left.
 */
export function buildManifest(releases, { baseUrl = DEFAULT_BASE_URL, warn = () => {} } = {}) {
  const entries = [];
  for (const { version: name, sums } of releases) {
    if (!parse(name)) {
      warn(`Skipping "${name}": not a version.`);
      continue;
    }
    const version = name.replace(/^v/, '');
    try {
      entries.push([version, releaseEntry(version, sums, baseUrl)]);
    } catch (error) {
      warn(`Skipping ${version}: ${error.message}.`);
    }
  }
  if (entries.length === 0) throw new Error('No complete release to list.');

  entries.sort(([a], [b]) => compareSemver(b, a));
  const stable = entries.filter(([version]) => parse(version).prerelease.length === 0);
  const latest = (stable[0] ?? entries[0])[0];
  return { schema: MANIFEST_SCHEMA, latest, versions: Object.fromEntries(entries) };
}

/** The releases in a folder: one subfolder per version, each with its SHA256SUMS (a missing file counts as empty). */
export function readReleases(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => {
      const sumsFile = join(dir, entry.name, 'SHA256SUMS');
      return { version: entry.name, sums: existsSync(sumsFile) ? readFileSync(sumsFile, 'utf8') : '' };
    });
}

function run(argv) {
  const { values } = parseArgs({
    args: argv,
    options: { releases: { type: 'string' }, 'base-url': { type: 'string' }, out: { type: 'string' } },
    strict: true,
  });
  if (!values.releases) throw new Error('Usage: node build/manifest.mjs --releases <dir> [--base-url <template>] [--out <file>]');
  const manifest = buildManifest(readReleases(values.releases), {
    baseUrl: values['base-url'] ?? DEFAULT_BASE_URL,
    warn: message => console.warn(message),
  });
  const json = `${JSON.stringify(manifest, null, 2)}\n`;
  if (values.out) writeFileSync(values.out, json);
  else process.stdout.write(json);
}

if (isEntryPoint(import.meta.url)) {
  try {
    run(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
