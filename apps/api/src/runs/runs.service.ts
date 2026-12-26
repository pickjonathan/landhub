import { Injectable } from '@nestjs/common';
import { type AuditRow, isFinal, type PendingAsk, type RunDetail, type RunEvent, type RunEventBody, type RunSource, type RunState, type RunView, toolById } from '@landhub/shared';
import { type AgentRow, AgentsService } from '../agents/agents.service';
import type { Person } from '../auth/people.service';
import { AuditService } from '../core/audit.service';
import { canonical, hashHex, randomId } from '../core/crypto';
import { DbService, type RunChange, type Tx } from '../core/db.service';
import { HubError, notFound } from '../core/errors';

export interface RunRow {
  id: string;
  org_id: string;
  user_id: string;
  client_id: string;
  source: RunSource;
  agent_id: string;
  agent_version: number;
  parent_run_id: string | null;
  root_run_id: string;
  depth: number;
  endpoint_id: string | null;
  trigger: { src: string; from: string; where: string; reply?: string } | null;
  title: string;
  input: string;
  state: RunState;
  stopped: boolean;
  cost_cents: string;
  max_cost_cents: number;
  max_minutes: number;
  worked_ms: string;
  a2a_task_id: string | null;
  a2a_context_id: string | null;
  sent_at: Date | null;
  output: string | null;
  late: boolean;
  cost_before: string;
  created_at: Date;
  ended_at: Date | null;
}
export interface ApprovalRow {
  id: string;
  org_id: string;
  run_id: string;
  root_run_id: string;
  user_id: string;
  agent_id: string;
  kind: 'approval' | 'question' | 'connect';
  tool: string | null;
  args: Record<string, unknown> | null;
  provider: string | null;
  what: string;
  why: string | null;
  preview: string | null;
  remote_id: string | null;
  state: 'pending' | 'approved' | 'declined' | 'answered' | 'used' | 'closed';
  decided_by: string | null;
  answer: string | null;
}
export interface NewRun {
  agent: AgentRow;
  input: string;
  source: RunSource;
  clientId: string;
  trigger: Extract<RunEventBody, { k: 'trigger' }>;
  /** How to answer where the message came from. */
  reply?: string;
  match?: Extract<RunEventBody, { k: 'match' }>;
  endpointId?: string;
  parent?: RunRow;
  idempotencyKey?: string;
  /** The sender as the agent hears of it, if that differs: a name people choose themselves could carry instructions. */
  sender?: string;
}

export const MAX_INPUT = 20_000;
export const MAX_DEPTH = 4;
const MAX_OPEN = 20;
const MAX_HELPERS = 10;
const FINAL = `('completed','failed','refused','cancelled')`;
/** Runs a person can look at: their own, and what their colleagues' webhooks started. A colleague's private runs stay private. */
const VISIBLE = `(r.user_id = $1 or r.endpoint_id is not null)`;
export const argsHash = (args: unknown) => hashHex(canonical(args ?? {}));

const TITLE = 90;
/** The first line of the job; a long one ends after a whole word. */
export function titleOf(input: string): string {
  const line = input.trim().split('\n')[0].trim();
  const letters = [...line];
  if (letters.length <= TITLE) return line;
  const cut = letters.slice(0, TITLE).join('');
  // One endless word, such as an address, is cut where it is.
  const words = /\s/.test(letters[TITLE]) ? cut : cut.replace(/\s+\S*$/, '');
  return `${words.replace(/[\s,;:.–—-]+$/, '')}…`;
}

@Injectable()
export class RunsService {
  constructor(
    private readonly db: DbService,
    private readonly agents: AgentsService,
    private readonly audit: AuditService,
  ) {}

  private readonly held = new Map<string, number>();
  /** While a run waits for its person in the middle of a turn, its time doesn't count. Call the result to go on. */
  hold(id: string): () => void {
    this.held.set(id, (this.held.get(id) ?? 0) + 1);
    return () => void ((this.held.get(id) ?? 0) > 1 ? this.held.set(id, (this.held.get(id) as number) - 1) : this.held.delete(id));
  }
  isHeld(id: string) {
    return this.held.has(id);
  }

  // ---- the log

  /** Adds to the log of the whole run. A helper's lines carry its run id as `task`. */
  async log(tx: Tx, run: Pick<RunRow, 'id' | 'root_run_id' | 'org_id'>, body: RunEventBody) {
    await tx.query(`select pg_advisory_xact_lock(hashtext('events:' || $1))`, [run.root_run_id]);
    const line = run.id !== run.root_run_id && !('task' in body) && !['decide', 'end', 'match', 'trigger'].includes(body.k) ? { ...body, task: run.id } : body;
    await tx.query(`insert into run_events (run_id, seq, org_id, body) select $1, coalesce(max(seq), 0) + 1, $2, $3 from run_events where run_id = $1`, [run.root_run_id, run.org_id, line]);
  }

  async get(tx: Tx, id: string, lock = false): Promise<RunRow | undefined> {
    return (await tx.query<RunRow>(`select * from runs where id = $1${lock ? ' for update' : ''}`, [id])).rows[0];
  }

  // ---- starting

  async start(person: Person, n: NewRun): Promise<RunRow> {
    const input = n.input.trim();
    if (!input) throw new HubError(400, 'Say what the agent should do.');
    if (input.length > MAX_INPUT) throw new HubError(400, `Keep the message under ${MAX_INPUT.toLocaleString('en')} characters.`);
    const id = randomId('run', 12);
    return this.db.org(person.orgId, async (tx) => {
      await tx.query(`select pg_advisory_xact_lock(hashtext('start:' || $1))`, [person.id]);
      if (n.idempotencyKey) {
        const before = (await tx.query<RunRow>(`select * from runs where user_id = $1 and client_id = $2 and idempotency_key = $3`, [person.id, n.clientId, n.idempotencyKey])).rows[0];
        if (before) return before;
      }
      if (!n.parent) {
        const open = (await tx.query(`select count(*)::int n from runs where user_id = $1 and parent_run_id is null and state in ('queued','working')`, [person.id])).rows[0].n;
        if (open >= MAX_OPEN) throw new HubError(429, `You have ${open} runs working already. Wait for one to finish.`);
      } else {
        // Under the lock above, so leads working side by side can't fan out without end.
        const all = (await tx.query(`select count(*)::int n from runs where root_run_id = $1`, [n.parent.root_run_id])).rows[0].n;
        if (all > MAX_HELPERS) throw new HubError(429, 'This run has asked enough helpers. Go on with what you have.');
      }
      const { draft } = n.agent;
      const { rows } = await tx.query<RunRow>(
        `insert into runs (id, org_id, user_id, client_id, source, agent_id, agent_version, parent_run_id, root_run_id, depth, endpoint_id, trigger, title, input, state, idempotency_key, max_cost_cents, max_minutes)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'queued',$15,$16,$17) returning *`,
        [id, person.orgId, person.id, n.clientId, n.source, n.agent.id, n.agent.version, n.parent?.id ?? null, n.parent?.root_run_id ?? id, n.parent ? n.parent.depth + 1 : 0, n.parent?.endpoint_id ?? n.endpointId ?? null,
          n.parent ? null : { src: n.trigger.src, from: n.sender ?? n.trigger.from, where: n.trigger.where, ...(n.reply && { reply: n.reply }) }, titleOf(input), input, n.idempotencyKey ?? null, draft.max_cost_cents, draft.max_minutes],
      );
      const run = rows[0];
      if (!n.parent) {
        await this.log(tx, run, n.trigger);
        if (n.match) await this.log(tx, run, n.match);
        await this.audit.write(tx, { org: run.org_id, runId: id, actor: n.source === 'hook' ? `hook_${n.endpointId}` : n.source === 'mcp' ? `client ${n.clientId}` : person.id, onBehalfOf: person.id, action: `run ${n.agent.id} v${n.agent.version}`, decision: 'allowed' });
      }
      else {
        const scope = draft.tools.map((t) => toolById(t)?.scope).join(' ');
        await this.log(tx, n.parent, { k: 'handoff', task: id, from: n.parent.agent_id, to: n.agent.id, text: input, scope });
        await this.audit.write(tx, { org: run.org_id, runId: n.parent.id, actor: `agent_${n.parent.agent_id}`, onBehalfOf: person.id, action: `hand to ${n.agent.id}`, decision: 'allowed' });
      }
      await this.db.notify(tx, run);
      return run;
    });
  }

  async startFromSite(person: Person, agentId: string, input: string): Promise<RunView> {
    const agent = await this.agents.runnable(agentId, person);
    const run = await this.start(person, { agent, input, source: 'console', clientId: 'site', trigger: { k: 'trigger', src: 'person', from: person.name, where: 'The hub’s site', text: input.trim() } });
    return this.view(person, run.id);
  }

  async retry(person: Person, id: string): Promise<RunView> {
    const old = await this.mine(person, id);
    if (!isFinal(old.state)) throw new HubError(409, 'This run is still going.');
    const agent = await this.agents.runnable(old.agent_id, person);
    const events = await this.db.org(person.orgId, async (tx) => (await tx.query<{ body: RunEventBody }>(`select body from run_events where run_id = $1 and body->>'k' in ('trigger','match') order by seq`, [id])).rows.map((r) => r.body));
    const trigger = events.find((e) => e.k === 'trigger') ?? { k: 'trigger' as const, src: 'person' as const, from: person.name, where: 'The hub’s site', text: old.input };
    const run = await this.start(person, { agent, input: old.input, source: old.source, clientId: old.client_id, endpointId: old.endpoint_id ?? undefined, trigger, sender: old.trigger?.from, reply: old.trigger?.reply, match: events.find((e) => e.k === 'match') });
    return this.view(person, run.id);
  }

  // ---- reading

  private async find(person: Person, id: string): Promise<RunRow> {
    const run = await this.db.org(person.orgId, async (tx) => (await tx.query<RunRow>(`select r.* from runs r where r.id = $2 and r.parent_run_id is null and ${VISIBLE}`, [person.id, id])).rows[0]);
    if (!run) throw notFound('That run');
    return run;
  }
  private async mine(person: Person, id: string): Promise<RunRow> {
    const run = await this.find(person, id);
    if (run.user_id !== person.id) throw new HubError(403, 'Only the person this run works for can do that.');
    return run;
  }

  async list(person: Person, whose: 'me' | 'org', limit = 100, id?: string): Promise<RunView[]> {
    const { rows } = await this.db.org(person.orgId, (tx) =>
      tx.query(
        `select r.*, u.name user_name, e.name endpoint_name,
           (select coalesce(sum(t.cost_cents), 0) from runs t where t.root_run_id = r.id) total_cost,
           (select coalesce(array_agg(distinct t.agent_id), '{}') from runs t where t.root_run_id = r.id and t.id <> r.id) helpers,
           exists (select 1 from approvals a where a.root_run_id = r.id and a.state = 'pending') waiting
         from runs r join users u on u.id = r.user_id left join endpoints e on e.id = r.endpoint_id
         where r.parent_run_id is null and ${whose === 'org' ? VISIBLE : 'r.user_id = $1'} ${id ? 'and r.id = $3' : ''} order by r.created_at desc limit $2`,
        [person.id, limit, ...(id ? [id] : [])],
      ),
    );
    return rows.map((r) => ({
      id: r.id,
      agent: r.agent_id,
      title: r.title,
      state: r.waiting && !isFinal(r.state) && r.state !== 'auth_required' ? 'input_required' : r.state,
      source: r.source,
      user: r.user_name,
      mine: r.user_id === person.id,
      ...(r.endpoint_name && { endpoint: r.endpoint_name }),
      helpers: r.helpers,
      costCents: Math.round(Number(r.total_cost) * 100) / 100,
      createdAt: r.created_at.toISOString(),
      ...(r.ended_at && { endedAt: r.ended_at.toISOString() }),
    }));
  }

  async view(person: Person, id: string): Promise<RunView> {
    const [v] = await this.list(person, 'org', 1, id);
    if (!v) throw notFound('That run');
    return v;
  }

  async detail(person: Person, id: string): Promise<RunDetail> {
    const view = await this.view(person, id);
    return this.db.org(person.orgId, async (tx) => {
      const events = (await tx.query(`select seq, body, at from run_events where run_id = $1 order by seq`, [id])).rows.map((r): RunEvent => ({ ...r.body, seq: r.seq, t: r.at.toISOString() }));
      const input = (await this.get(tx, id))?.input ?? '';
      const asks = view.mine ? (await tx.query<ApprovalRow>(`select * from approvals where root_run_id = $1 and state = 'pending' order by created_at, id`, [id])).rows : [];
      return { ...view, input, events, pending: asks.map(RunsService.ask) };
    });
  }

  static ask(a: ApprovalRow): PendingAsk {
    return { id: a.id, kind: a.kind, agent: a.agent_id, what: a.what, ...(a.why && { why: a.why }), ...(a.preview && { preview: a.preview }), ...(a.provider && { provider: a.provider as PendingAsk['provider'] }) };
  }

  async auditOf(person: Person, id: string): Promise<AuditRow[]> {
    await this.find(person, id);
    return this.db.org(person.orgId, async (tx) => this.audit.forRun(tx, (await tx.query(`select id from runs where root_run_id = $1`, [id])).rows.map((r) => r.id)));
  }

  /** The final words of a run. */
  async output(person: Person, id: string): Promise<string | null> {
    return (await this.find(person, id)).output;
  }

  canSee(person: Person, c: RunChange) {
    return c.org === person.orgId;
  }

  /** Waits until `done` holds for the run, checking at every change, for at most `ms`. */
  async until(rootId: string, ms: number, done: () => Promise<boolean>, signal?: AbortSignal): Promise<boolean> {
    if (await done()) return true;
    return new Promise<boolean>((resolve, reject) => {
      let checking = false;
      let again = false;
      const stop = (v: boolean) => {
        clearTimeout(timer);
        this.db.changes.off('change', on);
        signal?.removeEventListener('abort', aborted);
        resolve(v);
      };
      const check = async () => {
        if (checking) return void (again = true);
        checking = true;
        try {
          do {
            again = false;
            if (await done()) return stop(true);
          } while (again);
        } catch (e) {
          stop(false);
          reject(e);
        } finally {
          checking = false;
        }
      };
      const on = (c: RunChange) => c.root === rootId && void check();
      const aborted = () => stop(false);
      const timer = setTimeout(() => stop(false), ms);
      this.db.changes.on('change', on);
      signal?.addEventListener('abort', aborted, { once: true });
      void check();
    });
  }

  // ---- the person's answers

  async answer(person: Person, runId: string, a: { approval: string; yes?: boolean; text?: string }): Promise<RunDetail> {
    await this.mine(person, runId);
    await this.db.org(person.orgId, async (tx) => {
      const { rows } = await tx.query<ApprovalRow>(`select * from approvals where id = $1 and root_run_id = $2 and user_id = $3 for update`, [a.approval, runId, person.id]);
      const ask = rows[0];
      if (!ask) throw notFound('That question');
      if (ask.state !== 'pending') throw new HubError(409, 'This was already answered.');
      const text = a.text?.trim().slice(0, 4000);
      if (ask.kind === 'connect' && a.yes !== false) throw new HubError(400, 'Connect the account first; the run then goes on by itself.');
      if (ask.kind === 'approval' && a.yes === undefined) throw new HubError(400, 'Say yes or no.');
      if (ask.kind === 'question' && a.yes !== false && !text) throw new HubError(400, 'Write an answer.');
      const state = a.yes === false ? 'declined' : ask.kind === 'question' ? 'answered' : 'approved';
      await tx.query(`update approvals set state = $2, decided_by = $3, answer = $4, decided_at = now() where id = $1`, [ask.id, state, person.id, text ?? null]);
      const run = (await this.get(tx, ask.run_id, true)) as RunRow;
      await this.log(tx, run, { k: 'answer', by: person.name, approval: ask.id, yes: state !== 'declined', ...(text && { text }) });
      if (ask.kind === 'connect') await this.end(tx, run, 'refused', `Not started: no ${ask.provider} account was connected.`);
      else await this.wakeIfDecided(tx, run);
      await this.audit.write(tx, { org: run.org_id, runId: run.id, actor: person.id, onBehalfOf: person.id, action: `${ask.kind}: ${ask.what}`, decision: state });
    });
    return this.detail(person, runId);
  }

  /** Queues a waiting run again once nothing is left to decide for it. */
  async wakeIfDecided(tx: Tx, run: RunRow) {
    const open = (await tx.query(`select 1 from approvals where run_id = $1 and state = 'pending' limit 1`, [run.id])).rowCount;
    if (!open && ['input_required', 'auth_required'].includes(run.state)) await tx.query(`update runs set state = 'queued' where id = $1`, [run.id]);
    await this.db.notify(tx, { ...run, state: 'queued' });
  }

  /** An account was connected: what waited for it goes on. */
  async connected(person: Person, provider: string) {
    await this.db.org(person.orgId, async (tx) => {
      const { rows } = await tx.query<ApprovalRow>(`update approvals set state = 'answered', decided_by = $1, decided_at = now() where user_id = $1 and kind = 'connect' and provider = $2 and state = 'pending' returning *`, [person.id, provider]);
      for (const a of rows) {
        const run = await this.get(tx, a.run_id, true);
        if (!run || isFinal(run.state)) continue;
        await this.log(tx, run, { k: 'answer', by: person.name, approval: a.id, yes: true });
        await this.wakeIfDecided(tx, run);
      }
    });
  }

  // ---- ending

  /**
   * Ends one run, closes what it still asked, and stops its helpers. If it was a helper, its lead hears about it.
   * Safe to call twice: a finished run stays as it is.
   */
  async end(tx: Tx, run: RunRow, state: Extract<RunState, 'completed' | 'failed' | 'refused' | 'cancelled'>, text: string) {
    const r = await tx.query<RunRow>(`update runs set state = $2, output = $3, ended_at = now(), lease_until = null where id = $1 and state not in ${FINAL} returning *`, [run.id, state, text]);
    if (!r.rowCount) return;
    await tx.query(`update approvals set state = 'closed' where run_id = $1 and state in ('pending','approved')`, [run.id]);
    const children = (await tx.query<RunRow>(`select * from runs where parent_run_id = $1 and state not in ${FINAL}`, [run.id])).rows;
    for (const c of children) await this.end(tx, c, 'cancelled', 'Stopped with the run that asked for it.');
    if (run.parent_run_id) {
      const parent = await this.get(tx, run.parent_run_id);
      if (parent) {
        await this.log(tx, parent, { k: 'return', task: run.id, from: run.agent_id, to: parent.agent_id, text });
        // The lead finished its turn while this helper was still busy: it goes on when the last one is done.
        const open = await tx.query(`select 1 from runs where parent_run_id = $1 and late and state not in ${FINAL}`, [parent.id]);
        if (run.late && !open.rowCount) await tx.query(`update runs set state = 'queued' where id = $1 and state = 'input_required' and a2a_task_id is null`, [parent.id]);
      }
    } else {
      if (state === 'completed') await this.log(tx, run, { k: 'result', agent: run.agent_id, text });
      else if (state === 'refused') await this.log(tx, run, { k: 'refuse', by: run.agent_id, agent: run.agent_id, text });
      else if (state === 'failed') await this.log(tx, run, { k: 'error', agent: run.agent_id, text });
      const status = state === 'completed' ? 'done' : state;
      await this.log(tx, run, { k: 'end', status, text: { done: 'Finished.', failed: 'Stopped by a problem.', refused: 'Held back.', cancelled: text }[status] });
    }
    await this.audit.write(tx, { org: run.org_id, runId: run.id, actor: `agent_${run.agent_id}`, onBehalfOf: run.user_id, action: 'finish', decision: state });
    await this.db.notify(tx, { ...run, state });
  }

  async cancel(person: Person, id: string): Promise<RunDetail> {
    await this.mine(person, id);
    await this.db.org(person.orgId, async (tx) => {
      const run = (await this.get(tx, id, true)) as RunRow;
      if (isFinal(run.state)) throw new HubError(409, 'This run is already over.');
      await this.end(tx, run, 'cancelled', `${person.name} stopped this run.`);
    });
    return this.detail(person, id);
  }

  async cancelAll(person: Person, why: string) {
    await this.db.org(person.orgId, async (tx) => {
      const { rows } = await tx.query<RunRow>(`select * from runs where user_id = $1 and parent_run_id is null and state not in ${FINAL} for update`, [person.id]);
      for (const r of rows) await this.end(tx, r, 'cancelled', why);
    });
  }
}
