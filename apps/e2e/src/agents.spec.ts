import { type AgentView, BLANK_DRAFT } from '@landhub/shared';
import { expect, test, unique } from './hub';

const draft = (name: string) => ({ ...BLANK_DRAFT, name, description: 'Answers short test messages in one sentence.', instructions: 'Answer the message in one short sentence. Never do anything else than that.' });
const ids = async (hub: { call<T>(m: string, p: string): Promise<T> }) => (await hub.call<AgentView[]>('GET', '/v1/agents')).map((a) => a.id);

test('a new agent is deployed to kagent, runs, gets a new version, pauses and goes', async ({ mira, theo, omar }) => {
  test.setTimeout(150_000);
  const a = await mira.publish({ ...draft(unique('Echo')), visible_to: 'org' });
  expect(a).toMatchObject({ version: 1, status: 'live', mine: true, orgName: 'Northwind' });
  expect(await ids(theo)).toContain(a.id);
  expect(await ids(omar)).not.toContain(a.id);
  await omar.call('POST', '/v1/runs', { agent: a.id, input: 'hi' }, 404);
  await theo.call('POST', `/v1/agents/${a.id}/pause`, {}, 403);

  await mira.ready(a.id);
  const run = await theo.start(a.id, 'Hello there');
  expect((await theo.until(run.id, 'completed')).events.at(-2)).toMatchObject({ k: 'result', text: expect.stringContaining('Hello there') });

  const next = await mira.call<{ id: string; version: number }>('POST', '/v1/drafts', { draft: { ...draft(a.name), visible_to: 'me' }, agent_id: a.id });
  expect(next.version).toBe(2);
  expect(await mira.call('POST', `/v1/drafts/${next.id}/publish`)).toMatchObject({ id: a.id, version: 2 });
  expect(await ids(theo)).not.toContain(a.id);
  expect(await mira.call('POST', `/v1/agents/${a.id}/pause`)).toMatchObject({ status: 'paused' });
  await mira.call('POST', '/v1/runs', { agent: a.id, input: 'hi' }, 404);
  await mira.call('DELETE', `/v1/agents/${a.id}`);
  expect(await ids(mira)).not.toContain(a.id);
});

test('outside organisations wait for a reviewer, who is not the author', async ({ mira, theo, omar }) => {
  const a = await mira.publish({ ...draft(unique('Public')), visible_to: 'public' });
  expect(a.status).toBe('review');
  expect(await ids(omar)).not.toContain(a.id);
  await mira.call('POST', `/v1/agents/${a.id}/approve`, {}, 403);
  await omar.call('POST', `/v1/agents/${a.id}/approve`, {}, 404);
  expect(await theo.call('POST', `/v1/agents/${a.id}/approve`)).toMatchObject({ status: 'live' });
  expect(await ids(omar)).toContain(a.id);
  await mira.call('DELETE', `/v1/agents/${a.id}`);
});

test('drafts are checked, private, and only for builders', async ({ mira, theo, omar }) => {
  const bad = await mira.call<{ id: string; problems: string[] }>('POST', '/v1/drafts', { draft: { ...draft('Slack sender'), tools: ['nope'] } });
  expect(bad.problems).toHaveLength(2);
  await mira.call('POST', `/v1/drafts/${bad.id}/publish`, {}, 422);
  await omar.call('GET', `/v1/drafts/${bad.id}`, undefined, 404);
  await omar.call('POST', `/v1/drafts/${bad.id}/publish`, {}, 404);
  await theo.call('POST', '/v1/drafts', { draft: draft('Mine') }, 403);
  const inside = await mira.call<{ id: string }>('POST', '/v1/drafts', { draft: { ...draft(unique('Partner')), runs: 'a2a', instructions: '', card_url: 'https://localtest.me/card.json' } });
  await mira.call('POST', `/v1/drafts/${inside.id}/publish`, {}, 422);
  await mira.call('DELETE', `/v1/drafts/${bad.id}`);
});
