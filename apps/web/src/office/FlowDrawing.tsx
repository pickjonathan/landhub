import {
  STATUS_LABEL,
  statusWord,
  type RunDetail,
  type RunSource,
} from '@landhub/shared';
import { useMemo, type ReactNode } from 'react';
import { Face } from '../characters/Face';
import { tint } from '../characters/faces';
import { useAgents } from '../lib/agents';
import { clock, flowOf, type Spot } from '../lib/story';
import { Icon } from '../ui/bits';
import { MOOD_OF } from './Activity';

const SOURCE: Record<RunSource, string> = {
  console: 'Console',
  mcp: 'MCP client',
  hook: 'Event',
  test: 'Test',
  handoff: 'Handoff',
};

/** Who started it, who took charge, who helped and what came out, joined by cords. */
export function FlowDrawing({
  run,
  from,
  to,
  replaying,
  onJump,
}: {
  run: RunDetail;
  from: number;
  to: number;
  replaying: boolean;
  onJump: (entry: number, artifact: boolean) => void;
}) {
  const { agentOf } = useAgents();
  const flow = useMemo(
    () => flowOf(run.events, run.agent),
    [run.events, run.agent],
  );
  const word = statusWord(run.state);
  const trigger = run.events.find((e) => e.k === 'trigger');
  const lead = agentOf(run.agent);
  const node = (
    spot: Spot,
    name: string,
    sub: string,
    picture: ReactNode,
    artifact = false,
    key?: string,
  ) => (
    <button
      key={key}
      type="button"
      className={[
        'node',
        spot.i > to && 'off',
        replaying && spot.i >= from && spot.i <= to && 'now',
      ]
        .filter(Boolean)
        .join(' ')}
      style={{ left: `${spot.x}%`, top: `${spot.y}%` }}
      onClick={() => onJump(spot.i, artifact)}
    >
      {picture}
      <b>{name}</b>
      <small>{sub}</small>
    </button>
  );
  const { artifact } = flow;
  return (
    <div className={flow.tall ? 'flow tall' : 'flow'}>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        {flow.cords.map((c) => {
          const color =
            c.color === 'start' ? '#45b3ff' : tint(agentOf(c.color.agent).look);
          return (
            <g key={c.path} className={c.i > to ? 'off' : undefined}>
              <path
                d={c.path}
                stroke="#1d0c07"
                strokeWidth={c.dashed ? 7 : 11}
              />
              <path
                d={c.path}
                stroke={color}
                strokeWidth={c.dashed ? 4 : 7}
                strokeDasharray={c.dashed ? '2 9' : undefined}
              />
            </g>
          );
        })}
      </svg>
      {node(
        flow.trigger,
        SOURCE[run.source] ?? 'Trigger',
        clock(run.createdAt),
        <span className="ico">
          <Icon name={trigger?.src ?? 'person'} />
        </span>,
      )}
      {node(
        flow.lead,
        lead.name,
        'In charge',
        <Face look={lead.look} mood={MOOD_OF[word]} />,
      )}
      {flow.helpers.map((h) => {
        const a = agentOf(h.agent);
        return node(
          h,
          a.name,
          'Helper',
          <Face look={a.look} mood={h.returned ? 'happy' : 'awake'} />,
          false,
          h.agent,
        );
      })}
      {node(
        artifact,
        artifact.made ? 'Artifact' : 'No artifact',
        artifact.made ? 'Result' : STATUS_LABEL[word],
        <span
          className="ico"
          style={
            artifact.made
              ? { background: '#ffc23d', color: '#1d0c07' }
              : { background: 'var(--idle)' }
          }
        >
          <Icon name="doc" />
        </span>,
        true,
      )}
    </div>
  );
}
