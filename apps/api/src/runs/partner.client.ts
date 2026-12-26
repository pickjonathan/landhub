import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { HubError } from '../core/errors';
import { readLimited, safeFetch } from '../core/safe-fetch';
import { A2aTarget } from './a2a';

const Card = z.object({
  name: z.string(),
  supportedInterfaces: z.array(z.object({ url: z.url(), protocolBinding: z.string(), protocolVersion: z.string() })).min(1),
});

/** Agents someone else hosts, reached over A2A 1.0 at a public address. */
@Injectable()
export class PartnerClient {
  /** Its Agent Card, checked. Read again for every run, since the hub doesn't control it. */
  async card(url: string): Promise<{ name: string; endpoint: string }> {
    let raw: unknown;
    try {
      const res = await safeFetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
      if (res.status !== 200) throw new HubError(422, `The Agent Card address answered ${res.status}.`);
      raw = JSON.parse(await readLimited(res, 256 * 1024));
    } catch (e) {
      if (e instanceof HubError) throw new HubError(422, e.message);
      throw new HubError(422, 'The Agent Card could not be read. Check the address, and that it returns JSON.');
    }
    const card = Card.safeParse(raw);
    const chosen = card.success && card.data.supportedInterfaces.find((i) => i.protocolBinding === 'JSONRPC' && i.protocolVersion.startsWith('1.'));
    if (!chosen) throw new HubError(422, 'This agent has no A2A 1.0 interface with the JSONRPC binding, which the hub needs.');
    if (new URL(chosen.url).host !== new URL(url).host) throw new HubError(422, 'The Agent Card points to another host than its own.');
    return { name: card.data.name, endpoint: chosen.url };
  }

  target(endpoint: string, headers: () => Promise<Record<string, string>>) {
    return new A2aTarget(endpoint, headers, (url, init) => safeFetch(url, init));
  }
}
