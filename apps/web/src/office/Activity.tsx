import {
  STATUS_LABEL,
  statusWord,
  type Me,
  type Mood,
  type RunStatusWord,
  type RunView,
} from '@landhub/shared';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Face } from '../characters/Face';
import { useAgents } from '../lib/agents';
import { api, followRuns } from '../lib/api';
import { plural, when } from '../lib/story';
import { Err, Wait } from '../ui/bits';
import { useLoad, usePageHeading } from '../ui/hooks';
import { Endpoints } from './Endpoints';
import { Office } from './Office';
import { RunOne } from './RunOne';

export const MOOD_OF: Record<RunStatusWord, Mood> = {
  done: 'happy',
  needs: 'ask',
  failed: 'worried',
  refused: 'stern',
  running: 'awake',
};
const SIFT = {
  all: ['All', () => true],
  needs: ['Needs you', (s) => s === 'needs'],
  running: ['Working', (s) => s === 'running'],
  done: ['Done', (s) => s === 'done'],
  trouble: ['Went wrong', (s) => s === 'failed' || s === 'refused'],
} satisfies Record<string, [string, (s: RunStatusWord) => boolean]>;
type Sift = keyof typeof SIFT;
const TABS = [
  ['runs', 'What happened'],
  ['starts', 'What starts agents'],
] as const;

export function Activity({ me }: { me: Me }) {
  const heading = usePageHeading('Activity');
  const { runId } = useParams();
  const [query] = useSearchParams();
  const navigate = useNavigate();
  const tab = !runId && query.get('tab') === 'starts' ? 'starts' : 'runs';
  const [whose, setWhose] = useState<'me' | 'org'>('me');
  const runs = useLoad((s) => api.runs(whose, s), `${me.id} ${whose}`);
  const { reload } = runs;

  // Any run changing refreshes the list, at most a few times a second.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const leave = followRuns(() => {
      timer ??= setTimeout(() => {
        timer = undefined;
        reload();
      }, 300);
    });
    return () => {
      leave();
      clearTimeout(timer);
    };
  }, [reload]);

  const mine = runs.data?.filter((r) => r.mine) ?? [];
  const waiting = mine.filter((r) => statusWord(r.state) === 'needs').length;
  const go = (to: string) =>
    navigate(to === 'runs' ? '/activity' : '/activity?tab=starts');
  const arrows = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    // From the tab that has the focus: the page itself may still be a step behind.
    const other = (e.target as Element).id === 'tab-runs' ? 'starts' : 'runs';
    go(other);
    document.getElementById(`tab-${other}`)?.focus();
  };
  return (
    <Office
      heading={heading}
      title="While you were away"
      sum={
        !runs.data
          ? 'Your runs, approvals and what starts them.'
          : `${plural(runs.data.length, 'run')}${whose === 'org' ? ` at ${me.org.name}` : ''}. ${waiting ? `${waiting} ${waiting === 1 ? 'needs' : 'need'} an answer from you.` : 'Nothing is waiting for you.'}`
      }
      tabs={
        <div
          className="tabs"
          role="tablist"
          aria-label="Back office"
          onKeyDown={arrows}
        >
          {TABS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              id={`tab-${id}`}
              aria-selected={tab === id}
              aria-controls={`p-${id}`}
              tabIndex={tab === id ? 0 : -1}
              onClick={() => go(id)}
            >
              {label}
            </button>
          ))}
        </div>
      }
    >
      {tab === 'runs' ? (
        <div id="p-runs" role="tabpanel" aria-labelledby="tab-runs">
          <Runs
            me={me}
            runs={runs.data}
            error={runs.error}
            whose={whose}
            setWhose={setWhose}
            runId={runId}
            onChanged={reload}
          />
        </div>
      ) : (
        <div id="p-starts" role="tabpanel" aria-labelledby="tab-starts">
          <Endpoints onRun={(id) => navigate(`/activity/${id}`)} />
        </div>
      )}
    </Office>
  );
}

interface RunsProps {
  me: Me;
  runs: RunView[] | undefined;
  error: string;
  whose: 'me' | 'org';
  setWhose: (w: 'me' | 'org') => void;
  runId: string | undefined;
  onChanged: () => void;
}
function Runs({
  me,
  runs,
  error,
  whose,
  setWhose,
  runId,
  onChanged,
}: RunsProps) {
  const { agentOf } = useAgents();
  const navigate = useNavigate();
  const [sift, setSift] = useState<Sift>('all');
  const one = useRef<HTMLDivElement>(null);
  const shown = runs?.filter((r) => SIFT[sift][1](statusWord(r.state))) ?? [];
  // A linked run stays open even when it isn't in the list: an older one, or a helper's.
  const picked = runId ?? shown[0]?.id;
  const open = (id: string) => {
    navigate(`/activity/${id}`);
    if (window.innerWidth < 900)
      requestAnimationFrame(() => one.current?.scrollIntoView());
  };
  return (
    <div className="runs">
      <div>
        <div className="sift" role="group" aria-label="Show runs">
          {(Object.keys(SIFT) as Sift[]).map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={sift === k}
              onClick={() => {
                setSift(k);
                navigate('/activity');
              }}
            >
              {SIFT[k][0]}
            </button>
          ))}
          <select
            id="r-whose"
            aria-label="Whose runs"
            value={whose}
            onChange={(e) => {
              setWhose(e.target.value as 'me' | 'org');
              navigate('/activity');
            }}
          >
            <option value="me">My runs</option>
            <option value="org">Everyone at {me.org.name}</option>
          </select>
        </div>
        <Err>{error}</Err>
        {!runs && !error && <Wait>Fetching the runs…</Wait>}
        <div id="r-list">
          {shown.map((r) => {
            const s = statusWord(r.state);
            return (
              <button
                key={r.id}
                type="button"
                aria-current={r.id === picked || undefined}
                onClick={() => open(r.id)}
              >
                <Face look={agentOf(r.agent).look} mood={MOOD_OF[s]} />
                <span>
                  <b>{r.title}</b>
                  <small>
                    <span className={`pill ${s}`}>
                      {r.state === 'cancelled' ? 'Stopped' : STATUS_LABEL[s]}
                    </span>
                    {when(r.createdAt)}
                    {r.mine ? '' : `, for ${r.user}`}
                  </small>
                  <small>
                    {[r.agent, ...r.helpers]
                      .map((id) => agentOf(id).name)
                      .join(', then ')}
                  </small>
                </span>
              </button>
            );
          })}
        </div>
        {runs && !shown.length && (
          <p className="empty">
            {runs.length
              ? 'Nothing here. Try another filter.'
              : 'No runs yet. Give an agent a job in the console, or let an event start one.'}
          </p>
        )}
      </div>
      <div ref={one} id="r-one">
        {picked && (
          <RunOne
            key={picked}
            id={picked}
            onChanged={onChanged}
            onOpen={open}
          />
        )}
      </div>
    </div>
  );
}
