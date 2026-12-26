import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { safeReturn } from '../auth/auth.controller';
import { htmlToText } from '../tools/toolbox';
import { canonical, Vault } from './crypto';
import { Limiter } from './limiter';
import { isPublicAddress, safeFetch } from './safe-fetch';

describe('addresses the hub opens for others', () => {
  it.each(['127.0.0.1', '10.1.2.3', '172.31.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '::1', '::', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '64:ff9b::a00:1', '2002:7f00:1::', '2001:db8::1', 'x'])('%s is not public', (ip) => expect(isPublicAddress(ip)).toBe(false));
  it.each(['1.1.1.1', '172.32.0.1', '2606:4700::1111', '::ffff:1.1.1.1'])('%s is public', (ip) => expect(isPublicAddress(ip)).toBe(true));
  it.each(['http://example.com', 'https://127.0.0.1', 'https://2130706433', 'https://0x7f.1', 'https://[::1]', 'https://[::ffff:127.0.0.1]', 'https://localhost', 'https://a:b@example.com', 'https://example.com:22', 'file:///etc/passwd'])('%s is refused', async (url) => {
    await expect(safeFetch(url)).rejects.toMatchObject({ status: 400 });
  });
});

describe('secrets at rest', () => {
  const vault = new Vault(randomBytes(32));
  it('open only where they belong', () => {
    const sealed = vault.seal('xoxp-1', 'connection:mira:slack');
    expect(vault.open(sealed, 'connection:mira:slack')).toBe('xoxp-1');
    expect(() => vault.open(sealed, 'connection:omar:slack')).toThrow();
    expect(() => new Vault(randomBytes(32)).open(sealed, 'connection:mira:slack')).toThrow();
    expect(sealed).not.toBe(vault.seal('xoxp-1', 'connection:mira:slack'));
  });
});

it('returns only to pages of the hub', () => {
  expect(safeReturn('/connect/abc?x=1#y')).toBe('/connect/abc?x=1#y');
  for (const bad of ['//evil.example', 'https://evil.example', '/\\evil.example', '/\t/evil.example', '/..//evil.example', 7, undefined]) expect(safeReturn(bad)).toBe('/welcome');
});

it('writes the same value the same way', () => expect(canonical({ b: [1, undefined, { z: 1, a: null }], a: undefined })).toBe('{"b":[1,null,{"a":null,"z":1}]}'));

it('limits by key and window', () => {
  const l = new Limiter(2, 1000);
  expect([l.allows('a', 0), l.allows('a', 1), l.allows('a', 2), l.allows('b', 2), l.allows('a', 1001)]).toEqual([true, true, false, true, true]);
});

it('reads a page as text', () => {
  const html = '<head><title>x</title></head><script>bad()</script><h1>A &amp; B</h1><p>One <a href="/two">two</a> <a href="javascript:x">three</a>&#x21;&#99999999;</p>';
  expect(htmlToText(html, 'https://a.example/')).toBe('A & B\nOne two (https://a.example/two) three !');
});
