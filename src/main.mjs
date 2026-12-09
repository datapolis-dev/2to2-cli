#!/usr/bin/env node
// The 2to2 command line. Run `2to2 --help` (or, from the sources, `node src/main.mjs --help`) for its commands.

import { main } from './cli.mjs';
import { stopOnExitSignal } from './shared/terminal.mjs';

// Ctrl+C or a closed window ends any command with 130; a running session installs its own handler over this one.
stopOnExitSignal();
process.exitCode = await main(process.argv.slice(2));
