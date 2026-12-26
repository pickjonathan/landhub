import { expect, sent, slackEvent, standardWebhook, test, unique } from './hub';

const run = async (res: { status(): number; json(): Promise<unknown>; text(): Promise<string> }) => {
  expect(res.status(), await res.text()).toBe(202);
  return ((await res.json()) as { run: string }).run;
};

test('a signed event starts one run, once', async ({ request, mira }) => {
  const hook = await mira.hook({ lead: 'invoice', events: ['invoice'] });
  const event = standardWebhook(hook.secret as string, { type: 'invoice.created', text: 'INV-1 and INV-2, same amount' });
  const id = await run(await request.post(hook.url, event));
  expect(await run(await request.post(hook.url, event))).toBe(id);
  const done = await mira.until(id, 'completed');
  expect(done.events.slice(0, 2)).toMatchObject([{ k: 'trigger', src: 'bell' }, { k: 'match', name: 'Test hook' }]);

  const old = standardWebhook(hook.secret as string, { text: 'late' }, 'x', Math.floor(Date.now() / 1000) - 600);
  expect((await request.post(hook.url, old)).status()).toBe(401);
  expect((await request.post(hook.url, { ...event, data: event.data.replace('INV-2', 'INV-3') })).status()).toBe(401);
  expect((await request.post(hook.url, { data: '{}' })).status()).toBe(401);
  expect((await request.post(`${hook.url}x`, event)).status()).toBe(404);
  const other = await request.post(hook.url, standardWebhook(hook.secret as string, { type: 'payment.made', text: 'x' }));
  expect(await other.json()).toEqual({ ignored: 'Filtered out.' });
  await mira.call('PATCH', `/v1/endpoints/${hook.id}`, { on: false });
  expect(await (await request.post(hook.url, standardWebhook(hook.secret as string, { type: 'invoice.created', text: 'x' }))).json()).toEqual({ ignored: 'This webhook is off.' });
});

test('Slack: answers alone where that was allowed in advance, and never answers itself', async ({ request, mira }) => {
  await mira.connect('slack', 'mira');
  const signingSecret = 'a'.repeat(32);
  const hook = await mira.hook({ provider: 'slack', signingSecret, lead: 'slack', alone: ['slack.post'], channels: ['#launch'] });
  expect(hook.secret).toBeUndefined();
  const words = unique('All good');
  const id = await run(await request.post(hook.url, slackEvent(signingSecret, { text: `<@U0HUB> Tell #launch ${words}` })));
  const done = await mira.until(id, 'completed');
  expect(done.events[0]).toMatchObject({ k: 'trigger', from: 'Theo', where: '#launch' });
  expect(done.events.some((e) => e.k === 'ask')).toBe(false);
  expect((await sent()).filter((s) => s.text === words)).toHaveLength(1);
  expect(await (await request.post(hook.url, slackEvent(signingSecret, { text: 'hello', bot_id: 'B1' }))).json()).toHaveProperty('ignored');
  expect(await (await request.post(hook.url, slackEvent(signingSecret, { text: 'hello', channel: 'C0SUPPORT' }))).json()).toEqual({ ignored: 'Filtered out.' });
});

test('a tool that is never allowed is refused without asking', async ({ request, mira }) => {
  await mira.connect('slack', 'mira');
  const hook = await mira.hook({ lead: 'slack', never: ['slack.post'] });
  const words = unique('Not this');
  const id = await run(await request.post(hook.url, standardWebhook(hook.secret as string, { text: `Tell #launch ${words}` })));
  const done = await mira.until(id, 'completed');
  expect(done.events.map((e) => e.k)).toContain('refuse');
  expect((await sent()).some((s) => s.text === words)).toBe(false);
});

test('hands work to a helper, which waits for the person, and the lead still gets the result', async ({ request, mira }) => {
  await mira.connect('slack', 'mira');
  await mira.connect('github', 'mira');
  const hook = await mira.hook({ lead: 'slack', allow: ['review', 'research'] });
  const id = await run(await request.post(hook.url, standardWebhook(hook.secret as string, { text: 'Please review pull request 318' })));
  const waiting = await mira.until(id, 'input_required');
  await expect.poll(async () => (await mira.run(id)).pending.length).toBe(1);
  const { pending } = await mira.run(id);
  expect(pending).toMatchObject([{ agent: 'review', what: 'Comment on acme/shop pull request 318 as you' }]);
  expect(waiting.events.find((e) => e.k === 'handoff')).toMatchObject({ from: 'slack', to: 'review' });
  await new Promise((r) => setTimeout(r, 4000)); // the lead ends its turn meanwhile
  await mira.answer(id, pending[0].id, true);
  const done = await mira.until(id, 'completed');
  const kinds = done.events.map((e) => e.k);
  expect(kinds.indexOf('decide')).toBeLessThan(kinds.indexOf('handoff'));
  expect(kinds).toEqual(expect.arrayContaining(['work', 'act', 'return', 'result', 'end']));
  expect(done.helpers).toEqual(['review']);
});

test('a webhook belongs to one person', async ({ mira, theo }) => {
  const hook = await mira.hook({});
  await theo.call('PATCH', `/v1/endpoints/${hook.id}`, { on: false }, 404);
  await theo.call('DELETE', `/v1/endpoints/${hook.id}`, undefined, 404);
  await mira.call('POST', '/v1/endpoints', { name: 'x', provider: 'signed', lead: 'nope' }, 404);
  await mira.call('POST', '/v1/endpoints', { name: 'x', provider: 'signed', lead: 'slack', alone: ['slack.read'] }, 400);
  await mira.call('DELETE', `/v1/endpoints/${hook.id}`);
});

test('an agent can’t bring back one that is already in the chain', async ({ request, mira }) => {
  await mira.connect('slack', 'mira');
  await mira.connect('github', 'mira');
  const hook = await mira.hook({ lead: 'slack', allow: ['review'] });
  const id = await run(await request.post(hook.url, standardWebhook(hook.secret as string, { text: 'ask review to ask slack to say hello' })));
  const done = await mira.until(id, 'completed');
  expect(done.helpers).toEqual(['review']);
  expect(done.events.find((e) => e.k === 'refuse')).toMatchObject({ agent: 'review', text: 'Asked for slack, which is already part of this run.' });
});
