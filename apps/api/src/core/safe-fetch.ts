import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { Agent, fetch as undiciFetch, type RequestInit, type Response } from 'undici';
import { HubError } from './errors';

/** Everything that isn't the public internet. */
const PRIVATE = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) PRIVATE.addSubnet(net, bits, 'ipv4');
/** The only global unicast range in use; the exceptions inside it reach IPv4 or are for documentation. */
const GLOBAL6 = new BlockList();
GLOBAL6.addSubnet('2000::', 3, 'ipv6');
const NOT_GLOBAL6 = new BlockList();
for (const [net, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) NOT_GLOBAL6.addSubnet(net, bits, 'ipv6');

export function isPublicAddress(ip: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
  if (mapped) return isPublicAddress(mapped);
  if (isIP(ip) === 4) return !PRIVATE.check(ip, 'ipv4');
  return isIP(ip) === 6 && GLOBAL6.check(ip, 'ipv6') && !NOT_GLOBAL6.check(ip, 'ipv6');
}

const blocked = () => new HubError(400, 'That address is not on the public internet, so the hub will not open it.');

/** Checks the address that is actually connected to, so a name can't resolve differently a moment later. */
const publicOnly = new Agent({
  headersTimeout: 15_000,
  bodyTimeout: 120_000,
  connect: {
    timeout: 8_000,
    lookup: (host, options, done) => {
      lookup(host, { all: true, family: options.family as 0 | 4 | 6 | undefined })
        .then((all) => {
          if (!all.length || all.some((a) => !isPublicAddress(a.address))) return done(blocked(), '', 0);
          if (options.all) return (done as unknown as (e: null, a: typeof all) => void)(null, all);
          done(null, all[0].address, all[0].family);
        })
        .catch((e) => done(e, '', 0));
    },
  },
});

export interface SafeFetchOptions extends Omit<RequestInit, 'redirect' | 'dispatcher'> {
  /** http:// as well as https:// (reading web pages). */
  allowHttp?: boolean;
  redirects?: number;
}

/** For every address a person or a model can influence: public hosts only, each redirect checked again. */
export async function safeFetch(raw: string | URL, { allowHttp = false, redirects = 0, ...init }: SafeFetchOptions = {}): Promise<Response> {
  let url = new URL(raw);
  for (let hop = 0; ; hop++) {
    if (url.protocol !== 'https:' && !(allowHttp && url.protocol === 'http:')) throw new HubError(400, 'Only https:// addresses can be used here.');
    if (url.username || url.password) throw new HubError(400, 'Addresses with a password in them can’t be used.');
    if (url.port && !['80', '443', '8443'].includes(url.port)) throw blocked();
    const literal = url.hostname.replace(/^\[|\]$/g, '');
    if (isIP(literal) && !isPublicAddress(literal)) throw blocked();
    let res: Response;
    try {
      res = await undiciFetch(url, { ...init, redirect: 'manual', dispatcher: publicOnly });
    } catch (e) {
      const cause = (e as { cause?: unknown }).cause;
      if (cause instanceof HubError) throw cause;
      throw e;
    }
    const to = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
    if (!to) return res;
    await res.body?.cancel();
    if (hop >= redirects) throw new HubError(400, 'That address redirects somewhere else.');
    url = new URL(to, url);
  }
}

/** The body as text, refusing more than `max` bytes. */
export async function readLimited(res: Pick<Response, 'body'>, max: number, cut = false): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (res.body)
    for await (const c of res.body as AsyncIterable<Uint8Array>) {
      size += c.length;
      if (size > max) {
        if (!cut) throw new HubError(502, 'The answer was too large.');
        chunks.push(c.subarray(0, c.length - (size - max)));
        break;
      }
      chunks.push(c);
    }
  return Buffer.concat(chunks).toString('utf8');
}
