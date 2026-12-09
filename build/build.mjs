// Builds the 2to2 binaries: one self-contained executable per platform, compiled by Bun from src/main.mjs, with the
// version built in, plus SHA256SUMS (the `sha256sum` format) listing every file built.
//
//   node build/build.mjs [--version <x.y.z>] [--target <platform>]...
//
// The version defaults to the one in package.json; --version overrides it (for test builds). --target limits the
// build to the platforms named (repeatable); the default is all of them. The output folder (dist/) is emptied first,
// so SHA256SUMS always describes exactly what is in it. Bun is the one on PATH when it is the pinned version
// (.bun-version), else that version is fetched with npx.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { PLATFORM_NAMES, binaryFileName } from '../src/release/platforms.mjs';
import { isEntryPoint } from './entryPoint.mjs';

const CLI_ROOT = fileURLToPath(new URL('..', import.meta.url));
const ENTRY = join(CLI_ROOT, 'src', 'main.mjs');
const OUT_DIR = join(CLI_ROOT, 'dist');
const BUN_VERSION = readFileSync(join(CLI_ROOT, '.bun-version'), 'utf8').trim();
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/**
 * Bun's compile target for each platform. The x64 ones are Bun's baseline builds, which need no AVX2: they also run on
 * older x64 processors and under emulators that lack it. The release file names stay the platform names.
 */
const BUN_TARGETS = Object.freeze({
  'windows-x64': 'bun-windows-x64-baseline',
  'darwin-arm64': 'bun-darwin-arm64',
  'darwin-x64': 'bun-darwin-x64-baseline',
  'linux-x64': 'bun-linux-x64-baseline',
  'linux-arm64': 'bun-linux-arm64',
});

/** The command that runs Bun: `[file, leadingArgs]`, without a shell so arguments pass through unchanged. */
function bunCommand() {
  const onPath = spawnSync('bun', ['--version'], { encoding: 'utf8' });
  if (!onPath.error && onPath.status === 0) {
    if (onPath.stdout.trim() === BUN_VERSION) return ['bun', []];
    console.warn(`bun on PATH is ${onPath.stdout.trim()}, the build pins ${BUN_VERSION}; using npx bun@${BUN_VERSION}.`);
  }
  const npxArgs = ['--yes', `bun@${BUN_VERSION}`];
  if (process.platform !== 'win32') return ['npx', npxArgs];
  // On Windows npx is a .cmd script, which only runs through a shell; its JavaScript runs directly with this Node.
  const npxCli = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npx-cli.js');
  if (!existsSync(npxCli)) throw new Error(`Install Bun ${BUN_VERSION} (https://bun.sh); npx was not found next to Node.`);
  return [process.execPath, [npxCli, ...npxArgs]];
}

function readOptions(argv) {
  const { values } = parseArgs({
    args: argv,
    options: { version: { type: 'string' }, target: { type: 'string', multiple: true } },
    strict: true,
  });
  const version = values.version ?? JSON.parse(readFileSync(join(CLI_ROOT, 'package.json'), 'utf8')).version;
  if (!VERSION_PATTERN.test(version)) throw new Error(`"${version}" is not a version (x.y.z).`);
  const targets = values.target ?? PLATFORM_NAMES;
  const unknown = targets.filter(name => !PLATFORM_NAMES.includes(name));
  if (unknown.length > 0) {
    throw new Error(`Unknown target ${unknown.join(', ')}; the targets are ${PLATFORM_NAMES.join(', ')}.`);
  }
  return { version, targets: PLATFORM_NAMES.filter(name => targets.includes(name)) };
}

async function sha256Of(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

/** SHA256SUMS in the format `sha256sum` writes and `sha256sum -c` reads: `<hex>  <file name>` per line. */
export function formatSums(entries) {
  return entries.map(({ sha256, fileName }) => `${sha256}  ${fileName}\n`).join('');
}

async function build(argv) {
  const { version, targets } = readOptions(argv);
  const [bun, bunArgs] = bunCommand();
  rmSync(OUT_DIR, { recursive: true, force: true });
  mkdirSync(OUT_DIR, { recursive: true });

  const sums = [];
  for (const target of targets) {
    if (target === 'darwin-x64') throw new Error('Rehearsal: this target is broken on purpose.');
    const fileName = binaryFileName(target);
    const outFile = join(OUT_DIR, fileName);
    console.log(`Building ${fileName} (${version})…`);
    const result = spawnSync(
      bun,
      [
        ...bunArgs,
        'build',
        '--compile',
        ENTRY,
        `--target=${BUN_TARGETS[target]}`,
        '--outfile',
        outFile,
        '--define',
        `__TWOTOTWO_VERSION__=${JSON.stringify(version)}`,
      ],
      { cwd: CLI_ROOT, stdio: 'inherit' },
    );
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`Bun could not build ${fileName} (exit code ${result.status}).`);
    sums.push({ fileName, sha256: await sha256Of(outFile) });
  }

  writeFileSync(join(OUT_DIR, 'SHA256SUMS'), formatSums(sums));
  console.log(`\n${sums.length} binaries and SHA256SUMS in ${OUT_DIR}`);
}

if (isEntryPoint(import.meta.url)) {
  try {
    await build(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
