// Prints the release notes of one version: the text of its section in CHANGELOG.md, the section headed by the version
// alone (`## 1.2.3`) and running to the next `## ` heading.
//
//   node build/releaseNotes.mjs <version> [--changelog <file>]
//
// The version may carry a leading v. Exit code 1 when the changelog has no such section or the section is empty:
// a release is not cut without its notes.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { isEntryPoint } from './entryPoint.mjs';

const CLI_ROOT = fileURLToPath(new URL('..', import.meta.url));
const SECTION_HEADING = /^## (\S+)\s*$/;
const ANY_SECTION_HEADING = /^## /;

/** The trimmed text of `version`'s section in the changelog text, or null when it has none or it is empty. */
export function releaseNotes(changelog, version) {
  const wanted = version.replace(/^v/, '');
  const lines = changelog.split(/\r?\n/);
  const start = lines.findIndex(line => SECTION_HEADING.exec(line)?.[1] === wanted);
  if (start === -1) return null;
  const end = lines.findIndex((line, index) => index > start && ANY_SECTION_HEADING.test(line));
  const text = lines.slice(start + 1, end === -1 ? undefined : end).join('\n').trim();
  return text === '' ? null : text;
}

function run(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    options: { changelog: { type: 'string' } },
    allowPositionals: true,
    strict: true,
  });
  if (positionals.length !== 1) throw new Error('Usage: node build/releaseNotes.mjs <version> [--changelog <file>]');
  const file = values.changelog ?? join(CLI_ROOT, 'CHANGELOG.md');
  const notes = releaseNotes(readFileSync(file, 'utf8'), positionals[0]);
  if (notes === null) throw new Error(`${file} has no "## ${positionals[0].replace(/^v/, '')}" section with text.`);
  process.stdout.write(`${notes}\n`);
}

if (isEntryPoint(import.meta.url)) {
  try {
    run(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
