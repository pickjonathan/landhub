import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { EventEmitter } from 'node:events';
import pg from 'pg';
import { CONFIG, type Config } from './config';
import { MIGRATIONS } from './migrations';

export type Tx = Pick<pg.PoolClient, 'query'>;
const CHANNEL = 'hub_runs';
export interface RunChange {
  id: string;
  root: string;
  org: string;
  user: string;
  state: string;
}

@Injectable()
export class DbService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Db');
  private pool!: pg.Pool;
  private listener?: pg.Client;
  private closing = false;
  /** `change` (RunChange): a run changed, in this process or another. */
  readonly changes = new EventEmitter().setMaxListeners(0);

  constructor(@Inject(CONFIG) private readonly config: Config) {}

  async onModuleInit() {
    await this.migrate();
    const url = new URL(this.config.DATABASE_URL);
    url.username = 'hub_app';
    url.password = encodeURIComponent(this.config.DATABASE_APP_PASSWORD);
    this.pool = new pg.Pool({ connectionString: url.href, max: 20 });
    this.pool.on('error', (e) => this.log.warn(`idle connection: ${e.message}`));
    await this.listen(url.href);
  }

  async onModuleDestroy() {
    this.closing = true;
    await this.listener?.end().catch(() => undefined);
    await this.pool?.end();
  }

  private async migrate() {
    const client = new pg.Client({ connectionString: this.config.DATABASE_URL });
    await client.connect();
    try {
      await client.query(`select pg_advisory_lock(hashtext('landhub-migrations'))`);
      const role = await client.query(`select 1 from pg_roles where rolname = 'hub_app'`);
      const verb = role.rowCount ? 'alter' : 'create';
      await client.query(`${verb} role hub_app login nosuperuser nobypassrls password ${client.escapeLiteral(this.config.DATABASE_APP_PASSWORD)}`);
      await client.query(`create table if not exists hub_migrations (name text primary key, at timestamptz not null default now())`);
      const done = new Set((await client.query(`select name from hub_migrations`)).rows.map((r) => r.name));
      for (const m of MIGRATIONS.filter((m) => !done.has(m.name))) {
        await client.query('begin');
        try {
          await client.query(m.sql);
          await client.query(`insert into hub_migrations (name) values ($1)`, [m.name]);
          await client.query('commit');
          this.log.log(`migrated ${m.name}`);
        } catch (e) {
          await client.query('rollback');
          throw e;
        }
      }
    } finally {
      await client.end();
    }
  }

  private async listen(url: string) {
    const client = new pg.Client({ connectionString: url });
    client.on('notification', (n) => {
      if (n.channel === CHANNEL && n.payload) this.changes.emit('change', JSON.parse(n.payload) as RunChange);
    });
    client.on('error', (e) => this.log.warn(`listener: ${e.message}`));
    client.on('end', () => {
      if (!this.closing) setTimeout(() => this.listen(url).catch((e) => this.log.warn(`listener: ${e.message}`)), 1000);
    });
    await client.connect();
    await client.query(`listen ${CHANNEL}`);
    this.listener = client;
  }

  /** Tables without row-level security: people, sessions, sign-in, the agent registry. */
  async query<T extends pg.QueryResultRow = pg.QueryResultRow>(sql: string, args: unknown[] = []): Promise<T[]> {
    return (await this.pool.query<T>(sql, args)).rows;
  }

  /** Work inside one organisation: other organisations' rows don't exist here. */
  org<T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.transaction([`hub.org_id`, orgId], fn);
  }

  /** Work before an organisation is known (the queue, webhook intake, start-up). Never with a person's filter alone. */
  system<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.transaction([`hub.system`, 'on'], fn);
  }

  private async transaction<T>([name, value]: [string, string], fn: (tx: Tx) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      await client.query(`select set_config($1, $2, true)`, [name, value]);
      const out = await fn(client);
      await client.query('commit');
      return out;
    } catch (e) {
      await client.query('rollback').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }

  /** Tells every process that a run changed, once the transaction commits. */
  async notify(tx: Tx, run: { id: string; root_run_id: string; org_id: string; user_id: string; state: string }) {
    const change: RunChange = { id: run.id, root: run.root_run_id, org: run.org_id, user: run.user_id, state: run.state };
    await tx.query(`select pg_notify($1, $2)`, [CHANNEL, JSON.stringify(change)]);
  }
}
