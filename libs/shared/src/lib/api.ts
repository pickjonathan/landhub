import type { AgentDraft, Visibility } from './draft.js';
import type { Look } from './look.js';
import type { RunEvent, RunSource, RunState } from './runs.js';
import type { ProviderId } from './tools.js';

/*
 * The site's API. Every route is on the hub's own origin, uses the session cookie, and answers errors as `ApiError`.
 * Requests that change something need the header `x-hub-request: 1` (a cross-site form can't send it).
 *
 *   GET    /auth/lookup?email=            OrgLookup | 404 { error }     which company checks this address
 *   GET    /auth/login?email=&return=/…   302 to Dex, then the company's Keycloak, then back to `return`
 *                                         (on failure: 302 to /login?error=…)
 *   POST   /auth/logout                   { everywhere: boolean } -> { ok: true, idpLogoutUrl?: string }
 *   GET    /v1/me                         Me | 401
 *   PUT    /v1/me/buddy                   { buddy: number }
 *   GET    /v1/agents                     AgentView[]   (signed out: the hub's own public agents)
 *   POST   /v1/drafts                     { draft: AgentDraft, agent_id?: string } -> DraftView   (saves; problems listed)
 *   GET    /v1/drafts/:id                 DraftView
 *   POST   /v1/drafts/:id/publish         AgentView     the confirmation: only from the site, only by the draft's owner
 *   DELETE /v1/drafts/:id
 *   POST   /v1/agents/:id/pause|resume    AgentView
 *   POST   /v1/agents/:id/approve         AgentView     reviewers only, for `status: review`
 *   DELETE /v1/agents/:id
 *   POST   /v1/runs                       { agent, input } -> RunView
 *   GET    /v1/runs?whose=me|org          RunView[]     newest first, the last 100, handoffs left out
 *   GET    /v1/runs/:id                   RunDetail
 *   GET    /v1/runs/:id/stream            text/event-stream: `event: run` RunDetail on every change
 *   GET    /v1/runs/stream                text/event-stream: `event: changed` { id } when any run you can see changes
 *   POST   /v1/runs/:id/answer            { approval: string, yes?: boolean, text?: string } -> RunDetail
 *   POST   /v1/runs/:id/cancel            RunDetail
 *   POST   /v1/runs/:id/retry             RunView       a new run with the same input
 *   GET    /v1/runs/:id/audit             AuditRow[]
 *   GET    /v1/endpoints                  EndpointView[]
 *   POST   /v1/endpoints                  EndpointInput -> EndpointCreated   (the secret is shown once)
 *   PATCH  /v1/endpoints/:id              Partial<EndpointInput> & { on?: boolean } -> EndpointView
 *   DELETE /v1/endpoints/:id
 *   POST   /v1/endpoints/:id/test         { text } -> RunView
 *   GET    /v1/connections                ConnectionView[]
 *   PUT    /v1/connections/:provider      { token } -> ConnectionView   (checked with the provider, stored encrypted)
 *   DELETE /v1/connections/:provider
 *   GET    /v1/clients                    ClientView[]  MCP clients connected as you
 *   DELETE /v1/clients/:id
 *
 * Only in the desktop app (elsewhere these are 404):
 *   GET    /auth/mode                     { desktop: boolean }   everywhere
 *   POST   /auth/desktop/ask              DesktopAsk     a browser asks the app to let it in
 *   GET    /auth/desktop/ask/:id          { state }      `allowed` also signs this browser in
 *   GET    /v1/local                      LocalView      the coding tools on this computer, and which agent uses which
 *   PUT    /v1/local                      LocalChange -> LocalView
 *
 *   GET    /v1/consent/:uid               ConsentView   the page an MCP client's sign-in opens: /connect/:uid
 *   POST   /v1/consent/:uid               { allow: boolean } -> { redirect: string }   (then navigate there)
 */
export interface ApiError {
  error: string;
  /** Several problems at once (a draft). */
  problems?: string[];
}

export interface OrgLookup {
  org: string;
  name: string;
}

export interface Me {
  id: string;
  name: string;
  email: string;
  org: { id: string; name: string };
  /** May create agents. */
  builder: boolean;
  /** May approve agents for outside organisations. */
  reviewer: boolean;
  buddy: number;
  firstVisit: boolean;
  sessionEndsAt: string;
  /** This is the desktop app: one person, agents on this computer. */
  desktop?: boolean;
}

export interface DesktopAsk {
  id: string;
  /** Shown in the browser and in the app, so the person can see that it is the same request. */
  code: string;
}

/** A coding tool on this computer that speaks the Agent Client Protocol, itself or through an adapter. */
export interface LocalTool {
  id: string;
  name: string;
  state: 'ready' | 'missing' | 'old';
  version?: string;
  /** What to do about it, or what to know. */
  note?: string;
  /** Added by the person: the hub can't take its own abilities away. */
  custom?: boolean;
}
export interface LocalChoice {
  /** A tool's id; absent: the default. */
  tool?: string;
  /** Where an agent with file tools works. */
  folder?: string;
}
export interface LocalView {
  tools: LocalTool[];
  /** The tool agents run on, unless one has its own. */
  use: string;
  agents: Record<string, LocalChoice>;
  custom: { id: string; name: string; command: string }[];
  /** A LiteLLM server the tools get their model from, instead of their makers' own service. */
  gateway: { on: boolean; url: string; model: string; hasKey: boolean };
}
export interface LocalChange {
  use?: string;
  agent?: { id: string } & LocalChoice;
  custom?: { name: string; command: string }[];
  /** `key` is kept when absent. */
  gateway?: { on: boolean; url: string; model: string; key?: string };
}

export type AgentStatus = 'review' | 'live' | 'paused';

export interface AgentView {
  id: string;
  version: number;
  name: string;
  description: string;
  look: Look;
  runtime: 'hosted' | 'partner';
  tools: string[];
  approval: 'always' | 'never';
  visibility: Visibility;
  status: AgentStatus;
  /** Whether its current version is running on kagent. */
  ready: boolean;
  orgName: string;
  mine: boolean;
  via: 'site' | 'mcp' | 'hub';
  /** In the desktop app: the tool on this computer it runs on, and the folder it works in or still needs. */
  on?: { tool: string; folder?: string; needsFolder?: boolean };
  /** An example job. */
  example?: string;
  /** Only for the owner. */
  draft?: AgentDraft;
  /** Accounts the person still has to connect before it can run. */
  needs: ProviderId[];
}

export interface DraftView {
  id: string;
  draft: AgentDraft;
  /** Set when this draft is a new version of an agent. */
  agentId?: string;
  version: number;
  via: 'site' | 'mcp';
  problems: string[];
  manifest: string;
}

export interface RunView {
  id: string;
  agent: string;
  title: string;
  state: RunState;
  source: RunSource;
  /** The name of the person it acts for. */
  user: string;
  mine: boolean;
  endpoint?: string;
  helpers: string[];
  costCents: number;
  createdAt: string;
  endedAt?: string;
}

export interface RunDetail extends RunView {
  input: string;
  events: RunEvent[];
  /** Waiting for the person now. */
  pending: PendingAsk[];
}

export interface PendingAsk {
  id: string;
  kind: 'approval' | 'question' | 'connect';
  agent: string;
  what: string;
  why?: string;
  /** Exactly what would go out. */
  preview?: string;
  provider?: ProviderId;
}

export interface AuditRow {
  seq: number;
  at: string;
  actor: string;
  onBehalfOf?: string;
  action: string;
  decision: string;
  hash: string;
  prevHash: string;
}

/** Who sends the events. Each has its own signature check. */
export const HOOK_PROVIDERS = {
  slack: { name: 'Slack', src: 'chat', secret: 'The app’s signing secret, from Slack' },
  github: { name: 'GitHub', src: 'code', secret: 'Made by the hub; paste it in the webhook’s Secret field' },
  signed: { name: 'Another service', src: 'bell', secret: 'Made by the hub; sign requests with Standard Webhooks' },
} as const;
export type HookProvider = keyof typeof HOOK_PROVIDERS;

export interface EndpointInput {
  name: string;
  provider: HookProvider;
  /** The agent in charge. */
  lead: string;
  /** Agents it may ask for help. */
  allow: string[];
  /** Tool ids it may use for changes without asking (e.g. `slack.post`). Any other change waits for the person. */
  alone: string[];
  /** Tool ids it may never use here. */
  never: string[];
  /** Only events from these Slack channels or GitHub repositories; empty = all. */
  channels: string[];
  /** Only these event types (e.g. `app_mention`, `pull_request.opened`); empty = all. */
  events: string[];
  /** Most all its runs together may spend per day. */
  dailyLimitCents: number;
  /** Days until the standing permission ends (1 to 90). */
  days: number;
  /** Slack: the app's signing secret. */
  signingSecret?: string;
}

export interface EndpointView extends Omit<EndpointInput, 'signingSecret' | 'days'> {
  id: string;
  url: string;
  on: boolean;
  expiresAt: string;
  lastEventAt?: string;
  runs: number;
}

export interface EndpointCreated extends EndpointView {
  /** Shown once. Absent for Slack, which has its own. */
  secret?: string;
}

export interface ConnectionView {
  provider: ProviderId;
  connected: boolean;
  /** The account, as the provider names it. */
  account?: string;
  connectedAt?: string;
}

export interface ClientView {
  id: string;
  name: string;
  scopes: string[];
  connectedAt: string;
}

export interface ConsentView {
  client: { name: string; uri?: string; redirectHost: string; verified: boolean };
  user: { name: string; email: string; org: string };
  scopes: { id: string; label: string }[];
}
