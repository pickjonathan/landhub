import { Inject, Injectable } from '@nestjs/common';
import { execFile } from 'node:child_process';
import { accessSync, constants, existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import { type LocalChange, type LocalChoice, type LocalTool, type LocalView, usesFolder } from '@landhub/shared';
import { KeysService } from '../auth/keys.service';
import { CONFIG, type Config } from '../core/config';
import { DbService } from '../core/db.service';
import { HubError } from '../core/errors';

interface Stored {
  use: string;
  agents: Record<string, LocalChoice>;
  custom: { id: string; name: string; command: string }[];
  gateway: { on: boolean; url: string; model: string; key?: string };
}
const NOTHING: Stored = { use: '', agents: {}, custom: [], gateway: { on: false, url: '', model: '' } };

export type Flavor = 'claude' | 'codex' | 'custom';
/** How to start a tool: a program that speaks ACP on its standard input and output. */
export interface Launch {
  id: string;
  name: string;
  flavor: Flavor;
  command: string;
  args: string[];
  /** The installed tool behind an adapter. */
  executable?: string;
  gateway?: { url: string; model: string; key: string };
}

/** The tools the hub knows how to hold to an agent's permissions, each through its maker's or ACP's own adapter. */
const KNOWN = [
  { id: 'claude' as const, name: 'Claude Code', bin: 'claude', adapter: '@agentclientprotocol/claude-agent-acp', needs: 'minimumClaudeCodeVersion', get: 'https://code.claude.com' },
  { id: 'codex' as const, name: 'Codex', bin: 'codex', adapter: '@agentclientprotocol/codex-acp', needs: 'minimumCodexVersion', get: 'https://developers.openai.com/codex/cli' },
];

export const versionOf = (text: string) => /\d+\.\d+\.\d+/.exec(text)?.[0];
export function olderThan(a: string, b: string): boolean {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  const i = x.findIndex((n, k) => n !== y[k]);
  return i >= 0 && x[i] < y[i];
}

/** A command line as a program and its arguments. Quotes group; nothing is expanded, and no shell is involved. */
export function splitCommand(line: string): string[] {
  return [...line.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
}

/** The folder an agent may work in, or why not. */
export function checkFolder(raw: string, home = homedir()): { path: string } | { problem: string } {
  if (!isAbsolute(raw)) return { problem: 'Give the folder’s full path.' };
  try {
    const path = realpathSync(resolve(raw));
    if (!statSync(path).isDirectory()) return { problem: 'That is a file, not a folder.' };
    // Everything the person has, keys and sign-ins included, would be one agent's to read.
    if (`${realpathSync(home)}/`.startsWith(path.endsWith('/') ? path : `${path}/`)) return { problem: 'Choose one project’s folder, not your whole home folder or disk.' };
    return { path };
  } catch {
    return { problem: 'That folder doesn’t exist, or can’t be opened.' };
  }
}

/** Which coding tools are on this computer, and which one each agent runs on. Only in the desktop app. */
@Injectable()
export class LocalService {
  readonly on: boolean;
  private readonly dirs: string[];
  private found?: { at: number; tools: Promise<(LocalTool & { path?: string; adapter?: string })[]> };

  constructor(
    @Inject(CONFIG) private readonly config: Config,
    private readonly db: DbService,
    private readonly keys: KeysService,
  ) {
    this.on = config.desktop;
    this.dirs = [...new Set((config.ACP_PATH || process.env.PATH || '').split(delimiter).filter(isAbsolute))];
  }

  get path() {
    return this.dirs.join(delimiter);
  }

  private which(bin: string): string | undefined {
    const names = process.platform === 'win32' ? ['.exe', '.cmd'].map((x) => bin + x) : [bin];
    for (const dir of this.dirs)
      for (const name of names)
        try {
          accessSync(join(dir, name), constants.X_OK);
          return join(dir, name);
        } catch {
          // Not here.
        }
    return undefined;
  }

  private detect(fresh = false) {
    if (!this.found || fresh || Date.now() - this.found.at > 60_000) this.found = { at: Date.now(), tools: Promise.all(KNOWN.map((k) => this.look(k))) };
    return this.found.tools;
  }

  private async look(k: (typeof KNOWN)[number]): Promise<LocalTool & { path?: string; adapter?: string }> {
    const base = { id: k.id, name: k.name };
    const dir = resolve(this.config.ACP_ADAPTERS, k.adapter);
    if (!existsSync(join(dir, 'package.json'))) return { ...base, state: 'missing', note: 'Its adapter is missing from this app. Install the app again.' };
    const path = this.which(k.bin);
    if (!path) return { ...base, state: 'missing', note: `Not found on this computer. Get it at ${k.get}, sign in to it once, then look again.` };
    const out = await new Promise<string>((done) => execFile(path, ['--version'], { timeout: 10_000, env: { ...process.env, PATH: this.path } }, (e, stdout) => done(e ? '' : stdout)));
    const version = versionOf(out);
    if (!version) return { ...base, state: 'missing', note: `Found at ${path}, but it doesn’t start.` };
    const min = String(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))[k.needs] ?? '0.0.0');
    if (olderThan(version, min)) return { ...base, version, state: 'old', note: `Update it to ${min} or later to use it here.` };
    return { ...base, version, state: 'ready', path, adapter: join(dir, 'dist', 'index.js') };
  }

  private async stored(): Promise<Stored> {
    const [r] = await this.db.query<{ body: Stored }>(`select body from local_settings`);
    return { ...NOTHING, ...r?.body };
  }

  private async tools(s: Stored, fresh = false): Promise<(LocalTool & { path?: string; adapter?: string })[]> {
    const own = s.custom.map((c) => {
      const [bin] = splitCommand(c.command);
      const there = !!bin && (isAbsolute(bin) ? existsSync(bin) : !!this.which(bin));
      return { id: c.id, name: c.name, custom: true, state: there ? ('ready' as const) : ('missing' as const), note: there ? 'The hub can’t take away what this tool can do by itself.' : `${bin} was not found on this computer.` };
    });
    return [...(await this.detect(fresh)), ...own];
  }

  private chosen(s: Stored, tools: LocalTool[]) {
    return s.use || (tools.find((t) => t.state === 'ready') ?? tools[0]).id;
  }

  async view(fresh = false): Promise<LocalView> {
    const s = await this.stored();
    const tools = await this.tools(s, fresh);
    const { key, ...gateway } = s.gateway;
    return {
      tools: tools.map(({ id, name, state, version, note, custom }) => ({ id, name, state, ...(version && { version }), ...(note && { note }), ...(custom && { custom }) })),
      use: this.chosen(s, tools),
      agents: s.agents,
      custom: s.custom,
      gateway: { ...gateway, hasKey: !!key },
    };
  }

  async change(c: LocalChange): Promise<LocalView> {
    const s = await this.stored();
    if (c.custom) {
      s.custom = c.custom.map((t) => ({ id: `own-${t.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')}`, name: t.name.trim(), command: t.command.trim() }));
      if (new Set(s.custom.map((t) => t.id)).size < s.custom.length || s.custom.some((t) => t.id === 'own-')) throw new HubError(400, 'Give each tool its own name, with letters or digits.');
      if (s.custom.some((t) => !splitCommand(t.command).length)) throw new HubError(400, 'Give the command that starts the tool.');
    }
    const ids = new Set((await this.tools(s)).map((t) => t.id));
    if (c.use) s.use = c.use;
    if (c.agent) {
      const { id, tool, folder } = c.agent;
      const next: LocalChoice = { ...s.agents[id] };
      if (tool !== undefined) next.tool = tool || undefined;
      if (folder !== undefined) {
        const ok = folder ? checkFolder(folder) : undefined;
        if (ok && 'problem' in ok) throw new HubError(400, ok.problem);
        next.folder = ok?.path;
      }
      s.agents[id] = next;
    }
    if (c.gateway) {
      const { on, url, model, key } = c.gateway;
      if (on && (!URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol) || !model.trim())) throw new HubError(400, 'Give LiteLLM’s address, starting with http:// or https://, and the model’s name there.');
      s.gateway = { on, url: url.trim().replace(/\/+(v1\/*)?$/, ''), model: model.trim(), key: key === undefined ? s.gateway.key : key ? this.keys.vault.seal(key, 'local:gateway') : undefined };
    }
    if (s.use && !ids.has(s.use)) {
      if (c.use) throw new HubError(400, 'That tool isn’t in the list.');
      s.use = '';
    }
    for (const a of Object.values(s.agents)) if (a.tool && !ids.has(a.tool)) a.tool = undefined;
    await this.db.query(`insert into local_settings (body) values ($1) on conflict (only_one) do update set body = excluded.body`, [s]);
    return this.view();
  }

  /** Where each of these agents would run. */
  async where(agents: { id: string; draft: { tools: string[] } }[]): Promise<Map<string, { tool: string; ready: boolean; folder?: string; needsFolder?: boolean }>> {
    const s = await this.stored();
    const tools = await this.tools(s);
    return new Map(
      agents.map((a) => {
        const mine = s.agents[a.id];
        const t = tools.find((x) => x.id === (mine?.tool ?? this.chosen(s, tools)));
        const files = usesFolder(a.draft.tools);
        return [a.id, { tool: t?.name ?? 'nothing yet', ready: t?.state === 'ready' && (!files || !!mine?.folder), ...(files && (mine?.folder ? { folder: mine.folder } : { needsFolder: true })) }];
      }),
    );
  }

  /** What an agent runs on, and where. Throws a sentence for the person when that isn't possible. */
  async launch(agent: { id: string; name: string; tools: string[] }): Promise<Launch & { folder?: string }> {
    const s = await this.stored();
    const tools = await this.tools(s);
    const id = s.agents[agent.id]?.tool ?? this.chosen(s, tools);
    const t = tools.find((x) => x.id === id);
    if (t?.state !== 'ready') throw new HubError(409, `${agent.name} runs on ${t?.name ?? 'a tool'}, which isn’t ready: ${t?.note ?? 'it is gone.'} You can choose another in Settings.`);
    let folder: string | undefined;
    if (usesFolder(agent.tools)) {
      const ok = checkFolder(s.agents[agent.id]?.folder ?? '');
      if ('problem' in ok) throw new HubError(409, `${agent.name} works with files, so choose its folder in Settings first.`);
      folder = ok.path;
    }
    const gateway = s.gateway.on ? { url: s.gateway.url, model: s.gateway.model, key: s.gateway.key ? this.keys.vault.open(s.gateway.key, 'local:gateway') : '' } : undefined;
    if (t.custom) {
      const [bin, ...args] = splitCommand(s.custom.find((c) => c.id === id)?.command ?? '');
      return { id, name: t.name, flavor: 'custom', command: isAbsolute(bin) ? bin : (this.which(bin) ?? bin), args, folder };
    }
    return { id, name: t.name, flavor: id as Flavor, command: process.env.ACP_NODE || process.execPath, args: [t.adapter as string], executable: t.path, gateway, folder };
  }
}
