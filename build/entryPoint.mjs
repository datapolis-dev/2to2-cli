// Whether a build script was started directly (`node build/<script>.mjs`) rather than imported, e.g. by a test.

import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function isEntryPoint(moduleUrl) {
  if (!process.argv[1]) return false;
  const started = resolve(process.argv[1]);
  const module = fileURLToPath(moduleUrl);
  return process.platform === 'win32' ? started.toLowerCase() === module.toLowerCase() : started === module;
}
