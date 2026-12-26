import type { Me } from '@landhub/shared';
import { useParams } from 'react-router-dom';
import { BOUNCER } from '../characters/faces';
import { useAgents } from '../lib/agents';
import { api } from '../lib/api';
import { buddyLook } from '../site/Nav';
import { Err, Wait } from '../ui/bits';
import { useAction, useLoad, usePageHeading } from '../ui/hooks';
import { Bar, Gate } from './Gate';

const LOCAL = /^(127\.0\.0\.1|localhost|\[?::1\]?)(:\d+)?$/;

/** Where an MCP client's sign-in lands: the person decides whether that client may act as them. */
export function Consent({ me }: { me: Me }) {
  const { uid = '' } = useParams();
  const heading = usePageHeading('Connect a client');
  const { agents } = useAgents();
  const { data, error } = useLoad((s) => api.consent(uid, s), uid);
  const { busy, error: failed, act } = useAction();
  const answer = (allow: boolean) =>
    act(async () => {
      const { redirect } = await api.answerConsent(uid, allow);
      window.location.assign(redirect);
      // Stay busy while the browser leaves; a client's own address scheme may leave this page open.
      await new Promise((r) => setTimeout(r, 4000));
    });
  const local = !!data && LOCAL.test(data.client.redirectHost);
  return (
    <Gate
      cast={[
        [BOUNCER, error ? 'worried' : 'ask', 52],
        [buddyLook(agents, me.buddy), 'awake', 34],
      ]}
      say={error ? 'That request is gone.' : 'Is this one yours?'}
      open={!error}
    >
      <Bar />
      <h1 ref={heading} tabIndex={-1}>
        {error
          ? 'Nothing to connect'
          : data
            ? `Connect ${data.client.name}?`
            : 'Connect your client?'}
      </h1>
      {error ? (
        <>
          <Err>{error}</Err>
          <p className="lead">
            Start again from the client you want to connect. Each request works
            once and only for a few minutes.
          </p>
        </>
      ) : !data ? (
        <Wait />
      ) : (
        <>
          <p className="lead">
            It wants to use the hub as {data.user.name}
            {data.user.email
              ? ` at ${data.user.org} (${data.user.email})`
              : ', on this computer'}
            .
          </p>
          <dl className="facts">
            <div>
              <dt>It can</dt>
              <dd>
                <ul className="plain">
                  {data.scopes.map((s) => (
                    <li key={s.id}>
                      {s.label} <code>{s.id}</code>
                    </li>
                  ))}
                </ul>
              </dd>
            </div>
            <div>
              <dt>It asks first</dt>
              <dd>
                Whenever an agent wants to send or change something you haven’t
                agreed to
              </dd>
            </div>
            <div>
              <dt>Replies go to</dt>
              <dd>
                <code>{data.client.redirectHost}</code>
                {local ? ', meaning this computer only' : ''}
              </dd>
            </div>
            <div>
              <dt>Who made it</dt>
              <dd>
                {data.client.verified ? (
                  <>
                    Confirmed by its own web address
                    {data.client.uri && (
                      <>
                        : <code>{data.client.uri}</code>
                      </>
                    )}
                  </>
                ) : (
                  <>
                    It gave this name itself, and the hub can’t confirm it
                    {data.client.uri && (
                      <>
                        . It says it’s from <code>{data.client.uri}</code>
                      </>
                    )}
                  </>
                )}
              </dd>
            </div>
          </dl>
          <p className="caution">
            <b>Did you just start this yourself?</b> If not, decline. Someone
            may be trying to connect their computer to your account.
          </p>
          <Err>{failed}</Err>
          <div style={{ display: 'grid', gap: 12 }}>
            <button
              type="button"
              className="big-go"
              disabled={busy}
              onClick={() => answer(true)}
            >
              Connect it
            </button>
            <button
              type="button"
              className="alt"
              disabled={busy}
              onClick={() => answer(false)}
            >
              Decline
            </button>
          </div>
        </>
      )}
    </Gate>
  );
}
