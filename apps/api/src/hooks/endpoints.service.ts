import { Inject, Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { type EndpointCreated, type EndpointView, HOOK_PROVIDERS, type HookProvider, type RunView, toolById } from '@landhub/shared';
import { AgentsService } from '../agents/agents.service';
import { KeysService } from '../auth/keys.service';
import { PeopleService, type Person } from '../auth/people.service';
import { ConnectionsService } from '../connections/connections.service';
import { AuditService } from '../core/audit.service';
import { CONFIG, type Config } from '../core/config';
import { randomId } from '../core/crypto';
import { DbService } from '../core/db.service';
import { HubError, notFound } from '../core/errors';
import { Limiter } from '../core/limiter';
import { RunsService } from '../runs/runs.service';
import { type Headers, passes, readEvent, signed } from './signatures';

const Id = z.string().max(60);
const Names = z.array(z.string().trim().min(1).max(200)).max(50);
export const EndpointFields = z.strictObject({
  name: z.string().trim().min(1, 'Give the webhook a name.').max(60),
  provider: z.enum(['slack', 'github', 'signed']),
  lead: Id,
  allow: z.array(Id).max(20).default([]),
  alone: z.array(Id).max(20).default([]),
  never: z.array(Id).max(20).default([]),
  channels: Names.default([]),
  events: Names.default([]),
  dailyLimitCents: z.number().int().min(1).max(100_000).default(500),
  days: z.number().int().min(1).max(90).default(30),
  signingSecret: z.string().trim().max(200).optional(),
});
export const EndpointChange = EndpointFields.omit({ provider: true }).partial().extend({ on: z.boolean().optional() });
interface EndpointRow {
  id: string;
  org_id: string;
  user_id: string;
  name: string;
  provider: HookProvider;
  secret: string;
  lead: string;
  allow: string[];
  alone: string[];
  never: string[];
  channels: string[];
  events: string[];
  daily_limit_cents: number;
  enabled: boolean;
  expires_at: Date;
  last_event_at: Date | null;
  runs?: number;
}

@Injectable()
export class EndpointsService {
  private readonly perHook = new Limiter(60, 60_000);
  private readonly names = new Map<string, { name: string; until: number }>();
  constructor(
    @Inject(CONFIG) private readonly config: Config,
    private readonly db: DbService,
    private readonly keys: KeysService,
    private readonly people: PeopleService,
    private readonly agents: AgentsService,
    private readonly runs: RunsService,
    private readonly connections: ConnectionsService,
    private readonly audit: AuditService,
  ) {}

  private view(r: EndpointRow): EndpointView {
    return {
      id: r.id, url: `${this.config.origin}/hooks/${r.id}`, name: r.name, provider: r.provider, lead: r.lead, allow: r.allow, alone: r.alone, never: r.never, channels: r.channels, events: r.events,
      dailyLimitCents: r.daily_limit_cents, on: r.enabled && r.expires_at > new Date(), expiresAt: r.expires_at.toISOString(), ...(r.last_event_at && { lastEventAt: r.last_event_at.toISOString() }), runs: r.runs ?? 0,
    };
  }

  private async rows(person: Person, id?: string): Promise<EndpointRow[]> {
    return this.db.org(person.orgId, async (tx) => (await tx.query(`select e.*, (select count(*)::int from runs r where r.endpoint_id = e.id and r.parent_run_id is null) runs from endpoints e where e.user_id = $1 ${id ? 'and e.id = $2' : ''} order by e.created_at desc`, [person.id, ...(id ? [id] : [])])).rows);
  }
  async list(person: Person) {
    return (await this.rows(person)).map((r) => this.view(r));
  }
  private async one(person: Person, id: string) {
    const [r] = await this.rows(person, id);
    if (!r) throw notFound('That webhook');
    return r;
  }

  private async check(person: Person, e: { lead: string; allow: string[]; alone: string[]; never: string[] }) {
    for (const id of new Set([e.lead, ...e.allow])) await this.agents.runnable(id, person);
    for (const id of [...e.alone, ...e.never]) if (!toolById(id)?.writes) throw new HubError(400, `“${id}” is not a tool that sends or changes something.`);
    const both = e.alone.find((t) => e.never.includes(t));
    if (both) throw new HubError(400, `“${toolById(both)?.label}” can’t be both allowed in advance and never allowed.`);
  }

  async create(person: Person, input: z.output<typeof EndpointFields>): Promise<EndpointCreated> {
    const allow = [...new Set(input.allow)].filter((a) => a !== input.lead);
    await this.check(person, { ...input, allow });
    if ((await this.rows(person)).length >= 50) throw new HubError(409, 'You have 50 webhooks. Delete one first.');
    if (input.provider === 'slack' && !/^[0-9a-f]{32}$/i.test(input.signingSecret ?? '')) throw new HubError(400, 'Paste the app’s signing secret from Slack: 32 letters and digits, under Basic Information.');
    const secret = input.provider === 'slack' ? (input.signingSecret as string) : input.provider === 'signed' ? `whsec_${randomBytes(32).toString('base64')}` : randomBytes(32).toString('hex');
    const id = randomId('in', 18);
    await this.db.org(person.orgId, async (tx) => {
      await tx.query(
        `insert into endpoints (id, org_id, user_id, name, provider, secret, lead, allow, alone, never, channels, events, daily_limit_cents, expires_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13, now() + make_interval(days => $14))`,
        [id, person.orgId, person.id, input.name, input.provider, this.keys.vault.seal(secret, `endpoint:${id}`), input.lead, allow, input.alone, input.never, input.channels, input.events, input.dailyLimitCents, input.days],
      );
      await this.audit.write(tx, { org: person.orgId, actor: person.id, action: `create webhook “${input.name}” for ${input.lead}; helpers: ${allow.join(', ') || 'none'}; allowed in advance: ${input.alone.join(', ') || 'nothing'}`, decision: 'allowed' });
    });
    return { ...this.view(await this.one(person, id)), ...(input.provider !== 'slack' && { secret }) };
  }

  async change(person: Person, id: string, c: z.output<typeof EndpointChange>): Promise<EndpointView> {
    const old = await this.one(person, id);
    const next = { name: c.name ?? old.name, lead: c.lead ?? old.lead, allow: c.allow ?? old.allow, alone: c.alone ?? old.alone, never: c.never ?? old.never, channels: c.channels ?? old.channels, events: c.events ?? old.events, limit: c.dailyLimitCents ?? old.daily_limit_cents, on: c.on ?? old.enabled };
    next.allow = [...new Set(next.allow)].filter((a) => a !== next.lead);
    // Turning it off must always work, also when an agent it used is gone.
    if (Object.keys(c).some((k) => k !== 'on') || c.on) await this.check(person, next);
    if (c.on && c.days === undefined && old.expires_at <= new Date()) throw new HubError(400, 'This webhook’s permission has ended. Choose for how many days to renew it.');
    if (c.signingSecret && old.provider !== 'slack') throw new HubError(400, 'Only a Slack webhook has a signing secret of its own.');
    if (c.signingSecret && !/^[0-9a-f]{32}$/i.test(c.signingSecret)) throw new HubError(400, 'That is not a Slack signing secret.');
    await this.db.org(person.orgId, async (tx) => {
      await tx.query(
        `update endpoints set name=$2, lead=$3, allow=$4, alone=$5, never=$6, channels=$7, events=$8, daily_limit_cents=$9, enabled=$10, secret=coalesce($11, secret), expires_at = case when $12::int is null then expires_at else now() + make_interval(days => $12::int) end where id = $1`,
        [id, next.name, next.lead, next.allow, next.alone, next.never, next.channels, next.events, next.limit, next.on, c.signingSecret ? this.keys.vault.seal(c.signingSecret, `endpoint:${id}`) : null, c.days ?? null],
      );
      await this.audit.write(tx, { org: person.orgId, actor: person.id, action: `change webhook ${id}: ${Object.keys(c).join(', ')}`, decision: 'allowed' });
    });
    return this.view(await this.one(person, id));
  }

  async remove(person: Person, id: string) {
    await this.one(person, id);
    await this.db.org(person.orgId, async (tx) => {
      await tx.query(`delete from endpoints where id = $1`, [id]);
      await this.audit.write(tx, { org: person.orgId, actor: person.id, action: `delete webhook ${id}`, decision: 'allowed' });
    });
  }

  async test(person: Person, id: string, text: string): Promise<RunView> {
    const e = await this.one(person, id);
    const agent = await this.agents.runnable(e.lead, person);
    const run = await this.runs.start(person, { agent, input: text, source: 'test', clientId: `test:${id}`, endpointId: id, trigger: { k: 'trigger', src: 'flask', from: person.name, where: 'Test message', text }, match: { k: 'match', endpoint: id, name: e.name, when: 'a test' } });
    return this.runs.view(person, run.id);
  }

  // ---- what comes in

  /** The channel's name, asked with the person's own Slack account; its id if that isn't possible. */
  private async channelName(person: Person, id: string): Promise<string | undefined> {
    const key = `${person.id}:${id}`;
    const known = this.names.get(key);
    if (known && known.until > Date.now()) return known.name;
    const token = await this.connections.token(person.orgId, person.id, 'slack');
    if (!token) return undefined;
    const r = (await fetch(`${this.config.SLACK_API_URL}/conversations.info`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: new URLSearchParams({ channel: id }), signal: AbortSignal.timeout(2000) })
      .then((x) => x.json())
      .catch(() => undefined)) as { ok?: boolean; channel?: { name?: string } } | undefined;
    if (!r?.ok || !r.channel?.name) return undefined;
    if (this.names.size > 5000) this.names.clear();
    this.names.set(key, { name: r.channel.name, until: Date.now() + 600_000 });
    return r.channel.name;
  }

  /** One delivery. Services send again unless they hear 2xx, so an event that isn't for this webhook is still a 200. */
  async receive(id: string, headers: Headers, raw: Buffer): Promise<{ status: number; body: Record<string, unknown> }> {
    const no = (status: number, error: string) => ({ status, body: { error } });
    const e = /^in_[\w-]{20,40}$/.test(id) ? await this.db.system(async (tx) => (await tx.query<EndpointRow>(`select * from endpoints where id = $1`, [id])).rows[0]) : undefined;
    if (!e) return no(404, 'No such webhook.');
    if (!this.perHook.allows(id)) return no(429, 'Too many events.');
    if (!signed(e.provider, this.keys.vault.open(e.secret, `endpoint:${id}`), headers, raw)) return no(401, 'The signature is missing, wrong or too old.');
    let body: Record<string, unknown>;
    try {
      const v = JSON.parse(raw.toString('utf8'));
      if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error();
      body = v;
    } catch {
      return no(400, 'Send the event as a JSON object.');
    }
    if (e.provider === 'slack' && body.type === 'url_verification') return { status: 200, body: { challenge: String(body.challenge ?? '') } };
    if (!e.enabled || e.expires_at <= new Date()) return { status: 200, body: { ignored: 'This webhook is off.' } };
    const event = readEvent(e.provider, headers, body);
    if (typeof event === 'string') return { status: 200, body: { ignored: event } };
    const person = await this.people.byId(e.user_id);
    if (!person) return { status: 200, body: { ignored: 'Its owner is gone.' } };

    const channel = e.provider === 'slack' ? await this.channelName(person, event.where) : undefined;
    if (!passes(e, event, [event.where, ...(channel ? [channel] : [])])) return { status: 200, body: { ignored: 'Filtered out.' } };
    let agent;
    try {
      agent = await this.agents.runnable(e.lead, person);
    } catch {
      return { status: 200, body: { ignored: 'Its agent is not available.' } };
    }
    const where = channel ? `#${channel}` : event.where;
    const run = await this.runs.start(person, {
      agent,
      input: event.text,
      source: 'hook',
      clientId: `hook:${id}`,
      endpointId: id,
      idempotencyKey: event.id,
      trigger: { k: 'trigger', src: HOOK_PROVIDERS[e.provider].src, from: event.from, where, text: event.text },
      match: { k: 'match', endpoint: id, name: e.name, when: `${HOOK_PROVIDERS[e.provider].name}: ${event.type} in ${where}` },
      ...(event.thread && { reply: `To answer where it was written, use slack_post with channel "${event.where}" and thread_ts "${event.thread}".` }),
    });
    await this.db.org(person.orgId, (tx) => tx.query(`update endpoints set last_event_at = now() where id = $1`, [id]));
    return { status: 202, body: { run: run.id } };
  }
}
