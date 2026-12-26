import type { AgentView, Me } from '@landhub/shared';
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { BOUNCER } from '../characters/faces';
import { useAgents } from '../lib/agents';
import { api } from '../lib/api';
import { MayDo } from '../site/Create';
import { Err, Party, Wait } from '../ui/bits';
import { useAction, useLoad, usePageHeading } from '../ui/hooks';
import { Bar, Gate } from './Gate';

/** Where `publish_agent` sends a person: a model prepared this agent, and only they can turn it on. */
export function Confirm({ me }: { me: Me }) {
  const { draftId = '' } = useParams();
  const heading = usePageHeading('Confirm an agent');
  const { reload } = useAgents();
  const { data, error } = useLoad((s) => api.draft(draftId, s), draftId);
  const { busy, error: failed, act } = useAction();
  const [made, setMade] = useState<AgentView>();
  const [declined, setDeclined] = useState(false);
  const d = data?.draft;
  const name = d?.name.trim() || 'this agent';
  if (error)
    return (
      <Gate cast={[[BOUNCER, 'worried', 58]]} say="I can’t find that one.">
        <Bar />
        <h1 ref={heading} tabIndex={-1}>
          Nothing to confirm
        </h1>
        <Err>{error}</Err>
        <p className="lead">
          A draft can only be opened by the person whose client made it, and
          only until it’s been answered. You’re signed in as{' '}
          {me.email || me.name}.
        </p>
      </Gate>
    );
  if (!d || !data)
    return (
      <Gate cast={[[BOUNCER, 'awake', 58]]} say="Let me look that up.">
        <Bar />
        <h1 ref={heading} tabIndex={-1}>
          Confirm an agent
        </h1>
        <Wait />
      </Gate>
    );
  const after = made || declined;
  return (
    <Gate
      cast={
        after
          ? [[d.look, made ? 'happy' : 'sleep', 58]]
          : [
              [d.look, data.problems.length ? 'worried' : 'ask', 50],
              [BOUNCER, 'awake', 36],
            ]
      }
      say={made ? 'I’m in!' : declined ? 'Maybe another time.' : 'May I join?'}
      open={!declined}
      party={<Party when={made?.id} />}
    >
      <Bar />
      <h1 ref={heading} tabIndex={-1}>
        {made
          ? `${made.name} is ${made.status === 'review' ? 'waiting for review' : 'ready'}`
          : declined
            ? 'Not turned on'
            : `Allow ${name}?`}
      </h1>
      {made ? (
        <p className="lead">
          {made.status === 'review'
            ? `${me.org.name} can use it now. Outside organisations can once a hub reviewer approves it.`
            : 'You can go back to your client, or give it a job here.'}
        </p>
      ) : declined ? (
        <p className="lead">
          The agent wasn’t created and can’t run. The draft is still saved, so
          your client can change it and ask again.
        </p>
      ) : (
        <>
          <p className="lead">
            {data.via === 'mcp'
              ? 'Your MCP client prepared this.'
              : 'You prepared this.'}{' '}
            {data.agentId
              ? `It would replace the current version with version ${data.version}. `
              : ''}
            It will act with the account of whoever runs it. {d.description}
          </p>
          <div className="may-do">
            <MayDo draft={d} orgName={me.org.name} />
          </div>
          {data.problems.length > 0 && (
            <ul className="problems">
              {data.problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
          <details open={d.runs === 'instructions'}>
            <summary>
              {d.runs === 'a2a'
                ? 'Where it runs'
                : 'Its instructions, word for word'}
            </summary>
            <p className="quoted">
              {d.runs === 'a2a' ? d.card_url : d.instructions}
            </p>
          </details>
          <details>
            <summary>Manifest the hub stores</summary>
            <pre className="manifest" tabIndex={0}>
              {data.manifest}
            </pre>
          </details>
          <Err>{failed}</Err>
        </>
      )}
      <div style={{ display: 'grid', gap: 12 }}>
        {after ? (
          <>
            <Link className="big-go" to={made ? '/#console' : '/'}>
              {made ? 'Give it a job' : 'Go to the hub'}
            </Link>
            <Link className="alt" to="/#create">
              See your agents
            </Link>
          </>
        ) : (
          <>
            <button
              type="button"
              className="big-go"
              disabled={busy || data.problems.length > 0}
              onClick={() =>
                act(async () => {
                  setMade(await api.publish(draftId));
                  reload();
                })
              }
            >
              {data.agentId ? 'Allow the new version' : 'Allow'}
            </button>
            <button
              type="button"
              className="alt"
              disabled={busy}
              onClick={() => setDeclined(true)}
            >
              Decline
            </button>
          </>
        )}
      </div>
    </Gate>
  );
}
