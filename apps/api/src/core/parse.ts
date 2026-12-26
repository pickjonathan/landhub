import type { z } from 'zod';
import { HubError } from './errors';

/** Input that doesn't fit is a 400 naming the fields. */
export function parse<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const r = schema.safeParse(value ?? {});
  if (r.success) return r.data;
  const problems = r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`);
  throw new HubError(400, problems[0], problems);
}
