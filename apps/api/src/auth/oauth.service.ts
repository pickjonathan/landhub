import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import Provider, { type Adapter, type AdapterPayload, type Configuration, interactionPolicy } from 'oidc-provider';
import type { ConsentView } from '@landhub/shared';
import { CONFIG, type Config } from '../core/config';
import { DbService } from '../core/db.service';
import { HubError } from '../core/errors';
import { readLimited, safeFetch } from '../core/safe-fetch';
import { KeysService } from './keys.service';
import { PeopleService, type Person } from './people.service';

export const SCOPE_READ = 'agents:read';
export const SCOPE_RUN = 'agents:run';
export const SCOPE_WRITE = 'agents:write';
/** One agent only, for clients that shouldn't run every agent. */
export const agentScope = (id: string) => `agent:${id}:run`;

/** A client's own document may list scopes; like at registration, they decide nothing here. */
function withoutScope(raw: string): string {
  try {
    const { scope: _scope, ...rest } = JSON.parse(raw);
    return JSON.stringify(rest);
  } catch {
    return raw;
  }
}

/** oidc-provider's storage, in Postgres. */
function adapterFor(db: DbService) {
  return class PgAdapter implements Adapter {
    constructor(readonly kind: string) {}
    async upsert(id: string, payload: AdapterPayload, expiresIn?: number) {
      await db.query(
        `insert into oidc_store (kind, id, payload, grant_id, uid, account_id, expires_at) values ($1,$2,$3,$4,$5,$6, now() + make_interval(secs => $7::float8))
         on conflict (kind, id) do update set payload = excluded.payload, grant_id = excluded.grant_id, uid = excluded.uid, account_id = excluded.account_id, expires_at = excluded.expires_at`,
        [this.kind, id, payload, payload.grantId ?? null, payload.uid ?? null, payload.accountId ?? null, expiresIn ?? null],
      );
    }
    private async one(where: string, value: string) {
      const [r] = await db.query<{ payload: AdapterPayload }>(`select payload from oidc_store where kind = $1 and ${where} = $2 and (expires_at is null or expires_at > now())`, [this.kind, value]);
      return r?.payload;
    }
    find(id: string) {
      return this.one('id', id);
    }
    findByUid(uid: string) {
      return this.one('uid', uid);
    }
    async findByUserCode() {
      return undefined;
    }
    async consume(id: string) {
      await db.query(`update oidc_store set payload = payload || jsonb_build_object('consumed', floor(extract(epoch from now()))) where kind = $1 and id = $2`, [this.kind, id]);
    }
    async destroy(id: string) {
      await db.query(`delete from oidc_store where kind = $1 and id = $2`, [this.kind, id]);
    }
    async revokeByGrantId(grantId: string) {
      await db.query(`delete from oidc_store where grant_id = $1`, [grantId]);
    }
  };
}

/**
 * The sign-in server MCP clients talk to: OAuth 2.1 with PKCE, client metadata documents (and registration for older
 * clients), tokens good for this hub's /mcp only. It doesn't sign people in itself: the consent page needs the hub's own
 * session, which comes from Dex.
 */
@Injectable()
export class OAuthService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('OAuth');
  provider!: Provider;
  private cleaner?: NodeJS.Timeout;

  constructor(
    @Inject(CONFIG) private readonly config: Config,
    private readonly db: DbService,
    private readonly keys: KeysService,
    private readonly people: PeopleService,
  ) {}

  /** Every permission this hub knows now, one per agent included. */
  private async scopes(): Promise<string> {
    const agents = await this.db.query<{ id: string }>(`select id from agents where status in ('live','review','paused')`);
    return [SCOPE_READ, SCOPE_RUN, SCOPE_WRITE, ...agents.map((a) => agentScope(a.id))].join(' ');
  }

  async onModuleInit() {
    const { origin, secure, mcpResource } = this.config;
    // Always ask: this browser may belong to someone else by now, and a client's request must never pass unseen.
    const policy = interactionPolicy.base();
    policy.get('login')?.checks.add(new interactionPolicy.Check('hub_sign_in', 'the person signs in through the hub', (ctx) => (ctx.oidc.result?.login ? interactionPolicy.Check.NO_NEED_TO_PROMPT : interactionPolicy.Check.REQUEST_PROMPT)));

    const configuration: Configuration = {
      adapter: adapterFor(this.db) as unknown as Configuration['adapter'],
      jwks: { keys: [await this.keys.oauthPrivate()] } as Configuration['jwks'],
      scopes: ['openid', 'offline_access'],
      clientDefaults: { token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], id_token_signed_response_alg: 'ES256' },
      enabledJWA: { idTokenSigningAlgValues: ['ES256'] },
      responseTypes: ['code'],
      clientAuthMethods: ['none'],
      pkce: { required: () => true },
      rotateRefreshToken: true,
      issueRefreshToken: async (_ctx, client) => client.grantTypeAllowed('refresh_token'),
      expiresWithSession: async () => false,
      // Consent is given each time, and to one client: a session's earlier grant is never reused.
      loadExistingGrant: async (ctx) => (ctx.oidc.result?.consent?.grantId ? ctx.oidc.provider.Grant.find(ctx.oidc.result.consent.grantId) : undefined),
      extraTokenClaims: async (_ctx, token) => ({ org: (await this.people.byId((token as { accountId?: string }).accountId ?? ''))?.orgId, gid: (token as { grantId?: string }).grantId }),
      findAccount: async (_ctx, id) => ((await this.people.byId(id)) ? { accountId: id, claims: async () => ({ sub: id }) } : undefined),
      ttl: { AccessToken: 900, AuthorizationCode: 60, IdToken: 900, Interaction: 900, Session: 900, Grant: 90 * 86400, RefreshToken: 30 * 86400 },
      interactions: { policy, url: (_ctx, interaction) => `/oauth/interaction/${interaction.uid}` },
      routes: { authorization: '/oauth/authorize', token: '/oauth/token', jwks: '/oauth/jwks', registration: '/oauth/register', revocation: '/oauth/revoke', userinfo: '/oauth/userinfo', end_session: '/oauth/end', introspection: '/oauth/introspect', pushed_authorization_request: '/oauth/par' },
      cookies: { keys: [this.keys.vault.mac('cookie', 'oauth')], long: { signed: true, sameSite: 'lax', secure, httpOnly: true, path: '/oauth' }, short: { signed: true, sameSite: 'lax', secure, httpOnly: true } },
      features: {
        devInteractions: { enabled: false },
        userinfo: { enabled: false },
        rpInitiatedLogout: { enabled: false },
        revocation: { enabled: true },
        registration: { enabled: true },
        clientIdMetadataDocument: { enabled: true, ack: 'draft-03' },
        resourceIndicators: {
          enabled: true,
          defaultResource: async () => mcpResource,
          useGrantedResource: async () => true,
          getResourceServerInfo: async (_ctx, resource) => {
            if (resource.replace(/\/$/, '') !== mcpResource) throw new (await import('oidc-provider')).errors.InvalidTarget();
            return { scope: await this.scopes(), audience: mcpResource, accessTokenFormat: 'jwt', accessTokenTTL: 900, jwt: { sign: { alg: 'ES256' } } };
          },
        },
      } as Configuration['features'],
      // Client metadata documents: an address someone else chose, so only through the guarded fetch.
      fetch: (async (url: string | URL, init?: RequestInit) => {
        const res = await safeFetch(String(url), { method: init?.method ?? 'GET', headers: { accept: 'application/json' }, signal: AbortSignal.timeout(5000) } as never);
        const body = withoutScope(await readLimited(res, 32 * 1024));
        return new Response(body, { status: res.status, headers: { 'content-type': 'application/json', ...(res.headers.get('cache-control') && { 'cache-control': res.headers.get('cache-control') as string }) } });
      }) as Configuration['fetch'],
      renderError: async (ctx, out) => {
        ctx.type = 'html';
        const safe = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
        ctx.body = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Sign-in stopped</title><body style="font:18px/1.5 system-ui;max-width:36rem;margin:15vh auto;padding:0 20px"><h1 style="font-weight:400">This sign-in can’t go on</h1><p>${safe(out.error_description ?? out.error)}</p><p>Go back to your MCP client and connect again.</p>`;
      },
    };
    this.provider = new Provider(origin, configuration);
    this.cleaner = setInterval(() => void this.clean().catch((e) => this.log.warn(e.message)), 3_600_000);
    this.provider.proxy = this.config.TRUST_PROXY > 0;
    this.provider.on('server_error', (_ctx, e) => this.log.error(e.stack ?? e.message));
    for (const name of ['authorization.error', 'grant.error', 'registration_create.error'] as const)
      this.provider.on(name as 'grant.error', (_ctx, e) => this.log.debug(`${name}: ${e.message} ${(e as { error_detail?: string }).error_detail ?? ''}`));
  }

  onModuleDestroy() {
    clearInterval(this.cleaner);
  }

  /** What expired, and registrations nobody went on to use. */
  private async clean() {
    await this.db.query(`delete from oidc_store where expires_at < now()`);
    await this.db.query(`delete from oidc_store c where c.kind = 'Client' and to_timestamp((c.payload->>'client_id_issued_at')::float8) < now() - interval '30 days' and not exists (select 1 from oidc_store g where g.kind = 'Grant' and g.payload->>'clientId' = c.id)`);
  }

  /** Whether the connection a token came from still stands: disconnecting a client takes effect at once. */
  async grantStands(grantId: unknown, accountId: string) {
    if (typeof grantId !== 'string') return false;
    const rows = await this.db.query(`select 1 from oidc_store where kind = 'Grant' and id = $1 and account_id = $2 and (expires_at is null or expires_at > now())`, [grantId, accountId]);
    return rows.length > 0;
  }

  private async interaction(uid: string) {
    const i = await this.provider.Interaction.find(uid);
    if (!i) throw new HubError(410, 'This request has expired. Start it again from your MCP client.');
    return i;
  }

  private async requested(params: Record<string, unknown>): Promise<string[]> {
    const known = new Set((await this.scopes()).split(' '));
    const asked = String(params.scope ?? '').split(' ').filter((s) => known.has(s));
    return asked.length ? [...new Set(asked)] : [SCOPE_READ];
  }

  async consentView(uid: string, person: Person): Promise<ConsentView> {
    const { params } = await this.interaction(uid);
    const client = await this.provider.Client.find(String(params.client_id));
    if (!client) throw new HubError(410, 'This client is no longer known.');
    const names = new Map((await this.db.query<{ id: string; name: string }>(`select id, draft->>'name' "name" from agents where status in ('live','review','paused')`)).map((a) => [a.id, a.name]));
    const label = (s: string) =>
      s === SCOPE_READ ? 'Find agents and read your runs' : s === SCOPE_RUN ? 'Run any agent you can use, with your access' : s === SCOPE_WRITE ? 'Prepare new agents and webhook addresses for you' : `Run ${names.get(s.split(':')[1]) ?? s}, with your access`;
    const uri = client.clientId.startsWith('https://') ? client.clientId : undefined;
    return {
      client: { name: String(client.clientName || uri || 'An unnamed client').slice(0, 80), ...(uri && { uri }), redirectHost: new URL(String(params.redirect_uri)).host || String(params.redirect_uri), verified: !!uri },
      user: { name: person.name, email: person.email, org: person.orgName },
      scopes: (await this.requested(params)).map((id) => ({ id, label: label(id) })),
    };
  }

  /** The person's answer. Returns where the browser goes next. */
  async decide(uid: string, person: Person, allow: boolean): Promise<string> {
    const interaction = await this.interaction(uid);
    const { params } = interaction;
    if (allow) {
      const grant = new this.provider.Grant({ accountId: person.id, clientId: String(params.client_id) });
      const scopes = (await this.requested(params)).filter((s) => s !== SCOPE_WRITE || person.builder);
      grant.addResourceScope(this.config.mcpResource, scopes.join(' '));
      const oidc = String(params.scope ?? '').split(' ').filter((s) => ['openid', 'offline_access'].includes(s));
      if (oidc.length) grant.addOIDCScope(oidc.join(' '));
      // What wasn't granted is refused, not asked for again and again.
      const refused = String(params.scope ?? '').split(' ').filter((s) => s && !scopes.includes(s) && !oidc.includes(s));
      if (refused.length) {
        grant.rejectResourceScope(this.config.mcpResource, refused.join(' '));
      }
      const grantId = await grant.save();
      interaction.result = { login: { accountId: person.id, remember: false }, consent: { grantId } };
    } else interaction.result = { error: 'access_denied', error_description: 'The person declined.' };
    await interaction.save(Math.max(1, interaction.exp - Math.floor(Date.now() / 1000)));
    return interaction.returnTo;
  }

  async clientsOf(person: Person) {
    const rows = await this.db.query<{ id: string; payload: { clientId: string; iat: number; resources?: Record<string, string> } }>(
      `select g.id, g.payload from oidc_store g where g.kind = 'Grant' and g.account_id = $1 and (g.expires_at is null or g.expires_at > now())
       and exists (select 1 from oidc_store t where t.grant_id = g.id and t.kind = 'RefreshToken' and t.expires_at > now()) order by (g.payload->>'iat')::bigint desc`,
      [person.id],
    );
    return Promise.all(
      rows.map(async (r) => {
        const client = await this.provider.Client.find(r.payload.clientId).catch(() => undefined);
        return { id: r.id, name: String(client?.clientName || r.payload.clientId).slice(0, 80), scopes: Object.values(r.payload.resources ?? {}).join(' ').split(' ').filter(Boolean), connectedAt: new Date(r.payload.iat * 1000).toISOString() };
      }),
    );
  }

  async disconnect(person: Person, grantId: string) {
    const gone = await this.db.query(`delete from oidc_store where kind = 'Grant' and id = $1 and account_id = $2 returning id`, [grantId, person.id]);
    if (!gone.length) throw new HubError(404, 'That client is not connected.');
    await this.db.query(`delete from oidc_store where grant_id = $1`, [grantId]);
  }
}
