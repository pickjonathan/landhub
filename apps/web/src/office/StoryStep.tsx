import type {
  Artifact,
  ArtifactBlock,
  HelperOption,
  RunDetail,
} from '@landhub/shared';
import type { CSSProperties, ReactNode } from 'react';
import { Face } from '../characters/Face';
import { GREY, tint } from '../characters/faces';
import { useAgents, type AgentRef } from '../lib/agents';
import { clockSeconds, span, type Step } from '../lib/story';
import { Icon } from '../ui/bits';
import { Prose } from '../ui/Prose';

/** The hub's own words for a sender without a name, at the start of a line. Real names stay as they are: "priya" is not "Priya". */
const asStart = (s: string) =>
  /^(a service|a webhook|someone)$/.test(s)
    ? s[0].toUpperCase() + s.slice(1)
    : s;

export function Blocks({ blocks }: { blocks: ArtifactBlock[] }) {
  return blocks.map((b, i) => {
    if ('h' in b) return <h4 key={i}>{b.h}</h4>;
    if ('p' in b) return <p key={i}>{b.p}</p>;
    if ('msg' in b)
      return (
        <div key={i} className="say">
          <b>
            {b.msg.from} in {b.msg.where}
          </b>
          <p>{b.msg.text}</p>
        </div>
      );
    if ('table' in b)
      return (
        <div
          key={i}
          className="scroll"
          tabIndex={0}
          role="group"
          aria-label="Table"
        >
          <table>
            <thead>
              <tr>
                {b.table.head.map((h, j) => (
                  <th key={j} scope="col">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {b.table.rows.map((r, j) => (
                <tr key={j}>
                  {r.map((c, k) => (
                    <td key={k}>{c}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    return null;
  });
}

interface Props {
  run: RunDetail;
  step: Step;
  off: boolean;
  onArt: (entry: number) => void;
}
export function StoryStep({ run, step, off, onArt }: Props) {
  const { agentOf } = useAgents();
  const [title, color, body] = tellStep(run, step, agentOf, onArt);
  return (
    <li
      className={off ? 'off' : undefined}
      style={{ '--d': color } as CSSProperties}
    >
      <time dateTime={step.e.t}>{clockSeconds(step.e.t)}</time>
      <h3>{title}</h3>
      {body}
    </li>
  );
}

const RED = '#ff6f5e';
const BLUE = '#45b3ff';
const SUN = '#ffc23d';

function tellStep(
  run: RunDetail,
  { e, inside }: Step,
  agentOf: (id?: string) => AgentRef,
  onArt: (i: number) => void,
): [string, string, ReactNode?] {
  const artButton = (of: { art?: Artifact; seq: number }) =>
    of.art?.title ? (
      <button
        type="button"
        className="artbtn"
        onClick={() => onArt(run.events.findIndex((x) => x.seq === of.seq))}
      >
        <Icon name="doc" />
        <span>{of.art.title}</span>
      </button>
    ) : null;
  switch (e.k) {
    case 'trigger':
      return [
        `${asStart(e.from || 'someone')} started it`,
        BLUE,
        <div className="say">
          <b>{asStart(e.where)}</b>
          <p>{e.text}</p>
        </div>,
      ];
    case 'match':
      return [
        `Matched “${e.name}”`,
        BLUE,
        <p>
          {e.when}. {agentOf(run.agent).name} takes charge, acting for{' '}
          {run.user}.
        </p>,
      ];
    case 'decide': {
      const a = agentOf(e.agent);
      const nameOf = (o: HelperOption) =>
        o.id === 'self'
          ? `${a.name} does it alone`
          : o.id === 'stop'
            ? 'Do nothing'
            : agentOf(o.id).name;
      const pick = e.options.find((o) => o.pick);
      const title =
        !pick || pick.id === 'stop'
          ? `${a.name} decided to do nothing`
          : pick.id === 'self'
            ? `${a.name} chose to do it alone`
            : `${a.name} chose ${nameOf(pick)}`;
      return [
        title,
        tint(a.look),
        <>
          <ul className="opts">
            {e.options.map((o) => (
              <li key={o.id} className={o.pick ? 'yes' : undefined}>
                {o.id === 'stop' ? (
                  <span className="dot" />
                ) : (
                  <Face
                    look={o.id === 'self' ? a.look : agentOf(o.id).look}
                    mood={o.pick ? 'happy' : 'sleep'}
                  />
                )}
                <span>
                  <b>{nameOf(o)}</b>
                  {o.why}
                </span>
                {o.pick && <span className="pill">Chosen</span>}
              </li>
            ))}
          </ul>
          <p className="fine">
            These are the agent’s own reasons, recorded as it chose.
          </p>
        </>,
      ];
    }
    case 'handoff': {
      const helper = agentOf(e.to);
      const lead = agentOf(e.from);
      const back = inside.find((x) => x.k === 'return');
      const bad = [
        ...new Set(
          inside.flatMap((x) =>
            x.k === 'error' || x.k === 'refuse' ? [x.text] : [],
          ),
        ),
      ];
      const did = inside.flatMap((x) =>
        x.k === 'work' || x.k === 'act'
          ? [
              {
                seq: x.seq,
                text: x.text,
                out: x.k === 'work' ? x.out : undefined,
              },
            ]
          : [],
      );
      return [
        `${lead.name} handed a task to ${helper.name}`,
        tint(helper.look),
        <div
          className="hand"
          style={{ '--c': tint(helper.look) } as CSSProperties}
        >
          <h4>Asked for</h4>
          <Prose>{e.text}</Prose>
          <h4>What {helper.name} did</h4>
          {did.length ? (
            <ul>
              {did.map((x) => (
                <li key={x.seq}>
                  {x.text}
                  {x.out && (
                    <>
                      <br />
                      <span>{x.out}</span>
                    </>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p>
              {back || bad.length
                ? 'It recorded no separate steps.'
                : 'Working on it…'}
            </p>
          )}
          {bad.length > 0 && (
            <>
              <h4>What didn’t work</h4>
              <ul>
                {bad.map((text) => (
                  <li key={text}>{text}</li>
                ))}
              </ul>
            </>
          )}
          {back && (
            <>
              <h4>Returned after {span(e.t, back.t)}</h4>
              <Prose>{back.text}</Prose>
              {artButton(back)}
            </>
          )}
          <details>
            <summary>Access it was given</summary>
            <ul>
              <li>
                Acting for {run.user}, through {lead.name}
              </li>
              <li>
                Permission:{' '}
                <code>{e.scope || 'none beyond its own tools'}</code>
              </li>
              <li>
                Only for this task: <code>{e.task}</code>
              </li>
              <li>Ends with the task</li>
            </ul>
          </details>
        </div>,
      ];
    }
    case 'work':
      return [
        `${agentOf(e.agent).name} got to work`,
        tint(agentOf(e.agent).look),
        <>
          <p>{e.text}</p>
          {e.out && <p className="fine">{e.out}</p>}
        </>,
      ];
    case 'return':
      return [
        `${agentOf(e.from).name} reported back`,
        tint(agentOf(e.from).look),
        <>
          <Prose>{e.text}</Prose>
          {artButton(e)}
        </>,
      ];
    case 'result':
      return [
        `${agentOf(e.agent).name} finished`,
        tint(agentOf(e.agent).look),
        <>
          <Prose>{e.text}</Prose>
          {artButton(e)}
        </>,
      ];
    case 'refuse':
      return [`${e.by || 'The hub'} said no`, RED, <p>{e.text}</p>];
    case 'ask':
      return [
        `${agentOf(e.agent).name} ${{ approval: 'asked for approval', question: 'asked a question', connect: 'needs an account' }[e.kind] ?? 'is waiting'}`,
        SUN,
        <p>{[e.what, e.why].filter(Boolean).join('\n')}</p>,
      ];
    case 'answer':
      return [
        e.retry
          ? `${e.by} ran it again`
          : e.text !== undefined && e.yes === undefined
            ? `${e.by} answered`
            : `${e.by} ${e.yes ? 'approved' : 'declined'}`,
        SUN,
        e.text && <p>{e.text}</p>,
      ];
    case 'act':
      return [
        `${agentOf(e.agent).name} carried on`,
        tint(agentOf(e.agent).look),
        <p>{e.text}</p>,
      ];
    case 'error':
      return [
        `${e.agent ? agentOf(e.agent).name : 'The hub'} ran into trouble`,
        RED,
        <ul>
          {[e, ...inside].map((x) => (
            <li key={x.seq}>{'text' in x ? x.text : ''}</li>
          ))}
        </ul>,
      ];
    case 'end':
      return [
        {
          done: 'Done',
          failed: 'Failed',
          refused: 'Held back',
          cancelled: 'Stopped',
        }[e.status] ?? 'Finished',
        e.status === 'done' ? '#8fcfa6' : RED,
        <p>{e.text}</p>,
      ];
    default:
      // A newer API may record steps this page doesn't know yet.
      return ['Something else happened', GREY];
  }
}
