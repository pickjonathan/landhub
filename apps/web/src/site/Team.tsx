import { toolById, type AgentView } from '@landhub/shared';
import { useState, type CSSProperties } from 'react';
import { Face } from '../characters/Face';
import { NOBODY, tint } from '../characters/faces';
import { useAgents } from '../lib/agents';
import { useSession } from '../lib/session';
import { Err, Wait } from '../ui/bits';

const manners = (a: AgentView) => {
  const writes = a.tools.some((t) => toolById(t)?.writes);
  const habit = !writes
    ? a.runtime === 'partner'
      ? 'Brings its own tools'
      : 'Read only'
    : a.approval === 'always'
      ? 'Asks before it changes anything'
      : 'Makes changes without asking';
  const place = a.on
    ? `${a.on.tool}, on this computer`
    : a.runtime === 'partner'
      ? 'its publisher’s servers'
      : 'the hub';
  return `${habit}. Runs on ${place}.${a.on?.needsFolder ? ' Needs a folder: choose it in Settings.' : ''}`;
};

export function Team({ onPick }: { onPick: (id: string) => void }) {
  const { agents, error } = useAgents();
  const { me, desktop } = useSession();
  return (
    <section id="team" className="band" style={{ background: 'var(--mint)' }}>
      <div className="in">
        <h2>Pick a teammate and give it a job</h2>
        <p className="lead">
          Every agent has a face, a clear job and a limit on what it may touch.
          They nap until someone plugs in.
          {me === null &&
            !desktop &&
            ' Sign in to see your company’s own agents too.'}
        </p>
        <Err>{error}</Err>
        {!agents && !error && <Wait>Waking everybody up…</Wait>}
        <div id="cards">
          {agents?.map((a) => (
            <Card key={a.id} agent={a} onPick={onPick} />
          ))}
          <article className="card new">
            <h3>Your agent</h3>
            <Face look={NOBODY} mood="sleep" />
            <div>
              <p>Give it a name, a job and a silly hat.</p>
              <button
                type="button"
                onClick={() =>
                  document.getElementById('create')?.scrollIntoView()
                }
              >
                Make one
              </button>
            </div>
          </article>
        </div>
      </div>
    </section>
  );
}

function Card({
  agent: a,
  onPick,
}: {
  agent: AgentView;
  onPick: (id: string) => void;
}) {
  const [near, setNear] = useState(false);
  const resting = a.status !== 'live' && !(a.status === 'review');
  return (
    <article
      className="card"
      style={{ '--c': tint(a.look) } as CSSProperties}
      onPointerEnter={() => setNear(true)}
      onPointerLeave={() => setNear(false)}
    >
      <h3>{a.name}</h3>
      <Face
        look={a.look}
        mood={resting ? 'sleep' : 'awake'}
        live={near && !resting}
      />
      <div>
        <p>{a.description}</p>
        <small>{manners(a)}</small>
        <button
          type="button"
          onClick={() => onPick(a.id)}
          disabled={resting}
          aria-label={`Give ${a.name} a job`}
        >
          {resting ? 'Paused' : 'Give me a job'}
        </button>
      </div>
    </article>
  );
}
