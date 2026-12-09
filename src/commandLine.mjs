// Reads the command line into what to do, without doing it: `2to2 <command> …` or
// `2to2 ai-creator <provider> <action> [arguments] [options]`. Every level answers --help / -h with its own help; a
// command line that leads nowhere is a usage error carrying that level's help. Nothing here prints or exits.

import { parseArgs } from 'node:util';

import { PROVIDERS, findProvider } from './aiCreator/providers.mjs';
import { EXIT_CODE_SUMMARY } from './exitCodes.mjs';

const HELP_OPTION = { type: 'boolean', short: 'h', description: 'This text.' };

const COMMANDS = {
  doctor: {
    summary: 'Check this machine: the CLI, a portal, the providers found.',
    description: [
      "Reports this 2to2's version, whether it is recent enough for a portal (with --portal), and whether the",
      "requirements of each provider found on this machine are in place. A provider that is not installed is only",
      'mentioned, with how to install it; with none installed, the check fails (exit code 3).',
    ],
    options: {
      portal: {
        type: 'string',
        value: '<url>',
        description: 'Also check that this 2to2 is recent enough for the portal at <url>.',
      },
    },
  },
  upgrade: {
    summary: 'Replace this 2to2 with the latest version.',
    description: ['Downloads the latest 2to2, checks it, and puts it in place of this one.'],
    options: {},
  },
};

/**
 * One of:
 * `{ kind: 'version' }`, `{ kind: 'help', text }`, `{ kind: 'usage', message, text }` (a wrong command line and the
 * help of the level it stopped at), `{ kind: 'command', name, values }` for doctor and upgrade, or
 * `{ kind: 'action', provider, actionName, action, args, values, help }` for `ai-creator <provider> <action>`.
 */
export function parseCommandLine(argv, { providers = PROVIDERS } = {}) {
  const [first, ...rest] = argv;
  if (first === '--version') return { kind: 'version' };
  if (isHelp(first)) return { kind: 'help', text: topHelp(providers) };
  if (first === undefined) return usage('Name a command.', topHelp(providers));
  if (first === 'ai-creator') return parseAiCreator(rest, providers);
  if (Object.hasOwn(COMMANDS, first)) return parseCommand(first, rest);
  return usage(`Unknown command "${first}".`, topHelp(providers));
}

function parseCommand(name, argv) {
  const command = COMMANDS[name];
  const text = commandHelp(name, command);
  const parsed = parseOptions(argv, command.options, 0);
  if (parsed.error) return usage(parsed.error, text);
  if (parsed.values.help) return { kind: 'help', text };
  return { kind: 'command', name, values: parsed.values };
}

function parseAiCreator(argv, providers) {
  const [providerName, actionName, ...rest] = argv;
  const text = aiCreatorHelp(providers);
  if (isHelp(providerName)) return { kind: 'help', text };
  if (providerName === undefined) return usage('Name a provider.', text);
  if (providerName.startsWith('-')) {
    return usage('Options go after the action: 2to2 ai-creator <provider> <action> [options].', text);
  }
  const provider = findProvider(providerName, providers);
  if (!provider) return usage(`Unknown provider "${providerName}".`, text);

  const providerText = providerHelp(provider);
  if (isHelp(actionName)) return { kind: 'help', text: providerText };
  if (actionName === undefined) return usage('Name an action.', providerText);
  const action = Object.hasOwn(provider.actions, actionName) ? provider.actions[actionName] : undefined;
  if (!action) return usage(`Unknown action "${actionName}".`, providerText);

  const actionText = actionHelp(provider, actionName, action);
  const expected = action.arguments ?? [];
  const parsed = parseOptions(rest, action.options, expected.length);
  if (parsed.error) return usage(parsed.error, actionText);
  if (parsed.values.help) return { kind: 'help', text: actionText };
  const args = Object.fromEntries(expected.map((argument, i) => [argument.name, parsed.positionals[i]]));
  return { kind: 'action', provider, actionName, action, args, values: parsed.values, help: actionText };
}

/** The options of one level, and exactly `positionalCount` arguments; `{ error }` for anything else. */
function parseOptions(argv, options, positionalCount) {
  const config = { help: { type: 'boolean', short: 'h' } };
  for (const [name, option] of Object.entries(options)) {
    config[name] = { type: option.type, ...(option.multiple ? { multiple: true } : {}) };
  }
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: config, allowPositionals: true, strict: true });
  } catch (error) {
    return { error: error.message };
  }
  if (parsed.values.help) return parsed;
  if (parsed.positionals.length < positionalCount) return { error: 'An argument is missing.' };
  if (parsed.positionals.length > positionalCount) {
    return { error: `Unexpected argument "${parsed.positionals[positionalCount]}".` };
  }
  return parsed;
}

const isHelp = word => word === '--help' || word === '-h';
const usage = (message, text) => ({ kind: 'usage', message, text });

// --- Help -----------------------------------------------------------------------------------------------------------

/** Rows of two columns, the first padded so the second lines up. */
function table(rows, indent = '  ') {
  const width = Math.max(...rows.map(([left]) => left.length));
  return rows.map(([left, right]) => `${indent}${left.padEnd(width)}  ${right}`.trimEnd()).join('\n');
}

function optionRows(options) {
  const rows = Object.entries(options).map(([name, option]) => [
    `--${name}${option.value ? ` ${option.value}` : ''}`,
    option.description,
  ]);
  rows.push(['-h, --help', HELP_OPTION.description]);
  return rows;
}

function topHelp(providers) {
  const names = providers.map(provider => provider.name).join(', ');
  return [
    'Usage: 2to2 <command> [options]',
    '',
    'Commands:',
    table([
      ['ai-creator <provider> <action>', `Run an AI Creator session on this machine (providers: ${names}).`],
      ...Object.entries(COMMANDS).map(([name, command]) => [name, command.summary]),
    ]),
    '',
    'Options:',
    table([
      ['--version', 'Print the version.'],
      ['-h, --help', 'This text; every command has its own: 2to2 <command> --help.'],
    ]),
    '',
    'Exit codes:',
    table(EXIT_CODE_SUMMARY.map(([code, meaning]) => [String(code), meaning])),
  ].join('\n');
}

function commandHelp(name, command) {
  return [
    `Usage: 2to2 ${name} [options]`,
    '',
    ...command.description,
    '',
    'Options:',
    table(optionRows(command.options)),
  ].join('\n');
}

function aiCreatorHelp(providers) {
  return [
    'Usage: 2to2 ai-creator <provider> <action> [options]',
    '',
    'Runs the chat turns of the AI Creator (App Builder, Analyst) on this machine, with the provider you name.',
    '',
    'Providers:',
    table(providers.map(provider => [provider.name, provider.summary])),
    '',
    'Run 2to2 ai-creator <provider> --help for its actions.',
  ].join('\n');
}

function providerHelp(provider) {
  const rows = Object.entries(provider.actions).map(([name, action]) => [
    [name, ...(action.arguments ?? []).map(argument => argument.display)].join(' '),
    action.summary,
  ]);
  return [
    `Usage: 2to2 ai-creator ${provider.name} <action> [options]`,
    '',
    provider.summary,
    '',
    'Actions:',
    table(rows),
    '',
    `Run 2to2 ai-creator ${provider.name} <action> --help for its options.`,
  ].join('\n');
}

function actionHelp(provider, name, action) {
  const args = (action.arguments ?? []).map(argument => ` ${argument.display}`).join('');
  return [
    `Usage: 2to2 ai-creator ${provider.name} ${name}${args} [options]`,
    '',
    ...action.description,
    '',
    'Options:',
    table(optionRows(action.options)),
  ].join('\n');
}
