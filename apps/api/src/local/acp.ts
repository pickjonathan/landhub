import * as acp from '@agentclientprotocol/sdk';
import { execFileSync, spawn } from 'node:child_process';
import { Readable, Writable } from 'node:stream';
import type { Launch } from './local.service';

/** The name the hub's own tools have inside a session. */
export const HUB_SERVER = 'hub';

export interface PermissionAsk {
  /** The tool wants to look, or to change something. */
  reads: boolean;
  what: string;
  preview: string;
  /** What exactly it would do, as a value: the same request later has the same one. */
  args: Record<string, unknown>;
}
export interface Turn {
  launch: Launch;
  env: Record<string, string>;
  cwd: string;
  tools: { url: string; token: string };
  /** The local abilities the agent was given. */
  can: { read: boolean; write: boolean };
  system: string;
  /** What to say, given whether the earlier conversation is still there. */
  prompt: (continued: boolean) => string;
  session?: string;
  signal: AbortSignal;
  onSession: (id: string) => Promise<void>;
  /** `usd` is all this turn cost so far, when the tool says. */
  onCost: (usd: number) => void;
  onWork: (text: string) => void;
  /** `later`: nobody answered yet, so the turn ends here and goes on after the answer. */
  onPermission: (ask: PermissionAsk) => Promise<{ say: 'yes' | 'no' | 'later'; text: string }>;
}
export interface TurnEnd {
  text: string;
  stop: string;
  /** Some tools end their turn at a “no” and wait to hear what to do instead: what was refused, and why. */
  refused?: string;
  usage?: { input: number; output: number };
}
/** The tool could not do its part; the message is for the person. */
export class ToolFailed extends Error {}

/** Codex abilities of its own that an agent of the hub doesn't get, whatever the person's own set-up has. */
const CODEX_OFF = ['apps', 'plugins', 'remote_plugin', 'hooks', 'browser_use', 'browser_use_external', 'in_app_browser', 'computer_use', 'image_generation', 'multi_agent', 'sleep_tool', 'tool_suggest', 'skill_mcp_dependency_install', 'goals', 'memories'];
const TOOL_WAIT_MS = 600_000;

/** What the installed tool is started with, so that it can do what the agent may do and nothing else. */
export function restrictions(t: Pick<Turn, 'launch' | 'can'>, codexServers: string[] = []): { env: Record<string, string>; meta?: Record<string, unknown>; mode?: string } {
  const { launch, can } = t;
  const g = launch.gateway;
  if (launch.flavor === 'claude')
    return {
      env: {
        CLAUDE_CODE_EXECUTABLE: launch.executable ?? '',
        MCP_TOOL_TIMEOUT: String(TOOL_WAIT_MS),
        ...(g && { ANTHROPIC_BASE_URL: g.url, ANTHROPIC_AUTH_TOKEN: g.key || 'none', ANTHROPIC_MODEL: g.model, ANTHROPIC_SMALL_FAST_MODEL: g.model, ANTHROPIC_DEFAULT_HAIKU_MODEL: g.model, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' }),
      },
      // None of the person's own settings, hooks, plugins or MCP servers: an agent has only what its manifest says.
      meta: { claudeCode: { options: { tools: [...(can.read ? ['Read', 'Glob', 'Grep'] : []), ...(can.write ? ['Edit', 'Write', 'Bash'] : [])], settingSources: [], strictMcpConfig: true, allowDangerouslySkipPermissions: false } } },
      mode: 'default',
    };
  if (launch.flavor === 'codex') {
    const shell = can.read;
    const config = {
      web_search: 'disabled',
      project_doc_max_bytes: 0,
      features: Object.fromEntries([...CODEX_OFF, ...(shell ? [] : ['shell_tool', 'unified_exec', 'view_image'])].map((f) => [f, false])),
      mcp_servers: Object.fromEntries(codexServers.map((n) => [n, { enabled: false }])),
      ...(g && { model: g.model, model_provider: 'landhub', model_providers: { landhub: { name: 'LiteLLM', base_url: `${g.url}/v1`, env_key: 'LANDHUB_GATEWAY_KEY', wire_api: 'responses' } } }),
    };
    // Its read-only sandbox stays on for every agent. A change or a command beyond it asks, and the hub decides.
    return { env: { CODEX_PATH: launch.executable ?? '', NO_BROWSER: '1', INITIAL_AGENT_MODE: 'read-only', CODEX_CONFIG: JSON.stringify(config), ...(g && { MODEL_PROVIDER: 'landhub', LANDHUB_GATEWAY_KEY: g.key || 'none' }) } };
  }
  return { env: {} };
}

const KEEP = /^(HOME|USER|LOGNAME|SHELL|LANG|LC_\w+|TMPDIR|TEMP|TMP|TERM|XDG_\w+|USERPROFILE|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES(\(X86\))?|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|PATHEXT|USERNAME|CLAUDE_CONFIG_DIR|CODEX_HOME|NODE_EXTRA_CA_CERTS|SSL_CERT_FILE|(HTTPS?|NO|ALL)_PROXY)$/i;
/** What a tool may know of the hub's own surroundings: not its keys, and not the API keys that happen to be set. */
export const plainEnv = (env: NodeJS.ProcessEnv) => Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => KEEP.test(e[0]) && e[1] !== undefined));

type ToolCall = Partial<acp.ToolCall> & { toolCallId: string };
/** Whether a call goes to the hub's own tools, which check every call themselves. */
export function isHubCall(c: ToolCall): boolean {
  const name = (c._meta?.claudeCode as { toolName?: string } | undefined)?.toolName;
  if (name) return name.startsWith(`mcp__${HUB_SERVER}__`);
  return !!c._meta?.is_mcp_tool_call && (c.rawInput as { server?: string } | undefined)?.server === HUB_SERVER;
}

/** A request for permission in words, with exactly what would happen. */
export function describePermission(c: ToolCall, cwd: string): PermissionAsk {
  const raw = (c.rawInput ?? {}) as Record<string, unknown>;
  const diffs = (c.content ?? []).filter((x) => x.type === 'diff');
  const cmd = Array.isArray(raw.command) ? raw.command.join(' ') : typeof raw.command === 'string' ? raw.command : undefined;
  if (cmd) {
    const where = typeof raw.cwd === 'string' ? raw.cwd : cwd;
    return { reads: false, what: `Run a command in ${where}`, preview: cmd, args: { command: cmd, cwd: where } };
  }
  if (diffs.length) {
    const lines = (t: string | null | undefined, sign: string) => (t ? t.split('\n').map((l) => `${sign} ${l}`).join('\n') : '');
    return {
      reads: false,
      what: `Change ${diffs.map((d) => d.path).join(', ')}`,
      preview: diffs.map((d) => [d.path, lines(d.oldText, '-'), lines(d.newText, '+')].filter(Boolean).join('\n')).join('\n\n'),
      args: { changes: diffs.map((d) => ({ path: d.path, from: d.oldText ?? null, to: d.newText })) },
    };
  }
  const reads = c.kind === 'read' || c.kind === 'search';
  return { reads, what: c.title || 'Use one of its own tools', preview: JSON.stringify(raw, null, 2), args: { title: c.title ?? '', ...raw } };
}

const running = new Set<number>();
function stop(pid: number | undefined) {
  if (!pid || !running.delete(pid)) return;
  try {
    // The adapter and everything it started.
    if (process.platform === 'win32') execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(-pid, 'SIGKILL');
  } catch {
    // Already gone.
  }
}
process.on('exit', () => running.forEach(stop));

/** One turn of one agent: starts the tool, opens or resumes the session, says the prompt and follows it to its end. */
export async function acpTurn(t: Turn, codexServers?: string[]): Promise<TurnEnd> {
  t.signal.throwIfAborted();
  const { env, meta, mode } = restrictions(t, codexServers);
  const child = spawn(t.launch.command, t.launch.args, { cwd: t.cwd, env: { ...t.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true });
  if (child.pid) running.add(child.pid);
  let noise = '';
  child.stderr.on('data', (d) => (noise = (noise + d).slice(-4000)));
  child.stdin.on('error', () => undefined);
  const broke = new Promise<never>((_, reject) => {
    child.once('error', (e) => reject(new ToolFailed(`${t.launch.name} could not be started: ${e.message}`)));
    child.once('exit', (code) => reject(new ToolFailed(`${t.launch.name} stopped by itself${code ? ` (${code})` : ''}.`)));
    t.signal.addEventListener('abort', () => reject(t.signal.reason), { once: true });
  });
  broke.catch(() => undefined);

  const calls = new Map<string, ToolCall>();
  let text = '';
  let message: string | null | undefined;
  let replaying = true;
  let parked = false;
  let refused = '';
  const conn = acp
    .client({ name: 'landhub' })
    .onRequest(acp.methods.client.session.requestPermission, async ({ params }) => {
      const pick = (yes: boolean): acp.RequestPermissionResponse => {
        const o = params.options.find((x) => x.kind === (yes ? 'allow_once' : 'reject_once')) ?? (yes ? undefined : params.options.find((x) => x.kind.startsWith('reject')));
        return { outcome: o ? { outcome: 'selected', optionId: o.optionId } : { outcome: 'cancelled' } };
      };
      const call = { ...calls.get(params.toolCall.toolCallId), ...Object.fromEntries(Object.entries(params.toolCall).filter(([, v]) => v != null)) } as ToolCall;
      const before = calls.get(params.toolCall.toolCallId);
      if (isHubCall(call) || (before && isHubCall(before))) return pick(true);
      const ask = describePermission(call, t.cwd);
      if (!(ask.reads ? t.can.read : t.can.write)) {
        refused = `${ask.what}: this agent isn’t allowed to do that. Nothing was done.`;
        return pick(false);
      }
      const { say, text: why } = await t.onPermission(ask);
      if (say === 'later') {
        parked = true;
        void conn.agent.notify(acp.methods.agent.session.cancel, { sessionId: params.sessionId }).catch(() => undefined);
        return { outcome: { outcome: 'cancelled' } };
      }
      if (say === 'no') refused = `${ask.what}: ${why}`;
      return pick(say === 'yes');
    })
    .onNotification(acp.methods.client.session.update, ({ params: { update: u } }) => {
      if (replaying) return;
      if (u.sessionUpdate === 'agent_message_chunk') {
        // Only its last message is the answer: what it says between two tool calls is thinking aloud.
        if (u.messageId && message && u.messageId !== message) text = '';
        message = u.messageId ?? message;
        if (u.content.type === 'text') text += u.content.text;
      } else if (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') {
        if (u.sessionUpdate === 'tool_call') text = '';
        const known = calls.get(u.toolCallId);
        const now = { ...known, ...Object.fromEntries(Object.entries(u).filter(([, v]) => v != null)), _meta: { ...known?._meta, ...u._meta } } as ToolCall;
        calls.set(u.toolCallId, now);
        if (u.status === 'completed' && known?.status !== 'completed' && !isHubCall(now)) t.onWork(now.title ?? 'Used one of its own tools');
      } else if (u.sessionUpdate === 'usage_update' && u.cost?.currency === 'USD') t.onCost(u.cost.amount);
    })
    .connect(acp.ndJsonStream(Writable.toWeb(child.stdin) as WritableStream<Uint8Array>, Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>));

  const work = async (): Promise<TurnEnd> => {
    const { agent } = conn;
    const to = acp.methods.agent;
    const init = await agent.request(to.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {}, clientInfo: { name: 'landhub', title: 'Multi-agent hub', version: '1.0.0' } });
    const caps = init.agentCapabilities;
    if (!caps?.mcpCapabilities?.http) throw new ToolFailed(`${t.launch.name} can’t use the hub’s tools: it has no support for MCP over HTTP.`);
    const own = caps.sessionCapabilities?.systemPrompt;
    const settings: acp.NewSessionRequest = {
      cwd: t.cwd,
      mcpServers: [{ type: 'http', name: HUB_SERVER, url: t.tools.url, headers: [{ name: 'Authorization', value: `Bearer ${t.tools.token}` }] }],
      ...(own && { systemPrompt: { mode: own.mode?.override ? 'override' : 'append', content: [{ type: 'text', text: t.system }] } }),
      ...(meta && { _meta: meta }),
    };
    let sessionId = t.session;
    if (sessionId) {
      try {
        if (caps.sessionCapabilities?.resume) await agent.request(to.session.resume, { ...settings, sessionId });
        else if (caps.loadSession) await agent.request(to.session.load, { ...settings, sessionId });
        else sessionId = undefined;
      } catch {
        // Cleaned up by the tool, or made with another model: start over with everything there is to know.
        sessionId = undefined;
      }
    }
    const continued = !!sessionId;
    sessionId ??= (await agent.request(to.session.new, settings)).sessionId;
    if (mode) await agent.request(to.session.setMode, { sessionId, modeId: mode });
    await t.onSession(sessionId);
    replaying = false;
    const said = t.prompt(continued);
    const r = await agent.request(to.session.prompt, { sessionId, prompt: [{ type: 'text', text: own || continued ? said : `${t.system}\n\n${said}` }] });
    const u = (r as acp.PromptResponse & { usage?: { inputTokens: number; outputTokens: number; cachedReadTokens?: number | null; cachedWriteTokens?: number | null } | null }).usage;
    if (r.stopReason === 'refusal') throw new ToolFailed('The model refused this.');
    if (r.stopReason === 'cancelled' && !parked && !refused) throw new ToolFailed(`${t.launch.name} stopped before it was done.`);
    return { text: text.trim(), stop: r.stopReason, ...(r.stopReason === 'cancelled' && refused && { refused }), ...(u && { usage: { input: u.inputTokens + (u.cachedReadTokens ?? 0) + (u.cachedWriteTokens ?? 0), output: u.outputTokens } }) };
  };
  try {
    return await Promise.race([work(), broke]);
  } catch (e) {
    if (t.signal.aborted || e instanceof ToolFailed) throw e;
    // When the tool dies, its connection closes a moment before its exit is known, and only the exit says why.
    if (/connection closed/i.test((e as Error)?.message)) await Promise.race([broke, new Promise((r) => setTimeout(r, 1000))]);
    throw new ToolFailed(explain(t.launch.name, e, noise));
  } finally {
    stop(child.pid);
  }
}

/** A protocol error as a sentence that helps. */
export function explain(name: string, e: unknown, noise: string): string {
  const err = e as { code?: number; message?: string; data?: unknown };
  const all = `${err?.message ?? ''} ${typeof err?.data === 'string' ? err.data : JSON.stringify(err?.data ?? '')}`;
  if (err?.code === -32000 || /auth.*(required|fail)|not logged in|please (run )?\/?login|sign in/i.test(all)) return `${name} isn’t signed in. Open it once in a terminal, sign in, then run this again.`;
  if (/rate.?limit|usage limit|quota/i.test(all)) return `${name} says its usage limit is reached. Try again later.`;
  const last = noise.trim().split('\n').at(-1)?.slice(0, 200);
  return `${name} reported a problem: ${(err?.message ?? 'unknown').slice(0, 300)}${err?.message === 'Internal error' && last ? ` (${last})` : ''}`;
}
