import {
  PROVIDERS,
  type ConnectionView,
  type Me,
  type ProviderId,
} from '@landhub/shared';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { useAgents } from '../lib/agents';
import { when } from '../lib/story';
import { Office } from '../office/Office';
import { LocalTools } from './LocalTools';
import { Err, Icon, Party, Wait } from '../ui/bits';
import { useAction, useLoad, usePageHeading } from '../ui/hooks';

export function Settings({ me }: { me: Me }) {
  const heading = usePageHeading(
    me.desktop ? 'Settings' : 'Connected accounts',
  );
  const connections = useLoad(api.connections, me.id);
  const clients = useLoad(api.clients, me.id);
  return (
    <Office
      heading={heading}
      title={me.desktop ? 'Settings' : 'Connected accounts'}
      sum={`${me.desktop ? 'Where agents run, what' : 'What'} agents may use as ${me.name}, and which clients may use the hub as you.`}
    >
      {me.desktop && <LocalTools />}
      <section className="settle">
        <h2>Accounts agents use as you</h2>
        <p className="lead">
          An agent works with your own access, never a shared bot’s. The hub
          encrypts each token before storing it and adds it to a call itself, so
          no agent ever sees it.
        </p>
        <Err>{connections.error}</Err>
        {!connections.data && !connections.error && <Wait />}
        {connections.data &&
          (Object.keys(PROVIDERS) as ProviderId[]).map((p) => (
            <Connection
              key={p}
              provider={p}
              now={connections.data?.find((c) => c.provider === p)}
              onChange={connections.reload}
            />
          ))}
      </section>
      <section className="settle">
        <h2>MCP clients connected as you</h2>
        <p className="lead">
          Each can use the hub in your name until you disconnect it.
          {!me.desktop && (
            <>
              {' '}
              Lost a device? <Link to="/signout">Sign out everywhere</Link>.
            </>
          )}
        </p>
        <Err>{clients.error}</Err>
        {!clients.data && !clients.error && <Wait />}
        {clients.data?.length === 0 && (
          <p className="empty">
            No client is connected.{' '}
            <Link to="/#connect">See how to connect one</Link>.
          </p>
        )}
        {clients.data?.map((c) => (
          <Client key={c.id} client={c} onGone={clients.reload} />
        ))}
      </section>
    </Office>
  );
}

function Connection({
  provider,
  now,
  onChange,
}: {
  provider: ProviderId;
  now: ConnectionView | undefined;
  onChange: () => void;
}) {
  const { name, hint } = PROVIDERS[provider];
  const { reload } = useAgents();
  const { busy, error, act } = useAction();
  const [token, setToken] = useState('');
  const [joy, setJoy] = useState(0);
  const save = (e: FormEvent) => {
    e.preventDefault();
    void act(async () => {
      await api.connect(provider, token.trim());
      setToken('');
      setJoy((n) => n + 1);
      onChange();
      reload();
    });
  };
  return (
    <article className="link">
      <Party when={joy} />
      <span className="ico">
        <Icon name={provider === 'slack' ? 'chat' : 'code'} />
      </span>
      <div>
        <h3>
          {name}{' '}
          <span className={now?.connected ? 'pill' : 'pill refused'}>
            {now?.connected ? 'Connected' : 'Not connected'}
          </span>
        </h3>
        {now?.connected ? (
          <>
            <p>
              As {now.account ?? 'you'}
              {now.connectedAt ? `, since ${when(now.connectedAt)}` : ''}.
            </p>
            <div className="act">
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  act(async () => {
                    await api.disconnect(provider);
                    onChange();
                    reload();
                  })
                }
              >
                Disconnect {name}
              </button>
            </div>
          </>
        ) : (
          <form onSubmit={save}>
            <label className="fld" htmlFor={`tok-${provider}`}>
              Your {name} token<small>{hint}</small>
              <input
                id={`tok-${provider}`}
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={token}
                onChange={(e) => setToken(e.target.value)}
              />
            </label>
            <div className="act">
              <button className="go" disabled={busy || !token.trim()}>
                {busy ? `Checking with ${name}…` : `Connect ${name}`}
              </button>
            </div>
          </form>
        )}
        <Err>{error}</Err>
      </div>
    </article>
  );
}

function Client({
  client: c,
  onGone,
}: {
  client: { id: string; name: string; scopes: string[]; connectedAt: string };
  onGone: () => void;
}) {
  const { busy, error, act } = useAction();
  return (
    <article className="link">
      <span className="ico">
        <Icon name="plug" />
      </span>
      <div>
        <h3>{c.name}</h3>
        <p>Connected {when(c.connectedAt)}. It may use:</p>
        <p>
          {c.scopes.map((s) => (
            <code key={s}>{s} </code>
          ))}
        </p>
        <Err>{error}</Err>
      </div>
      <button
        type="button"
        disabled={busy}
        aria-label={`Disconnect ${c.name}`}
        onClick={() =>
          act(async () => {
            await api.disconnectClient(c.id);
            onGone();
          })
        }
      >
        Disconnect
      </button>
    </article>
  );
}
