import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../core/config';
import type { ConnectionsService } from './connections.service';
import { SlackNames } from './slack-names';

const mira = { org_id: 'o1', user_id: 'u1' };
const theo = { org_id: 'o1', user_id: 'u2' };
const names = (token: string | undefined = 'xoxp-test') => new SlackNames({ SLACK_API_URL: 'http://slack.test' } as Config, { token: async () => token } as unknown as ConnectionsService);
const says = (body: unknown) => vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(body));
afterEach(() => void vi.restoreAllMocks());

describe('SlackNames', () => {
  it('names a channel, and asks once per person', async () => {
    const slack = says({ ok: true, channel: { name: 'launch' } });
    const n = names();
    expect(await n.place(mira, 'slack_post', { channel: 'C0LAUNCH' })).toBe('#launch');
    expect(await n.channel(mira, 'C0LAUNCH')).toBe('launch');
    expect(slack).toHaveBeenCalledTimes(1);
    await n.channel(theo, 'C0LAUNCH');
    expect(slack).toHaveBeenCalledTimes(2);
  });
  it('takes the name people see', async () => {
    says({ ok: true, user: { name: 'tk', profile: { display_name: '', real_name: 'Theo K' } } });
    expect(await names().person(mira, 'U0THEO')).toBe('Theo K');
  });
  it('leaves names, other tools and direct messages alone', async () => {
    const slack = says({ ok: true });
    const n = names();
    expect(await n.place(mira, 'slack_post', { channel: '#launch' })).toBeUndefined();
    expect(await n.place(mira, 'repo_comment', { channel: 'C0LAUNCH' })).toBeUndefined();
    expect(await n.place(mira, 'slack_post', { channel: 'D0THEO' })).toBeUndefined();
    expect(slack).not.toHaveBeenCalled();
  });
  it('is not worth failing for', async () => {
    says({ ok: false, error: 'missing_scope' });
    expect(await names().person(mira, 'U0THEO')).toBeUndefined();
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('down'));
    expect(await names().channel(mira, 'C0LAUNCH')).toBeUndefined();
    expect(await new SlackNames({} as Config, { token: async () => undefined } as unknown as ConnectionsService).channel(mira, 'C0LAUNCH')).toBeUndefined();
  });
});
