import { Inject, Injectable, Logger } from '@nestjs/common';
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import { createHash, randomBytes } from 'node:crypto';
import { CONFIG, type Config } from '../core/config';
import { hashHex, sameText } from '../core/crypto';
import { DbService } from '../core/db.service';

export type LoginError = 'not_configured' | 'cancelled' | 'wrong_company' | 'unverified' | 'expired' | 'failed';
export class LoginFailed extends Error {
  constructor(readonly code: LoginError) {
    super(code);
  }
}
interface Discovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
}
interface DexClaims extends JWTPayload {
  nonce?: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  groups?: string[];
  federated_claims?: { connector_id?: string; user_id?: string };
}

/** People in this group of their company's directory may create agents. */
const BUILDERS = 'agent-builders';
const b64 = (n: number) => randomBytes(n).toString('base64url');

/** Sign-in through Dex, which hands the person to their own company's identity provider (Keycloak, in development). */
@Injectable()
export class DexService {
  private readonly log = new Logger('Dex');
  private discovery?: Promise<{ meta: Discovery; keys: ReturnType<typeof createRemoteJWKSet> }>;

  constructor(
    @Inject(CONFIG) private readonly config: Config,
    private readonly db: DbService,
  ) {}

  orgOf(email: string) {
    const domain = /^[^@\s]+@([^@\s]+\.[^@\s]+)$/.exec(email.trim().toLowerCase())?.[1];
    return domain ? this.config.orgs.find((o) => o.domains.includes(domain)) : undefined;
  }

  private dex() {
    this.discovery ??= (async () => {
      const res = await fetch(`${this.config.DEX_ISSUER}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(`Dex discovery answered ${res.status}`);
      const meta = (await res.json()) as Discovery;
      if (meta.issuer !== this.config.DEX_ISSUER) throw new Error(`Dex calls itself ${meta.issuer}, not ${this.config.DEX_ISSUER}`);
      return { meta, keys: createRemoteJWKSet(new URL(meta.jwks_uri)) };
    })();
    this.discovery.catch(() => (this.discovery = undefined));
    return this.discovery;
  }

  private get redirectUri() {
    return `${this.config.origin}/auth/callback`;
  }

  /** Where to send the browser. `browser` goes in a cookie: only the browser that started a sign-in can finish it. */
  async begin(email: string, returnTo: string) {
    const org = this.orgOf(email);
    if (!org) throw new LoginFailed('not_configured');
    const { meta } = await this.dex();
    const [state, nonce, verifier, browser] = [b64(24), b64(24), b64(48), b64(24)];
    await this.db.query(`delete from login_attempts where expires_at < now()`);
    await this.db.query(`insert into login_attempts (state_hash, nonce, verifier, org_id, return_to, browser_hash, expires_at) values ($1,$2,$3,$4,$5,$6, now() + interval '10 minutes')`, [hashHex(state), nonce, verifier, org.id, returnTo, hashHex(browser)]);
    const url = new URL(meta.authorization_endpoint);
    url.search = new URLSearchParams({
      client_id: this.config.DEX_CLIENT_ID,
      redirect_uri: this.redirectUri,
      response_type: 'code',
      scope: 'openid email profile groups federated:id',
      state,
      nonce,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      connector_id: org.connector,
      login_hint: email,
    }).toString();
    return { url: url.href, browser };
  }

  async finish(q: { state?: string; code?: string; error?: string }, browser: string | undefined) {
    if (!q.state || !browser) throw new LoginFailed('expired');
    // Used once, whatever comes of it.
    const [attempt] = await this.db.query(`delete from login_attempts where state_hash = $1 returning *, expires_at > now() fresh`, [hashHex(q.state)]);
    if (!attempt?.fresh || !sameText(attempt.browser_hash, hashHex(browser))) throw new LoginFailed('expired');
    if (q.error || !q.code) throw new LoginFailed(q.error === 'access_denied' ? 'cancelled' : 'failed');
    const org = this.config.orgs.find((o) => o.id === attempt.org_id);
    if (!org) throw new LoginFailed('not_configured');

    const { meta, keys } = await this.dex();
    const res = await fetch(meta.token_endpoint, {
      method: 'POST',
      headers: { authorization: `Basic ${Buffer.from(`${encodeURIComponent(this.config.DEX_CLIENT_ID)}:${encodeURIComponent(this.config.DEX_CLIENT_SECRET)}`).toString('base64')}` },
      body: new URLSearchParams({ grant_type: 'authorization_code', code: q.code, redirect_uri: this.redirectUri, code_verifier: attempt.verifier }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      this.log.warn(`code exchange refused: ${res.status}`);
      throw new LoginFailed('failed');
    }
    const { id_token } = (await res.json()) as { id_token?: string };
    if (!id_token) throw new LoginFailed('failed');
    let c: DexClaims;
    try {
      ({ payload: c } = await jwtVerify<DexClaims>(id_token, keys, { issuer: meta.issuer, audience: this.config.DEX_CLIENT_ID, requiredClaims: ['exp', 'sub', 'nonce'] }));
    } catch (e) {
      this.log.warn(`identity token refused: ${(e as Error).message}`);
      throw new LoginFailed('failed');
    }
    if (c.nonce !== attempt.nonce) throw new LoginFailed('failed');
    // One company's identity provider can't vouch for another company's people, whatever address it claims.
    if (c.federated_claims?.connector_id !== org.connector || !c.federated_claims.user_id) throw new LoginFailed('wrong_company');
    if (!c.email || this.orgOf(c.email)?.id !== org.id) throw new LoginFailed('wrong_company');
    if (c.email_verified !== true) throw new LoginFailed('unverified');
    const name = (c.name || c.email.split('@')[0]).split(' ')[0].slice(0, 60);
    return { org: org.id, subject: c.federated_claims.user_id, email: c.email.toLowerCase(), name, builder: (c.groups ?? []).includes(BUILDERS), returnTo: attempt.return_to as string };
  }
}
