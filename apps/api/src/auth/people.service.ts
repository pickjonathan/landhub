import { Inject, Injectable } from '@nestjs/common';
import { CONFIG, type Config } from '../core/config';
import { hashHex, randomId } from '../core/crypto';
import { DbService } from '../core/db.service';

export interface Person {
  id: string;
  name: string;
  email: string;
  orgId: string;
  orgName: string;
  builder: boolean;
  reviewer: boolean;
  buddy: number;
}

export const SESSION_HOURS = 8;

@Injectable()
export class PeopleService {
  constructor(
    @Inject(CONFIG) private readonly config: Config,
    private readonly db: DbService,
  ) {}

  private view(r: Record<string, string> & { builder: boolean; buddy: number }): Person {
    return { id: r.id, name: r.name, email: r.email, orgId: r.org_id, orgName: r.org_name, builder: r.builder, buddy: r.buddy, reviewer: this.config.HUB_REVIEWERS.has(r.email.toLowerCase()) };
  }

  async byId(id: string): Promise<Person | undefined> {
    const [r] = await this.db.query(`select u.*, o.name org_name from users u join orgs o on o.id = u.org_id where u.id = $1`, [id]);
    return r && this.view(r as never);
  }

  /** The person their company says this is: found by the company's own id for them, never by e-mail address. */
  async signedIn(p: { org: string; subject: string; email: string; name: string; builder: boolean }) {
    const [r] = await this.db.query<{ id: string; fresh: boolean }>(
      `insert into users (id, org_id, idp_subject, email, name, builder, last_login_at) values ($1,$2,$3,$4,$5,$6, now())
       on conflict (org_id, idp_subject) do update set email = excluded.email, name = excluded.name, builder = excluded.builder, last_login_at = now()
       returning id, (xmax = 0) fresh`,
      [randomId('user', 12), p.org, p.subject, p.email, p.name, p.builder],
    );
    return r;
  }

  async startSession(userId: string, firstVisit: boolean, hours = SESSION_HOURS) {
    const token = randomId('hs', 32);
    await this.db.query(`delete from web_sessions where expires_at < now()`);
    await this.db.query(`insert into web_sessions (token_hash, user_id, first_visit, expires_at) values ($1,$2,$3, now() + make_interval(hours => $4))`, [hashHex(token), userId, firstVisit, hours]);
    return token;
  }

  async bySession(token: string | undefined): Promise<{ person: Person; endsAt: Date; firstVisit: boolean } | undefined> {
    if (!token) return undefined;
    const [r] = await this.db.query(
      `select u.*, o.name org_name, s.expires_at, s.first_visit from web_sessions s join users u on u.id = s.user_id join orgs o on o.id = u.org_id where s.token_hash = $1 and s.expires_at > now()`,
      [hashHex(token)],
    );
    return r && { person: this.view(r as never), endsAt: r.expires_at, firstVisit: r.first_visit };
  }

  async endSession(token: string) {
    await this.db.query(`delete from web_sessions where token_hash = $1`, [hashHex(token)]);
  }

  /** Every browser and every MCP client. */
  async endEverything(userId: string) {
    await this.db.query(`delete from web_sessions where user_id = $1`, [userId]);
    await this.db.query(`delete from oidc_store where grant_id in (select id from oidc_store where kind = 'Grant' and account_id = $1)`, [userId]);
    await this.db.query(`delete from oidc_store where account_id = $1`, [userId]);
  }

  async setBuddy(userId: string, buddy: number) {
    await this.db.query(`update users set buddy = $2 where id = $1`, [userId, buddy]);
  }
}
