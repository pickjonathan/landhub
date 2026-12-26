import { Inject, Injectable } from '@nestjs/common';
import { calculateJwkThumbprint, createLocalJWKSet, exportJWK, generateKeyPair, importJWK, type JSONWebKeySet, type JWK, type JWTPayload, jwtVerify, SignJWT } from 'jose';
import { CONFIG, type Config } from '../core/config';
import { Vault } from '../core/crypto';
import { DbService } from '../core/db.service';

export interface RunClaims extends JWTPayload {
  sub: string;
  org: string;
  act: { sub: string };
  run_id: string;
  scope: string;
}

const RUN_TYP = 'run+jwt';

/**
 * The hub's two signing keys, made on first start and kept encrypted: `oauth` for MCP clients' tokens, `run` for the token
 * an agent gets for one run. Different keys, types and audiences, so neither passes for the other.
 */
@Injectable()
export class KeysService {
  readonly vault: Vault;
  private ready?: Promise<{ oauth: JWK; run: JWK }>;

  constructor(
    @Inject(CONFIG) private readonly config: Config,
    private readonly db: DbService,
  ) {
    this.vault = new Vault(Buffer.from(config.HUB_MASTER_KEY, 'base64'));
  }

  private load() {
    return (this.ready ??= (async () => ({ oauth: await this.key('oauth'), run: await this.key('run') }))());
  }

  private async key(id: string): Promise<JWK> {
    const { privateKey } = await generateKeyPair('ES256', { extractable: true });
    const fresh = { ...(await exportJWK(privateKey)), alg: 'ES256', use: 'sig' } as JWK;
    fresh.kid = await calculateJwkThumbprint(fresh);
    await this.db.query(`insert into hub_keys (id, sealed) values ($1, $2) on conflict do nothing`, [id, this.vault.seal(JSON.stringify(fresh), `key:${id}`)]);
    const [row] = await this.db.query<{ sealed: string }>(`select sealed from hub_keys where id = $1`, [id]);
    return JSON.parse(this.vault.open(row.sealed, `key:${id}`));
  }

  async oauthPrivate() {
    return (await this.load()).oauth;
  }

  private static publicOf({ kty, crv, x, y, kid, alg, use }: JWK): JWK {
    return { kty, crv, x, y, kid, alg, use } as JWK;
  }

  /** What a partner's agent checks run tokens with. */
  async runJwks(): Promise<JSONWebKeySet> {
    return { keys: [KeysService.publicOf((await this.load()).run)] };
  }

  async verifyClientToken(token: string) {
    const jwks = createLocalJWKSet({ keys: [KeysService.publicOf((await this.load()).oauth)] });
    const { payload } = await jwtVerify(token, jwks, { issuer: this.config.origin, audience: this.config.mcpResource, typ: 'at+jwt', algorithms: ['ES256'], requiredClaims: ['exp', 'sub'] });
    return payload;
  }

  /** The user stays the subject, the agent is the actor (RFC 8693's shape), for one run and one audience. */
  async mintRunToken(c: { user: string; org: string; agent: string; run: string; scope: string; audience: string; seconds: number }) {
    const { run } = await this.load();
    return new SignJWT({ org: c.org, act: { sub: `agent_${c.agent}` }, run_id: c.run, scope: c.scope })
      .setProtectedHeader({ alg: 'ES256', typ: RUN_TYP, kid: run.kid })
      .setIssuer(this.config.origin)
      .setSubject(c.user)
      .setAudience(c.audience)
      .setIssuedAt()
      .setExpirationTime(`${Math.max(30, Math.ceil(c.seconds))}s`)
      .sign(await importJWK(run, 'ES256'));
  }

  async verifyRunToken(token: string): Promise<RunClaims> {
    const { payload } = await jwtVerify<RunClaims>(token, createLocalJWKSet(await this.runJwks()), {
      issuer: this.config.origin,
      audience: this.config.toolsAudience,
      typ: RUN_TYP,
      algorithms: ['ES256'],
      requiredClaims: ['exp', 'sub', 'org', 'act', 'run_id'],
    });
    return payload;
  }
}
