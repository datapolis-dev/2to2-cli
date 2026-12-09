// `2to2 ai-creator claude start`: the guided start — sign in, pick tenant, app and agent from menus.

/** Hands over to the wizard, which issues the session's token itself and revokes it at the end. */
export async function start({ values }, { io }) {
  const { runWizard } = await import('../wizard.mjs');
  return runWizard({
    model: values.model,
    claudePath: values.claude,
    maxMcpOutputTokens: values['max-mcp-output-tokens'],
    controlTurn: values['control-turn'],
    io,
  });
}
