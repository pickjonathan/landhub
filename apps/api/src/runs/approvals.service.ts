import { Inject, Injectable } from '@nestjs/common';
import { type AgentRow } from '../agents/agents.service';
import { type Person } from '../auth/people.service';
import { AuditService } from '../core/audit.service';
import { CONFIG, type Config } from '../core/config';
import { randomId } from '../core/crypto';
import { DbService, type Tx } from '../core/db.service';
import type { ToolRequest } from './a2a';
import { judge, PolicyService } from './policy.service';
import { type ApprovalRow, argsHash, type RunRow, RunsService } from './runs.service';

export interface Actor {
  run: RunRow;
  person: Person;
  agent: AgentRow;
}
/** An approval whose agent was told to end its turn. The answer starts its next turn. */
export const PARKED = 'parked';
const TOLD = 'told';

/** Asks the person, for agents that ask in the middle of a tool call: those on this computer. */
@Injectable()
export class ApprovalsService {
  constructor(
    @Inject(CONFIG) private readonly config: Config,
    private readonly db: DbService,
    private readonly runs: RunsService,
    private readonly policy: PolicyService,
    private readonly audit: AuditService,
  ) {}

  async ask(tx: Tx, run: RunRow, a: Pick<ApprovalRow, 'kind' | 'what'> & { why?: string; preview?: string; provider?: string; tool?: Pick<ToolRequest, 'name' | 'args'>; remoteId?: string }): Promise<string> {
    const id = randomId('ap', 12);
    await tx.query(
      `insert into approvals (id, org_id, run_id, root_run_id, user_id, agent_id, kind, tool, args, args_sha256, provider, what, why, preview, remote_id) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      [id, run.org_id, run.id, run.root_run_id, run.user_id, run.agent_id, a.kind, a.tool?.name ?? null, a.tool ? a.tool.args : null, a.tool ? argsHash(a.tool.args) : null, a.provider ?? null, a.what, a.why ?? null, a.preview ?? null, a.remoteId ?? null],
    );
    await this.runs.log(tx, run, { k: 'ask', agent: run.agent_id, approval: id, kind: a.kind, what: a.what, ...(a.why && { why: a.why }), ...(a.preview && { preview: a.preview }), ...(a.provider && { provider: a.provider }) });
    return id;
  }

  /** Records what the person's rules settle without them. */
  async settled(tx: Tx, run: RunRow, tool: Pick<ToolRequest, 'name' | 'args'>, d: { ok: boolean; why: string; what: string; preview: string; remoteId?: string }) {
    await tx.query(
      `insert into approvals (id, org_id, run_id, root_run_id, user_id, agent_id, kind, tool, args, args_sha256, what, preview, remote_id, state, decided_by, answer, decided_at) values ($1,$2,$3,$4,$5,$6,'approval',$7,$8,$9,$10,$11,$12,$13,$14,$15, now())`,
      [randomId('ap', 12), run.org_id, run.id, run.root_run_id, run.user_id, run.agent_id, tool.name, tool.args, argsHash(tool.args), d.what, d.preview, d.remoteId ?? null, d.ok ? 'approved' : 'declined', d.ok ? 'standing' : 'rules', d.why],
    );
    if (!d.ok) await this.runs.log(tx, run, { k: 'refuse', by: 'hub', agent: run.agent_id, text: `${d.what}: ${d.why}` });
    await this.audit.write(tx, { org: run.org_id, runId: run.id, actor: `agent_${run.agent_id}`, onBehalfOf: run.user_id, action: `${tool.name}: ${d.what}`, decision: d.ok ? 'allowed in advance' : 'refused' });
  }

  /**
   * Whether exactly this may happen now: the rules decide, or the person does. `later`: they haven't answered yet.
   * With `use`, a yes is also used up here; otherwise whoever carries it out does that.
   */
  async gate(c: Actor, tool: Pick<ToolRequest, 'name' | 'args'>, info: { what: string; preview: string; always?: boolean }, signal: AbortSignal | undefined, use = false): Promise<{ say: 'yes' | 'no' | 'later'; text: string }> {
    const { run, person, agent } = c;
    const first = await this.db.org(run.org_id, async (tx) => {
      const now = await this.runs.get(tx, run.id, true);
      if (now?.state !== 'working') return { no: 'This run is over.' };
      const same = (await tx.query<ApprovalRow>(`select * from approvals where run_id = $1 and tool = $2 and args_sha256 = $3 and state in ('approved','pending') order by state, created_at limit 1`, [run.id, tool.name, argsHash(tool.args)])).rows[0];
      if (same) return { id: same.id };
      const verdict = judge(tool.name, agent.draft, await this.policy.standing(tx, run), agent.created_by === run.user_id);
      if (verdict.kind === 'refuse') {
        await this.settled(tx, run, tool, { ok: false, why: verdict.why, ...info });
        return { no: verdict.why };
      }
      if (verdict.kind === 'allow' && !info.always) {
        await this.settled(tx, run, tool, { ok: true, why: verdict.why, ...info });
        return {};
      }
      const id = await this.ask(tx, run, { kind: 'approval', what: info.what, preview: info.preview, tool });
      await this.db.notify(tx, run);
      return { id };
    });
    if ('no' in first) return { say: 'no', text: first.no as string };
    if (first.id) {
      const a = await this.hold(run, first.id, signal);
      if (a.state === 'pending') return { say: 'later', text: `${person.name} has not answered yet, so nothing was done. You will hear the answer in a new message. Do not try again; end your turn now with one short sentence.` };
      if (a.state !== 'approved') return { say: 'no', text: declined(person, a) };
    }
    if (use) await this.db.org(run.org_id, (tx) => this.use(tx, run, tool));
    return { say: 'yes', text: '' };
  }

  /** Uses up one yes for exactly these arguments. False: there is none. */
  async use(tx: Tx, run: RunRow, tool: Pick<ToolRequest, 'name' | 'args'>): Promise<boolean> {
    const now = await this.runs.get(tx, run.id, true);
    if (now?.state !== 'working') return false;
    const r = await tx.query(`update approvals set state = 'used' where id = (select id from approvals where run_id = $1 and tool = $2 and args_sha256 = $3 and state = 'approved' order by created_at limit 1 for update)`, [run.id, tool.name, argsHash(tool.args)]);
    await this.audit.write(tx, { org: run.org_id, runId: run.id, actor: `agent_${run.agent_id}`, onBehalfOf: run.user_id, action: tool.name, decision: r.rowCount ? 'allowed' : 'refused: no approval for this' });
    return !!r.rowCount;
  }

  /** The agent has a question. Answers with the person's words, or with what to do until they come. */
  async question(c: Actor, question: string, choices: string[], signal?: AbortSignal): Promise<string> {
    const { run, person } = c;
    const id = await this.db.org(run.org_id, async (tx) => {
      const id = await this.ask(tx, run, { kind: 'question', what: question.slice(0, 1000), ...(choices.length && { why: `Choices: ${choices.join(', ')}` }) });
      await this.db.notify(tx, run);
      return id;
    });
    const a = await this.hold(run, id, signal);
    if (a.state === 'pending') return `${person.name} has not answered yet. You will get the answer in a new message. End your turn now with one short sentence.`;
    return a.state === 'answered' ? `${person.name} answers: ${a.answer}` : `${person.name} chose not to answer.`;
  }

  /** Waits a little for the person, off the run's own clock. Still pending afterwards: parked, for the next turn. */
  private async hold(run: RunRow, id: string, signal?: AbortSignal): Promise<ApprovalRow> {
    const read = (tx: Tx, lock = '') => tx.query<ApprovalRow>(`select * from approvals where id = $1 ${lock}`, [id]).then((r) => r.rows[0]);
    const release = this.runs.hold(run.id);
    try {
      await this.runs.until(run.root_run_id, this.config.APPROVAL_HOLD_SECONDS * 1000, () => this.db.org(run.org_id, async (tx) => (await read(tx))?.state !== 'pending'), signal);
    } finally {
      release();
    }
    return this.db.org(run.org_id, async (tx) => {
      const a = await read(tx, 'for update');
      if (a.state === 'pending') await tx.query(`update approvals set remote_id = $2 where id = $1`, [id, PARKED]);
      return a;
    });
  }

  /** Whatever is still open once the agent isn't running any more. */
  async parkOpen(tx: Tx, run: RunRow): Promise<boolean> {
    return !!(await tx.query(`update approvals set remote_id = $2 where run_id = $1 and state = 'pending'`, [run.id, PARKED])).rowCount;
  }
  /** Answers that came after the agent's turn ended. Each is returned once. */
  async takeAnswers(tx: Tx, run: RunRow): Promise<ApprovalRow[]> {
    return (await tx.query<ApprovalRow>(`with now as (select id from approvals where run_id = $1 and remote_id = $2 and state in ('approved','declined','answered') order by created_at for update) update approvals a set remote_id = $3 from now where a.id = now.id returning a.*`, [run.id, PARKED, TOLD])).rows;
  }
  async open(tx: Tx, run: RunRow): Promise<{ pending: boolean; answered: boolean }> {
    const r = (await tx.query(`select coalesce(bool_or(state = 'pending'), false) pending, coalesce(bool_or(state in ('approved','declined','answered') and remote_id = $2), false) answered from approvals where run_id = $1`, [run.id, PARKED])).rows[0];
    return r;
  }
}
export const declined = (person: Pick<Person, 'name'>, a: Pick<ApprovalRow, 'answer'>) => `${person.name} declined${a.answer ? `: ${a.answer}` : '.'} Nothing was done. Do not try again or look for another way.`;
