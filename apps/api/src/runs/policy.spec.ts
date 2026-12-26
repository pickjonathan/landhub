import { describe, expect, it } from 'vitest';
import { mayRun, maySee } from '../agents/agents.service';
import { kagentObjects } from '../agents/kagent-deployer';
import { HUB_AGENTS } from '../agents/seeds';
import { describeCall, judge } from './policy.service';
import { argsHash, titleOf } from './runs.service';

const none = { allow: [], alone: [], never: [] };
const slack = { tools: ['slack.post'], approval: 'always', visible_to: 'org' } as const;

describe('a tool call that changes something', () => {
  const draft = { ...slack, tools: ['slack.post'] };
  it('waits for the person', () => expect(judge('slack_post', draft, none, false).kind).toBe('ask'));
  it('goes ahead when agreed in advance', () => expect(judge('slack_post', draft, { ...none, alone: ['slack.post'] }, false).kind).toBe('allow'));
  it('is refused when never allowed, whatever else was agreed', () => expect(judge('slack_post', { ...draft, approval: 'never', visible_to: 'me' }, { ...none, alone: ['slack.post'], never: ['slack.post'] }, true).kind).toBe('refuse'));
  it('is refused for a tool the agent doesn’t have', () => {
    expect(judge('repo_comment', draft, { ...none, alone: ['repo.comment'] }, true).kind).toBe('refuse');
    expect(judge('rm_rf', draft, none, true).kind).toBe('refuse');
  });
  it('skips the question only for the owner’s own private agent', () => {
    expect(judge('slack_post', { ...draft, approval: 'never', visible_to: 'me' }, none, true).kind).toBe('allow');
    expect(judge('slack_post', { ...draft, approval: 'never', visible_to: 'me' }, none, false).kind).toBe('ask');
    expect(judge('slack_post', { ...draft, approval: 'never', visible_to: 'org' }, none, true).kind).toBe('ask');
  });
  it('is approved for exactly its words, in any order of fields', () => {
    expect(argsHash({ a: 1, b: { c: 2, d: 3 } })).toBe(argsHash({ b: { d: 3, c: 2 }, a: 1 }));
    expect(argsHash({ text: 'yes' })).not.toBe(argsHash({ text: 'yes ' }));
  });
});

describe('who may run an agent', () => {
  const a = { created_by: 'u1', org_id: 'o1', visibility: 'org', status: 'live' } as const;
  const u = (id: string, orgId: string, reviewer = false) => ({ id, orgId, reviewer });
  it.each([
    ['a colleague', a, u('u2', 'o1'), true],
    ['another company', a, u('u3', 'o2'), false],
    ['a colleague, private', { ...a, visibility: 'me' as const }, u('u2', 'o1'), false],
    ['another company, public', { ...a, visibility: 'public' as const }, u('u3', 'o2'), true],
    ['another company, in review', { ...a, visibility: 'public' as const, status: 'review' as const }, u('u3', 'o2', true), false],
    ['the owner, paused', { ...a, status: 'paused' as const }, u('u1', 'o1'), false],
    ['the owner, deleted', { ...a, status: 'deleted' as const }, u('u1', 'o1'), false],
  ])('%s', (_, agent, person, can) => expect(mayRun(agent, person)).toBe(can));
  it('a reviewer sees what waits for review', () => expect(maySee({ ...a, visibility: 'public', status: 'review' }, u('u3', 'o2', true))).toBe(true));
});

it('every changing tool pauses in kagent', () => {
  for (const s of HUB_AGENTS) {
    const [template] = kagentObjects(s.id, 1, s.draft, 'landhub') as { spec: { tools: { mcp: { tools: string[]; requireApproval?: boolean } }[] } }[];
    for (const { mcp } of template.spec.tools) for (const t of mcp.tools) expect([t, !!mcp.requireApproval]).toEqual([t, ['slack_post', 'repo_comment'].includes(t)]);
  }
});

describe('what a person reads', () => {
  it('names the channel where the agent gave its id', () => {
    const args = { channel: 'C0LAUNCH', text: 'Hi', thread_ts: '1.2' };
    expect(describeCall('slack_post', args, '#launch').what).toBe('Post to #launch, in a thread, as you');
    expect(describeCall('slack_post', args).what).toBe('Post to C0LAUNCH, in a thread, as you');
  });
  it('ends a long title after a whole word', () => {
    expect(titleOf('  Short one \nand more')).toBe('Short one');
    expect(titleOf('Can you review pull request 318 in acme/shop? Then reply here in this thread: is it safe to merge before Tuesday?')).toBe('Can you review pull request 318 in acme/shop? Then reply here in this thread: is it safe…');
    expect(titleOf('x'.repeat(90))).toBe('x'.repeat(90));
    expect(titleOf('x'.repeat(91))).toBe(`${'x'.repeat(90)}…`);
    expect(titleOf(`${'x'.repeat(90)} y`)).toBe(`${'x'.repeat(90)}…`);
    expect(titleOf('🙂'.repeat(95))).toBe(`${'🙂'.repeat(90)}…`);
  });
});
