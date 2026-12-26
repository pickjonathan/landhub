import type { RunEvent, RunEventBody } from '@landhub/shared';
import { describe, expect, it } from 'vitest';
import {
  artifactsOf,
  flowOf,
  helpersOf,
  list,
  progressOf,
  span,
  stepAt,
  stepsOf,
} from './story';

const log = (...bodies: RunEventBody[]): RunEvent[] =>
  bodies.map((b, i) => ({
    ...b,
    seq: i + 1,
    t: new Date(1_800_000_000_000 + i * 1000).toISOString(),
  }));
const art = (title: string, by: string) => ({
  title,
  by,
  blocks: [{ p: 'x' }],
});
const events = log(
  {
    k: 'trigger',
    src: 'chat',
    from: 'Theo',
    where: '#launch',
    text: 'Tuesday?',
  },
  { k: 'decide', agent: 'slack', options: [{ id: 'review', pick: true }] },
  {
    k: 'handoff',
    task: 'run_b',
    from: 'slack',
    to: 'review',
    text: 'Check 318',
    scope: 'repo:read',
  },
  { k: 'work', task: 'run_b', agent: 'review', text: 'Read it' },
  {
    k: 'return',
    task: 'run_b',
    from: 'review',
    to: 'slack',
    text: 'Not yet',
    art: art('Check', 'review'),
  },
  { k: 'result', agent: 'slack', text: 'Replied', art: art('Reply', 'slack') },
  { k: 'end', status: 'done', text: 'Done' },
);

describe('stepsOf', () => {
  it('puts everything a helper did inside its handoff', () => {
    const steps = stepsOf(events);
    expect(steps.map((s) => s.e.k)).toEqual([
      'trigger',
      'decide',
      'handoff',
      'result',
      'end',
    ]);
    expect(steps[2]).toMatchObject({ from: 2, to: 4 });
    expect(steps[2].inside.map((e) => e.k)).toEqual(['work', 'return']);
    expect(stepAt(steps, 4)).toBe(2);
    expect(stepAt(steps, 5)).toBe(3);
  });
  it('gathers repeated errors, and keeps an entry whose handoff it never saw', () => {
    const steps = stepsOf(
      log(
        { k: 'error', text: 'one' },
        { k: 'error', text: 'two' },
        { k: 'work', agent: 'a', text: 'w', task: 'gone' },
      ),
    );
    expect(steps.map((s) => s.e.k)).toEqual(['error', 'work']);
    expect(steps[0].inside).toHaveLength(1);
  });
});

describe('flowOf', () => {
  it('draws the lead, its helper there and back, and the last artifact', () => {
    const flow = flowOf(events, 'slack');
    expect(helpersOf(events)).toEqual(['review']);
    expect(flow.cords.map((c) => c.i)).toEqual([0, 2, 4, 5]);
    expect(flow.helpers[0]).toMatchObject({ agent: 'review', returned: true });
    expect(flow.artifact).toMatchObject({ made: true, i: 5 });
    expect(artifactsOf(events).map((a) => a.title)).toEqual(['Check', 'Reply']);
  });
  it('works for a run that has only just started', () => {
    const flow = flowOf(events.slice(0, 1), 'slack');
    expect(flow.lead.i).toBe(0);
    expect(flow.artifact).toMatchObject({ made: false, i: 0 });
  });
});

describe('progressOf', () => {
  it.each([
    ['queued', 2, -1, false],
    ['working', 4, -1, false],
    ['input_required', 4, -1, false],
    ['auth_required', 3, -1, false],
    ['completed', 4, -1, true],
    ['failed', 3, 2, true],
  ] as const)('%s', (state, stage, bad, done) =>
    expect(progressOf({ state, events: [] })).toEqual({ stage, bad, done }),
  );
});

it('writes lists and spans the way people do', () => {
  expect(list(['a'])).toBe('a');
  expect(list(['a', 'b', 'c'])).toBe('a, b and c');
  expect(span(events[0].t, events[1].t)).toBe('1 second');
  expect(span('2026-01-01T00:00:00Z', '2026-01-01T00:05:00Z')).toBe(
    '5 minutes',
  );
});
