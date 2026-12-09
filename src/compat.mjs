// Whether this 2to2 is recent enough for a portal. The portal names the oldest CLI it works with as `cli.minVersion`
// in its /.well-known/datapolis.json. Only a clear answer that this CLI is older stops a session from starting: a
// portal that names no minimum (an older deployment), an unreadable file or an unreachable portal lets it start.

import { CLI_VERSION } from './version.mjs';
import { EXIT } from './exitCodes.mjs';

const DISCOVERY_PATH = '/.well-known/datapolis.json';
const DISCOVERY_TIMEOUT_MS = 8_000;
const VERSION_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

/** `{ core: [major, minor, patch], prerelease }` for `x.y.z[-pre][+build]` (a leading `v` allowed), else null. */
export function parseVersion(text) {
  if (typeof text !== 'string') return null;
  const match = VERSION_PATTERN.exec(text.trim());
  if (!match) return null;
  return { core: match.slice(1, 4).map(Number), prerelease: match[4] ?? null };
}

/**
 * -1, 0 or 1 as `a` is older than, the same as or newer than `b`; null when either is not a version.
 * Major, minor and patch compare as numbers. A pre-release ranks below the release of the same x.y.z
 * (1.0.0-rc.1 < 1.0.0), and two pre-releases of the same x.y.z rank the same: the order among pre-releases is not
 * something a minimum version should hinge on. Build metadata (+…) is ignored.
 */
export function compareVersions(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return null;
  for (let i = 0; i < 3; i += 1) {
    if (left.core[i] !== right.core[i]) return left.core[i] < right.core[i] ? -1 : 1;
  }
  if (Boolean(left.prerelease) === Boolean(right.prerelease)) return 0;
  return left.prerelease ? -1 : 1;
}

/**
 * What the portal at `portalUrl` says about this CLI: `{ state, origin, minVersion }`, where `state` is
 * `compatible`, `incompatible`, `none` (no portal given, or it names no minimum) or `unknown` (unreachable,
 * unreadable, or a minimum that is not a version).
 */
export async function checkCompatibility(portalUrl, { cliVersion = CLI_VERSION, fetchImpl = fetch } = {}) {
  if (!portalUrl) return { state: 'none', origin: null, minVersion: null };
  const origin = new URL(portalUrl).origin;
  let document;
  try {
    const response = await fetchImpl(origin + DISCOVERY_PATH, { signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS) });
    if (!response.ok) return { state: 'unknown', origin, minVersion: null };
    document = await response.json();
  } catch {
    return { state: 'unknown', origin, minVersion: null };
  }
  const minVersion = document?.cli?.minVersion;
  if (minVersion === undefined || minVersion === null) return { state: 'none', origin, minVersion: null };
  const order = compareVersions(cliVersion, minVersion);
  if (order === null) return { state: 'unknown', origin, minVersion: null };
  return { state: order < 0 ? 'incompatible' : 'compatible', origin, minVersion };
}

/** What the person reads when this CLI is too old for the portal. */
export function incompatibleMessage({ origin, minVersion, cliVersion = CLI_VERSION }) {
  return `${origin} needs 2to2 ${minVersion} or newer; this is ${cliVersion}. Update it with: 2to2 upgrade`;
}

/**
 * The check before a session starts: EXIT.INCOMPATIBLE (the reason printed) when the portal needs a newer CLI, null
 * when the start may go on.
 */
export async function guardCompatibility(portalUrl, { io, cliVersion = CLI_VERSION, fetchImpl = fetch }) {
  const result = await checkCompatibility(portalUrl, { cliVersion, fetchImpl });
  if (result.state !== 'incompatible') return null;
  io.err(incompatibleMessage({ ...result, cliVersion }));
  return EXIT.INCOMPATIBLE;
}
