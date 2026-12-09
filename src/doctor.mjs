// `2to2 doctor`: this CLI's version and the latest released one, whether it is recent enough for a
// portal named with --portal, and the requirements of every provider found on this machine. A provider that is not
// installed is only mentioned, with how to install it: nobody needs every provider. Exit code: 5 when the portal
// needs a newer CLI (upgrading comes first — a newer CLI may check differently), else 3 when no provider is installed
// or one that is lacks something, else 0. What cannot be checked (an unreachable portal, an unknown latest version)
// is reported, never fatal.

import { PROVIDERS } from './aiCreator/providers.mjs';
import { checkCompatibility } from './compat.mjs';
import { compareReleases } from './release/versionOrder.mjs';
import { EXIT } from './exitCodes.mjs';
import { formatItems, notReadyLine, READY_LINE } from './shared/report.mjs';
import { CLI_VERSION } from './version.mjs';

const NO_PROVIDER_LINE = 'No provider is installed on this machine: install one of them, then run 2to2 doctor again.';

/** A provider that is not on this machine: for the record, with how to install it. */
function notInstalledItem(report) {
  return { state: 'info', text: `Not installed — install with:  ${report.install}` };
}

/** The latest version when no lookup is given (the command passes one that reads the release manifest): unknown. */
export async function unknownLatestVersion() {
  return null;
}

function isHttpUrl(text) {
  try {
    return ['http:', 'https:'].includes(new URL(text).protocol);
  } catch {
    return false;
  }
}

async function versionItems(cliVersion, latestVersion) {
  const items = [{ state: 'ok', text: `2to2 ${cliVersion}` }];
  const latest = await Promise.resolve().then(latestVersion).catch(() => null);
  const order = latest ? compareReleases(cliVersion, latest) : null;
  if (order === null) items.push({ state: 'unknown', text: 'Latest version: unknown' });
  else if (order < 0) {
    items.push({ state: 'ok', text: `2to2 ${latest} is available`, fix: 'Update with:  2to2 upgrade' });
  } else items.push({ state: 'ok', text: `This is the latest version (${latest})` });
  return items;
}

function compatibilityItem({ state, origin, minVersion }, cliVersion) {
  switch (state) {
    case 'compatible':
      return { state: 'ok', text: `${origin} works with this 2to2 (it needs ${minVersion} or newer)` };
    case 'incompatible':
      return {
        state: 'missing',
        text: `${origin} needs 2to2 ${minVersion} or newer; this is ${cliVersion}`,
        fix: 'Update with:  2to2 upgrade',
      };
    case 'none':
      return { state: 'ok', text: `${origin} names no minimum 2to2 version` };
    default:
      return {
        state: 'unknown',
        text: `Cannot tell whether ${origin} works with this 2to2 (its /.well-known/datapolis.json is unreachable or unreadable)`,
      };
  }
}

/**
 * Runs the checks and prints them; returns the exit code. `latestVersion`, `fetchImpl`, `runProcess` and `platform`
 * stand in for the network, the processes and the system in tests.
 */
export async function runDoctor({
  portal,
  io,
  providers = PROVIDERS,
  cliVersion = CLI_VERSION,
  latestVersion = unknownLatestVersion,
  fetchImpl = fetch,
  runProcess,
  platform,
}) {
  if (portal !== undefined && !isHttpUrl(portal)) {
    io.err(`"${portal}" is not a portal address (http:// or https://).`);
    return EXIT.USAGE;
  }

  const cliItems = await versionItems(cliVersion, latestVersion);
  let incompatible = false;
  if (portal !== undefined) {
    const compatibility = await checkCompatibility(portal, { cliVersion, fetchImpl });
    incompatible = compatibility.state === 'incompatible';
    cliItems.push(compatibilityItem(compatibility, cliVersion));
  }
  const lines = ['2to2', ...formatItems(cliItems)];

  const reports = [];
  for (const provider of providers) reports.push(await provider.check({ runProcess, platform }));
  const found = reports.filter(report => report.found);
  // With none found, every provider's report says what is missing and how to install it.
  for (const report of reports) {
    const items = report.found || found.length === 0 ? report.items : [notInstalledItem(report)];
    lines.push('', report.title, ...formatItems(items));
  }
  const providersReady = found.length > 0 && found.every(report => report.ready);

  if (!incompatible && found.length === 0) lines.push('', NO_PROVIDER_LINE);
  else lines.push('', !incompatible && providersReady ? READY_LINE : notReadyLine('2to2 doctor'));
  io.out(lines.join('\n'));
  if (incompatible) return EXIT.INCOMPATIBLE;
  return providersReady ? EXIT.OK : EXIT.REQUIREMENTS;
}
