import {
  BLANK_DRAFT,
  COLOR_NAMES,
  COLORS,
  DRAFT_TEMPLATES,
  draftProblems,
  EXTRAS,
  manifestYaml,
  SHAPES,
  slugOf,
  toDraft,
  toolById,
  toolsFor,
  VISIBILITY_LABEL,
  type AgentDraft,
  type AgentView,
  type DraftView,
  type Look,
} from '@landhub/shared';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useNavigate } from 'react-router-dom';
import { Face } from '../characters/Face';
import { anyLook, tint } from '../characters/faces';
import { useAgents } from '../lib/agents';
import { api, HttpError } from '../lib/api';
import { keep, take } from '../lib/keep';
import { loginPath, useSession } from '../lib/session';
import { money } from '../lib/story';
import { Code, Err, Party } from '../ui/bits';
import { useAction } from '../ui/hooks';

type Mode =
  | { at: 'edit' }
  | { at: 'confirm'; saved: DraftView }
  | { at: 'done'; agent: AgentView };

/** What the agent may do, in the words of the confirmation. */
export function MayDo({
  draft: d,
  orgName,
}: {
  draft: AgentDraft;
  orgName: string;
}) {
  const { desktop } = useSession();
  const tools = d.tools.map(toolById).filter((t) => t !== undefined);
  return (
    <ul>
      {tools.map((t) => (
        <li key={t.id}>
          {t.label}
          <span>
            {t.writes
              ? d.approval === 'always'
                ? 'asks each time'
                : 'without asking'
              : 'read only'}
          </span>
        </li>
      ))}
      {!tools.length && (
        <li>
          {d.runs === 'a2a'
            ? 'Uses its own tools, on your servers'
            : 'No connected accounts'}
          <span>
            {d.runs === 'a2a' ? 'never your accounts' : 'answers only'}
          </span>
        </li>
      )}
      <li>
        {desktop ? 'Where it runs' : 'Who can run it'}
        <span>
          {desktop
            ? 'on this computer'
            : (VISIBILITY_LABEL(orgName)[d.visible_to] ?? d.visible_to)}
        </span>
      </li>
      <li>
        Limits per run
        <span>
          {d.max_minutes || 0} min, {money(d.max_cost_cents || 0)}
        </span>
      </li>
    </ul>
  );
}

const cap = (k: string) => (k === 'none' ? 'nothing extra' : k);

export function Create({ onRun }: { onRun: (id: string) => void }) {
  const { me, desktop } = useSession();
  const { agents, reload } = useAgents();
  const navigate = useNavigate();
  const [d, setD] = useState<AgentDraft>(DRAFT_TEMPLATES[0].draft);
  const [start, setStart] = useState('0');
  const [editing, setEditing] = useState<AgentView>();
  const [route, setRoute] = useState<'site' | 'mcp'>('site');
  const [mode, setMode] = useState<Mode>({ at: 'edit' });
  const [refusals, setRefusals] = useState<string[]>([]);
  const { busy, error, act, setError } = useAction();
  const name = useRef<HTMLInputElement>(null);
  const orgName = me?.org.name ?? 'your company';
  const problems = [...draftProblems(d, desktop), ...refusals];

  // What was written before signing in.
  useEffect(() => {
    if (!me) return;
    const left = take('draft');
    if (left) {
      setD(toDraft(left));
      setStart('');
    }
  }, [me]);

  const change = (part: Partial<AgentDraft>) => {
    setD((was) => ({ ...was, ...part }));
    setMode({ at: 'edit' });
    setRefusals([]);
    setError('');
  };
  const reset = (draft: AgentDraft, agent?: AgentView) => {
    change(draft);
    setEditing(agent);
  };
  const blank = () => {
    setStart(String(DRAFT_TEMPLATES.findIndex((t) => t.draft === BLANK_DRAFT)));
    reset(BLANK_DRAFT);
  };
  const review = () =>
    act(async () => {
      if (!me) {
        keep('draft', d);
        navigate(loginPath('/#create'));
        return;
      }
      try {
        const saved = await api.saveDraft(d, editing?.id);
        if (saved.problems.length)
          setRefusals(
            saved.problems.filter(
              (p) => !draftProblems(d, desktop).includes(p),
            ),
          );
        else setMode({ at: 'confirm', saved });
      } catch (e) {
        if (e instanceof HttpError && e.problems.length)
          setRefusals(e.problems);
        else throw e;
      }
    });
  const publish = (saved: DraftView) =>
    act(async () => {
      const agent = await api.publish(saved.id);
      setMode({ at: 'done', agent });
      setEditing(undefined);
      reload();
    });
  const goBack = (saved: DraftView) => {
    setMode({ at: 'edit' });
    // The text is still in the form; the saved copy isn't needed.
    api.deleteDraft(saved.id).catch(() => undefined);
  };
  const edit = (a: AgentView) => {
    if (!a.draft) return;
    setRoute('site');
    setStart('');
    reset(a.draft, a);
    document.getElementById('create')?.scrollIntoView();
    name.current?.focus({ preventScroll: true });
  };

  return (
    <section id="create" className="band" style={{ background: 'var(--sun)' }}>
      <div className="in">
        <div className="peek">
          <Face
            look={{ shape: 'cloud', color: 'pink', extra: 'sprout' }}
            mood="happy"
          />
        </div>
        <h2>Make your own agent, here or from your MCP client</h2>
        <p className="lead">
          Both routes fill in the same draft, pass the same checks and end at
          the same confirmation page. A model can prepare an agent, but only a
          signed-in person can approve what it may do.
        </p>
        <div className="seg" role="group" aria-label="How to create the agent">
          <button
            type="button"
            aria-pressed={route === 'site'}
            onClick={() => setRoute('site')}
          >
            On the site
          </button>
          <button
            type="button"
            aria-pressed={route === 'mcp'}
            onClick={() => setRoute('mcp')}
          >
            From an MCP client
          </button>
        </div>
        <div className="mk">
          <div>
            {route === 'mcp' ? (
              <FromClient d={d} />
            ) : (
              <form
                id="form"
                className="f"
                noValidate
                onSubmit={(e) => e.preventDefault()}
              >
                <label className="w" htmlFor="a-start">
                  Start from
                  <select
                    id="a-start"
                    value={start}
                    onChange={(e) => {
                      setStart(e.target.value);
                      reset(
                        DRAFT_TEMPLATES[Number(e.target.value)]?.draft ??
                          BLANK_DRAFT,
                      );
                    }}
                  >
                    {start === '' && (
                      <option value="">What you have here</option>
                    )}
                    {DRAFT_TEMPLATES.map(
                      (t, i) =>
                        !(desktop && t.draft.runs === 'a2a') && (
                          <option key={t.label} value={i}>
                            {t.label}
                          </option>
                        ),
                    )}
                  </select>
                </label>
                <label htmlFor="a-name">
                  Name
                  <input
                    id="a-name"
                    ref={name}
                    maxLength={40}
                    autoComplete="off"
                    value={d.name}
                    onChange={(e) => change({ name: e.target.value })}
                  />
                </label>
                {!desktop && (
                  <label htmlFor="a-runs">
                    How it runs
                    <select
                      id="a-runs"
                      value={d.runs}
                      onChange={(e) =>
                        change(
                          e.target.value === 'a2a'
                            ? { runs: 'a2a', tools: [] }
                            : { runs: 'instructions' },
                        )
                      }
                    >
                      <option value="instructions">
                        The hub runs your instructions
                      </option>
                      <option value="a2a">You host it, over A2A</option>
                    </select>
                  </label>
                )}
                <label className="w" htmlFor="a-desc">
                  What it does
                  <small>Clients find the agent by this sentence.</small>
                  <input
                    id="a-desc"
                    maxLength={160}
                    autoComplete="off"
                    value={d.description}
                    onChange={(e) => change({ description: e.target.value })}
                  />
                </label>
                {d.runs === 'a2a' ? (
                  <label className="w" htmlFor="a-url">
                    Agent Card address
                    <input
                      id="a-url"
                      inputMode="url"
                      autoComplete="off"
                      value={d.card_url}
                      onChange={(e) =>
                        change({ card_url: e.target.value.trim() })
                      }
                    />
                  </label>
                ) : (
                  <label className="w" htmlFor="a-ins">
                    Instructions
                    <textarea
                      id="a-ins"
                      maxLength={4000}
                      rows={5}
                      value={d.instructions}
                      onChange={(e) => change({ instructions: e.target.value })}
                    />
                  </label>
                )}
                <Dress look={d.look} onChange={(look) => change({ look })} />
                {d.runs === 'instructions' && (
                  <fieldset className="w">
                    <legend>
                      What it may use
                      <small>
                        {desktop
                          ? 'With your own accounts. File tools work in one folder, which you choose in Settings.'
                          : 'Always with the account of the person running it.'}
                      </small>
                    </legend>
                    <div className="ticks">
                      {toolsFor(desktop).map((t) => (
                        <label key={t.id} htmlFor={`t-${t.id}`}>
                          <input
                            type="checkbox"
                            id={`t-${t.id}`}
                            checked={d.tools.includes(t.id)}
                            onChange={(e) =>
                              change({
                                tools: e.target.checked
                                  ? [...d.tools, t.id]
                                  : d.tools.filter((x) => x !== t.id),
                              })
                            }
                          />
                          {t.label}
                          {t.writes && <span>makes changes</span>}
                        </label>
                      ))}
                    </div>
                  </fieldset>
                )}
                <label htmlFor="a-appr">
                  Before it sends or changes anything
                  <select
                    id="a-appr"
                    value={d.approval}
                    onChange={(e) =>
                      change({
                        approval: e.target.value as AgentDraft['approval'],
                      })
                    }
                  >
                    <option value="always">Ask the person every time</option>
                    <option value="never">Go ahead without asking</option>
                  </select>
                </label>
                {!desktop && (
                  <label htmlFor="a-see">
                    Who can run it
                    <select
                      id="a-see"
                      value={d.visible_to}
                      onChange={(e) =>
                        change({
                          visible_to: e.target
                            .value as AgentDraft['visible_to'],
                        })
                      }
                    >
                      {Object.entries(VISIBILITY_LABEL(orgName)).map(
                        ([k, label]) => (
                          <option key={k} value={k}>
                            {label}
                          </option>
                        ),
                      )}
                    </select>
                  </label>
                )}
                <label htmlFor="a-min">
                  Longest run, in minutes
                  <input
                    id="a-min"
                    type="number"
                    min={1}
                    max={120}
                    value={d.max_minutes || ''}
                    onChange={(e) =>
                      change({ max_minutes: Number(e.target.value) })
                    }
                  />
                </label>
                <label htmlFor="a-cost">
                  Most it may spend per run, in US cents
                  <input
                    id="a-cost"
                    type="number"
                    min={1}
                    max={2000}
                    value={d.max_cost_cents || ''}
                    onChange={(e) =>
                      change({ max_cost_cents: Number(e.target.value) })
                    }
                  />
                </label>
              </form>
            )}
          </div>
          <div className="plate" id="plate" aria-live="polite">
            {mode.at === 'done' ? (
              <Done agent={mode.agent} onRun={onRun} onAnother={blank} />
            ) : (
              <>
                <div
                  className="who"
                  style={{ '--c': tint(d.look) } as CSSProperties}
                >
                  <div>
                    <h3>
                      {mode.at === 'confirm'
                        ? `Allow ${d.name.trim()}?`
                        : d.name.trim() || 'Unnamed agent'}
                    </h3>
                    <p>
                      {mode.at === 'confirm'
                        ? desktop
                          ? 'It will run on this computer, as you.'
                          : `Signed in as ${me?.name} at ${orgName}.`
                        : `${editing ? `Editing version ${editing.version}` : 'Draft'}, ${desktop ? 'runs on this computer as you' : `runs ${d.runs === 'a2a' ? 'on your servers' : 'on the hub'} as the person who starts it`}`}
                    </p>
                  </div>
                  <Face
                    look={d.look}
                    mood={
                      mode.at === 'confirm'
                        ? 'ask'
                        : problems.length
                          ? 'worried'
                          : 'awake'
                    }
                    live
                  />
                </div>
                {mode.at === 'edit' && problems.length > 0 ? (
                  <ul>
                    {problems.map((p) => (
                      <li key={p} className="bad">
                        {p}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <MayDo draft={d} orgName={orgName} />
                )}
                <Err>{error}</Err>
                {mode.at === 'confirm' ? (
                  <div className="act">
                    <button
                      type="button"
                      className="go"
                      disabled={busy}
                      onClick={() => publish(mode.saved)}
                    >
                      {editing ? 'Save new version' : 'Create agent'}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => goBack(mode.saved)}
                    >
                      Go back
                    </button>
                  </div>
                ) : (
                  route === 'site' &&
                  (me && !me.builder ? (
                    <p className="fine" style={{ marginTop: 14 }}>
                      Your company hasn’t given you the agent builder role yet.
                      Ask whoever manages sign-in there.
                    </p>
                  ) : (
                    <div className="act">
                      <button
                        type="button"
                        className="go"
                        disabled={busy || problems.length > 0}
                        onClick={review}
                      >
                        {me ? 'Review permissions' : 'Sign in to continue'}
                      </button>
                      {editing && (
                        <button type="button" onClick={blank}>
                          Cancel edit
                        </button>
                      )}
                    </div>
                  ))
                )}
                <details>
                  <summary>Manifest the hub stores</summary>
                  <pre tabIndex={0}>
                    {mode.at === 'confirm'
                      ? mode.saved.manifest
                      : manifestYaml(
                          d,
                          editing?.id ?? slugOf(d.name),
                          (editing?.version ?? 0) + 1,
                        )}
                  </pre>
                </details>
              </>
            )}
          </div>
        </div>
        <Made
          agents={
            agents?.filter(
              (a) => a.mine || (me?.reviewer && a.status === 'review'),
            ) ?? []
          }
          onRun={onRun}
          onEdit={edit}
        />
      </div>
    </section>
  );
}

function Done({
  agent: a,
  onRun,
  onAnother,
}: {
  agent: AgentView;
  onRun: (id: string) => void;
  onAnother: () => void;
}) {
  return (
    <>
      <Party when={a.id + a.version} />
      <div className="who" style={{ '--c': tint(a.look) } as CSSProperties}>
        <div>
          <h3>
            {a.name} is {a.status === 'review' ? 'waiting for review' : 'ready'}
          </h3>
          <p>
            {a.status === 'review'
              ? `${a.orgName} can use it now. Outside organisations can once a hub reviewer approves it.`
              : `Version ${a.version}. It has joined the switchboard.`}
          </p>
        </div>
        <Face look={a.look} mood="happy" live />
      </div>
      <div className="act">
        <button type="button" className="go" onClick={() => onRun(a.id)}>
          Give it a job
        </button>
        <button type="button" onClick={onAnother}>
          Create another
        </button>
      </div>
    </>
  );
}

function Dress({
  look,
  onChange,
}: {
  look: Look;
  onChange: (l: Look) => void;
}) {
  const radio = (kind: keyof Look, value: string, face: React.ReactNode) => (
    <label key={value} htmlFor={`${kind}-${value}`}>
      <input
        type="radio"
        name={`l-${kind}`}
        id={`${kind}-${value}`}
        checked={look[kind] === value}
        aria-label={cap(value)}
        title={cap(value)}
        onChange={() => onChange({ ...look, [kind]: value })}
      />
      {face}
    </label>
  );
  return (
    <fieldset className="w">
      <legend>Give it a face</legend>
      <div className="dress" role="group" aria-label="Colour">
        {COLOR_NAMES.map((k) =>
          radio(
            'color',
            k,
            <span className="hue" style={{ background: COLORS[k] }} />,
          ),
        )}
      </div>
      <div className="dress" role="group" aria-label="Shape">
        {SHAPES.map((k) =>
          radio(
            'shape',
            k,
            <span>
              <Face look={{ shape: k, color: look.color, extra: 'none' }} />
            </span>,
          ),
        )}
      </div>
      <div className="dress" role="group" aria-label="Accessory">
        {EXTRAS.map((k) =>
          radio(
            'extra',
            k,
            <span>
              <Face look={{ ...look, extra: k }} />
            </span>,
          ),
        )}
      </div>
      <button
        type="button"
        id="shuffle"
        style={{ marginTop: 12 }}
        onClick={() => onChange(anyLook())}
      >
        Surprise me
      </button>
    </fieldset>
  );
}

function FromClient({ d }: { d: AgentDraft }) {
  const { card_url, instructions, ...rest } = d;
  const args = JSON.stringify(
    d.runs === 'a2a' ? { ...rest, card_url } : { ...rest, instructions },
    null,
    2,
  );
  return (
    <div id="mcp" className="f">
      <p className="w">
        In a client that’s <a href="#connect">connected to the hub</a>, describe
        the agent you want. Its model fills in the arguments below and calls{' '}
        <code>draft_agent</code>; mistakes come back as sentences it can fix.
      </p>
      <div className="w">
        <h3>
          What <code>draft_agent</code> takes
        </h3>
        <p className="fine" style={{ margin: '6px 0 10px' }}>
          This is the draft you see beside it. Switch to “On the site” to change
          it, then copy.
        </p>
        <Code text={args} wrap />
      </div>
      <ol className="w how">
        <li>
          <code>draft_agent</code> saves the draft. Nothing runs yet. Your
          client needs the <code>agents:write</code> permission for this.
        </li>
        <li>
          <code>publish_agent</code> sends you to the hub’s confirmation page.
          The link grants nothing by itself: the page checks that you are the
          person whose client made the draft.
        </li>
        <li>
          You read what the agent may do, and allow or decline it. Only then can
          it run.
        </li>
      </ol>
    </div>
  );
}

function Made({
  agents,
  onRun,
  onEdit,
}: {
  agents: AgentView[];
  onRun: (id: string) => void;
  onEdit: (a: AgentView) => void;
}) {
  const { reload } = useAgents();
  const { busy, error, act } = useAction();
  const [sure, setSure] = useState('');
  if (!agents.length) return null;
  const change = (work: () => Promise<unknown>) =>
    act(async () => {
      await work();
      setSure('');
      reload();
    });
  return (
    <div id="made">
      <h3>Agents you look after</h3>
      <Err>{error}</Err>
      <ul>
        {agents.map((a) => (
          <li key={a.id}>
            <Face
              look={a.look}
              mood={a.status === 'paused' ? 'sleep' : 'awake'}
            />
            <div>
              <b>{a.name}</b>
              <small>
                Version {a.version},{' '}
                {a.via === 'mcp' ? 'from an MCP client' : 'made on the site'}
                {a.mine ? '' : `, by ${a.orgName}`}.{' '}
                {a.status === 'review'
                  ? 'Waiting for review'
                  : a.status === 'paused'
                    ? 'Paused'
                    : a.ready
                      ? VISIBILITY_LABEL(a.orgName)[a.visibility]
                      : 'Getting ready'}
              </small>
            </div>
            {sure === a.id ? (
              <>
                <span>Delete {a.name} for everybody?</span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => change(() => api.deleteAgent(a.id))}
                >
                  Yes, delete
                </button>
                <button type="button" onClick={() => setSure('')}>
                  Keep it
                </button>
              </>
            ) : (
              <>
                {a.status === 'review' && (
                  <ReviewButton
                    agent={a}
                    busy={busy}
                    onApprove={() =>
                      change(() => api.agentAction(a.id, 'approve'))
                    }
                  />
                )}
                {a.status !== 'paused' && (
                  <button type="button" onClick={() => onRun(a.id)}>
                    Run
                  </button>
                )}
                {a.mine && (
                  <>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        change(() =>
                          api.agentAction(
                            a.id,
                            a.status === 'paused' ? 'resume' : 'pause',
                          ),
                        )
                      }
                    >
                      {a.status === 'paused' ? 'Resume' : 'Pause'}
                    </button>
                    {a.draft && (
                      <button type="button" onClick={() => onEdit(a)}>
                        Edit
                      </button>
                    )}
                    <button type="button" onClick={() => setSure(a.id)}>
                      Delete
                    </button>
                  </>
                )}
              </>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function ReviewButton({
  agent,
  busy,
  onApprove,
}: {
  agent: AgentView;
  busy: boolean;
  onApprove: () => void;
}) {
  const { me } = useSession();
  return me?.reviewer ? (
    <button
      type="button"
      disabled={busy}
      onClick={onApprove}
      aria-label={`Approve ${agent.name} for outside organisations`}
    >
      Approve as reviewer
    </button>
  ) : null;
}
