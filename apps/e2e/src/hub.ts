import { type APIRequestContext, expect, type Page, test as base } from '@playwright/test';
import { createHmac, randomUUID } from 'node:crypto';
import type { AgentDraft, AgentView, EndpointCreated, EndpointInput, RunDetail } from '@landhub/shared';

export const PASSWORD = 'hub-dev-only';
export const STUBS = 'http://127.0.0.1:4310';
export const PEOPLE = {
  mira: { email: 'mira@northwind.example', org: 'northwind', builder: true },
  theo: { email: 'theo@northwind.example', org: 'northwind', builder: false },
  omar: { email: 'omar@fabrikam.example', org: 'fabrikam', builder: true },
  lea: { email: 'lea@contoso.example', org: 'contoso', builder: false },
} as const;
export type Who = keyof typeof PEOPLE;
export const stateOf = (who: Who) => `test-results/.people/${who}.json`;

export async function keycloak(page: Page, user: string, password = PASSWORD) {
  await page.waitForURL(/\/realms\//);
  await page.getByLabel(/username|email/i).first().fill(user);
  await page.locator('input[type=password]').fill(password);
  await page.getByRole('button', { name: /sign in/i }).click();
}
export async function signIn(page: Page, who: Who, back = '/health') {
  await page.goto(`/auth/login?email=${encodeURIComponent(PEOPLE[who].email)}&return=${encodeURIComponent(back)}`);
  await keycloak(page, who);
  await page.waitForURL((u) => u.pathname === back.split('?')[0]);
}

/** The site's API, as one person. */
export class Hub {
  constructor(readonly http: APIRequestContext) {}
  async call<T = Record<string, unknown>>(method: string, path: string, data?: unknown, status?: number): Promise<T> {
    const res = await this.http.fetch(path, { method, ...(data !== undefined && { data }), headers: { 'x-hub-request': '1' } });
    if (status === undefined) expect(res.ok(), `${method} ${path}: ${res.status()} ${await res.text()}`).toBe(true);
    else expect(res.status(), `${method} ${path}: ${await res.text()}`).toBe(status);
    return (await res.json()) as T;
  }
  run = (id: string) => this.call<RunDetail>('GET', `/v1/runs/${id}`);
  start = (agent: string, input: string) => this.call<RunDetail>('POST', '/v1/runs', { agent, input });
  connect = (provider: 'slack' | 'github', who: string) => this.call('PUT', `/v1/connections/${provider}`, { token: provider === 'slack' ? `xoxp-dev-${who}` : `ghp_dev_${who}` });
  answer = (run: string, approval: string, yes: boolean) => this.call<RunDetail>('POST', `/v1/runs/${run}/answer`, { approval, yes });
  async until(id: string, ...states: RunDetail['state'][]): Promise<RunDetail> {
    let last: RunDetail | undefined;
    await expect.poll(async () => (last = await this.run(id)).state, { timeout: 45_000, intervals: [300], message: `run ${id} should reach ${states}` }).toMatch(new RegExp(`^(${states.join('|')})$`));
    return last as RunDetail;
  }
  private hooks: string[] = [];
  async hook(input: Partial<EndpointInput>) {
    const made = await this.call<EndpointCreated>('POST', '/v1/endpoints', { name: 'Test hook', provider: 'signed', lead: 'invoice', allow: [], alone: [], never: [], channels: [], events: [], dailyLimitCents: 500, days: 1, ...input });
    this.hooks.push(made.id);
    return made;
  }
  /** Removes the webhooks this test made: a person can only have 50. */
  async tidy() {
    for (const id of this.hooks) await this.http.delete(`/v1/endpoints/${id}`, { headers: { 'x-hub-request': '1' } });
  }
  async publish(draft: AgentDraft): Promise<AgentView> {
    const d = await this.call<{ id: string }>('POST', '/v1/drafts', { draft });
    return this.call<AgentView>('POST', `/v1/drafts/${d.id}/publish`);
  }
  async ready(id: string) {
    await expect.poll(async () => (await this.call<AgentView[]>('GET', '/v1/agents')).find((a) => a.id === id)?.ready, { timeout: 90_000 }).toBe(true);
  }
}

export const unique = (what: string) => `${what} ${randomUUID().slice(0, 8)}`;
export const sent = async (): Promise<{ service: string; as: string; text: string; channel?: string; thread_ts?: string }[]> => (await fetch(`${STUBS}/sent`)).json();

export function standardWebhook(secret: string, body: unknown, id: string = randomUUID(), at = Math.floor(Date.now() / 1000)) {
  const raw = JSON.stringify(body);
  const mac = createHmac('sha256', Buffer.from(secret.replace('whsec_', ''), 'base64')).update(`${id}.${at}.${raw}`).digest('base64');
  return { data: raw, headers: { 'content-type': 'application/json', 'webhook-id': id, 'webhook-timestamp': String(at), 'webhook-signature': `v1,${mac}` } };
}
export function slackEvent(secret: string, event: Record<string, unknown>, id = `Ev${randomUUID()}`) {
  const raw = JSON.stringify({ type: 'event_callback', event_id: id, event: { type: 'app_mention', user: 'U0THEO', channel: 'C0LAUNCH', ts: '1700000000.1', ...event } });
  const at = String(Math.floor(Date.now() / 1000));
  return { data: raw, headers: { 'content-type': 'application/json', 'x-slack-request-timestamp': at, 'x-slack-signature': `v0=${createHmac('sha256', secret).update(`v0:${at}:${raw}`).digest('hex')}` } };
}

/** `mira`, `theo`, …: the hub's API as that signed-in person. */
export const test = base.extend<Record<Who, Hub>>(
  Object.fromEntries(
    (Object.keys(PEOPLE) as Who[]).map((who) => [
      who,
      async ({ playwright, baseURL }: { playwright: typeof import('@playwright/test') & { request: { newContext(o: object): Promise<APIRequestContext> } }; baseURL: string }, use: (h: Hub) => Promise<void>) => {
        const http = await playwright.request.newContext({ baseURL, storageState: stateOf(who) });
        const hub = new Hub(http);
        await use(hub);
        await hub.tidy();
        await http.dispose();
      },
    ]),
  ) as never,
);
export { expect };
