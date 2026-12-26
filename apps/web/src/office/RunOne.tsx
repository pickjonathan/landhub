import {
  isFinal,
  STATUS_LABEL,
  statusWord,
  type RunDetail,
} from '@landhub/shared';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useAgents } from '../lib/agents';
import { api } from '../lib/api';
import {
  artifactsOf,
  money,
  plural,
  span,
  stepAt,
  stepsOf,
  when,
} from '../lib/story';
import { useRun } from '../lib/useRun';
import { CopyButton, Err, Party, Wait } from '../ui/bits';
import { useAction, useLoad } from '../ui/hooks';
import { PendingBox } from '../ui/PendingBox';
import { FlowDrawing } from './FlowDrawing';
import { Blocks, StoryStep } from './StoryStep';

export function RunOne({
  id,
  onChanged,
  onOpen,
}: {
  id: string;
  onChanged: () => void;
  onOpen: (id: string) => void;
}) {
  const { run, error, update } = useRun(id);
  if (error) return <div className="empty">{error}</div>;
  if (!run) return <Wait>Opening the run…</Wait>;
  return (
    <Detail
      run={run}
      onOpen={onOpen}
      onUpdate={(r) => {
        update(r);
        onChanged();
      }}
    />
  );
}

function Detail({
  run,
  onUpdate,
  onOpen,
}: {
  run: RunDetail;
  onUpdate: (r: RunDetail) => void;
  onOpen: (id: string) => void;
}) {
  const { agentOf } = useAgents();
  const { busy, error, act } = useAction();
  const [cheer, setCheer] = useState(0);
  const [artAt, setArtAt] = useState<number>();
  /** Where playback stands; undefined follows the newest step. */
  const [at, setAt] = useState<number>();
  const [playing, setPlaying] = useState(false);
  const story = useRef<HTMLOListElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const steps = useMemo(() => stepsOf(run.events), [run.events]);
  const arts = useMemo(() => artifactsOf(run.events), [run.events]);
  const art = arts.find((a) => a.i === artAt) ?? arts.at(-1);
  const last = Math.max(0, steps.length - 1);
  const step = Math.min(at ?? last, last);
  const word = statusWord(run.state);
  const over = isFinal(run.state);
  const end = run.events.findLast((e) => e.k === 'end');

  useEffect(() => {
    if (!playing) return;
    if (step >= last) {
      setPlaying(false);
      setAt(undefined);
      return;
    }
    const timer = setTimeout(() => setAt(step + 1), 1500);
    return () => clearTimeout(timer);
  }, [playing, step, last]);

  const showSheet = () =>
    window.innerWidth < 1100 && sheet.current?.scrollIntoView();
  const showArt = (i: number) => {
    setArtAt(i);
    showSheet();
  };
  const jump = (entry: number, artifact: boolean) => {
    if (artifact && window.innerWidth < 1100) showSheet();
    else
      story.current?.children[stepAt(steps, entry)]?.scrollIntoView({
        block: 'center',
      });
  };
  const from = steps[step]?.from ?? 0;
  const to = steps[step]?.to ?? 0;
  return (
    <>
      <span className={`pill ${word}`} role="status">
        {run.state === 'cancelled'
          ? 'Stopped'
          : run.state === 'queued'
            ? 'Queued'
            : STATUS_LABEL[word]}
      </span>
      <h2 className="r-title">{run.title}</h2>
      <p className="fine" style={{ marginTop: 8 }}>
        On behalf of {run.user}. Started {when(run.createdAt)}
        {run.endedAt ? `, took ${span(run.createdAt, run.endedAt)}` : ''}
        {run.costCents ? `, cost ${money(run.costCents)}` : ''}.
        {run.source === 'test' ? ' Test message.' : ''}
      </p>
      {end && <p className="r-end">{end.text}</p>}
      <div className="cheer">
        <Party when={cheer} />
        {run.pending.map((p) => (
          <PendingBox
            key={p.id}
            run={run}
            ask={p}
            onAnswered={onUpdate}
            onYes={() => setCheer((n) => n + 1)}
          />
        ))}
      </div>
      {run.mine &&
        (!over || run.state === 'failed' || run.state === 'cancelled') && (
          <div className="act">
            {over ? (
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  act(async () => onOpen((await api.retry(run.id)).id))
                }
              >
                Run it again
              </button>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  act(async () => onUpdate(await api.cancel(run.id)))
                }
              >
                Stop this run
              </button>
            )}
          </div>
        )}
      <Err>{error}</Err>
      <FlowDrawing
        run={run}
        from={from}
        to={to}
        replaying={at !== undefined}
        onJump={jump}
      />
      <div className="play">
        <button
          type="button"
          disabled={last === 0}
          onClick={() => {
            if (!playing && step >= last) setAt(0);
            setPlaying(!playing);
          }}
        >
          {playing ? 'Pause' : 'Play it back'}
        </button>
        <input
          type="range"
          min={0}
          max={last}
          value={step}
          aria-label="Step"
          aria-valuetext={`Step ${step + 1} of ${steps.length}`}
          onChange={(e) => {
            setPlaying(false);
            const n = Number(e.target.value);
            setAt(n >= last ? undefined : n);
          }}
        />
        <span>
          Step {Math.min(step + 1, steps.length)} of {steps.length}
        </span>
      </div>
      <div className="dcols">
        <ol className="story" ref={story}>
          {steps.map((s, n) => (
            <StoryStep
              key={s.e.seq}
              run={run}
              step={s}
              off={n > step}
              onArt={showArt}
            />
          ))}
        </ol>
        <div className="sheet" ref={sheet}>
          {art ? (
            <>
              <article className="paper">
                <h3>{art.title}</h3>
                <p className="by">
                  Made by {agentOf(art.by).name} for {run.user}
                </p>
                <Blocks blocks={art.blocks} />
              </article>
              {arts.length > 1 && (
                <>
                  <p className="fine" style={{ margin: '14px 0 6px' }}>
                    Everything this run made
                  </p>
                  <div className="sift">
                    {arts.map((a) => (
                      <button
                        key={a.i}
                        type="button"
                        aria-pressed={a.i === art.i}
                        onClick={() => setArtAt(a.i)}
                      >
                        {a.title}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </>
          ) : (
            <div className="empty">
              <b>No artifact{over ? '.' : ' yet.'}</b>{' '}
              {over
                ? run.state === 'completed'
                  ? 'The agent’s answer is in the story.'
                  : 'This run ended before anything was made.'
                : 'It appears here as soon as the agent makes one.'}
            </div>
          )}
          <FullLog run={run} />
        </div>
      </div>
    </>
  );
}

function FullLog({ run }: { run: RunDetail }) {
  const [open, setOpen] = useState(false);
  const audit = useLoad(
    (s) => api.audit(run.id, s),
    open ? `${run.id} ${run.events.length}` : null,
  );
  const text = open
    ? JSON.stringify(
        {
          run_id: run.id,
          input: run.input,
          events: run.events,
          audit: audit.data ?? [],
        },
        null,
        2,
      )
    : '';
  return (
    <details className="log" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        Full log, {plural(run.events.length, 'entry', 'entries')}
      </summary>
      {audit.data && (
        <p className="fine">
          With {plural(audit.data.length, 'audit row')}, each one’s hash
          covering the row before it.
        </p>
      )}
      <Err>{audit.error}</Err>
      <div className="code">
        <CopyButton text={text} />
        <pre tabIndex={0}>{text}</pre>
      </div>
    </details>
  );
}
