import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { createServer, type Server } from 'node:http';
import { z } from 'zod';
import { ASK_PERSON, CHOOSE_HELPER, isFinal, toolById, toolByMcpName } from '@landhub/shared';
import { type AgentRow, AgentsService } from '../agents/agents.service';
import { KeysService } from '../auth/keys.service';
import { PeopleService, type Person } from '../auth/people.service';
import { ConnectionsService } from '../connections/connections.service';
import { SlackNames } from '../connections/slack-names';
import { AuditService } from '../core/audit.service';
import { CONFIG, type Config } from '../core/config';
import { DbService } from '../core/db.service';
import { LocalService } from '../local/local.service';
import { ApprovalsService } from '../runs/approvals.service';
import { describeCall, PolicyService } from '../runs/policy.service';
import { argsHash, type RunRow, RunsService } from '../runs/runs.service';
import { isToolProblem, Toolbox, ToolError } from './toolbox';

interface Caller {
  run: RunRow;
  person: Person;
  agent: AgentRow;
}
/** How long a lead waits in its tool call for a helper. kagent gives up on a tool call after five minutes. */
const HELPER_WAIT_MS = 240_000;
const answer = (text: string, isError = false) => ({ content: [{ type: 'text' as const, text }], ...(isError && { isError }) });

/**
 * The tools of the agents that run on kagent, or on this computer: an MCP server on its own private port. The only credential is a run's token,
 * and it counts only while that run is working. What an agent may do is looked up here, not taken from what it says.
 */
@Injectable()
export class ToolServer implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('Tools');
  private server?: Server;

  constructor(
    @Inject(CONFIG) private readonly config: Config,
    private readonly db: DbService,
    private readonly keys: KeysService,
    private readonly people: PeopleService,
    private readonly agents: AgentsService,
    private readonly runs: RunsService,
    private readonly policy: PolicyService,
    private readonly connections: ConnectionsService,
    private readonly audit: AuditService,
    private readonly toolbox: Toolbox,
    private readonly approvals: ApprovalsService,
    private readonly local: LocalService,
    private readonly names: SlackNames,
  ) {}

  async onApplicationBootstrap() {
    const handler = createMcpHandler(({ authInfo }) => this.build(authInfo?.extra?.caller as Caller), { onerror: (e) => this.log.debug(e.message) });
    const serve = toNodeHandler(handler);
    this.server = createServer((req, res) => {
      void (async () => {
        if (new URL(req.url ?? '/', 'http://tools').pathname !== '/mcp') return void res.writeHead(404).end();
        const token = /^Bearer (\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
        const caller = token && (await this.caller(token));
        if (!token || !caller) return void res.writeHead(401, { 'www-authenticate': 'Bearer error="invalid_token"' }).end();
        await serve(Object.assign(req, { auth: { token, clientId: caller.agent.id, scopes: [], extra: { caller } } }) as never, res as never);
      })().catch((e) => {
        this.log.error(e);
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
    });
    await new Promise<void>((resolve, reject) => this.server?.once('error', reject).listen(this.config.TOOLS_PORT, this.config.TOOLS_HOST, resolve));
    this.log.log(`agents' tools on ${this.config.TOOLS_HOST}:${this.config.TOOLS_PORT}`);
  }
  onModuleDestroy() {
    this.server?.closeAllConnections();
    this.server?.close();
  }

  async caller(token: string): Promise<Caller | undefined> {
    const claims = await this.keys.verifyRunToken(token).catch(() => undefined);
    if (!claims) return undefined;
    const run = await this.db.org(claims.org, (tx) => this.runs.get(tx, claims.run_id));
    if (!run || run.state !== 'working' || run.user_id !== claims.sub || claims.act.sub !== `agent_${run.agent_id}`) return undefined;
    const [person, agent] = await Promise.all([this.people.byId(run.user_id), this.agents.version(run.agent_id, run.agent_version)]);
    return person && agent ? { run, person, agent } : undefined;
  }

  private build(c: Caller): McpServer {
    const server = new McpServer({ name: 'hub-tools', version: '1.0.0' });
    server.registerTool(
      CHOOSE_HELPER,
      {
        description: 'Say who should do this: "self", the id of one helper from your list, or "stop" when nobody should act on it. Give one sentence of reason for each option. If you name a helper, put what it needs to know in `task`; its answer comes back from this call.',
        inputSchema: z.object({ choice: z.string().max(60), reasons: z.array(z.object({ id: z.string().max(60), why: z.string().max(400) })).max(12), task: z.string().max(10_000).optional() }),
      },
      (args, ctx) => this.guarded(c, CHOOSE_HELPER, () => this.choose(c, args, ctx.mcpReq.signal)),
    );
    if (this.local.on)
      server.registerTool(
        ASK_PERSON,
        { description: `Ask ${c.person.name} one question, only when you can't go on without the answer. It comes back from this call, or later in a new message.`, inputSchema: z.object({ question: z.string().min(1).max(1000), choices: z.array(z.string().max(200)).max(8).optional() }) },
        ({ question, choices }, ctx) => this.guarded(c, ASK_PERSON, () => this.approvals.question(c, question, choices ?? [], ctx.mcpReq.signal)),
      );
    for (const name of c.agent.draft.tools.flatMap((t) => toolById(t)?.mcp ?? [])) {
      const tool = this.toolbox.tools[name];
      const writes = !!toolByMcpName(name)?.writes;
      server.registerTool(name, { description: tool.description, inputSchema: tool.schema, annotations: { readOnlyHint: !writes, openWorldHint: true } }, (args, ctx) => this.guarded(c, name, () => this.use(c, name, args as Record<string, unknown>, ctx.mcpReq.signal)));
    }
    return server;
  }

  private async guarded(c: Caller, name: string, work: () => Promise<string>) {
    try {
      return answer(await work());
    } catch (e) {
      if (!isToolProblem(e)) this.log.error(`${name} in ${c.run.id}: ${(e as Error)?.stack ?? e}`);
      const text = isToolProblem(e) ? e.message : 'The tool failed. Do not assume it did anything.';
      await this.db.org(c.run.org_id, (tx) => this.runs.log(tx, c.run, { k: 'error', agent: c.run.agent_id, text })).catch(() => undefined);
      return answer(text, true);
    }
  }

  async use(c: Caller, name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<string> {
    const info = toolByMcpName(name);
    const tool = this.toolbox.tools[name];
    const { run } = c;
    let token = '';
    if (tool.provider) {
      const found = await this.connections.token(run.org_id, run.user_id, tool.provider);
      if (!found) throw new ToolError(`${c.person.name} has no ${tool.provider} account connected.`);
      token = found;
    }
    const place = await this.names.place(run, name, args);
    if (info?.writes) {
      if (this.local.on) {
        // Nothing sits between the agent and this call, so the question is asked here.
        const g = await this.approvals.gate(c, { name, args }, describeCall(name, args, place), signal);
        if (g.say !== 'yes') return g.text;
      }
      // One yes, for exactly these words, used once. Without it nothing goes out, whatever the agent or kagent believes.
      const ok = await this.db.org(run.org_id, (tx) => this.approvals.use(tx, run, { name, args }));
      if (!ok) throw new ToolError(`Nothing was sent: ${c.person.name} has not approved exactly this.`);
    }
    const out = await tool.run(args as never, { org: run.org_id, token, place });
    await this.db.org(run.org_id, async (tx) => {
      await this.runs.log(tx, run, info?.writes ? { k: 'act', agent: run.agent_id, text: out.note } : { k: 'work', agent: run.agent_id, text: out.note });
      if (!info?.writes) await this.audit.write(tx, { org: run.org_id, runId: run.id, actor: `agent_${run.agent_id}`, onBehalfOf: run.user_id, action: name, decision: 'allowed' });
      await this.db.notify(tx, run);
    });
    return out.text;
  }

  // ---- handing work to another agent

  private async choose(c: Caller, args: { choice: string; reasons: { id: string; why: string }[]; task?: string }, signal: AbortSignal): Promise<string> {
    const { run, person } = c;
    const helpers = await this.policy.helpers(run, person);
    const helper = helpers.find((h) => h.id === args.choice);
    const known = new Set(['self', 'stop', ...helpers.map((h) => h.id)]);
    if (!known.has(args.choice)) {
      const chain = await this.db.org(run.org_id, async (tx) => {
        const line = await this.policy.chain(tx, run);
        await this.runs.log(tx, run, { k: 'refuse', by: 'hub', agent: run.agent_id, text: line.includes(args.choice) ? `Asked for ${args.choice}, which is already part of this run.` : `Asked for ${args.choice}, which it may not use here.` });
        await this.audit.write(tx, { org: run.org_id, runId: run.id, actor: `agent_${run.agent_id}`, onBehalfOf: run.user_id, action: `hand to ${args.choice}`, decision: line.includes(args.choice) ? 'refused: already in the chain' : 'refused: not allowed here' });
        await this.db.notify(tx, run);
        return line;
      });
      throw new ToolError(chain.includes(args.choice) ? `${args.choice} is already in this chain. Answer yourself.` : `You can't ask “${args.choice}”. Choose from: ${[...known].join(', ')}.`);
    }
    const why = new Map(args.reasons.map((r) => [r.id, r.why]));
    const options = [...known].filter((id) => id === args.choice || why.has(id)).map((id) => ({ id, ...(id === args.choice && { pick: true }), ...(why.get(id) && { why: why.get(id) as string }) }));
    await this.db.org(run.org_id, async (tx) => {
      await this.runs.log(tx, run, { k: 'decide', agent: run.agent_id, options });
      // Some models say “stop” when they mean “done”. What already went out can't have been held back.
      if (args.choice === 'stop') await tx.query(`update runs set stopped = true where id = $1 and not exists (select 1 from approvals where run_id = $1 and state = 'used')`, [run.id]);
      await this.db.notify(tx, run);
    });
    if (args.choice === 'self') return 'Noted. Go on yourself.';
    if (args.choice === 'stop') return 'Noted. Do nothing more; say in one or two sentences why.';
    if (!helper) throw new ToolError('That helper is not available.');
    const task = args.task?.trim();
    if (!task) throw new ToolError('Say in `task` what the helper should do.');

    const child = await this.runs.start(person, { agent: helper, input: task, source: 'handoff', clientId: `run:${run.id}`, parent: run, idempotencyKey: argsHash({ to: helper.id, task }), trigger: { k: 'trigger', src: 'bell', from: run.agent_id, where: '', text: task } });
    const read = () => this.db.org(run.org_id, (tx) => this.runs.get(tx, child.id));
    // Waiting for a person can take days: don't hold the lead's call open for that.
    await this.runs.until(run.root_run_id, HELPER_WAIT_MS, async () => !['queued', 'working'].includes((await read())?.state ?? ''), signal);
    const done = await this.db.org(run.org_id, async (tx) => {
      const now = await this.runs.get(tx, child.id, true);
      if (now && !isFinal(now.state)) await tx.query(`update runs set late = true where id = $1`, [child.id]);
      return now;
    });
    if (!done || !isFinal(done.state)) return `${helper.draft.name} is not done yet${done?.state === 'working' ? '' : `: it is waiting for ${person.name}`}. You will get its result in a new message. End your turn now with one short sentence.`;
    return `${helper.draft.name} (${done.state}):\n${done.output ?? ''}`;
  }
}
