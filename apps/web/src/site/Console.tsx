import {
  isFinal,
  type Mood,
  type RunDetail,
  type RunEvent,
} from '@landhub/shared';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Face } from '../characters/Face';
import { HOST } from '../characters/faces';
import { useAgents } from '../lib/agents';
import { api, HttpError, reason } from '../lib/api';
import { keep, take } from '../lib/keep';
import { loginPath, useSession } from '../lib/session';
import {
  clockSeconds,
  IDLE,
  progressOf,
  type BoardProgress,
} from '../lib/story';
import { useRun } from '../lib/useRun';
import { Party } from '../ui/bits';
import { useLoad } from '../ui/hooks';
import { PendingBox } from '../ui/PendingBox';
import { Board } from './Board';
import type { Job } from './Site';

type Teller = [headline: string, detail: string, mood: Mood];

function tell(run: RunDetail | undefined, name: string): Teller {
  if (!run) return ['Starting', `Asking for ${name}.`, 'awake'];
  const end = run.events.findLast((e) => e.k === 'end');
  const said = run.events.findLast(
    (e) =>
      e.k === 'work' || e.k === 'act' || e.k === 'result' || e.k === 'handoff',
  );
  switch (run.state) {
    case 'queued':
      return [
        'Accepted',
        'The run is stored and waiting for its turn.',
        'awake',
      ];
    case 'working':
      return ['Working', said?.text ?? `${name} is on it.`, 'awake'];
    case 'input_required':
      return [
        'Waiting for you',
        run.pending[0]?.what ?? 'It needs an answer from you.',
        'ask',
      ];
    case 'auth_required':
      return [
        'Waiting for an account',
        run.pending[0]?.what ?? 'Connect the account it needs.',
        'ask',
      ];
    case 'completed':
      return ['Finished', end?.text ?? 'The result is below.', 'happy'];
    case 'failed':
      return ['It didn’t work', end?.text ?? 'The run failed.', 'worried'];
    case 'refused':
      return ['Held back', end?.text ?? 'The hub refused this.', 'stern'];
    case 'cancelled':
      return ['Stopped', end?.text ?? 'You stopped this run.', 'worried'];
  }
}

const TITLES: Record<RunEvent['k'], string> = {
  trigger: 'Run accepted and stored',
  match: 'Matched a standing permission',
  decide: 'Chose who should do it',
  handoff: 'Handed over a task',
  work: 'Worked',
  return: 'Helper reported back',
  result: 'Result returned',
  refuse: 'Refused',
  ask: 'Asked you',
  answer: 'You answered',
  act: 'Carried on',
  error: 'Ran into trouble',
  end: 'Run closed',
};
const TAGS: Partial<Record<RunEvent['k'], string>> = {
  ask: 'waiting',
  refuse: 'refused',
  error: 'error',
  end: 'closed',
  trigger: 'accepted',
};
const lineOf = (e: RunEvent) =>
  e.k === 'decide'
    ? (e.options.find((o) => o.pick)?.why ?? '')
    : e.k === 'match'
      ? e.name
      : e.k === 'ask'
        ? e.what
        : e.k === 'answer'
          ? (e.text ?? (e.yes ? 'Approved' : 'Declined'))
          : e.text;

export function Console({ job }: { job: Job | undefined }) {
  const { agents, error: agentsError, agentOf } = useAgents();
  const { me } = useSession();
  const navigate = useNavigate();
  const [agent, setAgent] = useState('');
  const [input, setInput] = useState('');
  const [typed, setTyped] = useState(false);
  const [runId, setRunId] = useState<string>();
  const [refused, setRefused] = useState<{ text: string; at: BoardProgress }>();
  const [starting, setStarting] = useState(false);
  const { run, error: lost, update } = useRun(runId);
  const usable = agents?.filter((a) => a.status !== 'paused') ?? [];

  // The first agent is picked for you; a job left behind to sign in comes back first.
  useEffect(() => {
    if (!agents?.length || (agent && agents.some((a) => a.id === agent)))
      return;
    const left = me
      ? (take('job') as { agent?: string; input?: string } | undefined)
      : undefined;
    const was = agents.find((a) => a.id === left?.agent);
    const first = was ?? agents.find((a) => a.status === 'live') ?? agents[0];
    setAgent(first.id);
    const text =
      was && typeof left?.input === 'string' ? left.input : undefined;
    // Somebody may already have started typing.
    setInput((now) => text ?? (now || first.example || ''));
    if (text !== undefined) setTyped(true);
  }, [agents, agent, me]);
  const pick = (id: string, keepText: boolean) => {
    setAgent(id);
    if (!keepText) {
      setInput(agents?.find((a) => a.id === id)?.example ?? '');
      setTyped(false);
    }
    if (!starting && (!run || isFinal(run.state))) {
      setRunId(undefined);
      setRefused(undefined);
    }
  };
  const box = useRef<HTMLTextAreaElement>(null);
  const pickRef = useRef(pick);
  pickRef.current = pick;
  useEffect(() => {
    if (!job) return;
    pickRef.current(job.agent, false);
    box.current?.focus({ preventScroll: true });
  }, [job]);

  const open = !!run && !isFinal(run.state);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!agent || !input.trim() || starting || open) return;
    if (!me) {
      keep('job', { agent, input });
      navigate(loginPath('/#console'));
      return;
    }
    setStarting(true);
    setRefused(undefined);
    setRunId(undefined);
    try {
      setRunId((await api.startRun(agent, input.trim())).id);
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 0;
      setRefused({
        text: reason(err),
        at:
          status === 401
            ? { stage: 0, bad: 0, done: true }
            : status === 403 || status === 404 || status === 422
              ? { stage: 1, bad: 1, done: true }
              : IDLE,
      });
    } finally {
      setStarting(false);
    }
  };

  const at = run
    ? progressOf(run)
    : refused
      ? refused.at
      : starting || runId
        ? { stage: 1, bad: -1, done: false }
        : IDLE;
  const chosen = agentOf(agent);
  const [headline, detail, mood]: Teller = refused
    ? ['Refused', refused.text, 'worried']
    : starting || runId
      ? tell(run, chosen.name)
      : agentsError
        ? ['Nobody’s answering', agentsError, 'worried']
        : [
            'Ready when you are',
            me
              ? `Give ${chosen.name || 'an agent'} a job and watch what the hub does with it.`
              : 'Type a job. You’ll sign in with your company before it runs.',
            'awake',
          ];

  return (
    <section id="console" aria-label="Console">
      <div className="in">
        <form className="pick" onSubmit={submit}>
          <label htmlFor="agent">
            Agent
            <select
              id="agent"
              value={agent}
              disabled={open || starting}
              onChange={(e) => pick(e.target.value, typed)}
            >
              {usable.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
          <label htmlFor="job">
            The job
            <textarea
              id="job"
              ref={box}
              rows={1}
              value={input}
              maxLength={4000}
              placeholder="Say what you need, in your own words"
              onChange={(e) => {
                setInput(e.target.value);
                setTyped(true);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey))
                  e.currentTarget.form?.requestSubmit();
              }}
            />
          </label>
          <button
            id="go"
            disabled={!agent || !input.trim() || starting || open}
          >
            {open || starting
              ? 'Running'
              : me === null
                ? 'Sign in and run'
                : 'Run it'}
          </button>
        </form>
        <div className="con">
          <Board agents={usable} picked={agent} at={at} />
          <div className="trace">
            <Party when={run?.state === 'completed' && run.id} />
            <div className="tell">
              <div id="pal">
                <Face look={agent ? chosen.look : HOST} mood={mood} live />
              </div>
              <div aria-live="polite">
                <div id="state">{headline}</div>
                <p id="say">{lost && !run ? lost : detail}</p>
              </div>
            </div>
            <Steps run={run} onAnswered={update} />
          </div>
        </div>
        <p>
          Every step here is the hub’s own record of your run.{' '}
          {run ? (
            <Link to={`/activity/${run.id}`}>Open this run in Activity</Link>
          ) : (
            'You’ll find all your runs in Activity.'
          )}
        </p>
      </div>
    </section>
  );
}

function Steps({
  run,
  onAnswered,
}: {
  run: RunDetail | undefined;
  onAnswered: (r: RunDetail) => void;
}) {
  const { agentOf } = useAgents();
  const box = useRef<HTMLDivElement>(null);
  const audit = useLoad(
    (s) => api.audit(run?.id ?? '', s),
    run && isFinal(run.state) ? run.id : null,
  );
  const count = (run?.events.length ?? 0) + (run?.pending.length ?? 0);
  useEffect(() => {
    if (box.current && count) box.current.scrollTop = box.current.scrollHeight;
  }, [count]);
  const rows = run && isFinal(run.state) ? audit.data : undefined;
  const lastResult = run?.events.findLast((e) => e.k === 'result');
  return (
    <div
      id="steps"
      ref={box}
      tabIndex={run ? 0 : undefined}
      role="group"
      aria-label="What the hub recorded"
    >
      {run?.events.map((e) => {
        const art = (e.k === 'result' || e.k === 'return') && e.art;
        const who =
          'agent' in e && e.agent
            ? agentOf(e.agent).name
            : e.k === 'handoff'
              ? `${agentOf(e.from).name} to ${agentOf(e.to).name}`
              : '';
        return (
          <details
            key={e.seq}
            className={e.k === 'refuse' || e.k === 'error' ? 'bad' : undefined}
            open={e === lastResult || undefined}
          >
            <summary>
              {TITLES[e.k] ?? 'Something happened'}
              <small>{[who, lineOf(e)].filter(Boolean).join(': ')}</small>
              <span>
                {e.k === 'ask' && !run.pending.some((p) => p.id === e.approval)
                  ? clockSeconds(e.t)
                  : (TAGS[e.k] ?? clockSeconds(e.t))}
              </span>
            </summary>
            <pre tabIndex={0}>
              {art
                ? art.blocks
                    .map((b) =>
                      'p' in b
                        ? b.p
                        : 'msg' in b
                          ? b.msg.text
                          : 'h' in b
                            ? b.h
                            : b.table.rows.map((r) => r.join(' | ')).join('\n'),
                    )
                    .join('\n\n')
                : JSON.stringify(e, null, 2)}
            </pre>
          </details>
        );
      })}
      {run?.pending.map((p) => (
        <PendingBox key={p.id} run={run} ask={p} onAnswered={onAnswered} />
      ))}
      {rows && rows.length > 0 && (
        <details>
          <summary>
            Audit rows chained
            <small>Each row’s hash covers the one before it</small>
            <span>
              {rows.length} {rows.length === 1 ? 'row' : 'rows'}
            </span>
          </summary>
          <pre tabIndex={0}>
            {JSON.stringify(
              rows.map((r) => ({
                ...r,
                hash: r.hash.slice(0, 12),
                prevHash: r.prevHash.slice(0, 12),
              })),
              null,
              2,
            )}
          </pre>
        </details>
      )}
    </div>
  );
}
