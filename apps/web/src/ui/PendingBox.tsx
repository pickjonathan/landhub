import type { PendingAsk, RunDetail } from '@landhub/shared';
import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAgents } from '../lib/agents';
import { api } from '../lib/api';
import { Err } from './bits';
import { useAction } from './hooks';

/** What an agent is waiting for: an approval with exactly what would go out, a question, or an account to connect. */
export function PendingBox({
  run,
  ask,
  onAnswered,
  onYes,
}: {
  run: RunDetail;
  ask: PendingAsk;
  onAnswered: (run: RunDetail) => void;
  onYes?: () => void;
}) {
  const { agentOf } = useAgents();
  const { busy, error, act } = useAction();
  const [text, setText] = useState('');
  const field = useId();
  const who = agentOf(ask.agent).name;
  const send = (answer: { yes?: boolean; text?: string }) =>
    act(async () => {
      onAnswered(await api.answer(run.id, { approval: ask.id, ...answer }));
      if (answer.yes || answer.text) onYes?.();
    });
  const heading = {
    approval: `${who} needs your approval`,
    question: `${who} has a question`,
    connect: `${who} needs an account`,
  }[ask.kind];
  return (
    <div className="askbox">
      <h3>{heading}</h3>
      <p style={{ marginTop: 6 }}>
        {[ask.what, ask.why].filter(Boolean).join('\n')}
      </p>
      {ask.preview !== undefined && (
        <div className="say">
          <b>This is exactly what would go out</b>
          <p>{ask.preview}</p>
        </div>
      )}
      {!run.mine ? (
        <p style={{ marginTop: 10 }}>Only {run.user} can answer this.</p>
      ) : ask.kind === 'approval' ? (
        <div className="act">
          <button
            type="button"
            className="go"
            disabled={busy}
            onClick={() => send({ yes: true })}
          >
            Approve
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => send({ yes: false })}
          >
            Decline
          </button>
        </div>
      ) : ask.kind === 'question' ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim()) void send({ text: text.trim() });
          }}
        >
          <label htmlFor={field}>Your answer</label>
          <textarea
            id={field}
            value={text}
            maxLength={4000}
            onChange={(e) => setText(e.target.value)}
          />
          <div className="act">
            <button className="go" disabled={busy || !text.trim()}>
              Send answer
            </button>
          </div>
        </form>
      ) : (
        <div className="act">
          <Link className="alt" to="/settings">
            Connect it
          </Link>
        </div>
      )}
      <Err>{error}</Err>
    </div>
  );
}
