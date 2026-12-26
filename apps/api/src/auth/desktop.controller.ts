import { Body, Controller, Get, HttpCode, Inject, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { randomInt } from 'node:crypto';
import { z } from 'zod';
import type { DesktopAsk } from '@landhub/shared';
import { AuditService } from '../core/audit.service';
import { CONFIG, type Config } from '../core/config';
import { hashHex, randomId, sameText } from '../core/crypto';
import { DbService } from '../core/db.service';
import { HubError, notFound } from '../core/errors';
import { parse } from '../core/parse';
import { PeopleService } from './people.service';
import { cookieName, Public, readCookie, setCookie } from './session';

const ORG = 'local';
const ASK_MS = 120_000;
const POLL_MS = 20_000;
interface Ask extends DesktopAsk {
  browser: string;
  state: 'waiting' | 'allowed' | 'refused';
  at: number;
}

/**
 * Signing in without a company: the person at the computer is the one who can click in the app. The app proves itself with a
 * secret that only it and its hub know. Any other browser, such as the one an MCP client opens, has to be let in there.
 */
@Controller('auth')
export class DesktopController {
  private ask?: Ask;
  private wake: () => void = () => undefined;

  constructor(
    @Inject(CONFIG) private readonly config: Config,
    private readonly db: DbService,
    private readonly people: PeopleService,
    private readonly audit: AuditService,
  ) {}

  @Public()
  @Get('mode')
  mode() {
    return { desktop: this.config.desktop };
  }

  private app(req: Request) {
    const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
    if (!this.config.desktop) throw notFound();
    if (!token || !sameText(token, this.config.DESKTOP_SECRET)) throw new HubError(401, 'Only the app may do this.');
  }

  private async session(how: string) {
    await this.db.query(`insert into orgs (id, name) values ($1, 'This computer') on conflict (id) do nothing`, [ORG]);
    const user = await this.people.signedIn({ org: ORG, subject: 'owner', email: '', name: this.config.DESKTOP_USER.slice(0, 60) || 'You', builder: true });
    await this.db.org(ORG, (tx) => this.audit.write(tx, { org: ORG, actor: user.id, action: how, decision: 'allowed' }));
    return user;
  }

  // ---- for the app itself

  @Public()
  @Post('desktop/session')
  @HttpCode(200)
  async appSession(@Req() req: Request) {
    this.app(req);
    const user = await this.session('open the app');
    const hours = 24 * 30;
    return { name: cookieName(this.config.secure, 'hub_session'), token: await this.people.startSession(user.id, user.fresh, hours), seconds: hours * 3600 };
  }

  /** What the app has to show: a browser that wants in, and runs that wait for the person. Waits a while for news. */
  @Public()
  @Post('desktop/news')
  @HttpCode(200)
  async news(@Req() req: Request, @Body() body: unknown) {
    this.app(req);
    const { seen } = parse(z.object({ seen: z.array(z.string().max(60)).max(500) }), body);
    const read = async () => {
      const waiting = await this.db.org(ORG, async (tx) => (await tx.query<{ id: string; run: string; what: string; agent: string }>(`select id, root_run_id run, what, agent_id agent from approvals where state = 'pending' order by created_at limit 100`)).rows);
      return { ask: this.open() && { id: this.open()?.id, code: this.open()?.code }, waiting };
    };
    const fresh = (n: Awaited<ReturnType<typeof read>>) => !!n.ask || n.waiting.some((w) => !seen.includes(w.id));
    for (const until = Date.now() + POLL_MS; ; ) {
      const now = await read();
      if (fresh(now) || Date.now() >= until) return now;
      await new Promise<void>((done) => {
        const go = () => {
          clearTimeout(timer);
          this.db.changes.off('change', go);
          done();
        };
        const timer = setTimeout(go, until - Date.now());
        this.db.changes.once('change', go);
        this.wake = go;
        req.once('close', go);
      });
      if (req.destroyed && !req.complete) return now;
    }
  }

  @Public()
  @Post('desktop/ask/:id')
  @HttpCode(200)
  decide(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) {
    this.app(req);
    const { allow } = parse(z.object({ allow: z.boolean() }), body);
    const ask = this.open();
    if (ask?.id !== id) throw new HubError(410, 'That request has expired.');
    ask.state = allow ? 'allowed' : 'refused';
    return { ok: true };
  }

  // ---- for a browser

  private open() {
    return this.ask?.state === 'waiting' && Date.now() - this.ask.at < ASK_MS ? this.ask : undefined;
  }

  @Public()
  @Post('desktop/ask')
  @HttpCode(200)
  start(@Req() req: Request, @Res({ passthrough: true }) res: Response): DesktopAsk {
    if (!this.config.desktop) throw notFound();
    // Another site's page can't send this header, so it can't make the app ask anything.
    if (req.headers['x-hub-request'] !== '1') throw new HubError(403, 'This request did not come from the hub’s own site.');
    const mine = readCookie(req, 'hub_ask');
    const open = this.open();
    if (open && (!mine || open.browser !== hashHex(mine))) throw new HubError(409, 'Another browser is asking right now. Answer that one in the app first.');
    const browser = randomId('ask', 24);
    this.ask = { id: randomId('dq', 12), code: String(randomInt(1000, 10_000)), browser: hashHex(browser), state: 'waiting', at: Date.now() };
    setCookie(res, this.config.secure, 'hub_ask', browser, ASK_MS / 1000);
    this.wake();
    return { id: this.ask.id, code: this.ask.code };
  }

  @Public()
  @Get('desktop/ask/:id')
  async state(@Req() req: Request, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    const ask = this.ask;
    const mine = readCookie(req, 'hub_ask');
    if (!ask || ask.id !== id || !mine || ask.browser !== hashHex(mine)) throw new HubError(410, 'That request has expired. Ask again.');
    if (ask.state === 'waiting' && !this.open()) return { state: 'expired' };
    if (ask.state !== 'allowed') return { state: ask.state };
    this.ask = undefined;
    const user = await this.session('let a browser in');
    setCookie(res, this.config.secure, 'hub_session', await this.people.startSession(user.id, false), 8 * 3600);
    return { state: 'allowed' };
  }
}
