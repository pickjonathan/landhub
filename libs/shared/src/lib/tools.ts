/** Accounts a person can connect. Tools act with the account of the person the run is for, never a shared one. */
export const PROVIDERS = {
  slack: { name: 'Slack', hint: 'A Slack user token (xoxp-…) with the scopes your agents need.' },
  github: { name: 'GitHub', hint: 'A fine-grained personal access token for the repositories your agents work on.' },
} as const;
export type ProviderId = keyof typeof PROVIDERS;

export interface ToolInfo {
  /** The id in an agent's manifest. */
  id: string;
  label: string;
  /** The permission in the run's token. */
  scope: string;
  /** Sends or changes something: needs an approval unless the person agreed in advance. */
  writes: boolean;
  /** The account it uses; none for tools that need no account. */
  provider?: ProviderId;
  /** The MCP tools the hub's private tool server serves for it. */
  mcp: string[];
  /** Only in the desktop app: the coding tool on this computer does it itself, in the agent's folder. */
  local?: boolean;
}

export const TOOLS: ToolInfo[] = [
  { id: 'web.read', label: 'Read public web pages', scope: 'web:read', writes: false, mcp: ['web_read'] },
  { id: 'slack.read', label: 'Read Slack channels', scope: 'slack:channels.history', writes: false, provider: 'slack', mcp: ['slack_read'] },
  { id: 'slack.post', label: 'Post to Slack', scope: 'slack:chat.write', writes: true, provider: 'slack', mcp: ['slack_post'] },
  { id: 'repo.read', label: 'Read code and pull requests', scope: 'repo:read', writes: false, provider: 'github', mcp: ['repo_read_pull', 'repo_list_pulls', 'repo_read_file'] },
  { id: 'repo.comment', label: 'Comment on pull requests', scope: 'repo:comment', writes: true, provider: 'github', mcp: ['repo_comment'] },
  { id: 'metrics.read', label: 'Read metrics', scope: 'metrics:read', writes: false, mcp: ['metrics_query'] },
  { id: 'files.read', label: 'Read files in its folder', scope: 'files:read', writes: false, local: true, mcp: [] },
  { id: 'files.write', label: 'Change files and run commands in its folder', scope: 'files:write', writes: true, local: true, mcp: [] },
];
/** The tools an agent can get: those for files only where agents run on the person's own computer. */
export const toolsFor = (desktop: boolean) => TOOLS.filter((t) => desktop || !t.local);
export const usesFolder = (tools: string[]) => tools.some((t) => toolById(t)?.local);

export const toolById = (id: string) => TOOLS.find((t) => t.id === id);
export const toolByMcpName = (name: string) => TOOLS.find((t) => t.mcp.includes(name));
/** The tool a lead agent records its choice of helper with. Not in the catalog: every hosted agent has it. */
export const CHOOSE_HELPER = 'choose_helper';
/** How an agent on this computer asks the person something. kagent has its own way. */
export const ASK_PERSON = 'ask_person';
