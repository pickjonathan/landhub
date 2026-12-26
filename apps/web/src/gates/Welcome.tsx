import type { Me } from '@landhub/shared';
import { useRef } from 'react';
import { Link } from 'react-router-dom';
import { Face } from '../characters/Face';
import { HOST } from '../characters/faces';
import { useAgents } from '../lib/agents';
import { api } from '../lib/api';
import { useSession } from '../lib/session';
import { clock, plural } from '../lib/story';
import { Err, Icon, Party } from '../ui/bits';
import { useAction, useLoad, usePageHeading } from '../ui/hooks';
import { Bar, Gate, type Cast } from './Gate';

export function Welcome({ me }: { me: Me }) {
  const heading = usePageHeading('Welcome');
  const { setMe } = useSession();
  const { agents } = useAgents();
  const { error, act } = useAction();
  const runs = useLoad((s) => api.runs('me', s), me.id);
  // Only the first look says "Welcome" with confetti, even if the answer about it changes while the page is open.
  const first = useRef(me.firstVisit).current;
  const name = me.name.split(' ')[0];
  const waiting =
    runs.data?.filter(
      (r) => r.state === 'input_required' || r.state === 'auth_required',
    ).length ?? 0;
  const crew = agents?.slice(0, 5) ?? [];
  const look = (i: number) => crew[i]?.look ?? HOST;
  const cast: Cast = crew.length
    ? crew.map((a, i) => [a.look, 'happy', [21, 26, 20, 26, 21][i]])
    : [[HOST, 'happy', 40]];
  const next = [
    [
      '/activity',
      'See what happened while you were away',
      runs.data
        ? `${plural(runs.data.length, 'run')}, ${waiting ? `${waiting} waiting for you` : 'nothing waiting for you'}`
        : 'Your runs and approvals',
      '--rose',
      0,
    ],
    [
      '/#console',
      'Give an agent a job',
      agents
        ? `${plural(agents.length, 'agent')} you can use`
        : 'They’re ready and waiting',
      '--mint',
      4,
    ],
    [
      '/#connect',
      'Connect your MCP client',
      'Approve it once, then work from your terminal',
      '--sky',
      1,
    ],
    [
      '/settings',
      'Connect your accounts',
      'Slack and GitHub, so agents can work as you',
      '--lil',
      3,
    ],
    [
      '/#create',
      'Make your own agent',
      'A name, a job and a silly hat',
      '--sun',
      2,
    ],
  ] as const;
  return (
    <Gate
      cast={cast}
      say={first ? `Hi ${name}! We’re your team.` : `${name}’s back!`}
      open
      party={<Party when={first} />}
    >
      <Bar />
      <h1 ref={heading} tabIndex={-1}>
        {first ? `Welcome, ${name}` : `Welcome back, ${name}`}
      </h1>
      <p className="lead">
        {me.desktop
          ? 'Everything here runs on this computer, as long as the app is open.'
          : `You’re signed in through ${me.org.name} until ${clock(me.sessionEndsAt)}.`}
      </p>
      <div className="next">
        {next.map(([to, title, small, color, i]) => (
          <Link
            key={to}
            to={to}
            style={{ '--t': `var(${color})` } as React.CSSProperties}
          >
            <Face look={look(i)} />
            <span>
              <b>{title}</b>
              <small>{small}</small>
            </span>
            <Icon name="arrow" bold />
          </Link>
        ))}
      </div>
      {crew.length > 0 && (
        <fieldset>
          <legend style={{ fontWeight: 700, padding: 0, marginBottom: 10 }}>
            Pick a buddy for your account menu
          </legend>
          <div className="pals">
            {crew.map((a, i) => (
              <label key={a.id} htmlFor={`pal-${i}`}>
                <input
                  type="radio"
                  name="pal"
                  id={`pal-${i}`}
                  aria-label={a.name}
                  checked={me.buddy === i}
                  onChange={() =>
                    act(async () => {
                      await api.setBuddy(i);
                      setMe({ ...me, buddy: i });
                    })
                  }
                />
                <span className="pic">
                  <Face look={a.look} />
                </span>
              </label>
            ))}
          </div>
          <Err>{error}</Err>
        </fieldset>
      )}
      <p className="fine">
        Agents work with your access. Any agent other people can run must ask
        before it sends or changes anything, unless you agreed to it in advance.{' '}
        {!me.desktop && <Link to="/signout">Sign out</Link>}
      </p>
    </Gate>
  );
}
