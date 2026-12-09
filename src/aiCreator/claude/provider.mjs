// The `claude` provider of `2to2 ai-creator`: Claude Code, on the person's own Claude account, runs their chat turns
// with an App Builder, an Analyst, or both. Its actions and their options are declared here; what each action does is
// loaded only when it runs, so reading the command line stays cheap.

const MODEL = {
  type: 'string',
  value: '<model>',
  description: "The Claude model the session runs (default: Claude Code's own).",
};
const CLAUDE = { type: 'string', value: '<path>', description: 'The Claude Code executable (default: claude on PATH).' };
const MAX_MCP_OUTPUT_TOKENS = {
  type: 'string',
  value: '<n>',
  description: 'Largest agent tool result Claude Code accepts (default 100000).',
};
const CONTROL_TURN = {
  type: 'boolean',
  description: 'Before the first turn, ask the session which tools and instructions it sees.',
};
const DRY_RUN = { type: 'boolean', description: 'Print the command and a sample mcp.json; start nothing.' };

export const claudeProvider = {
  name: 'claude',
  summary: 'Claude Code, on your own Claude account, runs the chat turns.',
  actions: {
    connect: {
      summary: 'Start from a connection code copied in the portal; nothing is asked.',
      arguments: [{ name: 'code', display: '<dpsc_…>' }],
      description: [
        'Starts a session from a connection code copied in the portal (AI Creator → Connect Claude Code): it names the',
        "API, tenant, app, agents and an access token. The token is not revoked when the session ends — you chose it,",
        'and may use it elsewhere.',
      ],
      options: {
        model: MODEL,
        claude: CLAUDE,
        'max-mcp-output-tokens': MAX_MCP_OUTPUT_TOKENS,
        'control-turn': CONTROL_TURN,
        'dry-run': DRY_RUN,
      },
      run: async (command, context) => (await import('./actions/connect.mjs')).connect(command, context),
    },
    start: {
      summary: 'Guided start: sign in, pick tenant, app and agent.',
      description: [
        'Asks for the portal, signs you in and lets you pick the tenant, app and agent from menus. It issues the',
        "session's access token itself and revokes it when the session ends. Your choices (never a password or a token)",
        'are remembered for next time.',
      ],
      options: {
        model: MODEL,
        claude: CLAUDE,
        'max-mcp-output-tokens': MAX_MCP_OUTPUT_TOKENS,
        'control-turn': CONTROL_TURN,
      },
      run: async (command, context) => (await import('./actions/start.mjs')).start(command, context),
    },
    run: {
      summary: 'Start with everything given on the command line.',
      description: [
        'Starts a session for the tenant, app and agents named here, with an access token you issued yourself. One',
        'session per agent, all in this terminal.',
      ],
      options: {
        portal: {
          type: 'string',
          value: '<url>',
          description: "The portal's address; its API is read from <url>/.well-known/datapolis.json.",
        },
        api: { type: 'string', value: '<url>', description: "The portal API's address, when the portal publishes none." },
        tenant: { type: 'string', value: '<id>', description: 'The tenant the session serves.' },
        app: { type: 'string', value: '<id>', description: 'The app the session serves.' },
        agent: {
          type: 'string',
          multiple: true,
          value: '<id>',
          description: 'The agent (App Builder or Analyst) the session serves; give it more than once for several.',
        },
        token: { type: 'string', value: '<dpat_…>', description: 'A personal access token of a super-admin, issued in that tenant.' },
        model: MODEL,
        claude: CLAUDE,
        'max-mcp-output-tokens': MAX_MCP_OUTPUT_TOKENS,
        'control-turn': CONTROL_TURN,
        'dry-run': DRY_RUN,
      },
      run: async (command, context) => (await import('./actions/run.mjs')).run(command, context),
    },
    doctor: {
      summary: 'Check that Claude Code is installed and signed in.',
      description: ['Checks only what this provider needs: Claude Code installed, its version, and its sign-in.'],
      options: { claude: CLAUDE },
      run: async (command, context) => (await import('./actions/doctor.mjs')).doctor(command, context),
    },
  },

  /**
   * What `2to2 doctor` reports for this provider: `{ title, items: [{ state, text, fix?, note? }], ready, found,
   * install }` — `found` whether Claude Code is on this machine at all, `install` how to install it here.
   */
  check: async context => (await import('./check.mjs')).claudeCodeReport(context),
};
