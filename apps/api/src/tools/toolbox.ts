import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { ProviderId } from '@landhub/shared';
import { CONFIG, type Config } from '../core/config';
import { HubError } from '../core/errors';
import { readLimited, safeFetch } from '../core/safe-fetch';

/** A problem the agent should hear about, in words. */
export class ToolError extends Error {}

export interface ToolCall {
  org: string;
  /** The person's own token for the tool's service. */
  token: string;
  /** The channel's name, if the agent gave its id. For the run's log. */
  place?: string;
}
export interface HubTool {
  description: string;
  schema: z.ZodObject;
  provider?: ProviderId;
  /** `text` goes to the agent, `note` in the run's log. */
  run(args: never, call: ToolCall): Promise<{ text: string; note: string }>;
}

const MAX_TEXT = 30_000;
const cut = (s: string, n = MAX_TEXT) => (s.length > n ? `${s.slice(0, n)}\n[cut off here]` : s);
const Repo = z.string().regex(/^[A-Za-z0-9][\w.-]*\/[\w.-]*[A-Za-z0-9_-][\w.-]*$/, 'must be owner/name').describe('owner/name');

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”' };
/** A page as readable text, with its links. */
export function htmlToText(html: string, base: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|svg|template|head)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<a\b[^>]*?\bhref\s*=\s*["']([^"'#][^"']*)["'][^>]*>([\s\S]*?)<\/a\s*>/gi, (_, href, label) => {
      const text = label.replace(/<[^>]*>/g, ' ').trim();
      const url = URL.canParse(href, base) ? new URL(href, base).href : '';
      return text && /^https?:/.test(url) ? ` ${text} (${url}) ` : ` ${text} `;
    })
    .replace(/<\/?(p|div|br|li|tr|h[1-6]|section|article|table|ul|ol|pre|blockquote)\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(#x?[0-9a-f]+|\w+);/gi, (all, e: string) => {
      if (!e.startsWith('#')) return ENTITIES[e.toLowerCase()] ?? all;
      const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ' ';
    })
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n[ \n]*/g, '\n')
    .trim();
}

/** The tools agents can be given. Each acts with the account of the person the run works for. */
@Injectable()
export class Toolbox {
  constructor(@Inject(CONFIG) private readonly config: Config) {}

  private async slack(method: string, token: string, params: Record<string, string>) {
    const res = await fetch(`${this.config.SLACK_API_URL}/${method}`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: new URLSearchParams(params), signal: AbortSignal.timeout(15_000) });
    if (res.status === 429) throw new ToolError('Slack asks to slow down. Try later.');
    const body = (await res.json()) as { ok: boolean; error?: string } & Record<string, never>;
    if (body.ok) return body as Record<string, unknown>;
    if (['invalid_auth', 'token_revoked', 'token_expired', 'account_inactive', 'not_authed'].includes(body.error ?? '')) throw new ToolError('Slack no longer accepts this person’s token. They need to connect Slack again.');
    throw new ToolError(`Slack refused: ${body.error}.`);
  }

  private async channelId(token: string, channel: string): Promise<string> {
    if (/^[CGD][A-Z0-9]{5,}$/.test(channel)) return channel;
    const name = channel.replace(/^#/, '');
    for (let cursor = '', page = 0; page < 10; page++) {
      const r = await this.slack('conversations.list', token, { types: 'public_channel,private_channel', exclude_archived: 'true', limit: '200', ...(cursor && { cursor }) });
      const hit = (r.channels as { id: string; name: string }[]).find((c) => c.name === name);
      if (hit) return hit.id;
      cursor = (r.response_metadata as { next_cursor?: string })?.next_cursor ?? '';
      if (!cursor) break;
    }
    throw new ToolError(`There is no channel ${channel} this person can see.`);
  }

  private async github(token: string, path: string, init: { method?: string; body?: unknown; accept?: string } = {}) {
    const res = await fetch(`${this.config.GITHUB_API_URL}${path}`, {
      method: init.method ?? 'GET',
      headers: { authorization: `Bearer ${token}`, accept: init.accept ?? 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'multi-agent-hub', ...(init.body ? { 'content-type': 'application/json' } : {}) },
      body: init.body ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 401) throw new ToolError('GitHub no longer accepts this person’s token. They need to connect GitHub again.');
    if (res.status === 403 || res.status === 429) throw new ToolError('GitHub refused: this person’s token may not do that, or asked too often.');
    if (res.status === 404) throw new ToolError('GitHub has nothing there that this person can see.');
    if (!res.ok) throw new ToolError(`GitHub answered ${res.status}.`);
    return res;
  }

  readonly tools: Record<string, HubTool> = {
    web_read: {
      description: 'Read one public web page as text, with its links. This is not a search engine: give a full address.',
      schema: z.strictObject({ url: z.url().max(2000).describe('http:// or https:// address') }),
      run: async ({ url }: { url: string }) => {
        const res = await safeFetch(url, { allowHttp: true, redirects: 5, headers: { accept: 'text/html,text/plain,application/json;q=0.9,*/*;q=0.1', 'user-agent': 'multi-agent-hub' }, signal: AbortSignal.timeout(20_000) });
        const type = res.headers.get('content-type') ?? '';
        if (res.status >= 400) throw new ToolError(`${new URL(url).host} answered ${res.status}.`);
        if (!/text\/|json|xml/.test(type)) throw new ToolError(`This address holds ${type || 'something'} that can’t be read as text.`);
        const raw = await readLimited(res, 2_000_000, true);
        return { text: cut(/html/.test(type) ? htmlToText(raw, url) : raw), note: `Read ${url}` };
      },
    },
    slack_read: {
      description: 'Read the latest messages of a Slack channel the person can see.',
      schema: z.strictObject({ channel: z.string().max(100).describe('#name or channel id'), limit: z.number().int().min(1).max(100).optional() }),
      provider: 'slack',
      run: async ({ channel, limit = 30 }: { channel: string; limit?: number }, { token, place = channel }) => {
        const r = await this.slack('conversations.history', token, { channel: await this.channelId(token, channel), limit: String(limit) });
        const messages = r.messages as { user?: string; username?: string; text?: string; ts: string }[];
        return { text: cut(messages.map((m) => `[${m.ts}] ${m.user ?? m.username ?? 'app'}: ${m.text ?? ''}`).join('\n') || 'No messages.'), note: `Read ${messages.length} messages in ${place}` };
      },
    },
    slack_post: {
      description: 'Post one message to a Slack channel as the person. Pass thread_ts to answer in a thread. Slack has its own formatting: *bold* with one star, _italic_, `code`, and <https://address|label> for links. It shows Markdown such as **bold**, # headings and tables as typed, so don\'t use it.',
      schema: z.strictObject({ channel: z.string().max(100).describe('#name or channel id'), text: z.string().min(1).max(4000), thread_ts: z.string().max(40).optional() }),
      provider: 'slack',
      run: async ({ channel, text, thread_ts }: { channel: string; text: string; thread_ts?: string }, { token, place = channel }) => {
        await this.slack('chat.postMessage', token, { channel, text, ...(thread_ts && { thread_ts }) });
        return { text: `Posted to ${channel}.`, note: `Posted to ${place}: “${cut(text, 300)}”` };
      },
    },
    repo_list_pulls: {
      description: 'List pull requests of a repository, newest first.',
      schema: z.strictObject({ repo: Repo, state: z.enum(['open', 'closed', 'all']).optional() }),
      provider: 'github',
      run: async ({ repo, state = 'open' }: { repo: string; state?: string }, { token }) => {
        const pulls = (await (await this.github(token, `/repos/${repo}/pulls?state=${state}&per_page=50&sort=updated&direction=desc`)).json()) as { number: number; title: string; state: string; merged_at?: string; user?: { login: string }; updated_at?: string }[];
        return { text: cut(pulls.map((p) => `#${p.number} ${p.title} (${p.merged_at ? `merged ${p.merged_at}` : p.state}, by ${p.user?.login})`).join('\n') || 'None.'), note: `Listed ${pulls.length} pull requests in ${repo}` };
      },
    },
    repo_read_pull: {
      description: 'Read a pull request: its description, state and changed files with their diffs.',
      schema: z.strictObject({ repo: Repo, number: z.number().int().positive() }),
      provider: 'github',
      run: async ({ repo, number }: { repo: string; number: number }, { token }) => {
        const [p, files] = (await Promise.all([this.github(token, `/repos/${repo}/pulls/${number}`), this.github(token, `/repos/${repo}/pulls/${number}/files?per_page=100`)].map(async (r) => (await r).json()))) as [
          { title: string; body?: string; state: string; merged?: boolean; draft?: boolean; user?: { login: string }; head: { ref: string }; base: { ref: string } },
          { filename: string; status: string; additions: number; deletions: number; patch?: string }[],
        ];
        const head = `#${number} ${p.title}\nBy ${p.user?.login}; ${p.merged ? 'merged' : p.state}${p.draft ? ', draft' : ''}; ${p.head.ref} into ${p.base.ref}\n\n${p.body ?? ''}`;
        return { text: cut(`${head}\n\n${files.map((f) => `=== ${f.filename} (${f.status}, +${f.additions} -${f.deletions})\n${f.patch ?? '[no text diff]'}`).join('\n')}`), note: `Read pull request ${number} in ${repo}: ${files.length} file${files.length === 1 ? '' : 's'} changed` };
      },
    },
    repo_read_file: {
      description: 'Read one file of a repository.',
      schema: z.strictObject({ repo: Repo, path: z.string().min(1).max(500), ref: z.string().max(200).optional().describe('branch, tag or commit') }),
      provider: 'github',
      run: async ({ repo, path, ref }: { repo: string; path: string; ref?: string }, { token }) => {
        const parts = path.split('/').filter(Boolean);
        if (parts.some((s) => s === '.' || s === '..')) throw new ToolError('Give the path from the top of the repository.');
        const res = await this.github(token, `/repos/${repo}/contents/${parts.map(encodeURIComponent).join('/')}${ref ? `?ref=${encodeURIComponent(ref)}` : ''}`, { accept: 'application/vnd.github.raw+json' });
        return { text: cut(await readLimited(res as never, 1_000_000, true)), note: `Read ${path} in ${repo}` };
      },
    },
    repo_comment: {
      description: 'Leave one comment on a pull request as the person.',
      schema: z.strictObject({ repo: Repo, number: z.number().int().positive(), body: z.string().min(1).max(20_000) }),
      provider: 'github',
      run: async ({ repo, number, body }: { repo: string; number: number; body: string }, { token }) => {
        const r = (await (await this.github(token, `/repos/${repo}/issues/${number}/comments`, { method: 'POST', body: { body } })).json()) as { html_url?: string };
        return { text: `Comment left: ${r.html_url}`, note: `Commented on pull request ${number} in ${repo}` };
      },
    },
    metrics_query: {
      description: 'Query metrics with PromQL over a time range.',
      schema: z.strictObject({ query: z.string().min(1).max(2000), start: z.iso.datetime(), end: z.iso.datetime(), step_seconds: z.number().int().min(15).max(86_400).optional() }),
      run: async ({ query, start, end, step_seconds = 60 }: { query: string; start: string; end: string; step_seconds?: number }, { org }) => {
        if (!this.config.METRICS_URL || this.config.METRICS_ORG !== org) throw new ToolError('No metrics are connected for this company.');
        const res = await fetch(`${this.config.METRICS_URL}/api/v1/query_range?${new URLSearchParams({ query, start, end, step: String(step_seconds) })}`, { signal: AbortSignal.timeout(20_000) });
        const body = (await res.json()) as { status: string; error?: string; data?: { result: { metric: Record<string, string>; values: [number, string][] }[] } };
        if (body.status !== 'success') throw new ToolError(`The metrics server refused the query: ${body.error}`);
        const series = body.data?.result ?? [];
        return { text: cut(series.map((s) => `${JSON.stringify(s.metric)}\n${s.values.map(([t, v]) => `${new Date(t * 1000).toISOString()} ${v}`).join('\n')}`).join('\n\n') || 'No data.'), note: `Read ${series.length} metric series` };
      },
    },
  };
}
export const isToolProblem = (e: unknown): e is Error => e instanceof ToolError || e instanceof HubError;
