import { Inject, Injectable } from '@nestjs/common';
import { type ConnectionView, PROVIDERS, type ProviderId } from '@landhub/shared';
import { KeysService } from '../auth/keys.service';
import type { Person } from '../auth/people.service';
import { AuditService } from '../core/audit.service';
import { CONFIG, type Config } from '../core/config';
import { DbService } from '../core/db.service';
import { HubError } from '../core/errors';
import { RunsService } from '../runs/runs.service';

/** People's own accounts. Tokens are kept encrypted, are never sent to an agent or a browser, and are used only by the tool server. */
@Injectable()
export class ConnectionsService {
  constructor(
    @Inject(CONFIG) private readonly config: Config,
    private readonly db: DbService,
    private readonly keys: KeysService,
    private readonly audit: AuditService,
    private readonly runs: RunsService,
  ) {}

  static provider(raw: string): ProviderId {
    if (!Object.hasOwn(PROVIDERS, raw)) throw new HubError(404, 'There is no such service here.');
    return raw as ProviderId;
  }

  async list(person: Person): Promise<ConnectionView[]> {
    const rows = await this.db.org(person.orgId, async (tx) => (await tx.query(`select provider, account, connected_at from connections where user_id = $1`, [person.id])).rows);
    return (Object.keys(PROVIDERS) as ProviderId[]).map((provider) => {
      const r = rows.find((x) => x.provider === provider);
      return { provider, connected: !!r, ...(r && { account: r.account, connectedAt: r.connected_at.toISOString() }) };
    });
  }

  /** The account a token belongs to, as its service names it. */
  private async whose(provider: ProviderId, token: string): Promise<string | undefined> {
    const headers = { authorization: `Bearer ${token}`, 'user-agent': 'multi-agent-hub' };
    const signal = AbortSignal.timeout(10_000);
    if (provider === 'slack') {
      const r = (await (await fetch(`${this.config.SLACK_API_URL}/auth.test`, { method: 'POST', headers, signal })).json()) as { ok: boolean; user?: string; team?: string; bot_id?: string };
      if (r.ok && r.bot_id) throw new HubError(422, 'This is a bot’s token. Use a user token (xoxp-…), so messages come from you.');
      return r.ok ? `${r.user} in ${r.team}` : undefined;
    }
    const res = await fetch(`${this.config.GITHUB_API_URL}/user`, { headers, signal });
    return res.ok ? ((await res.json()) as { login: string }).login : undefined;
  }

  async connect(person: Person, provider: ProviderId, token: string): Promise<ConnectionView> {
    if (!/^[\x21-\x7e]{8,500}$/.test(token)) throw new HubError(400, 'That doesn’t look like a token.');
    let account: string | undefined;
    try {
      account = await this.whose(provider, token);
    } catch (e) {
      if (e instanceof HubError) throw e;
      throw new HubError(502, `${PROVIDERS[provider].name} couldn’t be reached to check the token. Try again.`);
    }
    if (!account) throw new HubError(422, `${PROVIDERS[provider].name} didn’t accept this token.`);
    await this.db.org(person.orgId, async (tx) => {
      await tx.query(
        `insert into connections (org_id, user_id, provider, token, account) values ($1,$2,$3,$4,$5) on conflict (user_id, provider) do update set token = excluded.token, account = excluded.account, connected_at = now()`,
        [person.orgId, person.id, provider, this.keys.vault.seal(token, `connection:${person.id}:${provider}`), account],
      );
      await this.audit.write(tx, { org: person.orgId, actor: person.id, action: `connect ${provider} as ${account}`, decision: 'allowed' });
    });
    await this.runs.connected(person, provider);
    return (await this.list(person)).find((c) => c.provider === provider) as ConnectionView;
  }

  async disconnect(person: Person, provider: ProviderId) {
    await this.db.org(person.orgId, async (tx) => {
      await tx.query(`delete from connections where user_id = $1 and provider = $2`, [person.id, provider]);
      await this.audit.write(tx, { org: person.orgId, actor: person.id, action: `disconnect ${provider}`, decision: 'allowed' });
    });
  }

  /** For the tool server only. */
  async token(orgId: string, userId: string, provider: ProviderId): Promise<string | undefined> {
    const [r] = await this.db.org(orgId, async (tx) => (await tx.query(`select token from connections where user_id = $1 and provider = $2`, [userId, provider])).rows);
    return r && this.keys.vault.open(r.token, `connection:${userId}:${provider}`);
  }
}
