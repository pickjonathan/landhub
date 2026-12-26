import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, HttpError, safePath, toHttpError, whenSignedOut } from './api';

const answer = (status: number, body: string) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(body, { status })),
  );
afterEach(() => vi.unstubAllGlobals());

describe('errors', () => {
  it('says what the hub said, with a draft’s problems', () => {
    const e = toHttpError(422, {
      error: 'Fix the draft',
      problems: ['Name', 3],
    });
    expect(e).toMatchObject({
      status: 422,
      message: 'Fix the draft',
      problems: ['Name'],
    });
  });
  it('has a sentence when the body isn’t ours', async () => {
    answer(500, '<html>');
    await expect(api.agents()).rejects.toThrow(/at the hub/);
    answer(502, '');
    await expect(api.agents()).rejects.toMatchObject({ status: 0 });
  });
  it('notices a session that ended, except when only asking who is here', async () => {
    const out = vi.fn();
    whenSignedOut(out);
    answer(401, '{"error":"Sign in"}');
    await expect(api.me()).rejects.toBeInstanceOf(HttpError);
    expect(out).not.toHaveBeenCalled();
    await expect(api.runs('me')).rejects.toBeInstanceOf(HttpError);
    expect(out).toHaveBeenCalledOnce();
  });
});

it('marks requests that change something', async () => {
  answer(200, '{}');
  await api.startRun('slack', 'hi');
  await api.agents();
  const [post, get] = vi
    .mocked(fetch)
    .mock.calls.map(([, init]) => init?.headers as Record<string, string>);
  expect(post['x-hub-request']).toBe('1');
  expect(get['x-hub-request']).toBeUndefined();
});

it('only ever returns to a path on this site', () => {
  expect(safePath('/connect/abc?x=1')).toBe('/connect/abc?x=1');
  for (const bad of [
    '//evil.example',
    '/\\evil.example',
    'https://evil.example',
    'data:text/html,x',
    '/a\n',
    null,
  ])
    expect(safePath(bad)).toBe('/welcome');
});
