import { chromium } from '@playwright/test';
import { Client, type OAuthClientProvider, type OAuthTokens, StreamableHTTPClientTransport, UnauthorizedError } from '@modelcontextprotocol/client';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import type { EndpointCreated } from '@landhub/shared';
import { standardWebhook } from '../src/hub';
import { expect, Installed, resultOf, SCRIPTED, test } from './app';

/** The installed app only knows the real Slack, so what posts there is tested with a development build. */
const INSTALLED = !!process.env.AGENT_HUB_APP;
const unique = (what: string) => `${what} ${randomUUID().slice(0, 8)}`;

test('opens signed in, without a company, and shows where agents run', async ({ hub }) => {
  const { page } = hub;
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${hub.origin}/`);
  await expect(page.locator('#team').getByText('Runs on Scripted, on this computer').first()).toBeVisible();
  await expect(page.getByLabel('Who can run it')).toHaveCount(0);
  await expect(page.getByLabel('How it runs')).toHaveCount(0);
  await page.goto(`${hub.origin}/settings`);
  await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
  await expect(page.getByLabel('Every agent, unless it has its own')).toContainText('Scripted');
  await page.getByLabel('Name', { exact: true }).fill('Second');
  await page.getByLabel('Command that starts it').fill(SCRIPTED);
  await page.getByRole('button', { name: 'Add it' }).click();
  await expect(page.getByRole('heading', { name: 'Second' }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Remove Second' }).click();
  await expect(page.getByRole('heading', { name: 'Second' })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('runs an agent over ACP, and posts what the person approves on the page', async ({ hub }) => {
  test.skip(INSTALLED);
  const { page } = hub;
  const words = unique('Shipped');
  await hub.call('PUT', '/v1/connections/slack', { token: 'xoxp-dev-omar' });
  const run = await hub.start('slack', `post "${words}" to #launch`);
  await page.goto(`${hub.origin}/activity/${run.id}`);
  await page.getByRole('button', { name: /allow|approve|yes|post it/i }).first().click();
  expect(resultOf(await hub.until(run.id, 'completed'))).toContain('Slack says: Posted');
  expect((await hub.sent()).filter((s) => s.text === words)).toEqual([expect.objectContaining({ as: 'omar' })]);
});

test('an answer that comes after the agent’s turn starts the next one, and is carried out once', async ({ hub }) => {
  test.skip(INSTALLED);
  await hub.call('PUT', '/v1/connections/slack', { token: 'xoxp-dev-omar' });
  const [yes, no] = [unique('Late yes'), unique('Late no')];
  const runs = await Promise.all([yes, no].map((w) => hub.start('slack', `post "${w}" to #launch`)));
  const waiting = await Promise.all(runs.map((r) => hub.until(r.id, 'input_required')));
  // Longer than the turn stays open (2 s in these tests).
  await hub.page.waitForTimeout(3500);
  await hub.answer(waiting[0], { yes: true });
  await hub.answer(waiting[1], { yes: false, text: 'Wrong channel' });
  const [a, b] = await Promise.all(runs.map((r) => hub.until(r.id, 'completed')));
  expect(resultOf(a)).toContain('The hub has done it');
  expect(resultOf(b)).toContain('Wrong channel');
  const sent = (await hub.sent()).map((s) => s.text);
  expect(sent.filter((t) => t === yes)).toHaveLength(1);
  expect(sent).not.toContain(no);
});

test('an agent can ask its person something', async ({ hub }) => {
  const run = await hub.start('invoice', 'ask "Which month?"');
  const asked = await hub.until(run.id, 'input_required');
  expect(asked.pending[0]).toMatchObject({ kind: 'question', what: 'Which month?' });
  await hub.answer(asked, { yes: true, text: 'October' });
  expect(resultOf(await hub.until(run.id, 'completed'))).toContain('October');
});

test('a signed event starts an agent, which hands work to a helper that waits for the person', async ({ hub }) => {
  test.skip(INSTALLED);
  await hub.call('PUT', '/v1/connections/slack', { token: 'xoxp-dev-omar' });
  const words = unique('From the helper');
  const hook = await hub.call<EndpointCreated>('POST', '/v1/endpoints', { name: 'Shop', provider: 'signed', lead: 'invoice', allow: ['slack'], alone: [], never: [], channels: [], events: [], dailyLimitCents: 500, days: 1 });
  const { data, headers } = standardWebhook(hook.secret as string, { text: `hand 'post "${words}" to #launch' to slack` });
  const res = await fetch(hook.url, { method: 'POST', body: data, headers });
  expect(res.status).toBe(202);
  const { run: id } = (await res.json()) as { run: string };
  const waiting = await hub.until(id, 'input_required');
  expect(waiting.pending).toMatchObject([{ agent: 'slack', what: 'Post to #launch as you' }]);
  await hub.page.waitForTimeout(3000); // the helper's turn ends meanwhile
  await hub.answer(waiting, { yes: true });
  expect((await hub.until(id, 'completed')).helpers).toEqual(['slack']);
  expect((await hub.sent()).filter((s) => s.text === words)).toHaveLength(1);
});

test('commands of the tool itself: refused without the ability, asked about with it, never allowed for good', async ({ hub }) => {
  const refused = await hub.start('invoice', 'run "rm -rf ."');
  expect(resultOf(await hub.until(refused.id, 'completed'))).toBe('Permission: no');

  const agent = await hub.publish({ name: unique('Files'), tools: ['files.read', 'files.write'] });
  expect(agent.on).toMatchObject({ needsFolder: true });
  const early = await hub.start(agent.id, 'run "ls"').then((r) => hub.until(r.id, 'failed'), (e: Error) => e);
  expect(JSON.stringify(early instanceof Error ? early.message : early.events)).toContain('choose its folder');
  const folder = join(hub.data, 'project');
  mkdirSync(folder, { recursive: true });
  await expect(hub.call('PUT', '/v1/local', { agent: { id: agent.id, folder: '/' } })).rejects.toThrow(/whole home folder/);
  await hub.call('PUT', '/v1/local', { agent: { id: agent.id, folder } });
  const asked = await hub.start(agent.id, 'run "touch x"').then((r) => hub.until(r.id, 'input_required'));
  expect(asked.pending[0]).toMatchObject({ what: `Run a command in ${folder}`, preview: 'touch x' });
  await hub.answer(asked, { yes: true });
  expect(resultOf(await hub.until(asked.id, 'completed'))).toBe('Permission: yes');

  // Codex ends its turn at a no, and has to be told what was said.
  const no = await hub.start(agent.id, 'try "touch y"').then((r) => hub.until(r.id, 'input_required'));
  await hub.answer(no, { yes: false, text: 'Not now' });
  const told = resultOf(await hub.until(no.id, 'completed'));
  expect(told).toContain('Then: Run a command in');
  expect(told).toContain('declined: Not now');
  const never = await hub.start('invoice', 'try "touch z"');
  expect(resultOf(await hub.until(never.id, 'completed'))).toContain('isn’t allowed to do that');
});

test('a run can be stopped, and a tool that breaks is said to have broken', async ({ hub }) => {
  const [slow, broken] = await Promise.all([hub.start('invoice', 'wait'), hub.start('invoice', 'crash')]);
  expect(JSON.stringify((await hub.until(broken.id, 'failed')).events)).toContain('Scripted stopped by itself');
  await hub.until(slow.id, 'working');
  await hub.call('POST', `/v1/runs/${slow.id}/cancel`);
  await hub.until(slow.id, 'cancelled');
});

test('another browser gets in only when the person says so in the app, with the same number', async ({ hub }) => {
  const browser = await chromium.launch();
  try {
    for (const allow of [false, true]) {
      const page = await browser.newPage({ baseURL: hub.origin });
      await page.goto('/login');
      const said = hub.nextDialog(allow ? 1 : 0);
      await page.getByRole('button', { name: 'Ask in the app' }).click();
      expect(await said).toContain(await page.locator('.code-big').innerText().catch(() => ''));
      if (allow) {
        await expect(page).not.toHaveURL(/login/);
        expect((await page.request.get('/v1/me')).status()).toBe(200);
      } else {
        await expect(page.getByText('You said no in the app')).toBeVisible();
        expect((await page.request.get('/v1/me')).status()).toBe(401);
      }
      await page.close();
    }
  } finally {
    await browser.close();
  }
});

test('an MCP client connects through the app’s question and runs an agent', async ({ hub }) => {
  const CALLBACK = 'http://127.0.0.1:47998/callback';
  let opened: URL | undefined, info: unknown, tokens: OAuthTokens | undefined, verifier = '';
  const auth: OAuthClientProvider = {
    redirectUrl: CALLBACK,
    clientMetadata: { client_name: 'Desktop test client', redirect_uris: [CALLBACK], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' },
    clientInformation: () => info as never,
    saveClientInformation: (i) => void (info = i),
    tokens: () => tokens,
    saveTokens: (t) => void (tokens = t),
    redirectToAuthorization: (u) => void (opened = u),
    saveCodeVerifier: (v) => void (verifier = v),
    codeVerifier: () => verifier,
  };
  const mcp = new URL('/mcp', hub.origin);
  const first = new StreamableHTTPClientTransport(mcp, { authProvider: auth });
  await expect(new Client({ name: 't', version: '1' }).connect(first)).rejects.toThrow(UnauthorizedError);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto((opened as URL).href);
    const said = hub.nextDialog(1);
    await page.getByRole('button', { name: 'Ask in the app' }).click();
    await said;
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Connect Desktop test client');
    const back = page.waitForRequest((r) => r.url().startsWith(CALLBACK));
    await page.getByRole('button', { name: 'Connect it' }).click();
    await first.finishAuth(new URL((await back).url()).searchParams);
  } finally {
    await browser.close();
  }
  const client = new Client({ name: 't', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(mcp, { authProvider: auth }));
  const r = await client.callTool({ name: 'run_agent', arguments: { agent_id: 'invoice', task: 'hello' } });
  expect(r.structuredContent).toMatchObject({ state: 'completed' });
  expect(JSON.stringify(r.content)).toContain('Heard: hello');
  await client.close();
});

test('nothing else on the computer or the web gets in', async ({ hub }) => {
  expect((await fetch(`${hub.origin}/v1/me`)).status).toBe(401);
  expect((await fetch(`${hub.origin}/auth/desktop/session`, { method: 'POST' })).status).toBe(401);
  expect((await fetch(`${hub.origin}/auth/desktop/session`, { method: 'POST', headers: { authorization: 'Bearer guess' } })).status).toBe(401);
  // A website whose name was made to point here (DNS rebinding) still sends its own name.
  const status = await new Promise((done, no) => request({ host: '127.0.0.1', port: hub.port, path: '/auth/mode', headers: { host: 'evil.example' } }, (r) => done(r.resume().statusCode)).on('error', no).end());
  expect(status).toBeGreaterThanOrEqual(400);
  // An agent's page can't reach the app's own powers, and links leave the window alone.
  expect(await hub.page.evaluate(() => [typeof (globalThis as { require?: unknown }).require, Object.keys((globalThis as unknown as { landhub: object }).landhub)])).toEqual(['undefined', ['pickFolder']]);
});

test('closing the app in the middle of a run: it goes on after opening it again', async () => {
  const hub = new Installed(19);
  try {
    await hub.open();
    await hub.scripted();
    const run = await hub.start('invoice', 'wait');
    await expect.poll(async () => readdirSync(join(hub.data, 'work'))).toContain(run.id);
    await hub.until(run.id, 'working');
    await hub.page.waitForTimeout(700);
    await hub.close();
    expect(existsSync(join(hub.data, 'db', 'postmaster.pid'))).toBe(false);
    await expect(fetch(`${hub.origin}/auth/mode`)).rejects.toThrow();
    await hub.open();
    expect(resultOf(await hub.until(run.id, 'completed'))).toContain('Back again. The app was closed');
  } finally {
    await hub.remove();
  }
});
