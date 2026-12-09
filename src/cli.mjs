// What `2to2 …` does with its command line: reads it, runs the command, and returns the exit code. The process
// entry point (main.mjs) only hands over the arguments and sets the code; tests call `main` directly.

import { parseCommandLine } from './commandLine.mjs';
import { EXIT } from './exitCodes.mjs';
import { removeLeftoverBinary } from './release/upgrade.mjs';
import { CLI_VERSION, isCompiledBinary } from './version.mjs';

const MIN_NODE_MAJOR = 22;

/** Where the CLI's own messages go; a session's running output still goes to the console. */
export const consoleIo = { out: line => console.log(line), err: line => console.error(line) };

/** Runs one command line and returns its exit code. `io` takes the command's own messages (tests pass their own). */
export async function main(argv, { io = consoleIo } = {}) {
  if (isCompiledBinary()) removeLeftoverBinary();
  else {
    const major = Number.parseInt(process.versions.node.split('.')[0], 10);
    if (major < MIN_NODE_MAJOR) {
      io.err(`Node ${MIN_NODE_MAJOR} or newer is needed; this is ${process.version}.`);
      return EXIT.ERROR;
    }
  }

  const parsed = parseCommandLine(argv);
  const context = { io };
  switch (parsed.kind) {
    case 'version':
      io.out(CLI_VERSION);
      return EXIT.OK;
    case 'help':
      io.out(parsed.text);
      return EXIT.OK;
    case 'usage':
      io.err(`${parsed.message}\n\n${parsed.text}`);
      return EXIT.USAGE;
    case 'command':
      return runCommand(parsed, context);
    case 'action':
      return parsed.action.run({ args: parsed.args, values: parsed.values, help: parsed.help }, context);
    default:
      throw new Error(`Unhandled command line: ${parsed.kind}`);
  }
}

async function runCommand({ name, values }, context) {
  if (name === 'doctor') {
    const [{ runDoctor }, { fetchLatestVersion }] = await Promise.all([
      import('./doctor.mjs'),
      import('./release/manifest.mjs'),
    ]);
    return runDoctor({ portal: values.portal, latestVersion: () => fetchLatestVersion(), ...context });
  }
  if (name === 'upgrade') {
    const { runUpgrade } = await import('./release/upgrade.mjs');
    return runUpgrade(context);
  }
  throw new Error(`Unhandled command: ${name}`);
}
