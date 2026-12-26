import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { ClientView, ConsentView, Me, OrgLookup } from '@landhub/shared';
import { AuditService } from '../core/audit.service';
import { CONFIG, type Config } from '../core/config';
import { sameText } from '../core/crypto';
import { DbService } from '../core/db.service';
import { HubError } from '../core/errors';
import { parse } from '../core/parse';
import { DexService, LoginFailed } from './dex.service';
import { KeysService } from './keys.service';
import { OAuthService } from './oauth.service';
import { PeopleService, type Person, SESSION_HOURS } from './people.service';
import { cookieName, dropCookie, type HubRequest, Public, readCookie, setCookie, Who } from './session';
import { RunsService } from '../runs/runs.service';

/** Only a path on this site: never another host. */
export function safeReturn(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.startsWith('/') || raw.length > 500 || !/^[\x20-\x5b\x5d-\x7e]+$/.test(raw)) return '/welcome';
  const url = new URL(raw, 'http://hub.invalid');
  return url.host === 'hub.invalid' && !url.pathname.startsWith('//') ? url.pathname + url.search + url.hash : '/welcome';
}

@Controller()
export class AuthController {
  constructor(
    @Inject(CONFIG) private readonly config: Config,
    private readonly db: DbService,
    private readonly dex: DexService,
    private readonly people: PeopleService,
    private readonly oauth: OAuthService,
    private readonly keys: KeysService,
    private readonly audit: AuditService,
    private readonly runs: RunsService,
  ) {}

  @Public()
  @Get('auth/lookup')
  lookup(@Query('email') email = ''): OrgLookup {
    const org = this.dex.orgOf(String(email));
    if (!org) throw new HubError(404, 'This company isn’t set up for this hub. Ask whoever invited you to add it.');
    return { org: org.id, name: org.name };
  }

  @Public()
  @Get('auth/login')
  async login(@Query('email') email: unknown, @Query('return') back: unknown, @Res() res: Response) {
    try {
      const { url, browser } = await this.dex.begin(String(email ?? ''), safeReturn(back));
      setCookie(res, this.config.secure, 'hub_login', browser, 600);
      res.redirect(302, url);
    } catch (e) {
      this.failed(res, e);
    }
  }

  @Public()
  @Get('auth/callback')
  async callback(@Req() req: Request, @Query() q: Record<string, unknown>, @Res() res: Response) {
    const text = (v: unknown) => (typeof v === 'string' ? v : undefined);
    try {
      const who = await this.dex.finish({ state: text(q.state), code: text(q.code), error: text(q.error) }, readCookie(req, cookieName(this.config.secure, 'hub_login')));
      const user = await this.people.signedIn(who);
      dropCookie(res, this.config.secure, 'hub_login');
      setCookie(res, this.config.secure, 'hub_session', await this.people.startSession(user.id, user.fresh), SESSION_HOURS * 3600);
      await this.db.org(who.org, (tx) => this.audit.write(tx, { org: who.org, actor: user.id, action: 'sign in', decision: 'allowed' }));
      res.redirect(302, who.returnTo);
    } catch (e) {
      this.failed(res, e);
    }
  }

  private failed(res: Response, e: unknown) {
    if (!(e instanceof LoginFailed)) console.error(e);
    res.redirect(302, `/login?error=${e instanceof LoginFailed ? e.code : 'failed'}`);
  }

  @Post('auth/logout')
  @HttpCode(200)
  async logout(@Req() req: HubRequest, @Who() me: Person, @Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    const { everywhere } = parse(z.object({ everywhere: z.boolean().default(false) }), body);
    if (everywhere) {
      await this.people.endEverything(me.id);
      await this.runs.cancelAll(me, 'You signed out everywhere.');
    } else if (req.session) await this.people.endSession(req.session.token);
    dropCookie(res, this.config.secure, 'hub_session');
    await this.db.org(me.orgId, (tx) => this.audit.write(tx, { org: me.orgId, actor: me.id, action: everywhere ? 'sign out everywhere' : 'sign out', decision: 'allowed' }));
    return { ok: true, idpLogoutUrl: this.config.orgs.find((o) => o.id === me.orgId)?.idpLogoutUrl };
  }

  @Get('v1/me')
  me(@Req() req: HubRequest, @Who() me: Person): Me {
    return {
      id: me.id,
      name: me.name,
      email: me.email,
      org: { id: me.orgId, name: me.orgName },
      builder: me.builder,
      reviewer: me.reviewer,
      buddy: me.buddy,
      firstVisit: req.session?.firstVisit ?? false,
      sessionEndsAt: (req.session?.endsAt ?? new Date()).toISOString(),
      ...(this.config.desktop && { desktop: true }),
    };
  }

  @Put('v1/me/buddy')
  async buddy(@Who() me: Person, @Body() body: unknown) {
    const { buddy } = parse(z.object({ buddy: z.number().int().min(0).max(20) }), body);
    await this.people.setBuddy(me.id, buddy);
    return { buddy };
  }

  // ---- an MCP client's sign-in

  /**
   * oidc-provider sends the browser here with its own cookies, which prove it is the browser the sign-in started in. The hub
   * notes that in a cookie of its own before showing the consent page: otherwise a person could be sent the address of
   * someone else's sign-in, and approve that person's client.
   */
  @Public()
  @Get('oauth/interaction/:uid')
  async interaction(@Param('uid') uid: string, @Req() req: Request, @Res() res: Response) {
    const details = await this.oauth.provider.interactionDetails(req, res).catch(() => undefined);
    if (details?.uid !== uid) throw new HubError(410, 'This request has expired, or it started in another browser. Start it again from your MCP client.');
    setCookie(res, this.config.secure, 'hub_consent', this.consentMac(uid), 900);
    res.redirect(302, `/connect/${encodeURIComponent(uid)}`);
  }

  private consentMac(uid: string) {
    return this.keys.vault.mac('consent', uid);
  }
  private sameBrowser(req: Request, uid: string) {
    const cookie = readCookie(req, cookieName(this.config.secure, 'hub_consent'));
    if (!cookie || !sameText(cookie, this.consentMac(uid))) throw new HubError(403, 'This request started in another browser. Start it again from your own MCP client.');
  }

  @Get('v1/consent/:uid')
  consent(@Param('uid') uid: string, @Req() req: Request, @Who() me: Person): Promise<ConsentView> {
    this.sameBrowser(req, uid);
    return this.oauth.consentView(uid, me);
  }

  @Post('v1/consent/:uid')
  @HttpCode(200)
  async decide(@Param('uid') uid: string, @Req() req: Request, @Who() me: Person, @Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    this.sameBrowser(req, uid);
    const { allow } = parse(z.object({ allow: z.boolean() }), body);
    const view = await this.oauth.consentView(uid, me);
    const redirect = await this.oauth.decide(uid, me, allow);
    dropCookie(res, this.config.secure, 'hub_consent');
    await this.db.org(me.orgId, (tx) => this.audit.write(tx, { org: me.orgId, actor: me.id, action: `connect client ${view.client.name}: ${view.scopes.map((s) => s.id).join(' ')}`, decision: allow ? 'allowed' : 'declined' }));
    return { redirect };
  }

  @Get('v1/clients')
  clients(@Who() me: Person): Promise<ClientView[]> {
    return this.oauth.clientsOf(me);
  }

  @Delete('v1/clients/:id')
  async disconnect(@Who() me: Person, @Param('id') id: string) {
    await this.oauth.disconnect(me, id);
    await this.db.org(me.orgId, (tx) => this.audit.write(tx, { org: me.orgId, actor: me.id, action: 'disconnect client', decision: 'allowed' }));
    return { ok: true };
  }

  @Public()
  @Get('.well-known/agent-jwks.json')
  agentKeys() {
    return this.keys.runJwks();
  }
}
