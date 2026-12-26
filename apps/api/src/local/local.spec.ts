import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { describePermission, explain, isHubCall, plainEnv, restrictions } from './acp';
import { checkFolder, type Launch, olderThan, splitCommand, versionOf } from './local.service';

const launch = (flavor: Launch['flavor'], more: Partial<Launch> = {}): Launch => ({ id: flavor, name: flavor, flavor, command: 'node', args: [], executable: '/bin/tool', ...more });
const none = { read: false, write: false };

describe('what a tool on this computer may do', () => {
  const claude = (can: typeof none) => (restrictions({ launch: launch('claude'), can }).meta as { claudeCode: { options: Record<string, unknown> } }).claudeCode.options;
  const codex = (can: typeof none, servers: string[] = [], l = launch('codex')) => {
    const { env } = restrictions({ launch: l, can }, servers);
    return { env, config: JSON.parse(env.CODEX_CONFIG) };
  };

  it('Claude Code has no tools of its own, and nothing of the person’s set-up', () => {
    expect(claude(none)).toMatchObject({ tools: [], settingSources: [], strictMcpConfig: true, allowDangerouslySkipPermissions: false });
    expect(restrictions({ launch: launch('claude'), can: none }).mode).toBe('default');
  });
  it('Claude Code gets reading and changing files one by one', () => {
    expect(claude({ read: true, write: false }).tools).toEqual(['Read', 'Glob', 'Grep']);
    expect(claude({ read: true, write: true }).tools).toEqual(expect.arrayContaining(['Edit', 'Write', 'Bash']));
  });
  it('Codex stays in its read-only sandbox, without a shell unless it may read files', () => {
    const { env, config } = codex(none, ['desktop-control', 'notes']);
    expect(env.INITIAL_AGENT_MODE).toBe('read-only');
    expect(config.features).toMatchObject({ shell_tool: false, unified_exec: false, computer_use: false, browser_use: false, apps: false });
    expect(config.mcp_servers).toEqual({ 'desktop-control': { enabled: false }, notes: { enabled: false } });
    expect(config.web_search).toBe('disabled');
    expect(codex({ read: true, write: true }).config.features.shell_tool).toBeUndefined();
    expect(codex({ read: true, write: true }).env.INITIAL_AGENT_MODE).toBe('read-only');
  });
  it('both take their model from LiteLLM when that is set', () => {
    const gateway = { url: 'http://localhost:44000', model: 'hub', key: 'sk-1' };
    expect(restrictions({ launch: launch('claude', { gateway }), can: none }).env).toMatchObject({ ANTHROPIC_BASE_URL: gateway.url, ANTHROPIC_AUTH_TOKEN: 'sk-1', ANTHROPIC_MODEL: 'hub' });
    const c = codex(none, [], launch('codex', { gateway }));
    expect(c.config).toMatchObject({ model: 'hub', model_provider: 'landhub', model_providers: { landhub: { base_url: 'http://localhost:44000/v1' } } });
    expect(JSON.stringify(c.config)).not.toContain('sk-1');
  });
  it('none of them sees the hub’s keys, or API keys that happen to be set', () => {
    expect(plainEnv({ HOME: '/h', LANG: 'en', HUB_MASTER_KEY: 'x', DATABASE_URL: 'x', DESKTOP_SECRET: 'x', ANTHROPIC_API_KEY: 'x', OPENAI_API_KEY: 'x', AWS_SECRET_ACCESS_KEY: 'x', NODE_OPTIONS: 'x' })).toEqual({ HOME: '/h', LANG: 'en' });
  });
});

describe('a tool asking for permission', () => {
  it('is let through only for the hub’s own tools, which check for themselves', () => {
    expect(isHubCall({ toolCallId: '1', _meta: { claudeCode: { toolName: 'mcp__hub__slack_post' } } })).toBe(true);
    expect(isHubCall({ toolCallId: '1', _meta: { is_mcp_tool_call: true }, rawInput: { server: 'hub', tool: 'slack_post' } })).toBe(true);
    for (const other of [{ _meta: { claudeCode: { toolName: 'Bash' } }, rawInput: { server: 'hub' } }, { _meta: { claudeCode: { toolName: 'mcp__hubby__x' } } }, { rawInput: { server: 'hub' } }, { _meta: { is_mcp_tool_call: true }, rawInput: { server: 'other' } }, { title: 'hub: slack_post' }])
      expect(isHubCall({ toolCallId: '1', ...other }), JSON.stringify(other)).toBe(false);
  });
  it('shows the exact command, or the exact change', () => {
    expect(describePermission({ toolCallId: '1', kind: 'execute', rawInput: { command: 'rm -r x', description: 'tidy up' } }, '/w')).toEqual({ reads: false, what: 'Run a command in /w', preview: 'rm -r x', args: { command: 'rm -r x', cwd: '/w' } });
    const edit = describePermission({ toolCallId: '1', kind: 'edit', content: [{ type: 'diff', path: '/w/a', oldText: 'one', newText: 'two' }] }, '/w');
    expect(edit).toMatchObject({ reads: false, what: 'Change /w/a', preview: '/w/a\n- one\n+ two' });
  });
  it('counts as a change unless it says it only reads', () => {
    expect(describePermission({ toolCallId: '1', kind: 'read', title: 'Read /etc/hosts' }, '/w').reads).toBe(true);
    for (const kind of ['other', 'fetch', 'move', 'delete', undefined] as const) expect(describePermission({ toolCallId: '1', kind, title: 'x' }, '/w').reads).toBe(false);
  });
});

describe('settings', () => {
  it('a command is split without a shell', () => {
    expect(splitCommand('goose  acp --flag "two words" \'$HOME;ls\'')).toEqual(['goose', 'acp', '--flag', 'two words', '$HOME;ls']);
    expect(splitCommand('  ')).toEqual([]);
  });
  it('versions compare by number', () => {
    expect(versionOf('codex-cli 0.146.1')).toBe('0.146.1');
    expect(olderThan('0.146.1', '0.166.0')).toBe(true);
    expect(olderThan('2.10.0', '2.9.9')).toBe(false);
    expect(olderThan('1.2.3', '1.2.3')).toBe(false);
  });
  it('an agent gets one folder, never everything', () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'home-')));
    mkdirSync(join(home, 'code'));
    writeFileSync(join(home, 'file'), '');
    expect(checkFolder(join(home, 'code'), home)).toEqual({ path: join(home, 'code') });
    for (const bad of ['', 'code', '/', home, `${home}/code/..`, join(home, '..'), join(home, 'file'), join(home, 'nope')]) expect(checkFolder(bad, home), bad).toHaveProperty('problem');
  });
});

it('a missing sign-in and a used-up limit are said in words', () => {
  expect(explain('Codex', { code: -32000, message: 'Authentication required' }, '')).toMatch(/isn’t signed in/);
  expect(explain('Claude Code', { message: 'Usage limit reached' }, '')).toMatch(/limit/);
  expect(explain('X', { message: 'Internal error' }, 'a\nboom')).toMatch(/boom/);
});
