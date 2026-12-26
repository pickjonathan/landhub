import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { type AgentDraft, type AgentView, type DraftView, draftProblems, manifestYaml, type ProviderId, slugOf, toDraft, toolById } from '@landhub/shared';
import type { Person } from '../auth/people.service';
import { AuditService } from '../core/audit.service';
import { CONFIG, type Config } from '../core/config';
import { hashHex, randomId } from '../core/crypto';
import { DbService, type Tx } from '../core/db.service';
import { HubError, notFound } from '../core/errors';
import { PartnerClient } from '../runs/partner.client';
import { LocalService } from '../local/local.service';
import { KagentDeployer } from './kagent-deployer';
import { HUB_AGENTS } from './seeds';

export interface AgentRow {
  id: string;
  version: number;
  org_id: string;
  org_name: string;
  created_by: string | null;
  draft: AgentDraft;
  example: string | null;
  runtime: 'hosted' | 'partner';
  visibility: 'me' | 'org' | 'public';
  status: 'review' | 'live' | 'paused' | 'replaced' | 'deleted';
  via: 'site' | 'mcp' | 'hub';
  ready: boolean;
  /** Only in the desktop app. */
  on?: AgentView['on'];
}
type Viewer = Pick<Person, 'id' | 'orgId' | 'reviewer'>;

export const HUB_ORG = 'hub';
const CURRENT = `('live','review','paused')`;

/** Whether this person may start this agent now. */
export function mayRun(a: Pick<AgentRow, 'status' | 'created_by' | 'visibility' | 'org_id'>, p: Pick<Person, 'id' | 'orgId'>): boolean {
  // Until a reviewer agrees, an agent for everyone is one for its own company.
  if (a.status === 'review') return a.org_id === p.orgId;
  if (a.status !== 'live') return false;
  return a.visibility === 'public' || a.created_by === p.id || (a.visibility === 'org' && a.org_id === p.orgId);
}
/** Whether it is in their list: also their own paused ones, and what waits for them as a reviewer. */
export const maySee = (a: Pick<AgentRow, 'status' | 'created_by' | 'visibility' | 'org_id'>, p: Viewer) => mayRun(a, p) || a.created_by === p.id || (a.status === 'review' && p.reviewer);

export const providersOf = (draft: AgentDraft): ProviderId[] => [...new Set(draft.tools.map((t) => toolById(t)?.provider).filter((p) => p !== undefined))];

@Injectable()
export class AgentsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('Agents');
  private timer?: NodeJS.Timeout;
  private applied = new Set<string>();
  private busy = false;

  constructor(
    @Inject(CONFIG) private readonly config: Config,
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly kagent: KagentDeployer,
    private readonly partner: PartnerClient,
    private readonly local: LocalService,
  ) {}

  async onApplicationBootstrap() {
    await this.db.query(`insert into orgs (id, name) values ($1, 'Agent hub') on conflict (id) do nothing`, [HUB_ORG]);
    for (const o of this.config.orgs)
      await this.db.query(`insert into orgs (id, name, domains, connector, idp_logout_url) values ($1,$2,$3,$4,$5) on conflict (id) do update set name = excluded.name, domains = excluded.domains, connector = excluded.connector, idp_logout_url = excluded.idp_logout_url`, [o.id, o.name, o.domains, o.connector, o.idpLogoutUrl ?? null]);
    for (const s of HUB_AGENTS) await this.seed(s);
    if (this.local.on) return;
    const tick = () => this.reconcile().catch((e) => this.log.warn(`kagent: ${(e as Error).message}`));
    this.timer = setInterval(tick, 3000);
    void tick();
  }
  onModuleDestroy() {
    clearInterval(this.timer);
  }

  private async seed(s: (typeof HUB_AGENTS)[number]) {
    const problems = draftProblems(s.draft);
    if (problems.length) throw new Error(`hub agent ${s.id}: ${problems.join(' ')}`);
    await this.db.system(async (tx) => {
      await tx.query(`select pg_advisory_xact_lock(hashtext('agent:' || $1))`, [s.id]);
      const now = (await tx.query(`select version, manifest_sha256 from agents where id = $1 and status in ${CURRENT}`, [s.id])).rows[0];
      const sha = hashHex(manifestYaml(s.draft, s.id, 0));
      if (now?.manifest_sha256 === sha) return;
      if (now) await tx.query(`update agents set status = 'replaced' where id = $1 and version = $2`, [s.id, now.version]);
      await tx.query(
        `insert into agents (id, version, org_id, draft, manifest_sha256, example, runtime, visibility, status, via, confirmed_at) values ($1,$2,$3,$4,$5,$6,'hosted','public','live','hub', now())`,
        [s.id, (now?.version ?? 0) + 1, HUB_ORG, s.draft, sha, s.example],
      );
    });
  }

  /** Makes the cluster match the registry, and notes which agents are running. */
  private async reconcile() {
    if (this.busy) return;
    this.busy = true;
    try {
      const rows = await this.db.query<AgentRow>(`select * from agents where runtime = 'hosted' and status in ${CURRENT}`);
      const todo = rows.filter((r) => !r.ready || !this.applied.has(`${r.id}@${r.version}`));
      const results = await Promise.allSettled(
        todo.map(async (r) => {
          const key = `${r.id}@${r.version}`;
          if (!this.applied.has(key)) {
            await this.kagent.apply(r.id, r.version, r.draft);
            this.applied.add(key);
          }
          const ready = await this.kagent.isReady(r.id, r.version);
          if (ready !== r.ready) await this.db.query(`update agents set ready = $3 where id = $1 and version = $2`, [r.id, r.version, ready]);
        }),
      );
      const failed = results.find((r) => r.status === 'rejected');
      if (failed) throw failed.reason;
      // Old versions go once nothing runs on them any more.
      const old = await this.db.system(
        async (tx) =>
          (
            await tx.query<AgentRow>(
              `select a.* from agents a where a.runtime = 'hosted' and a.ready and a.status in ('replaced','deleted')
               and not exists (select 1 from runs r where r.agent_id = a.id and r.agent_version = a.version and r.ended_at is null)`,
            )
          ).rows,
      );
      for (const r of old) {
        await this.kagent.remove(r.id, r.version);
        await this.db.query(`update agents set ready = false where id = $1 and version = $2`, [r.id, r.version]);
      }
    } finally {
      this.busy = false;
    }
  }

  // ---- reading

  private select = `select a.*, o.name org_name from agents a join orgs o on o.id = a.org_id`;

  async current(id: string): Promise<AgentRow | undefined> {
    return (await this.db.query<AgentRow>(`${this.select} where a.id = $1 and a.status in ${CURRENT}`, [id]))[0];
  }
  async version(id: string, version: number): Promise<AgentRow | undefined> {
    return (await this.db.query<AgentRow>(`${this.select} where a.id = $1 and a.version = $2`, [id, version]))[0];
  }
  async runnable(id: string, person: Person): Promise<AgentRow> {
    const a = await this.current(id);
    if (!a || !mayRun(a, person)) throw new HubError(404, a && a.created_by === person.id ? `${a.draft.name} is paused.` : `No agent called “${id}” that you can use.`);
    return a;
  }

  async connected(person: Person): Promise<Set<string>> {
    return this.db.org(person.orgId, async (tx) => new Set((await tx.query(`select provider from connections where user_id = $1`, [person.id])).rows.map((r) => r.provider)));
  }

  /** In the desktop app: which tool each agent runs on, and whether that can start. */
  private async locate(rows: AgentRow[]) {
    if (!this.local.on) return;
    const where = await this.local.where(rows);
    for (const r of rows) {
      const { ready, ...on } = where.get(r.id) as NonNullable<ReturnType<typeof where.get>>;
      Object.assign(r, { ready, on });
    }
  }

  async list(person?: Person): Promise<AgentView[]> {
    const rows = await this.db.query<AgentRow>(`${this.select} where a.status in ${CURRENT} order by (a.org_id = '${HUB_ORG}') desc, a.confirmed_at`);
    await this.locate(rows);
    if (!person) return rows.filter((r) => r.org_id === HUB_ORG).map((r) => this.view(r));
    const have = await this.connected(person);
    return rows.filter((r) => maySee(r, person)).map((r) => this.view(r, person, have));
  }

  view(r: AgentRow, person?: Person, connected: Set<string> = new Set()): AgentView {
    const mine = !!person && r.created_by === person.id;
    return {
      id: r.id,
      version: r.version,
      name: r.draft.name,
      description: r.draft.description,
      look: r.draft.look,
      runtime: r.runtime,
      tools: r.draft.tools,
      approval: r.draft.approval,
      visibility: r.visibility,
      status: r.status as AgentView['status'],
      ready: r.ready,
      orgName: r.org_name,
      mine,
      via: r.via,
      ...(r.on && { on: r.on }),
      ...(r.example && { example: r.example }),
      ...(mine && { draft: r.draft }),
      needs: person ? providersOf(r.draft).filter((p) => !connected.has(p)) : [],
    };
  }

  // ---- drafts

  private builderOnly(p: Person) {
    if (!p.builder) throw new HubError(403, 'Only people in your company’s “agent-builders” group can create agents. Ask your administrator.');
  }

  /** The agent's next version, and what is wrong with the draft. */
  private async check(person: Person, draft: AgentDraft, agentId?: string) {
    const problems = draftProblems(draft, this.local.on);
    const id = agentId ?? slugOf(draft.name);
    const taken = id ? await this.db.query<{ created_by: string; version: number; status: string }>(`select created_by, version, status from agents where id = $1 order by version desc limit 1`, [id]) : [];
    if (agentId && (taken[0]?.created_by !== person.id || taken[0].status === 'deleted')) throw notFound('That agent');
    if (!agentId && (taken.length || ['self', 'stop'].includes(id))) problems.push('An agent with this name already exists. Choose another name.');
    else if (await this.nameTaken(person, draft.name, id)) problems.push('An agent with this name already exists. Choose another name.');
    return { id, version: (taken[0]?.version ?? 0) + 1, problems };
  }

  /** Nobody can pass an agent off as another one the same people see. */
  private async nameTaken(person: Person, name: string, except: string) {
    const rows = await this.db.query(`select 1 from agents where status in ${CURRENT} and id <> $1 and lower(regexp_replace(draft->>'name', '\\s+', ' ', 'g')) = lower(regexp_replace(trim($2), '\\s+', ' ', 'g')) and (org_id = $3 or visibility = 'public') limit 1`, [except, name, person.orgId]);
    return rows.length > 0;
  }

  async saveDraft(person: Person, input: unknown, opts: { agentId?: string; draftId?: string; via: 'site' | 'mcp' }): Promise<DraftView> {
    this.builderOnly(person);
    const draft = toDraft(input);
    // One person, so there is nobody else to show it to.
    if (this.local.on) draft.visible_to = 'me';
    if (JSON.stringify(draft).length > 20_000) throw new HubError(400, 'This draft is too long.');
    if (opts.agentId) await this.check(person, draft, opts.agentId);
    const id = opts.draftId ?? randomId('dr', 9);
    await this.db.org(person.orgId, async (tx) => {
      if (opts.draftId) {
        const r = await tx.query(`update drafts set draft = $3, updated_at = now() where id = $1 and user_id = $2 and published_version is null`, [id, person.id, draft]);
        if (!r.rowCount) throw notFound('That draft');
      } else {
        await tx.query(`delete from drafts where user_id = $1 and published_version is null and updated_at < now() - interval '30 days'`, [person.id]);
        await tx.query(`insert into drafts (id, org_id, user_id, agent_id, draft, via) values ($1,$2,$3,$4,$5,$6)`, [id, person.orgId, person.id, opts.agentId ?? null, draft, opts.via]);
      }
    });
    return this.draft(person, id);
  }

  async draft(person: Person, id: string): Promise<DraftView> {
    const [r] = await this.db.org(person.orgId, async (tx) => (await tx.query(`select * from drafts where id = $1 and user_id = $2 and published_version is null`, [id, person.id])).rows);
    if (!r) throw notFound('That draft');
    const c = await this.check(person, r.draft, r.agent_id ?? undefined);
    return { id, draft: r.draft, ...(r.agent_id && { agentId: r.agent_id }), version: c.version, via: r.via, problems: c.problems, manifest: manifestYaml(r.draft, c.id, c.version) };
  }

  async deleteDraft(person: Person, id: string) {
    await this.db.org(person.orgId, (tx) => tx.query(`delete from drafts where id = $1 and user_id = $2 and published_version is null`, [id, person.id]));
  }

  /** What became of a draft, for the MCP client that is waiting for the person. */
  async published(person: Person, draftId: string): Promise<AgentRow | undefined> {
    const [r] = await this.db.org(person.orgId, async (tx) => (await tx.query(`select agent_id, published_version from drafts where id = $1 and user_id = $2`, [draftId, person.id])).rows);
    if (!r) throw notFound('That draft');
    return r.published_version ? this.version(r.agent_id, r.published_version) : undefined;
  }

  /** The person confirmed on the hub's own page. Nothing else publishes. */
  async publish(person: Person, draftId: string): Promise<AgentView> {
    this.builderOnly(person);
    const view = await this.draft(person, draftId);
    if (view.problems.length) throw new HubError(422, view.problems[0], view.problems);
    const { draft } = view;
    if (draft.runs === 'a2a') await this.partner.card(draft.card_url);
    const id = view.agentId ?? slugOf(draft.name);
    const status = draft.visible_to === 'public' ? 'review' : 'live';
    await this.db.org(person.orgId, async (tx) => {
      await tx.query(`select pg_advisory_xact_lock(hashtext('agent:' || $1))`, [id]);
      const claimed = await tx.query(`update drafts set published_version = $3, agent_id = $4 where id = $1 and user_id = $2 and published_version is null and draft = $5::jsonb`, [draftId, person.id, view.version, id, JSON.stringify(draft)]);
      if (!claimed.rowCount) throw new HubError(409, 'This draft changed while you were looking at it. Check it again.');
      const last = (await tx.query(`select max(version) v from agents where id = $1`, [id])).rows[0].v ?? 0;
      if (last !== view.version - 1) throw new HubError(409, 'Someone else just used this name. Choose another.');
      await tx.query(`update agents set status = 'replaced' where id = $1 and status in ${CURRENT}`, [id]);
      await tx.query(
        `insert into agents (id, version, org_id, created_by, draft, manifest_sha256, runtime, visibility, status, via, confirmed_at, confirmed_by, ready)
         select $1,$2,$3,$4,$5,$6,$7,$8,$9, d.via, now(), $4, $10 from drafts d where d.id = $11`,
        [id, view.version, person.orgId, person.id, draft, hashHex(view.manifest), draft.runs === 'a2a' ? 'partner' : 'hosted', draft.visible_to, status, draft.runs === 'a2a', draftId],
      );
      await this.audit.write(tx, { org: person.orgId, actor: person.id, action: `publish agent ${id} v${view.version} (${draft.tools.join(', ') || 'no tools'}; ${draft.visible_to})`, decision: status === 'live' ? 'allowed' : 'waiting for review' });
    });
    if (!this.local.on) void this.reconcile().catch((e) => this.log.warn(`kagent: ${(e as Error).message}`));
    return this.mineView(person, id);
  }

  private async mineView(person: Person, id: string) {
    const a = await this.current(id);
    if (!a) throw notFound('That agent');
    await this.locate([a]);
    return this.view(a, person, await this.connected(person));
  }

  // ---- changing

  private async change(person: Person, id: string, allowed: (a: AgentRow) => boolean, to: AgentRow['status'], action: string) {
    const a = await this.current(id);
    if (!a || !maySee(a, person)) throw notFound('That agent');
    if (!allowed(a)) throw new HubError(403, `You can’t ${action} this agent${a.status === 'review' && action === 'resume' ? ' while it waits for review' : ''}.`);
    await this.db.org(person.orgId, async (tx: Tx) => {
      const r = await tx.query(`update agents set status = $3 where id = $1 and version = $2 and status = $4`, [id, a.version, to, a.status]);
      if (!r.rowCount) throw new HubError(409, 'This agent just changed. Look again.');
      await this.audit.write(tx, { org: person.orgId, actor: person.id, action: `${action} agent ${id} v${a.version}`, decision: 'allowed' });
    });
  }

  async pause(person: Person, id: string) {
    await this.change(person, id, (a) => a.created_by === person.id && a.status === 'live', 'paused', 'pause');
    return this.mineView(person, id);
  }
  async resume(person: Person, id: string) {
    await this.change(person, id, (a) => a.created_by === person.id && a.status === 'paused', 'live', 'resume');
    return this.mineView(person, id);
  }
  /** A reviewer of the hub, and never the agent's own author. */
  async approve(person: Person, id: string) {
    await this.change(person, id, (a) => person.reviewer && a.status === 'review' && a.created_by !== person.id, 'live', 'approve');
    return this.mineView(person, id);
  }
  async remove(person: Person, id: string) {
    await this.change(person, id, (a) => a.created_by === person.id, 'deleted', 'delete');
  }
}
