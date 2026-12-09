// The version of this 2to2. A compiled binary has it built in (the build defines __TWOTOTWO_VERSION__); run from the
// sources with Node, it is the one in package.json.

import { readFileSync } from 'node:fs';

const BUILT_IN_VERSION = typeof __TWOTOTWO_VERSION__ !== 'undefined' ? __TWOTOTWO_VERSION__ : null;

function packageVersion() {
  return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
}

export const CLI_VERSION = BUILT_IN_VERSION ?? packageVersion();

/** Whether this is the compiled 2to2 binary (which can replace itself) rather than the sources run with Node. */
export function isCompiledBinary() {
  return BUILT_IN_VERSION !== null;
}
