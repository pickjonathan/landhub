import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import type { AuditRow } from '@landhub/shared';
import { canonical, hashHex } from './crypto';
import { DbService, type Tx } from './db.service';

export interface AuditEntry {
  org: string;
  actor: string;
  onBehalfOf?: string;
  action: string;
  decision: string;
  runId?: string;
}

const GENESIS = 'genesis';
const hashOf = (prev: string, row: Record<string, unknown>) => hashHex(prev + canonical(row));

/** Who did what, for whom, and what was decided: one hash chain per organisation. */
@Injectable()
export class AuditService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('Audit');
  private timer?: NodeJS.Timeout;
  constructor(private readonly db: DbService) {}

  onApplicationBootstrap() {
    const check = () => void this.verifyAll().catch((e) => this.log.error(e));
    this.timer = setInterval(check, 24 * 3_600_000);
    check();
  }
  onModuleDestroy() {
    clearInterval(this.timer);
  }

  /** At start and daily: says loudly when someone changed the log behind the hub's back. */
  private async verifyAll() {
    for (const { id } of await this.db.query<{ id: string }>(`select id from orgs`)) {
      const bad = await this.db.org(id, (tx) => this.verify(tx, id));
      if (bad !== undefined) this.log.error(`the audit log of ${id} was changed outside the hub, from row ${bad} on`);
    }
  }

  /** Adds a row in the caller's transaction, so what happened and its record are saved together or not at all. */
  async write(tx: Tx, e: AuditEntry) {
    await tx.query(`select pg_advisory_xact_lock(hashtext('audit:' || $1))`, [e.org]);
    const last = (await tx.query(`select seq, hash from audit where org_id = $1 order by seq desc limit 1`, [e.org])).rows[0];
    const seq = Number(last?.seq ?? 0) + 1;
    const prev = last?.hash ?? GENESIS;
    const at = new Date();
    const row = { org: e.org, seq, at: at.toISOString(), run: e.runId ?? null, actor: e.actor, on_behalf_of: e.onBehalfOf ?? null, action: e.action, decision: e.decision };
    await tx.query(
      `insert into audit (org_id, seq, at, run_id, actor, on_behalf_of, action, decision, prev_hash, hash) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [e.org, seq, at, e.runId ?? null, e.actor, e.onBehalfOf ?? null, e.action, e.decision, prev, hashOf(prev, row)],
    );
  }

  async forRun(tx: Tx, runIds: string[]): Promise<AuditRow[]> {
    const { rows } = await tx.query(`select * from audit where run_id = any($1) order by seq`, [runIds]);
    return rows.map((r) => ({
      seq: Number(r.seq),
      at: r.at.toISOString(),
      actor: r.actor,
      ...(r.on_behalf_of && { onBehalfOf: r.on_behalf_of }),
      action: r.action,
      decision: r.decision,
      hash: r.hash,
      prevHash: r.prev_hash,
    }));
  }

  /** The first row that was changed, removed or added outside the hub; none when the chain is whole. */
  async verify(tx: Tx, org: string): Promise<number | undefined> {
    const { rows } = await tx.query(`select * from audit where org_id = $1 order by seq`, [org]);
    let prev = GENESIS;
    for (const [i, r] of rows.entries()) {
      const row = { org: r.org_id, seq: Number(r.seq), at: r.at.toISOString(), run: r.run_id, actor: r.actor, on_behalf_of: r.on_behalf_of, action: r.action, decision: r.decision };
      if (Number(r.seq) !== i + 1 || r.prev_hash !== prev || r.hash !== hashOf(prev, row)) return i + 1;
      prev = r.hash;
    }
    return undefined;
  }
}
