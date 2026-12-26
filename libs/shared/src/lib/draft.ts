import { COLOR_NAMES, EXTRAS, SHAPES, type Look } from './look.js';
import { toolById, toolsFor } from './tools.js';

export type Runtime = 'instructions' | 'a2a';
export type Approval = 'always' | 'never';
export type Visibility = 'me' | 'org' | 'public';

/** What a person (on the site) or a model (through `draft_agent`) fills in. */
export interface AgentDraft {
  name: string;
  description: string;
  runs: Runtime;
  instructions: string;
  card_url: string;
  tools: string[];
  approval: Approval;
  visible_to: Visibility;
  max_minutes: number;
  max_cost_cents: number;
  look: Look;
}

export const BLANK_DRAFT: AgentDraft = {
  name: '',
  description: '',
  runs: 'instructions',
  instructions: '',
  card_url: '',
  tools: [],
  approval: 'always',
  visible_to: 'me',
  max_minutes: 20,
  max_cost_cents: 100,
  look: { shape: 'round', color: 'mint', extra: 'none' },
};

export const DRAFT_TEMPLATES: { label: string; draft: AgentDraft }[] = [
  {
    label: 'Release notes',
    draft: {
      ...BLANK_DRAFT,
      name: 'Release notes',
      description: 'Writes release notes from the pull requests merged this week.',
      instructions:
        'Read the pull requests merged since the last release. Group them into new, changed and fixed. Write one plain sentence for each, then post the draft to #releases.',
      tools: ['repo.read', 'slack.post'],
      visible_to: 'org',
      look: { shape: 'flower', color: 'mint', extra: 'sprout' },
    },
  },
  {
    label: 'Support triage',
    draft: {
      ...BLANK_DRAFT,
      name: 'Support triage',
      description: 'Sorts new support messages and points out the urgent ones.',
      instructions:
        'Read new messages in #support. Label each one billing, bug or question. List anything that blocks a customer first, with a link to the message.',
      tools: ['slack.read'],
      max_minutes: 10,
      max_cost_cents: 50,
      look: { shape: 'round', color: 'coral', extra: 'headphones' },
    },
  },
  {
    label: 'An agent you already host',
    draft: {
      ...BLANK_DRAFT,
      name: 'Contract reader',
      description: 'Pulls dates and obligations out of supplier contracts.',
      runs: 'a2a',
      card_url: 'https://agents.example.com/contracts/.well-known/agent-card.json',
      visible_to: 'org',
      look: { shape: 'square', color: 'sun', extra: 'glasses' },
    },
  },
  { label: 'Blank', draft: BLANK_DRAFT },
];

/** The agent's id: its name as a short address. */
export const slugOf = (name: string) =>
  name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 24)
    .replace(/^-+|-+$/g, '');

const SECRET = /\b(sk-|xox[abeprs]-|gh[pousr]_|github_pat_|AKIA)[\w-]{8,}/;
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const isIn = (list: readonly string[], v: unknown) => typeof v === 'string' && list.includes(v);

/** Untrusted input (a form or a model's arguments) as a draft. Wrong types become values `draftProblems` rejects. */
export function toDraft(input: unknown): AgentDraft {
  const o = (input && typeof input === 'object' && !Array.isArray(input) ? input : {}) as Record<string, unknown>;
  const look = (o.look && typeof o.look === 'object' ? o.look : {}) as Record<string, unknown>;
  return {
    name: str(o.name),
    description: str(o.description),
    runs: (str(o.runs) || 'instructions') as Runtime,
    instructions: str(o.instructions),
    card_url: str(o.card_url).trim(),
    tools: Array.isArray(o.tools) ? [...new Set(o.tools.map(String))] : [],
    approval: (str(o.approval) || 'always') as Approval,
    visible_to: (str(o.visible_to) || 'me') as Visibility,
    max_minutes: Number(o.max_minutes ?? BLANK_DRAFT.max_minutes),
    max_cost_cents: Number(o.max_cost_cents ?? BLANK_DRAFT.max_cost_cents),
    look: {
      shape: str(look.shape) || 'round',
      color: str(look.color) || 'mint',
      extra: str(look.extra) || 'none',
    } as Look,
  };
}

export const writeTools = (draft: Pick<AgentDraft, 'tools'>) => draft.tools.map(toolById).filter((t) => t?.writes);

/**
 * Everything wrong with a draft, as sentences a person or a model can act on. Empty means it can be published.
 * The name being taken is checked by the server, which knows every agent.
 */
export function draftProblems(d: AgentDraft, desktop = false): string[] {
  const e: string[] = [];
  const available = toolsFor(desktop).map((t) => t.id);
  if (d.name.trim().length < 3 || d.name.length > 40 || !slugOf(d.name)) e.push('Give it a name of 3 to 40 characters, with letters or digits.');
  if (d.description.trim().length < 20) e.push('Say what it does in at least 20 characters, so clients can find it.');
  if (d.description.length > 160) e.push('Keep the description to 160 characters.');
  if (d.runs === 'instructions') {
    if (d.instructions.trim().length < 40) e.push('Write at least 40 characters of instructions.');
    if (d.instructions.length > 4000) e.push('Keep the instructions to 4,000 characters.');
  } else if (d.runs === 'a2a' && desktop) e.push('In the desktop app every agent runs on this computer, so “runs” must be instructions.');
  else if (d.runs === 'a2a') {
    const why = cardUrlProblem(d.card_url);
    if (why) e.push(why);
    if (d.tools.length) e.push('An agent you host brings its own tools. Leave “tools” empty.');
  } else e.push('“runs” must be instructions or a2a.');
  if (SECRET.test(`${d.instructions} ${d.description} ${d.card_url}`))
    e.push('This contains what looks like a secret key. Remove it; people connect their own accounts instead.');
  const odd = d.tools.filter((t) => !available.includes(t));
  if (odd.length) e.push(`Unknown tool: ${odd.join(', ')}. Available: ${available.join(', ')}.`);
  if (!isIn(['always', 'never'], d.approval)) e.push('“approval” must be always or never.');
  if (!isIn(['me', 'org', 'public'], d.visible_to)) e.push('“visible_to” must be me, org or public.');
  if (!desktop && d.approval === 'never' && writeTools(d).length && d.visible_to !== 'me')
    e.push('An agent other people run must ask before it sends or changes anything.');
  if (!(Number.isInteger(d.max_minutes) && d.max_minutes >= 1 && d.max_minutes <= 120)) e.push('Set the longest run between 1 and 120 minutes.');
  if (!(Number.isInteger(d.max_cost_cents) && d.max_cost_cents >= 1 && d.max_cost_cents <= 2000))
    e.push('Set the spending limit between 1 and 2,000 cents.');
  for (const [key, allowed] of [['shape', SHAPES], ['color', COLOR_NAMES], ['extra', EXTRAS]] as const)
    if (!isIn(allowed, d.look[key])) e.push(`“look.${key}” must be one of: ${allowed.join(', ')}.`);
  return e;
}

/** A first check of an address by its text. The server also checks where it resolves before every call. */
export function cardUrlProblem(raw: string): string | undefined {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return 'The Agent Card address must start with https://.';
  }
  if (url.protocol !== 'https:') return 'The Agent Card address must start with https://.';
  if (url.username || url.password) return 'The Agent Card address must not contain a user name or password.';
  const host = url.hostname.toLowerCase();
  if (!host.includes('.') || /^(\[|[\d.]+$)|\.(internal|local|localhost|lan|home|arpa)$/.test(host))
    return 'The Agent Card address must be a public host name, not an internal one.';
  return undefined;
}

export const VISIBILITY_LABEL = (orgName: string): Record<Visibility, string> => ({
  me: 'Only me',
  org: `Everyone at ${orgName}`,
  public: 'Outside organisations too',
});

/** The manifest the hub stores, as people read it. */
export function manifestYaml(d: AgentDraft, id: string, version: number): string {
  const q = JSON.stringify;
  return [
    `id: ${id || '(needs a name)'}`,
    `version: ${version}`,
    `name: ${q(d.name)}`,
    `description: ${q(d.description)}`,
    `runtime: ${d.runs === 'a2a' ? 'partner' : 'instructions'}`,
    d.runs === 'a2a' ? `card_url: ${q(d.card_url)}` : `instructions: ${q(d.instructions)}`,
    'acts_as: user',
    `scopes: [${d.tools.map((t) => toolById(t)?.scope ?? t).join(', ')}]`,
    'approval:',
    `  required_for: [${d.approval === 'always' ? writeTools(d).map((t) => t?.scope).join(', ') : ''}]`,
    `visibility: ${d.visible_to}`,
    'limits:',
    `  max_minutes: ${d.max_minutes}`,
    `  max_cost_cents: ${d.max_cost_cents}`,
    `look: {shape: ${d.look.shape}, color: ${d.look.color}, extra: ${d.look.extra}}`,
  ].join('\n');
}
