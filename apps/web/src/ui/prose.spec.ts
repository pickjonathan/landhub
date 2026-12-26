import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Prose } from './Prose';

const html = (children: string) =>
  renderToStaticMarkup(createElement(Prose, { children }));

describe('Prose', () => {
  it('shows formatting, not its marks', () => {
    const out = html('**Summary:** in `retry.ts`\n\n1. **No tests**');
    expect(out).toContain('<strong>Summary:</strong>');
    expect(out).toContain('<code>retry.ts</code>');
    expect(out).toContain('<ol>');
    expect(out).not.toContain('**');
  });
  it('keeps the page’s own outline', () =>
    expect(html('# Big')).not.toMatch(/<h\d/));
  it('runs and loads nothing an agent wrote', () => {
    const scheme = ['javascript', ':'].join('');
    const out = html(
      `<img src=x onerror=alert(1)> ![x](https://evil.example/p.png) [y](${scheme}alert(1))`,
    );
    expect(out).not.toContain('<img');
    expect(out).not.toContain('evil.example');
    expect(out).not.toContain(scheme);
  });
  it('reads ~5 and ~10 as about', () =>
    expect(html('~5 to ~10 minutes')).not.toContain('<del>'));
});
