import { expect, sent, test, unique } from './hub';

test('an agent without tools answers', async ({ mira }) => {
  const run = await mira.start('invoice', 'Are INV-1 and INV-2 duplicates?');
  const done = await mira.until(run.id, 'completed');
  expect(done.events.map((e) => e.k)).toEqual(['trigger', 'result', 'end']);
});

test('asks for the account, then for the post, and posts as the person', async ({ mira }) => {
  await mira.call('DELETE', '/v1/connections/slack');
  const words = unique('The rollout moved to Tuesday');
  const run = await mira.start('slack', `Tell #launch that ${words}`);
  const waiting = await mira.until(run.id, 'auth_required');
  expect(waiting.pending).toMatchObject([{ kind: 'connect', provider: 'slack' }]);
  await mira.connect('slack', 'mira');

  const asks = await mira.until(run.id, 'input_required');
  expect(asks.pending).toMatchObject([{ kind: 'approval', what: 'Post to #launch as you', preview: words }]);
  expect((await sent()).some((s) => s.text === words)).toBe(false);
  await mira.answer(run.id, asks.pending[0].id, true);
  const done = await mira.until(run.id, 'completed');
  expect(done.events.filter((e) => e.k === 'act')).toHaveLength(1);
  expect((await sent()).filter((s) => s.text === words)).toMatchObject([{ as: 'mira', channel: '#launch' }]);
  await mira.call('POST', `/v1/runs/${run.id}/answer`, { approval: asks.pending[0].id, yes: true }, 409);

  const audit = await mira.call<{ action: string; onBehalfOf?: string; prevHash: string; hash: string }[]>('GET', `/v1/runs/${run.id}/audit`);
  expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['slack_post', 'finish']));
});

test('a declined post is not sent', async ({ theo }) => {
  await theo.connect('slack', 'theo');
  const words = unique('Lunch is on me');
  const run = await theo.start('slack', `Tell #launch ${words}`);
  const asks = await theo.until(run.id, 'input_required');
  await theo.answer(run.id, asks.pending[0].id, false);
  const done = await theo.until(run.id, 'completed');
  expect(done.events.some((e) => e.k === 'act')).toBe(false);
  expect((await sent()).some((s) => s.text === words)).toBe(false);
});

test('nobody else sees or answers a private run', async ({ theo, mira, omar }) => {
  await theo.connect('slack', 'theo');
  const run = await theo.start('slack', `Tell #launch ${unique('secret')}`);
  const asks = await theo.until(run.id, 'input_required');
  for (const other of [mira, omar]) {
    await other.call('GET', `/v1/runs/${run.id}`, undefined, 404);
    await other.call('GET', `/v1/runs/${run.id}/audit`, undefined, 404);
    await other.call('POST', `/v1/runs/${run.id}/answer`, { approval: asks.pending[0].id, yes: true }, 404);
    await other.call('POST', `/v1/runs/${run.id}/cancel`, {}, 404);
    expect((await other.call<{ id: string }[]>('GET', '/v1/runs?whose=org')).some((r) => r.id === run.id)).toBe(false);
  }
  const over = await theo.call<{ state: string }>('POST', `/v1/runs/${run.id}/cancel`, {});
  expect(over.state).toBe('cancelled');
});

test('the API needs a session, and its own header for changes', async ({ request, mira }) => {
  expect((await request.get('/v1/me')).status()).toBe(401);
  expect((await request.get('/v1/runs')).status()).toBe(401);
  expect((await mira.http.post('/v1/runs', { data: { agent: 'invoice', input: 'x' } })).status()).toBe(403);
  const agents = await (await request.get('/v1/agents')).json();
  expect(agents.map((a: { id: string }) => a.id).sort()).toEqual(['incident', 'invoice', 'research', 'review', 'slack']);
});

test('a run can be stopped while its agent works', async ({ mira }) => {
  const run = await mira.start('invoice', 'Please wait 20 seconds');
  await mira.until(run.id, 'working');
  await new Promise((r) => setTimeout(r, 1500));
  await mira.call('POST', `/v1/runs/${run.id}/cancel`);
  const over = await mira.until(run.id, 'cancelled');
  expect(over.events.at(-1)).toMatchObject({ k: 'end', status: 'cancelled' });
  await mira.call('POST', `/v1/runs/${run.id}/cancel`, {}, 409);
  const again = await mira.call<{ id: string }>('POST', `/v1/runs/${run.id}/retry`);
  expect(again.id).not.toBe(run.id);
  await mira.call('POST', `/v1/runs/${again.id}/cancel`);
});
