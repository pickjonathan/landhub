import { Inject, Injectable } from '@nestjs/common';
import { CONFIG, type Config } from '../core/config';
import { ConnectionsService } from './connections.service';

type Owner = { org_id: string; user_id: string };
type Json = Record<string, unknown>;
const KEEP_MS = 600_000;

/** What people call the channels and people that Slack's events and agents name by id. Asked with the person's own account; undefined if that isn't possible. */
@Injectable()
export class SlackNames {
  private readonly known = new Map<string, { name: string; until: number }>();
  constructor(
    @Inject(CONFIG) private readonly config: Config,
    private readonly connections: ConnectionsService,
  ) {}

  /** “launch”, without the #. */
  async channel(o: Owner, id: string): Promise<string | undefined> {
    if (!/^[CG][A-Z0-9]{2,}$/.test(id)) return undefined;
    return this.ask(o, id, 'conversations.info', { channel: id }, (r) => (r.channel as Json | undefined)?.name);
  }

  async person(o: Owner, id: string): Promise<string | undefined> {
    if (!/^[UW][A-Z0-9]{2,}$/.test(id)) return undefined;
    return this.ask(o, id, 'users.info', { user: id }, (r) => {
      const u = (r.user ?? {}) as Json;
      const p = (u.profile ?? {}) as Json;
      return p.display_name || p.real_name || u.real_name || u.name;
    });
  }

  /** How to write the channel of a tool call for a person, if the call has it as an id. */
  async place(o: Owner, tool: string, args: Json): Promise<string | undefined> {
    const name = tool.startsWith('slack_') && typeof args.channel === 'string' ? await this.channel(o, args.channel) : undefined;
    return name && `#${name}`;
  }

  private async ask(o: Owner, id: string, method: string, params: Record<string, string>, read: (r: Json) => unknown): Promise<string | undefined> {
    const key = `${o.user_id}:${id}`;
    const hit = this.known.get(key);
    if (hit && hit.until > Date.now()) return hit.name;
    // A name is never worth failing for: without one, the id is shown.
    try {
      const token = await this.connections.token(o.org_id, o.user_id, 'slack');
      if (!token) return undefined;
      const res = await fetch(`${this.config.SLACK_API_URL}/${method}`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: new URLSearchParams(params), signal: AbortSignal.timeout(2000) });
      const r = (await res.json()) as Json;
      const name = r.ok ? read(r) : undefined;
      if (typeof name !== 'string' || !name) return undefined;
      if (this.known.size > 5000) this.known.clear();
      this.known.set(key, { name: name.slice(0, 100), until: Date.now() + KEEP_MS });
      return name.slice(0, 100);
    } catch {
      return undefined;
    }
  }
}
