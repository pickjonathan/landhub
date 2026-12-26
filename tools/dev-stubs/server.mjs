#!/usr/bin/env node
/**
 * Stand-ins for local development and the end-to-end tests, so the hub runs without any account or API key:
 *
 *   /v1/chat/completions   a scripted "model" (OpenAI's API): it picks tools by simple rules. It is not intelligent.
 *   /slack/api/*           a Slack that keeps messages in memory
 *   /github/*              a GitHub with one pull request
 *   GET /sent              everything that was posted, for tests and for looking
 *
 * Never deploy it: it accepts any credential that looks like a development one.
 */
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

const sent = [];
const channels = new Map([['C0LAUNCH', { name: 'launch', messages: [{ user: 'U0THEO', text: 'Are we still good for Tuesday?', ts: '1.1' }] }], ['C0SUPPORT', { name: 'support', messages: [{ user: 'U0NOA', text: 'I was charged twice this month, please help.', ts: '2.1' }] }]]);
const pull = { number: 318, title: 'Cap checkout retries at three', state: 'open', merged: false, user: { login: 'priya' }, body: 'Stops retry storms.', additions: 42, deletions: 9, changed_files: 3, html_url: 'https://github.example/acme/shop/pull/318', head: { ref: 'retry-cap' }, base: { ref: 'main' } };

const text = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => p.text ?? '').join('') : '');

/** The scripted model: which tool to call next, or the final words. */
export function decide({ messages, tools = [] }) {
  const has = (n) => tools.some((t) => t.function?.name === n);
  const lastUser = messages.findLastIndex((m) => m.role === 'user');
  const said = text(messages[lastUser]?.content);
  const result = /<result>\n([\s\S]*?)\n<\/result>/.exec(said)?.[1];
  if (result) return { say: `My helper is done. ${result.slice(0, 500)}` };
  const task = /<message>\n?([\s\S]*?)\n?<\/message>/.exec(said)?.[1] ?? said;
  const results = messages.slice(lastUser + 1).filter((m) => m.role === 'tool');
  const called = messages.slice(lastUser + 1).flatMap((m) => m.tool_calls ?? []).map((c) => c.function.name);
  const fresh = (n) => has(n) && !called.includes(n);
  const helpers = [...(/Helpers you may ask:\n([\s\S]*?)\n\n/.exec(said)?.[1] ?? '').matchAll(/^- ([a-z0-9-]+): (.*)$/gm)].map((m) => ({ id: m[1], about: m[2] }));
  // For tests: "ask <agent> to …" names a helper outright, also one that isn't offered.
  const named = /\bask ([a-z0-9-]+) to (.+)/is.exec(task);
  if (named && fresh('choose_helper')) return { tool: 'choose_helper', args: { choice: named[1], reasons: [{ id: named[1], why: 'I was told to.' }], task: named[2] } };
  if (helpers.length && fresh('choose_helper')) {
    const wants = (h) => (/pull request|code|merge|deploy/i.test(task) && /pull request|code/i.test(h.about)) || (/compare|research|find out/i.test(task) && /source|page|web/i.test(h.about));
    const pick = helpers.find(wants);
    return { tool: 'choose_helper', args: { choice: pick?.id ?? 'self', reasons: [{ id: 'self', why: pick ? 'I would be guessing on this one.' : 'I can answer this alone.' }, ...helpers.map((h) => ({ id: h.id, why: h === pick ? 'The answer depends on what it can read.' : 'Not needed for this message.' }))], task: pick ? `Answer this from what you can read: ${task}` : '' } };
  }
  const pr = /(?:pull request|pr)\s*#?(\d+)/i.exec(task)?.[1];
  if (pr && fresh('repo_read_pull')) return { tool: 'repo_read_pull', args: { repo: /\b([\w.-]+\/[\w.-]+)\b/.exec(task)?.[1] ?? 'acme/shop', number: Number(pr) } };
  const url = /https?:\/\/\S+/.exec(task)?.[0];
  if (url && fresh('web_read')) return { tool: 'web_read', args: { url } };
  const channel = /#([a-z0-9_-]+)/i.exec(task)?.[1];
  if (/\b(read|sort|triage|new messages)\b/i.test(task) && channel && fresh('slack_read')) return { tool: 'slack_read', args: { channel: `#${channel}`, limit: 20 } };
  if (/comment|review/i.test(task) && pr && fresh('repo_comment')) return { tool: 'repo_comment', args: { repo: 'acme/shop', number: Number(pr), body: 'Looks close. Please cover the retry limit with a test.' } };
  if (channel && fresh('slack_post')) {
    const say = task.replace(/^.*?#[a-z0-9_-]+\s*(that\s+)?/is, '').trim() || task;
    return { tool: 'slack_post', args: { channel: `#${channel}`, text: say[0].toUpperCase() + say.slice(1) } };
  }
  const last = text(results.at(-1)?.content);
  if (/reject|declin/i.test(last)) return { say: 'Understood. I did not send anything.' };
  return { say: last ? `Here is what I found.\n\n${last.slice(0, 700)}` : `(scripted development model) I read your message: “${task.slice(0, 200)}”. A real model would answer it here.` };
}

const json = (res, status, body, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(body)); };

function complete(req, res, body) {
  const d = decide(body), id = `chatcmpl-${Date.now().toString(36)}`, base = { id, created: Math.floor(Date.now() / 1000), model: body.model };
  const usage = { prompt_tokens: Math.ceil(JSON.stringify(body.messages).length / 4), completion_tokens: 40 };
  usage.total_tokens = usage.prompt_tokens + usage.completion_tokens;
  const calls = d.tool && [{ index: 0, id: `call_${Math.random().toString(36).slice(2, 12)}`, type: 'function', function: { name: d.tool, arguments: JSON.stringify(d.args) } }];
  const finish = calls ? 'tool_calls' : 'stop';
  if (!body.stream) return json(res, 200, { ...base, object: 'chat.completion', choices: [{ index: 0, finish_reason: finish, message: { role: 'assistant', content: d.say ?? null, ...(calls && { tool_calls: calls }) } }], usage });
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  const chunk = (delta, finish_reason = null, extra = {}) => res.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }], ...extra })}\n\n`);
  chunk({ role: 'assistant', content: '' });
  if (calls) chunk({ tool_calls: calls }); else for (const w of d.say.split(/(?<= )/)) chunk({ content: w });
  chunk({}, finish);
  res.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [], usage })}\n\n`);
  res.end('data: [DONE]\n\n');
}

function slack(method, req, res, body) {
  const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
  const who = /^xoxp-dev-(\w+)$/.exec(token)?.[1];
  if (!who) return json(res, 200, { ok: false, error: 'invalid_auth' });
  const find = (c) => [...channels].find(([id, v]) => id === c || `#${v.name}` === c || v.name === c);
  if (method === 'auth.test') return json(res, 200, { ok: true, user: who, team: 'Dev workspace', user_id: `U0${who.toUpperCase()}` });
  if (method === 'conversations.list') return json(res, 200, { ok: true, channels: [...channels].map(([id, v]) => ({ id, name: v.name })), response_metadata: { next_cursor: '' } });
  if (method === 'conversations.info') { const c = find(body.channel); return json(res, 200, c ? { ok: true, channel: { id: c[0], name: c[1].name } } : { ok: false, error: 'channel_not_found' }); }
  if (method === 'users.info') { const name = /^U0([A-Z]+)$/.exec(body.user ?? '')?.[1]; return json(res, 200, name ? { ok: true, user: { id: body.user, name: name.toLowerCase(), profile: { display_name: name[0] + name.slice(1).toLowerCase() } } } : { ok: false, error: 'user_not_found' }); }
  if (method === 'conversations.history') { const c = find(body.channel); return json(res, 200, c ? { ok: true, messages: c[1].messages.slice(-Number(body.limit ?? 20)) } : { ok: false, error: 'channel_not_found' }); }
  if (method === 'chat.postMessage') {
    const c = find(body.channel) ?? (/^#/.test(body.channel ?? '') ? ['C0' + body.channel.slice(1).toUpperCase(), { name: body.channel.slice(1), messages: [] }] : null);
    if (!c) return json(res, 200, { ok: false, error: 'channel_not_found' });
    channels.set(c[0], c[1]);
    const ts = `${Date.now() / 1000}`; c[1].messages.push({ user: who, text: body.text, ts, thread_ts: body.thread_ts });
    sent.push({ service: 'slack', as: who, channel: `#${c[1].name}`, text: body.text, thread_ts: body.thread_ts, at: new Date().toISOString() });
    return json(res, 200, { ok: true, channel: c[0], ts });
  }
  return json(res, 200, { ok: false, error: 'unknown_method' });
}

function github(path, req, res, body) {
  const who = /^Bearer ghp_dev_(\w+)$/.exec(req.headers.authorization ?? '')?.[1];
  if (!who) return json(res, 401, { message: 'Bad credentials' });
  if (path === '/user') return json(res, 200, { login: who });
  const m = /^\/repos\/([^/]+\/[^/]+)(\/.*)$/.exec(path);
  if (!m) return json(res, 404, { message: 'Not Found' });
  if (m[2] === '/pulls') return json(res, 200, [pull]);
  if (m[2] === '/pulls/318') return json(res, 200, pull);
  if (m[2] === '/pulls/318/files') return json(res, 200, [{ filename: 'src/checkout/retry.ts', status: 'modified', additions: 30, deletions: 9, patch: '@@ -1 +1 @@\n-const RETRIES = Infinity;\n+const RETRIES = 3;' }]);
  if (m[2] === '/issues/318/comments' && req.method === 'POST') { sent.push({ service: 'github', as: who, repo: m[1], number: 318, text: body.body, at: new Date().toISOString() }); return json(res, 201, { html_url: `${pull.html_url}#issuecomment-1` }); }
  return json(res, 404, { message: 'Not Found' });
}

export const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://stub'); let raw = '';
  for await (const c of req) { raw += c; if (raw.length > 5e6) return json(res, 413, {}); }
  let body = {}; try { body = /form/.test(req.headers['content-type'] ?? '') ? Object.fromEntries(new URLSearchParams(raw)) : raw ? JSON.parse(raw) : {}; } catch { return json(res, 400, { error: 'bad json' }); }
  const q = { ...Object.fromEntries(url.searchParams), ...body };
  if (url.pathname === '/health') return json(res, 200, { ok: true });
  if (url.pathname === '/sent') { if (req.method === 'DELETE') sent.length = 0; return json(res, 200, sent); }
  if (url.pathname.endsWith('/chat/completions')) {
    // For tests: "wait N seconds" makes the model slow.
    const wait = /wait (\d{1,3}) seconds/i.exec(text(body.messages?.findLast?.((m) => m.role === 'user')?.content))?.[1];
    if (wait) await new Promise((r) => setTimeout(r, Number(wait) * 1000));
    return complete(req, res, body);
  }
  if (url.pathname.startsWith('/slack/api/')) return slack(url.pathname.slice(11), req, res, q);
  if (url.pathname.startsWith('/github/')) return github(url.pathname.slice(7), req, res, body);
  json(res, 404, { error: 'not found' });
});

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.STUBS_PORT ?? 4310), host = process.env.STUBS_HOST ?? '127.0.0.1';
  server.listen(port, host, () => console.log(`dev stubs on http://${host}:${port} (scripted model, fake Slack and GitHub)`));
}
