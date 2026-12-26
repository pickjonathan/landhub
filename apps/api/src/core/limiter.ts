import { HubError } from './errors';

/** At most `max` in each window per key, counted in this process. */
export class Limiter {
  private readonly seen = new Map<string, { n: number; until: number }>();
  constructor(
    private readonly max: number,
    private readonly ms: number,
  ) {}
  allows(key: string, now = Date.now()): boolean {
    if (this.seen.size > 10_000) for (const [k, v] of this.seen) if (v.until <= now) this.seen.delete(k);
    const v = this.seen.get(key);
    if (!v || v.until <= now) {
      this.seen.set(key, { n: 1, until: now + this.ms });
      return true;
    }
    return ++v.n <= this.max;
  }
  hit(key: string) {
    if (!this.allows(key)) throw new HubError(429, 'Too many requests. Wait a minute and try again.');
  }
}
