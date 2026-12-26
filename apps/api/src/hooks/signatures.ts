import { createHmac } from 'node:crypto';
import type { HookProvider } from '@landhub/shared';
import { sameText } from '../core/crypto';

export type Headers = Record<string, string | string[] | undefined>;
const WINDOW_S = 300;
const one = (h: Headers, name: string) => (typeof h[name] === 'string' ? (h[name] as string) : '');
const recent = (seconds: string, now: number) => /^\d{1,12}$/.test(seconds) && Math.abs(now / 1000 - Number(seconds)) <= WINDOW_S;

/** Whether the sender knows the webhook's secret: checked over the exact bytes that came in, in each service's own way. */
export function signed(provider: HookProvider, secret: string, h: Headers, raw: Buffer, now = Date.now()): boolean {
  const hmac = (key: string | Buffer, ...parts: (string | Buffer)[]) => parts.reduce((m, p) => m.update(p), createHmac('sha256', key));
  if (provider === 'slack') {
    const at = one(h, 'x-slack-request-timestamp');
    return recent(at, now) && sameText(one(h, 'x-slack-signature'), `v0=${hmac(secret, `v0:${at}:`, raw).digest('hex')}`);
  }
  if (provider === 'github') return sameText(one(h, 'x-hub-signature-256'), `sha256=${hmac(secret, raw).digest('hex')}`);
  // Standard Webhooks: several signatures may be sent while a secret is being changed.
  const id = one(h, 'webhook-id');
  const at = one(h, 'webhook-timestamp');
  if (!id || !recent(at, now)) return false;
  const want = `v1,${hmac(Buffer.from(secret.replace(/^whsec_/, ''), 'base64'), `${id}.${at}.`, raw).digest('base64')}`;
  return one(h, 'webhook-signature').split(' ').slice(0, 10).some((s) => sameText(s, want));
}

export interface HookEvent {
  /** Unique per delivery from this service: the same event sent twice starts one run. */
  id: string;
  type: string;
  from: string;
  /** A Slack channel id, a repository, or what the sender calls it. */
  where: string;
  text: string;
  /** For Slack: where an answer belongs. */
  thread?: string;
}
type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown, max = 15_000) => (typeof v === 'string' ? v.slice(0, max) : '');

/** What came in, in one shape. A string says why it is not something to act on. */
export function readEvent(provider: HookProvider, h: Headers, body: Json): HookEvent | string {
  if (provider === 'slack') {
    const e = obj(body.event);
    if (body.type !== 'event_callback') return 'Not an event.';
    // An agent's own posts come back as events: answering them would go on for ever.
    if (e.bot_id || (e.subtype && e.subtype !== 'file_share')) return 'Written by an app, or not a new message.';
    const text = str(e.text).replace(/^\s*<@[A-Z0-9]+>\s*/, '').trim();
    if (!text || !str(body.event_id)) return 'No text.';
    return { id: str(body.event_id, 200), type: str(e.type, 100), from: str(e.user, 100) || 'someone', where: str(e.channel, 100), text, thread: str(e.thread_ts, 40) || str(e.ts, 40) };
  }
  if (provider === 'github') {
    const event = one(h, 'x-github-event');
    const id = one(h, 'x-github-delivery');
    if (event === 'ping' || !event || !id) return 'Nothing to do.';
    const sender = obj(body.sender);
    if (sender.type === 'Bot') return 'Done by an app.';
    const type = body.action ? `${event}.${str(body.action, 60)}` : event;
    const repo = str(obj(body.repository).full_name, 200);
    const about = [obj(body.comment), obj(body.review), obj(body.pull_request), obj(body.issue), obj(body.release), obj(body.head_commit)].filter((o) => Object.keys(o).length);
    const subject = obj(body.pull_request).number ? `Pull request ${obj(body.pull_request).number}` : obj(body.issue).number ? `Issue ${obj(body.issue).number}` : type;
    const title = str(obj(body.pull_request).title ?? obj(body.issue).title ?? obj(body.release).name, 300);
    const words = str(about[0]?.body ?? about[0]?.message, 8000);
    return { id: id.slice(0, 200), type, from: str(sender.login, 100) || 'someone', where: repo, text: [`${subject} in ${repo}${title ? `: ${title}` : ''} (${type})`, str(about[0]?.html_url ?? about[0]?.url, 500), words].filter(Boolean).join('\n\n') };
  }
  const text = str(body.text) || str(body.message) || JSON.stringify(body, null, 1).slice(0, 15_000);
  return { id: one(h, 'webhook-id').slice(0, 200), type: str(body.type, 100) || 'event', from: str(body.from, 100) || 'a service', where: str(body.where, 100) || 'a webhook', text };
}

const plain = (s: string) => s.trim().replace(/^#/, '').toLowerCase();
/** Empty lists let everything through. `names` are all names the place goes by. */
export const passes = (f: { channels: string[]; events: string[] }, e: Pick<HookEvent, 'type'>, names: string[]) =>
  (!f.channels.length || names.some((n) => f.channels.map(plain).includes(plain(n)))) && (!f.events.length || f.events.some((t) => t === e.type || e.type.startsWith(`${t}.`)));
