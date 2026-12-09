// The release manifest: the list of released 2to2 versions, published at <dist>/manifest.json next to the install
// scripts. It names the latest version and, for every version and platform, where the binary is and its SHA-256:
//
//   { "schema": 1, "latest": "1.2.3", "versions": { "1.2.3": { "linux-x64": { "url": "…", "sha256": "…" } } } }
//
// `2to2 upgrade` and `2to2 doctor` read it; nothing else about releases is built into the CLI. TWOTOTWO_DIST_URL
// replaces the address it is read from.

import { parseVersion } from '../compat.mjs';
import { PLATFORM_NAMES, platformName } from './platforms.mjs';

export const DEFAULT_DIST_URL = 'https://get.2to2.ai';
export const MANIFEST_SCHEMA = 1;
const MANIFEST_TIMEOUT_MS = 15_000;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;

/** A manifest that cannot be read or does not have the expected shape. */
export class ManifestError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ManifestError';
  }
}

/** Where the install scripts and the manifest are published, without a trailing slash. */
export function distUrl(env = process.env) {
  return (env.TWOTOTWO_DIST_URL || DEFAULT_DIST_URL).replace(/\/+$/, '');
}

export function manifestUrl(env = process.env) {
  return `${distUrl(env)}/manifest.json`;
}

function isHttpUrl(text) {
  try {
    return ['http:', 'https:'].includes(new URL(text).protocol);
  } catch {
    return false;
  }
}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Returns the manifest when it has the expected shape; throws a ManifestError naming what is wrong otherwise. */
export function validateManifest(document) {
  if (!isObject(document)) throw new ManifestError('The release manifest is not a JSON object.');
  if (document.schema !== MANIFEST_SCHEMA) {
    throw new ManifestError(
      `The release manifest has format ${JSON.stringify(document.schema)}; this 2to2 reads format ${MANIFEST_SCHEMA}.`,
    );
  }
  if (!isObject(document.versions)) throw new ManifestError('The release manifest lists no versions.');
  for (const [version, platforms] of Object.entries(document.versions)) {
    if (!parseVersion(version)) throw new ManifestError(`The release manifest lists "${version}", which is not a version.`);
    if (!isObject(platforms)) throw new ManifestError(`The release manifest has no files for ${version}.`);
    for (const [platform, file] of Object.entries(platforms)) {
      if (!PLATFORM_NAMES.includes(platform)) continue;
      if (!isObject(file) || !isHttpUrl(file.url) || !SHA256_PATTERN.test(String(file.sha256))) {
        throw new ManifestError(`The release manifest entry for ${version} on ${platform} needs a url and a sha256.`);
      }
    }
  }
  if (typeof document.latest !== 'string' || !Object.hasOwn(document.versions, document.latest)) {
    throw new ManifestError('The release manifest names no latest version among the ones it lists.');
  }
  return document;
}

/** Downloads and validates the manifest; throws a ManifestError when it cannot. */
export async function fetchManifest({ env = process.env, fetchImpl = fetch } = {}) {
  const url = manifestUrl(env);
  let response;
  try {
    response = await fetchImpl(url, { signal: AbortSignal.timeout(MANIFEST_TIMEOUT_MS) });
  } catch (error) {
    throw new ManifestError(`Cannot reach ${url} (${error.cause?.message ?? error.message}).`);
  }
  if (!response.ok) throw new ManifestError(`${url} answered ${response.status}.`);
  let document;
  try {
    document = await response.json();
  } catch {
    throw new ManifestError(`${url} is not JSON.`);
  }
  return validateManifest(document);
}

/** `{ version, platform, url, sha256 }` of one version's binary for a platform, or null when it was not released. */
export function releaseFor(manifest, version, platform = platformName()) {
  const file = platform ? manifest.versions[version]?.[platform] : undefined;
  if (!file) return null;
  return { version, platform, url: file.url, sha256: file.sha256 };
}

/** The latest released version, read from the manifest; null when the manifest cannot be read. For `2to2 doctor`. */
export async function fetchLatestVersion(options) {
  try {
    return (await fetchManifest(options)).latest;
  } catch {
    return null;
  }
}
