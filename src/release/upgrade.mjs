// `2to2 upgrade`: replaces this binary with the latest release from the manifest. The new binary is downloaded next
// to this one, checked against the manifest's SHA-256, and only then put in its place; a failed download or a wrong
// checksum leaves the installed binary as it was.
//
// On Windows a running .exe cannot be overwritten but can be renamed: this one becomes 2to2.exe.old and the new one
// takes its name. Every start of the binary removes a leftover .old next to it. Elsewhere the new file is renamed over
// the old one, which is atomic.

import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createWriteStream, existsSync, rmSync } from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

import { EXIT } from '../exitCodes.mjs';
import { onExitSignal } from '../shared/terminal.mjs';
import { CLI_VERSION, isCompiledBinary } from '../version.mjs';
import { ManifestError, fetchManifest, releaseFor } from './manifest.mjs';
import { platformName } from './platforms.mjs';
import { compareReleases } from './versionOrder.mjs';

export const OLD_SUFFIX = '.old';
const DOWNLOAD_TIMEOUT_MS = 30 * 60_000;
const BYTES_PER_MB = 1024 * 1024;
const PROGRESS_STEP_PERCENT = 10;
const INSTALL_LINES = [
  'macOS, Linux:  curl -fsSL https://get.2to2.ai/install.sh | sh',
  'Windows:       irm https://get.2to2.ai/install.ps1 | iex',
];

/** Removes a 2to2.exe.old left next to `execPath` by an earlier upgrade. Best effort and silent: it may still run. */
export function removeLeftoverBinary(execPath = process.execPath, remove = rmSync) {
  if (execPath.endsWith(OLD_SUFFIX)) return;
  try {
    remove(execPath + OLD_SUFFIX, { force: true });
  } catch {
    // Still running (another 2to2 started before the upgrade), or not ours to remove: the next start tries again.
  }
}

/**
 * Reports download progress: in place on a terminal, else a line every PROGRESS_STEP_PERCENT. `stream` is where it
 * writes (stderr by default).
 */
export function progressReporter(label, stream = process.stderr) {
  const interactive = Boolean(stream.isTTY);
  let lastShown = -1;
  const mb = bytes => (bytes / BYTES_PER_MB).toFixed(1);
  return {
    update(received, total) {
      const percent = total ? Math.floor((received / total) * 100) : null;
      if (interactive) {
        const amount = total ? `${percent}% (${mb(received)} of ${mb(total)} MB)` : `${mb(received)} MB`;
        stream.write(`\r${label}: ${amount}   `);
        return;
      }
      if (percent === null || percent < lastShown + PROGRESS_STEP_PERCENT) return;
      lastShown = percent - (percent % PROGRESS_STEP_PERCENT);
      stream.write(`${label}: ${lastShown}%\n`);
    },
    done() {
      if (interactive) stream.write('\n');
    },
  };
}

/** Downloads `url` to `file`, reporting progress; returns the SHA-256 (hex) of what was written. */
async function download(url, file, { fetchImpl, progress }) {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!response.ok || !response.body) throw new Error(`${url} answered ${response.status}`);
  const total = Number(response.headers.get('content-length')) || 0;
  const hash = createHash('sha256');
  const out = createWriteStream(file, { mode: 0o755 });
  const closed = once(out, 'close');
  closed.catch(() => {}); // A write error is awaited below; this keeps it from counting as unhandled meanwhile.
  let received = 0;
  try {
    for await (const chunk of response.body) {
      hash.update(chunk);
      received += chunk.length;
      if (!out.write(chunk)) await once(out, 'drain');
      progress.update(received, total);
    }
  } finally {
    // The file is closed before anything else happens to it, also when the download failed.
    out.end();
    progress.done();
    await closed;
  }
  if (total && received !== total) throw new Error(`the download stopped after ${received} of ${total} bytes`);
  return hash.digest('hex');
}

/** Puts `newFile` in place of `target`. */
async function replaceBinary(target, newFile, { platform, fs }) {
  if (platform !== 'win32') {
    await fs.rename(newFile, target);
    return;
  }
  const old = target + OLD_SUFFIX;
  await fs.rm(old, { force: true }).catch(() => {});
  await fs.rename(target, old);
  try {
    await fs.rename(newFile, target);
  } catch (error) {
    await fs.rename(old, target).catch(() => {});
    throw error;
  }
}

/** What a stop signal during an upgrade leaves in order: no temporary download, and a binary under its own name. */
async function restoreAfterStop(target, temporary, { platform, fs }) {
  await fs.rm(temporary, { force: true }).catch(() => {});
  const old = target + OLD_SUFFIX;
  if (platform === 'win32' && !existsSync(target) && existsSync(old)) await fs.rename(old, target).catch(() => {});
}

/**
 * Runs `2to2 upgrade` and returns its exit code. Everything outside this process is injectable for tests:
 * `fetchImpl` (manifest and download), `fs` (rename, rm, chmod), `execPath` (the binary to replace), `platform` and
 * `arch` (the system), `compiled` (whether this is the binary), `progressStream` (where progress goes), `onStop` (how a stop signal
 * reaches the clean-up).
 */
export async function runUpgrade({
  io,
  cliVersion = CLI_VERSION,
  compiled = isCompiledBinary(),
  execPath = process.execPath,
  platform = process.platform,
  arch = process.arch,
  env = process.env,
  fetchImpl = fetch,
  fs = fsPromises,
  onStop = onExitSignal,
  progressStream = process.stderr,
}) {
  if (!compiled) {
    io.err(
      [
        '2to2 upgrade replaces the installed 2to2 binary, and this 2to2 runs from its sources with Node.',
        'Update the sources instead, or install the binary:',
        ...INSTALL_LINES.map(line => `  ${line}`),
      ].join('\n'),
    );
    return EXIT.ERROR;
  }
  const releasePlatform = platformName(platform, arch);
  if (!releasePlatform) {
    io.err(`2to2 is not released for ${platform}-${arch}.`);
    return EXIT.ERROR;
  }

  let manifest;
  try {
    manifest = await fetchManifest({ env, fetchImpl });
  } catch (error) {
    if (!(error instanceof ManifestError)) throw error;
    io.err(`Cannot tell which version is the latest: ${error.message}`);
    return EXIT.ERROR;
  }
  const latest = manifest.latest;
  const order = compareReleases(cliVersion, latest);
  if (order === null) {
    io.err(`Cannot compare this 2to2 (${cliVersion}) with the latest release (${latest}).`);
    return EXIT.ERROR;
  }
  if (order === 0) {
    io.out(`2to2 ${cliVersion} is the latest version.`);
    return EXIT.OK;
  }
  if (order === 1) {
    io.out(`This 2to2 (${cliVersion}) is newer than the latest release (${latest}); it stays as it is.`);
    return EXIT.OK;
  }
  const release = releaseFor(manifest, latest, releasePlatform);
  if (!release) {
    io.err(`2to2 ${latest} has no binary for ${releasePlatform}.`);
    return EXIT.ERROR;
  }

  const target = execPath;
  const temporary = join(dirname(target), `.${basename(target)}.${process.pid}.download`);
  // Ctrl+C or a closed window mid-way must not leave a half download behind, nor (on Windows) only the .old.
  const removeStopHandler = onStop(() => restoreAfterStop(target, temporary, { platform, fs }));
  try {
    const progress = progressReporter(`Downloading 2to2 ${latest}`, progressStream);
    const sha256 = await download(release.url, temporary, { fetchImpl, progress });
    if (sha256 !== release.sha256.toLowerCase()) {
      throw new Error(`the download's SHA-256 is ${sha256}, the release lists ${release.sha256}`);
    }
    if (platform !== 'win32') await fs.chmod(temporary, 0o755);
    await replaceBinary(target, temporary, { platform, fs });
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => {});
    io.err(`2to2 was not upgraded: ${error.cause?.message ?? error.message}. This 2to2 (${cliVersion}) is unchanged.`);
    return EXIT.ERROR;
  } finally {
    removeStopHandler();
  }
  io.out(`2to2 upgraded from ${cliVersion} to ${latest}.`);
  return EXIT.OK;
}
