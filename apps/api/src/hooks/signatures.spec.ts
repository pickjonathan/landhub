import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { passes, readEvent, signed } from './signatures';

const now = 1_700_000_000_000;
const at = String(now / 1000);
const raw = Buffer.from('{"a":1}');

describe('signatures', () => {
  // The example of Standard Webhooks' own documentation.
  it('checks Standard Webhooks', () => {
    const h = { 'webhook-id': 'msg_p5jXN8AQM9LWM0D4loKWxJek', 'webhook-timestamp': '1614265330', 'webhook-signature': 'v1,bogus v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=' };
    const body = Buffer.from('{"test": 2432232314}');
    const secret = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw';
    expect(signed('signed', secret, h, body, 1614265330_000)).toBe(true);
    expect(signed('signed', secret, h, body, 1614265330_000 + 301_000)).toBe(false);
    expect(signed('signed', secret, { ...h, 'webhook-id': 'other' }, body, 1614265330_000)).toBe(false);
  });
  it('checks Slack, with its time window', () => {
    const sig = `v0=${createHmac('sha256', 's').update(`v0:${at}:`).update(raw).digest('hex')}`;
    const h = { 'x-slack-request-timestamp': at, 'x-slack-signature': sig };
    expect(signed('slack', 's', h, raw, now)).toBe(true);
    expect(signed('slack', 'other', h, raw, now)).toBe(false);
    expect(signed('slack', 's', h, Buffer.from('{"a":2}'), now)).toBe(false);
    expect(signed('slack', 's', h, raw, now + 301_000)).toBe(false);
  });
  it('checks GitHub, and refuses a request without a signature', () => {
    // GitHub's documented example.
    expect(signed('github', "It's a Secret to Everybody", { 'x-hub-signature-256': 'sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17' }, Buffer.from('Hello, World!'))).toBe(true);
    for (const p of ['slack', 'github', 'signed'] as const) expect(signed(p, 's', {}, raw, now)).toBe(false);
  });
});

describe('events', () => {
  it('reads a Slack mention, and ignores what apps wrote', () => {
    const body = (event: object) => ({ type: 'event_callback', event_id: 'Ev1', event: { type: 'app_mention', user: 'U1', channel: 'C1', ts: '1.2', text: '<@U0HUB> can it merge?', ...event } });
    expect(readEvent('slack', {}, body({}))).toEqual({ id: 'Ev1', type: 'app_mention', from: 'U1', where: 'C1', text: 'can it merge?', thread: '1.2' });
    expect(readEvent('slack', {}, body({ bot_id: 'B1' }))).toBeTypeOf('string');
    expect(readEvent('slack', {}, body({ subtype: 'message_changed' }))).toBeTypeOf('string');
  });
  it('reads a GitHub pull request', () => {
    const h = { 'x-github-event': 'pull_request', 'x-github-delivery': 'd1' };
    const e = readEvent('github', h, { action: 'opened', repository: { full_name: 'acme/shop' }, sender: { login: 'priya' }, pull_request: { number: 318, title: 'Cap retries', body: 'Why', html_url: 'https://x' } });
    expect(e).toMatchObject({ id: 'd1', type: 'pull_request.opened', where: 'acme/shop', from: 'priya' });
    expect(e).toHaveProperty('text', 'Pull request 318 in acme/shop: Cap retries (pull_request.opened)\n\nhttps://x\n\nWhy');
    expect(readEvent('github', h, { sender: { type: 'Bot' } })).toBeTypeOf('string');
  });
  it('filters by place and type', () => {
    const f = { channels: ['#Launch'], events: ['pull_request'] };
    expect(passes(f, { type: 'pull_request.opened' }, ['C1', 'launch'])).toBe(true);
    expect(passes(f, { type: 'pull_request_review' }, ['launch'])).toBe(false);
    expect(passes(f, { type: 'pull_request' }, ['C1'])).toBe(false);
    expect(passes({ channels: [], events: [] }, { type: 'x' }, [])).toBe(true);
  });
});
