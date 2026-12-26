import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const sha256 = (v: string | Buffer) => createHash('sha256').update(v).digest();
export const hashHex = (v: string) => sha256(v).toString('hex');
export const randomId = (prefix: string, bytes = 18) => `${prefix}_${randomBytes(bytes).toString('base64url')}`;

/** Equal, compared in constant time whatever the lengths. */
export const sameText = (a: string, b: string) => timingSafeEqual(sha256(a), sha256(b));

/** JSON with sorted keys, so the same value always has the same text. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map((x) => canonical(x ?? null)).join(',')}]`;
  if (v && typeof v === 'object')
    return `{${Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, x]) => `${JSON.stringify(k)}:${canonical(x)}`).join(',')}}`;
  return JSON.stringify(v) ?? 'null';
}

/** Keys for one purpose each, derived from the master key. */
export class Vault {
  constructor(private readonly master: Buffer) {}
  private key(purpose: string) {
    return createHmac('sha256', this.master).update(`landhub:${purpose}`).digest();
  }
  /** AES-256-GCM. `context` (whose secret it is) is authenticated: a value copied to another row doesn't open. */
  seal(plain: string, context: string): string {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.key('seal'), iv).setAAD(Buffer.from(context));
    const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
    return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), body.toString('base64url')].join('.');
  }
  open(sealed: string, context: string): string {
    const [v, iv, tag, body] = sealed.split('.');
    if (v !== 'v1' || !iv || !tag || body === undefined) throw new Error('not a sealed value');
    const d = createDecipheriv('aes-256-gcm', this.key('seal'), Buffer.from(iv, 'base64url')).setAAD(Buffer.from(context));
    d.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([d.update(Buffer.from(body, 'base64url')), d.final()]).toString('utf8');
  }
  mac(purpose: string, value: string) {
    return createHmac('sha256', this.key(purpose)).update(value).digest('base64url');
  }
}
