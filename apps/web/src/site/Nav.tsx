import type { Me } from '@landhub/shared';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Face } from '../characters/Face';
import { HOST, type LooseLook } from '../characters/faces';
import { useAgents } from '../lib/agents';
import { useSession } from '../lib/session';

const LINKS = [
  ['/activity', 'Activity'],
  ['/#console', 'Console'],
  ['/#team', 'Agents'],
  ['/#create', 'Create'],
  ['/#connect', 'Connect'],
  ['/#parts', 'How it works'],
  ['/#identity', 'Identity'],
];

export const buddyLook = (
  agents: { look: LooseLook }[] | undefined,
  buddy: number,
) => agents?.[Math.min(agents.length - 1, Math.max(0, buddy))]?.look ?? HOST;

function Account({ me }: { me: Me }) {
  const { agents } = useAgents();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) =>
      !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      box.current?.querySelector('summary')?.focus();
    };
    document.addEventListener('click', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('click', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
  return (
    <details
      ref={box}
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary aria-label={`Account menu for ${me.name}`}>
        <Face look={buddyLook(agents, me.buddy)} />
        {me.name.split(' ')[0]}
      </summary>
      <div>
        <p>
          {me.desktop
            ? `${me.name}, on this computer`
            : `${me.name} at ${me.org.name}`}
        </p>
        {me.email && <p className="fine">{me.email}</p>}
        <Link to="/activity">What happened while away</Link>
        <Link to="/settings">
          {me.desktop ? 'Settings' : 'Connected accounts'}
        </Link>
        <Link to="/welcome">Welcome page</Link>
        {!me.desktop && <Link to="/signout">Sign out</Link>}
      </div>
    </details>
  );
}

export function Nav() {
  const { me } = useSession();
  return (
    <nav aria-label="Main">
      <b>
        <span style={{ width: 46 }}>
          <Face look={HOST} />
        </span>
        Multi-agent hub
      </b>
      <div className="links">
        {LINKS.map(([to, label]) => (
          <Link key={to} to={to}>
            {label}
          </Link>
        ))}
      </div>
      <div id="acct">
        {me ? (
          <Account me={me} />
        ) : me === null ? (
          <Link to="/login">Sign in</Link>
        ) : null}
      </div>
    </nav>
  );
}
