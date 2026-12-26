import type { Artifact, RunDetail, RunEvent, RunState } from '@landhub/shared';

/** A run's log as the steps a person reads. A handoff swallows everything that happened inside its task. */
export interface Step {
  e: RunEvent;
  /** The first and last log entries it covers. */
  from: number;
  to: number;
  inside: RunEvent[];
}

const taskOf = (e: RunEvent) => ('task' in e ? e.task : undefined);

export function stepsOf(events: RunEvent[]): Step[] {
  const out: Step[] = [];
  const open = new Map<string, Step>();
  events.forEach((e, i) => {
    const task = taskOf(e);
    const parent = task && e.k !== 'handoff' ? open.get(task) : undefined;
    if (parent) {
      parent.inside.push(e);
      parent.to = i;
      return;
    }
    const last = out.at(-1);
    if (e.k === 'error' && last?.e.k === 'error') {
      last.inside.push(e);
      last.to = i;
      return;
    }
    const step: Step = { e, from: i, to: i, inside: [] };
    if (e.k === 'handoff') open.set(e.task, step);
    out.push(step);
  });
  return out;
}

export const helpersOf = (events: RunEvent[]) => [
  ...new Set(events.flatMap((e) => (e.k === 'handoff' ? [e.to] : []))),
];

/** Everything the run made, with the log entry it came from. */
export const artifactsOf = (events: RunEvent[]): (Artifact & { i: number })[] =>
  events.flatMap((e, i) =>
    (e.k === 'result' || e.k === 'return') && e.art?.title
      ? [{ ...e.art, i }]
      : [],
  );

/** The step that covers a log entry. */
export const stepAt = (steps: Step[], entry: number) =>
  Math.max(
    0,
    steps.findIndex((s) => entry >= s.from && entry <= s.to),
  );

export interface Cord {
  path: string;
  /** The log entry that makes it appear. */
  i: number;
  color: 'start' | { agent: string };
  dashed?: boolean;
}
export interface Spot {
  x: number;
  y: number;
  i: number;
}
export interface Flow {
  tall: boolean;
  cords: Cord[];
  trigger: Spot;
  lead: Spot;
  helpers: (Spot & { agent: string; returned: boolean })[];
  artifact: Spot & { made: boolean };
}

/** Where everybody stands in the drawing, in percent of its box. */
export function flowOf(events: RunEvent[], lead: string): Flow {
  const helpers = helpersOf(events);
  const three = !helpers.length;
  const X = three ? [14, 50, 86] : [12, 37, 64, 88];
  const ax = X[X.length - 1];
  const ys =
    helpers.length > 1
      ? helpers.map((_, i) => 24 + (i * 46) / (helpers.length - 1))
      : [34];
  const ly = helpers.length > 1 ? 47 : 46;
  const cords: Cord[] = [
    {
      path: `M${X[0]} ${ly}C${X[0] + 8} ${ly + 14} ${X[1] - 8} ${ly + 12} ${X[1]} ${ly}`,
      i: 0,
      color: 'start',
    },
  ];
  const spots = helpers.map((agent, n) => {
    const y = ys[n];
    const sent = events.findIndex((e) => e.k === 'handoff' && e.to === agent);
    const back = events.findIndex((e) => e.k === 'return' && e.from === agent);
    cords.push({
      path: `M${X[1]} ${ly - 5}C${X[1] + 10} ${y - 12} ${X[2] - 12} ${y - 10} ${X[2]} ${y - 3}`,
      i: sent,
      color: { agent },
    });
    if (back >= 0)
      cords.push({
        path: `M${X[2]} ${y + 7}C${X[2] - 10} ${y + 15} ${X[1] + 12} ${ly + 12} ${X[1]} ${ly + 6}`,
        i: back,
        color: { agent },
        dashed: true,
      });
    return { agent, x: X[2], y, i: sent, returned: back >= 0 };
  });
  // The artifact is what the lead made in the end; a helper's return stays inside its handoff.
  const made = artifactsOf(events).at(-1)?.i ?? -1;
  if (made >= 0)
    cords.push({
      path: three
        ? `M${X[1]} ${ly}C${X[1] + 10} ${ly - 14} ${ax - 10} ${ly + 14} ${ax} ${ly}`
        : `M${X[1]} ${ly + 8}C${X[1] + 8} 104 ${ax - 10} 104 ${ax} ${ly + 4}`,
      i: made,
      color: { agent: lead },
    });
  return {
    tall: helpers.length > 1,
    cords,
    trigger: { x: X[0], y: ly + 4, i: 0 },
    lead: { x: X[1], y: ly, i: Math.min(1, events.length - 1) },
    helpers: spots,
    artifact: {
      x: ax,
      y: ly + 4,
      i: made >= 0 ? made : events.length - 1,
      made: made >= 0,
    },
  };
}

/** How far a request got on the switchboard: checks passed (token, policy, run, agent), and the one that stopped it. */
export interface BoardProgress {
  stage: number;
  bad: number;
  done: boolean;
}
export const IDLE: BoardProgress = { stage: 0, bad: -1, done: false };
export function progressOf(
  run: Pick<RunDetail, 'state' | 'events'>,
): BoardProgress {
  const state: RunState = run.state;
  const worked = run.events.some(
    (e) =>
      e.k === 'work' ||
      e.k === 'result' ||
      e.k === 'ask' ||
      e.k === 'decide' ||
      e.k === 'handoff',
  );
  // The hub answered with a run, so the sign-in and the policy check were passed.
  if (state === 'refused' || state === 'cancelled')
    return { stage: worked ? 3 : 2, bad: 2, done: true };
  if (state === 'queued') return { stage: 2, bad: -1, done: false };
  if (state === 'auth_required') return { stage: 3, bad: -1, done: false };
  if (state === 'failed') return { stage: 3, bad: 2, done: true };
  return { stage: 4, bad: -1, done: state === 'completed' };
}

export const plural = (n: number, word: string, many = `${word}s`) =>
  `${n} ${n === 1 ? word : many}`;
export const list = (a: string[]) =>
  a.length < 2
    ? a.join('')
    : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`;
export const span = (from: string, to: string) => {
  const s = Math.max(1, Math.round((Date.parse(to) - Date.parse(from)) / 1000));
  if (s < 60) return plural(s, 'second');
  const m = Math.round(s / 60);
  if (m < 60) return plural(m, 'minute');
  const h = Math.round(m / 60);
  return h < 48 ? plural(h, 'hour') : plural(Math.round(h / 24), 'day');
};
export const clock = (t: string) =>
  new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
export const clockSeconds = (t: string) =>
  new Date(t).toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  });
export const day = (t: string) =>
  new Date(t).toLocaleDateString([], {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
/** The time, with the date when it isn't today. */
export const when = (t: string) =>
  new Date(t).toDateString() === new Date().toDateString()
    ? clock(t)
    : `${new Date(t).toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${clock(t)}`;
export const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;
