import { Client, type OAuthClientProvider, type OAuthTokens, StreamableHTTPClientTransport, UnauthorizedError } from '@modelcontextprotocol/client';
import type { Browser, Page } from '@playwright/test';
import { expect, sent, stateOf, test, unique, type Who } from './hub';

const CALLBACK = 'http://127.0.0.1:47999/callback';

/** An MCP client as people use one: it registers, sends the person to the browser, and keeps its tokens. */
class Connected implements OAuthClientProvider {
  readonly redirectUrl = CALLBACK;
  opened?: URL;
  tokensNow?: OAuthTokens;
  private info?: unknown;
  private verifier = '';
  constructor(readonly name: string) {}
  get clientMetadata() {
    return { client_name: this.name, redirect_uris: [CALLBACK], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' };
  }
  clientInformation = () => this.info as never;
  saveClientInformation = (i: unknown) => void (this.info = i);
  tokens = () => this.tokensNow;
  saveTokens = (t: OAuthTokens) => void (this.tokensNow = t);
  redirectToAuthorization = (url: URL) => void (this.opened = url);
  saveCodeVerifier = (v: string) => void (this.verifier = v);
  codeVerifier = () => this.verifier;
}

async function consent(page: Page, url: URL, button: RegExp): Promise<URL> {
  const back = page.waitForRequest((r) => r.url().startsWith(CALLBACK));
  await page.goto(url.href);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Connect');
  await page.getByRole('button', { name: button }).click();
  return new URL((await back).url());
}

async function connect(browser: Browser, who: Who, baseURL: string, opts: { elicit?: (message: string) => boolean; scope?: string } = {}) {
  const auth = new Connected(unique('Test client'));
  const mcp = new URL('/mcp', baseURL);
  const make = () => {
    const c = new Client({ name: 'e2e', version: '1' }, { capabilities: opts.elicit ? { elicitation: { form: {}, url: {} } } : {}, versionNegotiation: { mode: 'auto' } } as never);
    if (opts.elicit) c.setRequestHandler('elicitation/create', async (r) => (opts.elicit?.(JSON.stringify(r.params)) ? { action: 'accept', content: { approve: true } } : { action: 'decline' }));
    return c;
  };
  const first = new StreamableHTTPClientTransport(mcp, { authProvider: auth });
  await expect(make().connect(first)).rejects.toThrow(UnauthorizedError);
  const url = auth.opened as URL;
  expect(url.searchParams.get('code_challenge_method')).toBe('S256');
  if (opts.scope) url.searchParams.set('scope', opts.scope);
  const context = await browser.newContext({ storageState: stateOf(who), baseURL });
  const answered = await consent(await context.newPage(), url, /allow|connect/i);
  await context.close();
  await first.finishAuth(answered.searchParams);
  const client = make();
  await client.connect(new StreamableHTTPClientTransport(mcp, { authProvider: auth }));
  return { client, auth };
}
type Result = { content: { text: string }[]; structuredContent?: Record<string, never>; isError?: boolean };
const call = async (c: Client, name: string, args: object) => (await c.callTool({ name, arguments: args as never })) as unknown as Result;

test('a client connects through the browser, runs an agent, and loses access at once when disconnected', async ({ browser, baseURL, mira }) => {
  const { client, auth } = await connect(browser, 'mira', baseURL as string);
  const { tools } = await client.listTools();
  expect(tools.map((t) => t.name).sort()).toEqual(['create_endpoint', 'draft_agent', 'find_agents', 'get_run', 'publish_agent', 'reply_to_run', 'run_agent']);
  expect((await call(client, 'find_agents', { query: 'invoices duplicates' })).content[0].text).toMatch(/^invoice:/);
  const input = unique('Check INV-1');
  const done = await call(client, 'run_agent', { agent_id: 'invoice', task: input, idempotency_key: input });
  expect(done.structuredContent).toMatchObject({ state: 'completed' });
  const again = await call(client, 'run_agent', { agent_id: 'invoice', task: input, idempotency_key: input });
  expect(again.structuredContent?.run_id).toBe(done.structuredContent?.run_id);
  expect((await call(client, 'get_run', { run_id: done.structuredContent?.run_id })).structuredContent).toMatchObject({ state: 'completed' });
  expect((await call(client, 'run_agent', { agent_id: 'nobody', task: 'x' })).isError).toBe(true);

  const mine = (await mira.call<{ id: string; name: string }[]>('GET', '/v1/clients')).find((c) => c.name === auth.name);
  expect(mine).toBeDefined();
  await mira.call('DELETE', `/v1/clients/${mine?.id}`);
  const res = await fetch(new URL('/mcp', baseURL), { method: 'POST', headers: { authorization: `Bearer ${auth.tokensNow?.access_token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' });
  expect(res.status).toBe(401);
  expect(res.headers.get('www-authenticate')).toContain('resource_metadata=');
});

test('an approval is put to the person by their client, never answered by the model', async ({ browser, baseURL, mira }) => {
  await mira.connect('slack', 'mira');
  const asked: string[] = [];
  const { client } = await connect(browser, 'mira', baseURL as string, { elicit: (m) => asked.push(m) > 0 });
  const words = unique('From my client');
  const waiting = await call(client, 'run_agent', { agent_id: 'slack', task: `Tell #launch ${words}` });
  expect(waiting.structuredContent).toMatchObject({ state: 'input_required' });
  const { run_id: run, pending } = waiting.structuredContent as unknown as { run_id: string; pending: { id: string }[] };
  const done = await call(client, 'reply_to_run', { run_id: run, question_id: pending[0].id, answer: 'yes' });
  expect(asked.join()).toContain(words);
  expect(done.structuredContent).toMatchObject({ state: 'completed' });
  expect((await sent()).filter((s) => s.text === words)).toHaveLength(1);

  const plain = await connect(browser, 'mira', baseURL as string);
  const more = unique('Not by the model');
  const held = (await call(plain.client, 'run_agent', { agent_id: 'slack', task: `Tell #launch ${more}` })).structuredContent as unknown as { run_id: string; pending: { id: string }[] };
  const told = await call(plain.client, 'reply_to_run', { run_id: held.run_id, question_id: held.pending[0].id, answer: 'yes, approve' });
  expect(told.content[0].text).toContain(`/activity/${held.run_id}`);
  expect((await sent()).some((s) => s.text === more)).toBe(false);
});

test('a client can’t do more than it was allowed, and people without the role see no builder tools', async ({ browser, baseURL }) => {
  const { client, auth } = await connect(browser, 'theo', baseURL as string, { scope: 'agents:read' });
  expect((await client.listTools()).tools.map((t) => t.name)).not.toContain('publish_agent');
  await expect(call(client, 'run_agent', { agent_id: 'invoice', task: 'x' })).rejects.toThrow();
  const res = await fetch(new URL('/mcp', baseURL), {
    method: 'POST',
    headers: { authorization: `Bearer ${auth.tokensNow?.access_token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'run_agent', arguments: { agent_id: 'invoice', task: 'x' } } }),
  });
  expect(res.status).toBe(403);
  expect(res.headers.get('www-authenticate')).toMatch(/insufficient_scope.*agent:invoice:run|agent:invoice:run.*insufficient_scope/);
});

test('someone else can’t be made to approve another person’s client', async ({ browser, baseURL }) => {
  const auth = new Connected(unique('Phishing'));
  await expect(new Client({ name: 'e2e', version: '1' }).connect(new StreamableHTTPClientTransport(new URL('/mcp', baseURL), { authProvider: auth }))).rejects.toThrow(UnauthorizedError);
  const attacker = await browser.newContext({ baseURL });
  const page = await attacker.newPage();
  await page.goto((auth.opened as URL).href);
  await page.waitForURL(/\/(connect|login)/);
  const uid = /connect(?:\/|%2F)([\w-]+)/.exec(page.url())?.[1];
  expect(uid).toBeTruthy();
  const victim = await browser.newContext({ baseURL, storageState: stateOf('mira') });
  expect((await victim.request.get(`/v1/consent/${uid}`)).status()).toBe(403);
  expect((await victim.request.get(`/oauth/interaction/${uid}`)).status()).toBe(410);
  await attacker.close();
  await victim.close();
});
