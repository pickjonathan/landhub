import {
  HOOK_PROVIDERS,
  toolById,
  type AgentView,
  type EndpointCreated,
  type EndpointInput,
  type EndpointView,
  type HookProvider,
  type ToolInfo,
} from '@landhub/shared';
import {
  useId,
  useState,
  type CSSProperties,
  type FormEvent,
  type ReactNode,
} from 'react';
import { Link } from 'react-router-dom';
import { Face } from '../characters/Face';
import { tint } from '../characters/faces';
import { useAgents } from '../lib/agents';
import { api } from '../lib/api';
import { useSession } from '../lib/session';
import { day, list, money, plural, when } from '../lib/story';
import { Code, Err, Party, Wait } from '../ui/bits';
import { useAction, useLoad } from '../ui/hooks';

type Grant = Pick<EndpointInput, 'lead' | 'allow' | 'alone' | 'never'>;
const words = (text: string) => [
  ...new Set(text.split(/[\s,]+/).filter(Boolean)),
];

/** The changes these agents could make: the ones the person has to decide about. */
function writesOf(grant: Grant, agents: AgentView[]): ToolInfo[] {
  const ids = new Set(
    agents
      .filter((a) => a.id === grant.lead || grant.allow.includes(a.id))
      .flatMap((a) => a.tools),
  );
  return [...ids].map(toolById).filter((t): t is ToolInfo => !!t?.writes);
}

export function Endpoints({ onRun }: { onRun: (id: string) => void }) {
  const { data, error, reload, set } = useLoad(api.endpoints, 'endpoints');
  const [made, setMade] = useState<EndpointCreated>();
  const [creating, setCreating] = useState(false);
  const replace = (e: EndpointView) =>
    set((data ?? []).map((x) => (x.id === e.id ? e : x)));
  return (
    <>
      <h2>What starts agents, and who they may ask</h2>
      <p className="lead">
        You agreed to these in advance. Each one works in your name, and an
        agent can only pick helpers that are switched on here.
      </p>
      <Err>{error}</Err>
      {made && <JustMade endpoint={made} onDone={() => setMade(undefined)} />}
      {creating ? (
        <CreateForm
          onCancel={() => setCreating(false)}
          onMade={(e) => {
            setMade(e);
            setCreating(false);
            reload();
            window.scrollTo(0, 0);
          }}
        />
      ) : (
        <div className="act">
          <button
            type="button"
            className="go"
            onClick={() => setCreating(true)}
          >
            Add something that starts an agent
          </button>
        </div>
      )}
      {!data && !error && <Wait />}
      {data?.length === 0 && !creating && (
        <p className="empty" style={{ marginTop: 18 }}>
          Nothing starts an agent by itself yet. Add an endpoint, and a Slack
          mention, a pull request or an alert can.
        </p>
      )}
      {data?.map((e) => (
        <Endpoint
          key={e.id}
          endpoint={e}
          onChange={replace}
          onGone={reload}
          onRun={onRun}
        />
      ))}
    </>
  );
}

function Endpoint({
  endpoint: e,
  onChange,
  onGone,
  onRun,
}: {
  endpoint: EndpointView;
  onChange: (e: EndpointView) => void;
  onGone: () => void;
  onRun: (id: string) => void;
}) {
  const { desktop } = useSession();
  const { agentOf } = useAgents();
  const { busy, error, act, setError } = useAction();
  const [text, setText] = useState('');
  const [sure, setSure] = useState(false);
  const id = useId();
  const lead = agentOf(e.lead);
  const provider = HOOK_PROVIDERS[e.provider];
  const expired = Date.parse(e.expiresAt) < Date.now();
  const awake = e.on && !expired;
  const patch = (change: Partial<EndpointInput> & { on?: boolean }) =>
    act(async () => onChange(await api.changeEndpoint(e.id, change)));
  const filter = [
    e.events.length ? list(e.events) : 'any event',
    e.channels.length ? `from ${list(e.channels)}` : 'from anywhere it can see',
  ].join(' ');
  return (
    <article
      className="rule"
      style={{ '--c': tint(lead.look) } as CSSProperties}
      aria-labelledby={`${id}-n`}
    >
      <header>
        <Face look={lead.look} mood={awake ? 'awake' : 'sleep'} />
        <div>
          <h3 id={`${id}-n`}>{e.name}</h3>
          <p style={{ marginTop: 4, fontSize: 16 }}>
            {provider?.name ?? e.provider}: {filter}. <b>{lead.name}</b> takes
            charge.
          </p>
        </div>
        <button
          type="button"
          disabled={busy || expired}
          aria-pressed={e.on}
          onClick={() => patch({ on: !e.on })}
        >
          {e.on ? 'Pause' : 'Turn on'}
        </button>
      </header>
      <div>
        <div className="wide">
          <Err>{error}</Err>
          <p className="fine">
            {expired
              ? `This permission ended on ${day(e.expiresAt)}. Renew it below to start again.`
              : `Until ${day(e.expiresAt)}, at most ${money(e.dailyLimitCents)} a day.`}{' '}
            {plural(e.runs, 'run')} so far
            {e.lastEventAt
              ? `, last event ${when(e.lastEventAt)}`
              : ', no events yet'}
            .
          </p>
        </div>
        <GrantFields value={e} busy={busy} onChange={patch} />
        <div className="wide">
          <h4>Its address</h4>
          <Code text={e.url} line />
          {desktop && (
            <p className="fine">
              This address is on your own computer and works while the app is
              open. Slack and GitHub can only reach it through a tunnel you set
              up yourself.
            </p>
          )}
          <p className="fine" style={{ marginTop: 8 }}>
            The address alone starts nothing: every event has to carry a valid
            signature.
          </p>
        </div>
        <details className="wide more">
          <summary>Change its filters and limits</summary>
          <LimitsForm endpoint={e} busy={busy} onSave={patch} />
        </details>
        <div className="wide">
          <label htmlFor={`${id}-t`}>
            <b>Send it a test message</b>
          </label>
          <textarea
            id={`${id}-t`}
            maxLength={1500}
            value={text}
            placeholder="Write what the event would say"
            onChange={(x) => setText(x.target.value)}
          />
          <div className="act" style={{ marginTop: 0 }}>
            <button
              type="button"
              className="go"
              disabled={busy || !awake}
              onClick={() =>
                text.trim()
                  ? act(async () =>
                      onRun((await api.testEndpoint(e.id, text.trim())).id),
                    )
                  : setError('Write a test message first.')
              }
            >
              Send test message
            </button>
            {sure ? (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    act(async () => {
                      await api.deleteEndpoint(e.id);
                      onGone();
                    })
                  }
                >
                  Yes, delete it
                </button>
                <button type="button" onClick={() => setSure(false)}>
                  Keep it
                </button>
              </>
            ) : (
              <button type="button" onClick={() => setSure(true)}>
                Delete
              </button>
            )}
          </div>
          <p className="fine" style={{ marginTop: 8 }} aria-live="polite">
            {sure
              ? 'Its address stops working at once. Runs it started stay in Activity.'
              : awake
                ? 'A test is a real run in your name, with the same permissions as an event.'
                : expired
                  ? 'Renew its permission to test it.'
                  : 'Turn it on to test it.'}
          </p>
        </div>
      </div>
    </article>
  );
}

/** Which helpers may be asked, and for each change: on its own, asks first or never. */
function GrantFields({
  value,
  busy,
  onChange,
}: {
  value: Grant;
  busy?: boolean;
  onChange: (change: Partial<Grant>) => void;
}) {
  const { agents = [] } = useAgents();
  const id = useId();
  const writes = writesOf(value, agents);
  const others = agents.filter(
    (a) => a.id !== value.lead && a.status !== 'paused',
  );
  const without = (ids: string[], x: string) => ids.filter((y) => y !== x);
  const choose = (tool: string, how: 'alone' | 'ask' | 'never') =>
    onChange({
      alone:
        how === 'alone'
          ? [...without(value.alone, tool), tool]
          : without(value.alone, tool),
      never:
        how === 'never'
          ? [...without(value.never, tool), tool]
          : without(value.never, tool),
    });
  return (
    <>
      <fieldset className="wide" disabled={busy}>
        <legend>It may ask these agents for help</legend>
        <div className="may">
          {others.map((a) => {
            const on = value.allow.includes(a.id);
            return (
              <label key={a.id}>
                <input
                  type="checkbox"
                  checked={on}
                  onChange={() =>
                    onChange({
                      allow: on
                        ? without(value.allow, a.id)
                        : [...value.allow, a.id],
                    })
                  }
                />
                <span className="p">
                  <Face look={a.look} mood={on ? 'awake' : 'sleep'} />
                  {a.name}
                </span>
              </label>
            );
          })}
          {!others.length && (
            <p className="fine">There’s nobody else to ask yet.</p>
          )}
        </div>
      </fieldset>
      {writes.length ? (
        writes.map((t) => {
          const now = value.never.includes(t.id)
            ? 'never'
            : value.alone.includes(t.id)
              ? 'alone'
              : 'ask';
          return (
            <fieldset key={t.id} className="how" disabled={busy}>
              <legend>{t.label}</legend>
              {(
                [
                  ['alone', 'On its own'],
                  ['ask', 'Asks you first'],
                  ['never', 'Never'],
                ] as const
              ).map(([how, label]) => (
                <label key={how}>
                  <input
                    type="radio"
                    name={`${id}-${t.id}`}
                    checked={now === how}
                    onChange={() => choose(t.id, how)}
                  />
                  {label}
                </label>
              ))}
            </fieldset>
          );
        })
      ) : (
        <p className="wide fine">
          None of these agents can send or change anything, so there’s nothing
          to approve.
        </p>
      )}
    </>
  );
}

const Field = ({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: (id: string) => ReactNode;
}) => {
  const id = useId();
  return (
    <label className="fld" htmlFor={id}>
      {label}
      {hint && <small>{hint}</small>}
      {children(id)}
    </label>
  );
};
const PLACES: Record<HookProvider, [string, string, string]> = {
  slack: [
    'Only from these channels',
    'Channel IDs such as C0123ABCD. Empty means every channel the app is in.',
    'app_mention',
  ],
  github: [
    'Only from these repositories',
    'Such as northwind/web. Empty means every repository that sends here.',
    'pull_request.opened',
  ],
  signed: [
    'Only from these sources',
    'Compared with the event’s own “source”. Empty means all.',
    'alert.fired',
  ],
};

function LimitsForm({
  endpoint: e,
  busy,
  onSave,
}: {
  endpoint: EndpointView;
  busy: boolean;
  onSave: (change: Partial<EndpointInput>) => Promise<boolean>;
}) {
  const [channels, setChannels] = useState(e.channels.join(', '));
  const [events, setEvents] = useState(e.events.join(', '));
  const [limit, setLimit] = useState(e.dailyLimitCents);
  const [days, setDays] = useState('');
  const [place, hint, sample] = PLACES[e.provider] ?? PLACES.signed;
  const save = (x: FormEvent) => {
    x.preventDefault();
    void onSave({
      channels: words(channels),
      events: words(events),
      dailyLimitCents: limit,
      ...(days && { days: Number(days) }),
    }).then((ok) => ok && setDays(''));
  };
  return (
    <form className="grid" onSubmit={save}>
      <Field label={place} hint={hint}>
        {(id) => (
          <input
            id={id}
            value={channels}
            onChange={(x) => setChannels(x.target.value)}
          />
        )}
      </Field>
      <Field
        label="Only these events"
        hint={`Such as ${sample}. Empty means all.`}
      >
        {(id) => (
          <input
            id={id}
            value={events}
            onChange={(x) => setEvents(x.target.value)}
          />
        )}
      </Field>
      <Field label="Most it may spend per day, in US cents">
        {(id) => (
          <input
            id={id}
            type="number"
            min={1}
            max={10000}
            required
            value={limit || ''}
            onChange={(x) => setLimit(Number(x.target.value))}
          />
        )}
      </Field>
      <Field label="Renew the permission from today">
        {(id) => (
          <select
            id={id}
            value={days}
            onChange={(x) => setDays(x.target.value)}
          >
            <option value="">Keep {day(e.expiresAt)}</option>
            {[7, 30, 90].map((n) => (
              <option key={n} value={n}>
                For {n} days
              </option>
            ))}
          </select>
        )}
      </Field>
      <div className="act">
        <button disabled={busy}>Save</button>
      </div>
    </form>
  );
}

function CreateForm({
  onCancel,
  onMade,
}: {
  onCancel: () => void;
  onMade: (e: EndpointCreated) => void;
}) {
  const { agents = [] } = useAgents();
  const live = agents.filter((a) => a.status !== 'paused');
  const { busy, error, act } = useAction();
  const [name, setName] = useState('');
  const [provider, setProvider] = useState<HookProvider>('slack');
  const [grant, setGrant] = useState<Grant>({
    lead: '',
    allow: [],
    alone: [],
    never: [],
  });
  const [channels, setChannels] = useState('');
  const [events, setEvents] = useState('app_mention');
  const [limit, setLimit] = useState(200);
  const [days, setDays] = useState(30);
  const [secret, setSecret] = useState('');
  const chosen = { ...grant, lead: grant.lead || live[0]?.id || '' };
  const [place, hint, sample] = PLACES[provider];
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void act(async () => {
      // Only decisions about changes these agents can really make.
      const can = new Set(writesOf(chosen, agents).map((t) => t.id));
      onMade(
        await api.createEndpoint({
          name: name.trim(),
          provider,
          lead: chosen.lead,
          allow: chosen.allow.filter((a) => a !== chosen.lead),
          alone: chosen.alone.filter((t) => can.has(t)),
          never: chosen.never.filter((t) => can.has(t)),
          channels: words(channels),
          events: words(events),
          dailyLimitCents: limit,
          days,
          ...(provider === 'slack' && { signingSecret: secret.trim() }),
        }),
      );
    });
  };
  return (
    <form
      className="rule"
      style={{ '--c': 'var(--sun)' } as CSSProperties}
      onSubmit={submit}
    >
      <div>
        <div className="wide grid">
          <Field
            label="Name"
            hint="You’ll see it in the log of every run it starts."
          >
            {(id) => (
              <input
                id={id}
                required
                maxLength={60}
                autoComplete="off"
                placeholder="Questions in #launch"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            )}
          </Field>
          <Field
            label="Who sends the events"
            hint="Each has its own signature check."
          >
            {(id) => (
              <select
                id={id}
                value={provider}
                onChange={(e) => {
                  const p = e.target.value as HookProvider;
                  setProvider(p);
                  if (words(events).join() === PLACES[provider][2])
                    setEvents(PLACES[p][2]);
                }}
              >
                {(Object.keys(HOOK_PROVIDERS) as HookProvider[]).map((p) => (
                  <option key={p} value={p}>
                    {HOOK_PROVIDERS[p].name}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label="Agent in charge">
            {(id) => (
              <select
                id={id}
                required
                value={chosen.lead}
                onChange={(e) => setGrant({ ...grant, lead: e.target.value })}
              >
                {live.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
          {provider === 'slack' ? (
            <Field
              label="Your Slack app’s signing secret"
              hint="In Slack, under Basic Information. The hub checks each event with it."
            >
              {(id) => (
                <input
                  id={id}
                  type="password"
                  required
                  autoComplete="off"
                  value={secret}
                  onChange={(e) => setSecret(e.target.value)}
                />
              )}
            </Field>
          ) : (
            <p className="fine" style={{ alignSelf: 'end' }}>
              The hub makes the signing secret and shows it once, on the next
              screen.
            </p>
          )}
        </div>
        <GrantFields
          value={chosen}
          onChange={(change) => setGrant({ ...chosen, ...change })}
        />
        <div className="wide grid">
          <Field label={place} hint={hint}>
            {(id) => (
              <input
                id={id}
                autoComplete="off"
                value={channels}
                onChange={(e) => setChannels(e.target.value)}
              />
            )}
          </Field>
          <Field
            label="Only these events"
            hint={`Such as ${sample}. Empty means all.`}
          >
            {(id) => (
              <input
                id={id}
                autoComplete="off"
                value={events}
                onChange={(e) => setEvents(e.target.value)}
              />
            )}
          </Field>
          <Field label="Most it may spend per day, in US cents">
            {(id) => (
              <input
                id={id}
                type="number"
                required
                min={1}
                max={10000}
                value={limit || ''}
                onChange={(e) => setLimit(Number(e.target.value))}
              />
            )}
          </Field>
          <Field label="Days until this permission ends">
            {(id) => (
              <input
                id={id}
                type="number"
                required
                min={1}
                max={90}
                value={days || ''}
                onChange={(e) => setDays(Number(e.target.value))}
              />
            )}
          </Field>
        </div>
        <div className="wide">
          <p>
            You’re agreeing that these events may start this agent <b>as you</b>
            , within the limits above, until the permission ends or you turn it
            off.
          </p>
          <Err>{error}</Err>
          <div className="act">
            <button className="go" disabled={busy || !chosen.lead}>
              Agree and create
            </button>
            <button type="button" onClick={onCancel}>
              Cancel
            </button>
          </div>
        </div>
      </div>
    </form>
  );
}

function JustMade({
  endpoint: e,
  onDone,
}: {
  endpoint: EndpointCreated;
  onDone: () => void;
}) {
  const steps: Record<HookProvider, ReactNode[]> = {
    slack: [
      <>
        In your Slack app, open Event Subscriptions, turn it on and paste the
        address. Slack checks it straight away.
      </>,
      <>
        Under “Subscribe to bot events”, add{' '}
        {e.events.length ? (
          e.events.map((x) => <code key={x}>{x} </code>)
        ) : (
          <code>app_mention</code>
        )}{' '}
        and save.
      </>,
      <>
        Install the app to your workspace again if Slack asks, then invite it to
        the channels it should listen in.
      </>,
      <>
        To let agents read and reply as you,{' '}
        <Link to="/settings">connect your Slack account</Link>.
      </>,
    ],
    github: [
      <>
        In the repository, open Settings, Webhooks, Add webhook, and paste the
        address as the Payload URL.
      </>,
      <>
        Set the content type to <code>application/json</code> and paste the
        secret into Secret.
      </>,
      <>
        Choose the events it should send, and save. GitHub sends a ping, which
        the hub answers without starting anything.
      </>,
    ],
    signed: [
      <>Send a JSON POST to the address.</>,
      <>
        Sign it the way Standard Webhooks describes, with the secret and the
        headers <code>webhook-id</code>, <code>webhook-timestamp</code> and{' '}
        <code>webhook-signature</code>. Many services can do this for you.
      </>,
      <>
        Give each event its own <code>webhook-id</code>. The hub ignores one it
        has already seen.
      </>,
    ],
  };
  return (
    <section className="askbox made" aria-label="Your new endpoint">
      <Party when={e.id} />
      <h3>
        “{e.name}” is ready. Now tell{' '}
        {HOOK_PROVIDERS[e.provider].name === 'Another service'
          ? 'the other service'
          : HOOK_PROVIDERS[e.provider].name}{' '}
        about it
      </h3>
      <h4>Address</h4>
      <Code text={e.url} line />
      {e.secret && (
        <>
          <h4>Signing secret</h4>
          <Code text={e.secret} line />
          <p>
            <b>Copy it now.</b> The hub won’t show it again.
          </p>
        </>
      )}
      <ol>
        {steps[e.provider].map((s, i) => (
          <li key={i}>{s}</li>
        ))}
      </ol>
      <div className="act">
        <button type="button" className="go" onClick={onDone}>
          {e.secret ? 'I’ve copied the secret' : 'Done'}
        </button>
      </div>
    </section>
  );
}
