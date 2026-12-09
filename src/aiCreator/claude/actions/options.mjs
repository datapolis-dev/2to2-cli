// The options every way of starting a session shares: how Claude Code is started and what it is asked first.

/** The session settings the command line gives, as `runSession` and `printDryRun` take them. */
export function sessionOptions(values) {
  return {
    model: values.model,
    claudePath: values.claude,
    maxMcpOutputTokens: values['max-mcp-output-tokens'],
    controlTurn: values['control-turn'],
  };
}
