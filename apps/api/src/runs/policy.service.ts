import { Injectable } from '@nestjs/common';
import { type AgentDraft, toolById, toolByMcpName } from '@landhub/shared';
import { type AgentRow, AgentsService, mayRun } from '../agents/agents.service';
import type { Person } from '../auth/people.service';
import { DbService, type Tx } from '../core/db.service';
import { MAX_DEPTH, type RunRow } from './runs.service';

export interface Standing {
  allow: string[];
  alone: string[];
  never: string[];
}
const NOTHING: Standing = { allow: [], alone: [], never: [] };

/** What happens to a tool call that would change something. */
export type Verdict = { kind: 'ask' } | { kind: 'allow'; why: string } | { kind: 'refuse'; why: string };

export function judge(tool: string, draft: Pick<AgentDraft, 'tools' | 'approval' | 'visible_to'>, standing: Standing, ownAgent: boolean): Verdict {
  const t = toolByMcpName(tool) ?? toolById(tool);
  if (!t || !draft.tools.includes(t.id)) return { kind: 'refuse', why: 'This agent was not given that tool.' };
  if (standing.never.includes(t.id)) return { kind: 'refuse', why: `“${t.label}” is never allowed here.` };
  if (standing.alone.includes(t.id)) return { kind: 'allow', why: 'Allowed in advance for this webhook.' };
  // Someone else's agent can never skip the question by its own manifest.
  if (draft.approval === 'never' && ownAgent && draft.visible_to === 'me') return { kind: 'allow', why: 'This agent may act without asking, as its owner set it.' };
  return { kind: 'ask' };
}

/** What a call would do, in words, with exactly what would go out. `place`: the channel's name, if the call has its id. */
export function describeCall(tool: string, args: Record<string, unknown>, place?: string): { what: string; preview: string } {
  const s = (k: string) => String(args[k] ?? '');
  if (tool === 'slack_post') return { what: `Post to ${place ?? s('channel')}${args.thread_ts ? ', in a thread,' : ''} as you`, preview: s('text') };
  if (tool === 'repo_comment') return { what: `Comment on ${s('repo')} pull request ${s('number')} as you`, preview: s('body') };
  return { what: `Use ${tool} as you`, preview: JSON.stringify(args, null, 2) };
}

@Injectable()
export class PolicyService {
  constructor(
    private readonly db: DbService,
    private readonly agents: AgentsService,
  ) {}

  /** What the person agreed to in advance for this webhook, while it is on and hasn't expired. */
  async standing(tx: Tx, run: RunRow): Promise<Standing> {
    if (!run.endpoint_id) return NOTHING;
    const e = (await tx.query(`select allow, alone, never, enabled and expires_at > now() valid from endpoints where id = $1 and user_id = $2`, [run.endpoint_id, run.user_id])).rows[0];
    return !e ? NOTHING : e.valid ? { allow: e.allow, alone: e.alone, never: e.never } : { allow: [], alone: [], never: e.never };
  }

  /** The agents this run is already inside of, from the top. */
  async chain(tx: Tx, run: RunRow): Promise<string[]> {
    const { rows } = await tx.query(
      `with recursive up as (select id, parent_run_id, agent_id, depth from runs where id = $1 union all select r.id, r.parent_run_id, r.agent_id, r.depth from runs r join up on r.id = up.parent_run_id) select agent_id from up order by depth`,
      [run.id],
    );
    return rows.map((r) => r.agent_id);
  }

  /** Agents this run may hand work to: allowed for its webhook, usable by the person, and not already in the chain. */
  async helpers(run: RunRow, person: Person): Promise<AgentRow[]> {
    if (run.depth >= MAX_DEPTH) return [];
    const { allow, chain } = await this.db.org(run.org_id, async (tx) => ({ allow: (await this.standing(tx, run)).allow, chain: await this.chain(tx, run) }));
    const found = await Promise.all(allow.filter((id) => !chain.includes(id)).map((id) => this.agents.current(id)));
    return found.filter((a): a is AgentRow => !!a && a.runtime === 'hosted' && mayRun(a, person));
  }
}
