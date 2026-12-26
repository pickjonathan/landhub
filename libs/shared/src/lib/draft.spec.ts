import { describe, expect, it } from 'vitest';
import { BLANK_DRAFT, cardUrlProblem, DRAFT_TEMPLATES, draftProblems, manifestYaml, slugOf, toDraft } from './draft.js';

const good = { ...BLANK_DRAFT, name: 'Release notes', description: 'Writes notes from merged pull requests.', instructions: 'Read what was merged and write one sentence for each change.' };

describe('a draft', () => {
  it('is fine when complete, as every template is', () => {
    expect(draftProblems(good)).toEqual([]);
    for (const t of DRAFT_TEMPLATES.filter((t) => t.label !== 'Blank')) expect([t.label, draftProblems(t.draft)]).toEqual([t.label, []]);
  });
  it('from a model may be anything, and is answered with sentences instead of a crash', () => {
    for (const junk of [null, 'x', [], { tools: 'web.read', look: 7, max_minutes: 'soon', visible_to: { a: 1 } }]) expect(draftProblems(toDraft(junk)).length).toBeGreaterThan(0);
  });
  it.each([
    [{ name: '!!!' }, /name/],
    [{ tools: ['shell'] }, /Unknown tool: shell/],
    [{ instructions: `${good.instructions} xoxp-1234567890` }, /secret key/],
    [{ approval: 'never', tools: ['slack.post'], visible_to: 'org' }, /must ask/],
    [{ max_minutes: 0 }, /minutes/],
    [{ max_cost_cents: 2.5 }, /spending/],
    [{ runs: 'a2a', card_url: 'https://a.example.com/card.json', tools: ['web.read'] }, /own tools/],
    [{ look: { shape: 'constructor', color: 'mint', extra: 'none' } }, /look\.shape/],
  ])('%j is refused', (change, why) => {
    expect(draftProblems(toDraft({ ...good, ...change })).join(' ')).toMatch(why);
  });
  it('allows acting alone only for the owner', () => {
    expect(draftProblems({ ...good, approval: 'never', tools: ['slack.post'], visible_to: 'me' })).toEqual([]);
  });
});

it('cards must be at a public https name', () => {
  expect(cardUrlProblem('https://agents.example.com/card.json')).toBeUndefined();
  for (const bad of ['http://a.example.com', 'https://localhost', 'https://10.0.0.1', 'https://[::1]', 'https://db.internal', 'https://u:p@a.example.com', 'nope']) expect(cardUrlProblem(bad), bad).toBeTruthy();
});

it('ids are short and plain', () => {
  expect(slugOf('  Résumé & Co. ')).toBe('resume-co');
  expect(slugOf('x'.repeat(60))).toHaveLength(24);
  expect(slugOf('日本')).toBe('');
});

it('a manifest can’t be extended through a name', () => {
  expect(manifestYaml({ ...good, name: 'A"\nvisibility: public' }, 'a', 1).split('\n').filter((l) => l.startsWith('visibility:'))).toEqual(['visibility: me']);
});
