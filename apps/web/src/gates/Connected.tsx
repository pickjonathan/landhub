import type { Me } from '@landhub/shared';
import { Link, useSearchParams } from 'react-router-dom';
import { useAgents } from '../lib/agents';
import { api } from '../lib/api';
import { buddyLook } from '../site/Nav';
import { Code, Err, Party, Wait } from '../ui/bits';
import { useAction, useLoad, usePageHeading } from '../ui/hooks';
import { when } from '../lib/story';
import { Bar, Gate } from './Gate';

const Cord = ({ shown }: { shown: boolean }) => (
  <svg
    className="cord"
    viewBox="0 0 330 110"
    preserveAspectRatio="none"
    aria-hidden="true"
    style={{ visibility: shown ? undefined : 'hidden' }}
  >
    <path
      d="M60 0C60 80 250 0 165 110"
      fill="none"
      stroke="#1d0c07"
      strokeWidth="17"
    />
    <path
      d="M60 0C60 80 250 0 165 110"
      fill="none"
      stroke="#ffc23d"
      strokeWidth="10"
    />
  </svg>
);

/** After a client's sign-in: what is connected now, or that nothing is. */
export function Connected({ me }: { me: Me }) {
  const heading = usePageHeading('Your client');
  const [query] = useSearchParams();
  const { agents } = useAgents();
  const { data, error, reload } = useLoad(api.clients, me.id);
  const { busy, error: failed, act } = useAction();
  const latest = [...(data ?? [])].sort((a, b) =>
    b.connectedAt.localeCompare(a.connectedAt),
  )[0];
  const ok = !!latest && !query.has('declined');
  const buddy = buddyLook(agents, me.buddy);
  return (
    <Gate
      cast={[[buddy, ok ? 'happy' : 'awake', 38]]}
      open={ok}
      party={<Party when={ok} />}
      scene={
        <>
          <div className="term" aria-hidden="true">
            <div>
              {['#ff6f5e', '#ffc23d', '#8fcfa6'].map((c) => (
                <i key={c} style={{ '--c': c } as React.CSSProperties} />
              ))}
            </div>
            <p>$ connect {window.location.origin}/mcp</p>
            {ok ? (
              <p className="ok">✓ Connected as {me.email || me.name}</p>
            ) : (
              data && <p style={{ color: '#ff8a6e' }}>✗ Not connected</p>
            )}
          </div>
          <Cord shown={ok} />
        </>
      }
    >
      <Bar />
      <h1 ref={heading} tabIndex={-1}>
        {!data
          ? 'Checking your clients'
          : ok
            ? 'Your client is connected'
            : 'Nothing was connected'}
      </h1>
      <Err>{error || failed}</Err>
      {!data && !error && <Wait />}
      {data && (
        <p className="lead">
          {ok
            ? 'You can close this tab and go back to it.'
            : 'The client has no access. Start again from there if you change your mind.'}
        </p>
      )}
      {ok && (
        <>
          <dl className="facts">
            {[
              ['Client', latest.name],
              ['Signed in as', me.email || me.name],
              ['Connected', when(latest.connectedAt)],
              ['Access', 'Renews every 15 minutes until you disconnect it'],
            ].map(([a, b]) => (
              <div key={a}>
                <dt>{a}</dt>
                <dd>{b}</dd>
              </div>
            ))}
          </dl>
          <div>
            <h3 style={{ marginBottom: 10 }}>Try this in your client</h3>
            <Code
              text="Which hub agents can I use, and what does each one do?"
              wrap
            />
          </div>
        </>
      )}
      <div className="act">
        <Link className="alt" to="/welcome">
          Go to the hub
        </Link>
        {ok && (
          <button
            type="button"
            className="alt"
            disabled={busy}
            onClick={() =>
              act(async () => {
                await api.disconnectClient(latest.id);
                reload();
              })
            }
          >
            Disconnect
          </button>
        )}
      </div>
    </Gate>
  );
}
