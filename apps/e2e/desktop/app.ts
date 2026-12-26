import { _electron, type ElectronApplication, expect, type Page, test as base } from '@playwright/test';
import type { AgentDraft, AgentView, LocalView, RunDetail } from '@landhub/shared';
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const here = import.meta.dirname;
const root = resolve(here, '../../..');
const desktop = join(root, 'apps/desktop');
export const SCRIPTED = `"${process.execPath}" "${join(here, 'agent.mjs')}"`;

export const resultOf = (r: RunDetail) => r.events.filter((e) => e.k === 'result').at(-1)?.text ?? '';

/** One installed copy of the app, with its own data, address and stand-in for Slack. */
export class Installed {
  readonly data = realpathSync(mkdtempSync(join(tmpdir(), 'agent-hub-')));
  readonly port: number;
  private readonly stubs: ChildProcess;
  private readonly slack: string;
  app!: ElectronApplication;
  page!: Page;

  constructor(worker: number) {
    this.port = 4460 + worker;
    this.slack = `http://127.0.0.1:${4480 + worker}`;
    writeFileSync(join(this.data, 'port'), String(this.port));
    this.stubs = spawn(process.execPath, [join(root, 'tools/dev-stubs/server.mjs')], { env: { ...process.env, STUBS_PORT: String(4480 + worker) }, stdio: 'ignore' });
  }
  get origin() {
    return `http://127.0.0.1:${this.port}`;
  }
  async open() {
    this.app = await _electron.launch({
      // AGENT_HUB_APP: the packaged program, to test exactly what people install.
      ...(process.env.AGENT_HUB_APP ? { executablePath: process.env.AGENT_HUB_APP, args: ['--use-mock-keychain'] } : { executablePath: createRequire(join(desktop, 'package.json'))('electron') as string, args: ['--use-mock-keychain', desktop] }),
      env: { ...(process.env as Record<string, string>), AGENT_HUB_DATA: this.data, APPROVAL_HOLD_SECONDS: '2', SLACK_API_URL: `${this.slack}/slack/api` },
    });
    this.page = await this.app.firstWindow();
    await this.page.waitForLoadState();
  }
  close = () => this.app.close();
  async remove() {
    await this.close().catch(() => undefined);
    this.stubs.kill();
    rmSync(this.data, { recursive: true, force: true });
  }
  sent = async (): Promise<{ as: string; text: string; channel: string }[]> => (await fetch(`${this.slack}/sent`)).json();

  call<T>(method: string, path: string, body?: unknown): Promise<T> {
    return this.page.evaluate(
      async ([m, p, b]) => {
        const r = await fetch(p as string, { method: m as string, headers: { 'x-hub-request': '1', 'content-type': 'application/json' }, ...(b !== undefined && { body: JSON.stringify(b) }) });
        if (!r.ok) throw new Error(`${m} ${p}: ${r.status} ${await r.text()}`);
        return r.json();
      },
      [method, path, body],
    ) as Promise<T>;
  }
  run = (id: string) => this.call<RunDetail>('GET', `/v1/runs/${id}`);
  start = (agent: string, input: string) => this.call<RunDetail>('POST', '/v1/runs', { agent, input });
  answer = (run: RunDetail, more: { yes: boolean; text?: string }) => this.call<RunDetail>('POST', `/v1/runs/${run.id}/answer`, { approval: run.pending[0].id, ...more });
  async until(id: string, ...states: RunDetail['state'][]): Promise<RunDetail> {
    let last: RunDetail | undefined;
    await expect.poll(async () => (last = await this.run(id)).state, { timeout: 20_000, intervals: [150], message: `run ${id} should reach ${states}` }).toMatch(new RegExp(`^(${states.join('|')})$`));
    return last as RunDetail;
  }
  async publish(draft: Partial<AgentDraft>): Promise<AgentView> {
    const d = await this.call<{ id: string }>('POST', '/v1/drafts', {
      draft: { name: 'Test agent', description: 'Does what the test says.', instructions: 'Do what you are told, exactly, and say what came of it.', runs: 'instructions', card_url: '', tools: [], approval: 'always', visible_to: 'me', max_minutes: 5, max_cost_cents: 100, look: { shape: 'round', color: 'sky', extra: 'none' }, ...draft },
    });
    return this.call<AgentView>('POST', `/v1/drafts/${d.id}/publish`);
  }
  async scripted() {
    const v = await this.call<LocalView>('PUT', '/v1/local', { custom: [{ name: 'Scripted', command: SCRIPTED }] });
    return this.call<LocalView>('PUT', '/v1/local', { use: v.tools.find((t) => t.name === 'Scripted')?.id });
  }
  /** What the person clicks in the app's own question about a browser. Returns what it said. */
  nextDialog = (button: number) =>
    this.app.evaluate(async ({ dialog }, response) => {
      const real = dialog.showMessageBox;
      return new Promise<string>((done) => {
        dialog.showMessageBox = (async (o: { detail?: string }) => {
          dialog.showMessageBox = real;
          done(o.detail ?? '');
          return { response, checkboxChecked: false };
        }) as never;
      });
    }, button);
}

export const test = base.extend<object, { hub: Installed }>({
  hub: [
    // eslint-disable-next-line no-empty-pattern -- Playwright wants a pattern here.
    async ({}, use, info) => {
      const hub = new Installed(info.workerIndex % 20);
      await hub.open();
      await hub.scripted();
      await use(hub);
      await hub.remove();
    },
    { scope: 'worker', timeout: 60_000 },
  ],
});
export { expect };
