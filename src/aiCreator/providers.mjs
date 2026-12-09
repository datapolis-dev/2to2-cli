// The providers `2to2 ai-creator <provider> <action>` knows. A provider is whatever runs the session's turns on this
// machine; each declares its own actions and options, so adding one changes no existing command.

import { claudeProvider } from './claude/provider.mjs';

export const PROVIDERS = [claudeProvider];

/** The provider of that name, or undefined. */
export function findProvider(name, providers = PROVIDERS) {
  return providers.find(provider => provider.name === name);
}
