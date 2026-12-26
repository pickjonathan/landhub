import type { Me } from '@landhub/shared';
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { HOST } from '../characters/faces';
import { useAgents } from '../lib/agents';
import { api } from '../lib/api';
import { useSession } from '../lib/session';
import { buddyLook } from '../site/Nav';
import { Err } from '../ui/bits';
import { useAction, usePageHeading } from '../ui/hooks';
import { Bar, Gate, type Cast } from './Gate';

interface Left {
  org?: string;
  all?: boolean;
  idp?: string;
}

export function SignOut({ me }: { me: Me }) {
  const heading = usePageHeading('Sign out');
  const { agents } = useAgents();
  const navigate = useNavigate();
  const { busy, error, act } = useAction();
  const [all, setAll] = useState(false);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void act(async () => {
      const { idpLogoutUrl } = await api.logout(all);
      navigate('/signed-out', {
        replace: true,
        state: { org: me.org.name, all, idp: idpLogoutUrl } satisfies Left,
      });
    });
  };
  const option = (value: boolean, title: string, text: string) => (
    <label className="opt" htmlFor={value ? 'o-all' : 'o-here'}>
      <input
        type="radio"
        name="o"
        id={value ? 'o-all' : 'o-here'}
        checked={all === value}
        onChange={() => setAll(value)}
      />
      <div>
        <b>{title}</b>
        {text}
      </div>
    </label>
  );
  return (
    <Gate
      cast={[[buddyLook(agents, me.buddy), all ? 'worried' : 'ask', 56]]}
      say={all ? 'I’ll send everyone home.' : 'Leaving already?'}
      open
    >
      <Bar />
      <h1 ref={heading} tabIndex={-1}>
        Heading off, {me.name.split(' ')[0]}?
      </h1>
      <p className="lead">Choose how far the sign-out should go.</p>
      <form id="f-out" onSubmit={submit}>
        {option(
          false,
          'Just this browser',
          'Your MCP clients stay connected and running agents finish their jobs.',
        )}
        {option(
          true,
          'Everywhere',
          'Ends every session, disconnects your MCP clients and stops your running agents. Best if a device is lost.',
        )}
        <Err>{error}</Err>
        <button className="big-go" disabled={busy}>
          Sign out
        </button>
        <Link className="alt" to="/welcome">
          Stay signed in
        </Link>
      </form>
    </Gate>
  );
}

const isWeb = (url: unknown): url is string =>
  typeof url === 'string' && /^https?:\/\//.test(url);

export function SignedOut() {
  const heading = usePageHeading('Signed out');
  const { agents } = useAgents();
  const { refresh } = useSession();
  // Asked here, not cleared on the way: clearing first would send the page being left to the login.
  useEffect(() => void refresh(), [refresh]);
  const left = (useLocation().state ?? {}) as Left;
  const crew = agents?.slice(0, 5) ?? [];
  const cast: Cast = crew.length
    ? crew.map((a, i) => [a.look, 'sleep', [21, 26, 20, 26, 21][i]])
    : [[HOST, 'sleep', 40]];
  return (
    <Gate cast={cast} say="Good night. See you soon!">
      <Bar />
      <h1 ref={heading} tabIndex={-1}>
        You’re signed out
      </h1>
      <p className="lead">
        {left.all
          ? 'Every session has ended, your MCP clients are disconnected and your running agents have been stopped.'
          : 'This browser no longer has access. Your MCP clients are still connected and running agents will finish their jobs.'}
      </p>
      <p>
        You may still be signed in at {left.org ?? 'your company'}. On a shared
        computer,{' '}
        {isWeb(left.idp) ? (
          <a href={left.idp}>sign out there too</a>
        ) : (
          'sign out there too'
        )}
        .
      </p>
      <Link className="big-go" to="/login">
        Sign in again
      </Link>
      <Link className="alt" to="/">
        Back to the site
      </Link>
    </Gate>
  );
}
