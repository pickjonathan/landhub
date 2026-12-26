/**
 * An ACP agent without a model, to test the desktop app with. What it is told decides what it does:
 *   hand 'job' to helper · post "words" to #channel · ask "question" · run "command" · try "command" (like run, but a no ends its turn, as with Codex) · wait · crash · anything else: says it back
 */
import * as acp from '@agentclientprotocol/sdk';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { randomUUID } from 'node:crypto';
import { Readable, Writable } from 'node:stream';

const to = acp.methods.agent;
const sessions = new Map();

const keep = (id, p) => sessions.set(id, { server: p.mcpServers[0], stopped: false });
async function tool(server, name, args) {
  const client = new Client({ name: 'scripted', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers: Object.fromEntries(server.headers.map((h) => [h.name, h.value])) } }));
  try {
    return (await client.callTool({ name, arguments: args })).content.map((c) => c.text).join('\n');
  } finally {
    await client.close();
  }
}

async function answer(text, s, id, conn) {
  // A later turn starts with news from the hub, not with a job.
  if (!text.includes('<message>')) return /cut short|was closed/i.test(text) ? `Back again. ${text}` : `Then: ${text}`;
  const job = /<message>\n([\s\S]*?)\n<\/message>/.exec(text)[1];
  if (/^hand/.test(job)) {
    const [, task, choice] = /^hand '([^']*)' to (\w+)/.exec(job);
    return `The helper says: ${await tool(s.server, 'choose_helper', { choice, reasons: [{ id: choice, why: 'I was told to.' }], task })}`;
  }
  const words = /"([^"]*)"/.exec(job)?.[1] ?? '';
  if (/^post/.test(job)) return `Slack says: ${await tool(s.server, 'slack_post', { channel: /#\S+/.exec(job)[0], text: words })}`;
  if (/^ask/.test(job)) return `You said: ${await tool(s.server, 'ask_person', { question: words })}`;
  if (/^(run|try)/.test(job)) {
    const { outcome } = await conn.request(acp.methods.client.session.requestPermission, {
      sessionId: id,
      toolCall: { toolCallId: randomUUID(), kind: 'execute', title: words, rawInput: { command: words } },
      options: [
        { optionId: 'always', name: 'Always', kind: 'allow_always' },
        { optionId: 'yes', name: 'Yes', kind: 'allow_once' },
        { optionId: 'no', name: 'No', kind: 'reject_once' },
      ],
    });
    if (/^try/.test(job) && outcome.optionId === 'no') s.stopped = true;
    return `Permission: ${outcome.optionId ?? outcome.outcome}`;
  }
  if (/^wait/.test(job)) await new Promise((r) => setTimeout(r, 120_000));
  if (/^crash/.test(job)) process.exit(3);
  return `Heard: ${job}`;
}

acp
  .agent({ name: 'scripted' })
  .onRequest(to.initialize, () => ({ protocolVersion: acp.PROTOCOL_VERSION, agentCapabilities: { mcpCapabilities: { http: true }, sessionCapabilities: { resume: {} } }, authMethods: [] }))
  .onRequest(to.session.new, ({ params }) => {
    const sessionId = randomUUID();
    keep(sessionId, params);
    return { sessionId };
  })
  .onRequest(to.session.resume, ({ params }) => {
    keep(params.sessionId, params);
    return {};
  })
  .onNotification(to.session.cancel, ({ params }) => {
    const s = sessions.get(params.sessionId);
    if (s) s.stopped = true;
  })
  .onRequest(to.session.prompt, async ({ params, client }) => {
    const s = sessions.get(params.sessionId);
    const text = await answer(params.prompt.map((p) => p.text).join('\n'), s, params.sessionId, client);
    if (s.stopped) return { stopReason: 'cancelled' };
    await client.notify(acp.methods.client.session.update, { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', messageId: randomUUID(), content: { type: 'text', text } } });
    return { stopReason: 'end_turn' };
  })
  .connect(acp.ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
