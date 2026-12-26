import type { ReactNode } from 'react';
import { Face } from '../characters/Face';
import type { LooseLook } from '../characters/faces';
import { useSession } from '../lib/session';

const C = ({ children }: { children: ReactNode }) => <code>{children}</code>;
const Peek = ({
  look,
  sleepy,
  stern,
}: {
  look: LooseLook;
  sleepy?: boolean;
  stern?: boolean;
}) => (
  <div className="peek">
    <Face look={look} mood={sleepy ? 'sleep' : stern ? 'stern' : 'awake'} />
  </div>
);

const LAYERS: [string, string, [string, string, string][]][] = [
  [
    'Public edge',
    'The only part a caller can reach.',
    [
      [
        'MCP gateway',
        'Token checks on every request, the seven tools and rate limits.',
        'NestJS',
      ],
      [
        'Webhook intake',
        'Checks each event’s signature, drops repeats and queues the rest.',
        'NestJS',
      ],
      [
        'Site and its API',
        'Creating agents, confirming them, approvals, runs and settings.',
        'React, NestJS',
      ],
    ],
  ],
  [
    'Control',
    'Decides. Never runs agent code.',
    [
      [
        'Sign-in server',
        'OAuth 2.1 with PKCE for MCP clients. People sign in at their own company.',
        'oidc-provider, Dex, Keycloak',
      ],
      [
        'Registry',
        'Agent versions, who may see them and which are waiting for review.',
        'Postgres',
      ],
      [
        'Policy',
        'Allow, ask or refuse, for each run and each change an agent wants to make.',
        'In the API',
      ],
      [
        'Run manager',
        'A durable queue with time limits, approvals and cancellation.',
        'Postgres',
      ],
    ],
  ],
  [
    'Execution',
    'A private cluster that trusts only the hub.',
    [
      [
        'Hosted agents',
        'One gVisor sandbox per session, with a way out only to its model and the hub’s tools.',
        'kagent on Agent Substrate',
      ],
      [
        'Partner agents',
        'Agents hosted elsewhere, called over A2A at public addresses only.',
        'A2A 1.0',
      ],
      [
        'Tool server',
        'Agents call it with the run’s own token. It adds your account to the call; they never see it.',
        'Private MCP server',
      ],
    ],
  ],
  [
    'Records',
    'Written on every decision.',
    [
      [
        'Store',
        'Organisations, agents, grants and runs, kept apart by row-level security.',
        'Postgres',
      ],
      [
        'Connected accounts',
        'Your own tokens, encrypted before they’re stored.',
        'AES-256-GCM',
      ],
      [
        'Audit trail',
        'Hash-chained rows naming person, agent, action and decision.',
        'Append-only',
      ],
      [
        'Run log',
        'Each trigger, choice, handoff, return and artifact, in order.',
        'Feeds Activity',
      ],
    ],
  ],
];

/** What is different in the desktop app, by the box it replaces. Undefined: that part isn't in it. */
const DESKTOP: Record<string, [string, string, string] | undefined> = {
  'Webhook intake': [
    'Webhook intake',
    'Checks each event’s signature, drops repeats and queues the rest. Only while the app is open.',
    'NestJS',
  ],
  'Sign-in server': [
    'Sign-in server',
    'OAuth 2.1 with PKCE for MCP clients. You let each browser in from the app.',
    'oidc-provider',
  ],
  Registry: ['Registry', 'Your agents and their versions.', 'Postgres'],
  'Hosted agents': [
    'Agents',
    'Each run is a session of Claude Code, Codex or another tool you installed, with only the abilities that agent was given.',
    'Agent Client Protocol',
  ],
  Store: [
    'Store',
    'Agents, grants and runs, in the app’s own database.',
    'Postgres',
  ],
};
const PLACES: Record<string, [string, string]> = {
  'Public edge': ['Edge', 'The part other programs on this computer reach.'],
  Execution: ['Execution', 'The coding tools you already have.'],
};
const layersFor = (desktop: boolean): typeof LAYERS =>
  !desktop
    ? LAYERS
    : LAYERS.map(([name, what, boxes]) => [
        ...(PLACES[name] ?? ([name, what] as [string, string])),
        boxes
          .filter(([h]) => h !== 'Partner agents')
          .map((b) => DESKTOP[b[0]] ?? b),
      ]);

export function Layers() {
  const { desktop } = useSession();
  return (
    <section id="parts" className="band">
      <div className="in">
        <Peek look={{ shape: 'square', color: 'sky', extra: 'cap' }} />
        <h2>
          {desktop
            ? 'Four layers, all on this computer'
            : 'Four layers, and only one faces the internet'}
        </h2>
        <p className="lead">
          A caller’s token stops at the gateway. Agents get their own token for
          one run, so a compromised agent can’t replay a person’s sign-in.
        </p>
        <div id="planes">
          {layersFor(desktop).map(([name, what, boxes]) => (
            <div className="plane" key={name}>
              <div>
                <h3>{name}</h3>
                <p>{what}</p>
              </div>
              <div className="boxes">
                {boxes.map(([h, p, em]) => (
                  <div key={h}>
                    <h4>{h}</h4>
                    <p>{p}</p>
                    <em>{em}</em>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

export function Identity() {
  const { desktop } = useSession();
  const origin = window.location.origin;
  return (
    <section id="identity" className="band">
      <div className="in">
        <Peek look={{ shape: 'flower', color: 'violet', extra: 'glasses' }} />
        <h2>Every action names both the person and the agent</h2>
        <p className="lead">
          Three credentials, one per hop. None is forwarded to the next.
        </p>
        <div className="hops">
          <div>
            <span className="big">15 min</span>
            <h3>Client to hub</h3>
            <p>
              Issued after{' '}
              {desktop
                ? 'you let the browser in from the app'
                : 'you sign in with your own company'}
              . Only valid at the hub, and useless the moment you disconnect the
              client.
            </p>
            <pre tabIndex={0}>{`{
  "sub": "user_…",
  "org": "${desktop ? 'local' : 'northwind'}",
  "aud": "${origin}/mcp",
  "scope": "agents:read agents:run"
}`}</pre>
          </div>
          <div>
            <span className="big">One run</span>
            <h3>Agent to the hub’s tools</h3>
            <p>
              Made by the hub for a single run. You stay the subject; the agent
              is the actor. It stops working when the run does.
            </p>
            <pre tabIndex={0}>{`{
  "sub": "user_…",
  "act": { "sub": "agent_slack" },
  "scope": "slack:chat.write",
  "run_id": "run_…"
}`}</pre>
          </div>
          <div>
            <span className="big">One call</span>
            <h3>Hub to Slack, GitHub and others</h3>
            <p>
              Your own account stays encrypted at the hub. The tool server adds
              it to the outgoing call, so an agent never holds it.
            </p>
            <pre tabIndex={0}>{`tool call: slack_post
approved: these exact arguments

account: ${desktop ? '' : 'northwind / '}you / slack
if missing: ask you to connect it
never: fall back to a shared bot`}</pre>
          </div>
        </div>
        <p className="note">
          One agent serving many people keeps them apart because identity lives
          in the run, not in the agent. Each run is its own session
          {desktop
            ? ', and an agent without file tools gets no shell and an empty folder.'
            : ', in its own sandbox, under the name of the person it works for.'}
        </p>
      </div>
    </section>
  );
}

function Rows({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <table className="stack">
      <thead>
        <tr>
          {head.map((h) => (
            <th key={h} scope="col">
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={i}>
            {r.map((c, j) => (
              <td key={j} data-l={head[j]}>
                {c}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function RunStates() {
  const { desktop } = useSession();
  return (
    <section id="runs" className="band" style={{ background: 'var(--rose)' }}>
      <div className="in">
        <Peek
          look={{ shape: 'round', color: 'coral', extra: 'antenna' }}
          sleepy
        />
        <h2>A run outlives the connection that started it</h2>
        <p className="lead">
          Runs are stored before anyone gets an ID.{' '}
          {desktop
            ? 'Close the app: a run that was working goes on when you open it again.'
            : 'Close the laptop: the hub carries on, and waits for you when it has to.'}
        </p>
        <Rows
          head={[
            'Run',
            'The hub calls it',
            'The agent reports',
            'What happens',
          ]}
          rows={[
            [
              'Queued or running',
              <C>working</C>,
              <C>WORKING</C>,
              'Ask again with get_run, or watch it here.',
            ],
            [
              'Waiting for approval',
              <C>input_required</C>,
              <C>INPUT_REQUIRED</C>,
              `You approve or decline exactly what would go out. ${desktop ? 'The agent’s turn ends if you take longer, and goes on after your answer.' : 'The sandbox sleeps meanwhile.'}`,
            ],
            [
              'Waiting for an account',
              <C>auth_required</C>,
              'Not started yet',
              'You get a link to connect Slack or GitHub. The run starts once you have.',
            ],
            [
              'Finished',
              <C>completed</C>,
              <C>COMPLETED</C>,
              'The result is returned and kept with the run.',
            ],
            [
              'Failed or held back',
              <>
                <C>failed</C> or <C>refused</C>
              </>,
              <>
                <C>FAILED</C> or <C>REJECTED</C>
              </>,
              'You and the client’s model get a readable reason.',
            ],
            [
              'Stopped',
              <C>cancelled</C>,
              <C>CANCELED</C>,
              'The agent is told to stop and the run’s token no longer works.',
            ],
          ]}
        />
      </div>
    </section>
  );
}

export function Hooks() {
  return (
    <section id="hooks" className="band">
      <div className="in">
        <Peek look={{ shape: 'ghost', color: 'pink', extra: 'headphones' }} />
        <h2>An event can start an agent while you’re away</h2>
        <p className="lead">
          Make an endpoint in Activity or from your MCP client, for Slack,
          GitHub or any service that signs its webhooks. It’s bound to you, one
          agent and a standing permission that expires.
        </p>
        <ol className="hook">
          <li>
            <b>Verify</b>Check the sender’s signature and timestamp. The address
            alone is never proof.
          </li>
          <li>
            <b>Acknowledge</b>Queue the event and answer straight away. Drop
            repeats by event ID.
          </li>
          <li>
            <b>Match the grant</b>Confirm channel, event, spending limit and
            expiry against what you agreed to.
          </li>
          <li>
            <b>Run as you</b>Start the run with the standing permission, marked
            in its log and audit rows.
          </li>
          <li>
            <b>Hold or act</b>Changes you agreed to go ahead. Anything else
            waits for your approval.
          </li>
        </ol>
      </div>
    </section>
  );
}

export function Guard() {
  return (
    <section id="guard" className="band">
      <div className="in">
        <Peek look={{ shape: 'square', color: 'coral', extra: 'cap' }} stern />
        <h2>The bouncer: what the hub turns away</h2>
        <Rows
          head={['Attack or mistake', 'Stopped at', 'Control']}
          rows={[
            [
              'Token issued for a different server',
              'Gateway',
              'Exact audience match on every request; anything else gets a 401.',
            ],
            [
              'Agent calls itself, directly or through others',
              'Run manager',
              'Ancestors read from the runs table, repeats refused, four levels at most.',
            ],
            [
              'Reading another person’s run',
              'Gateway',
              'Owner checked every time. Unknown and forbidden return the same error.',
            ],
            [
              'Prompt injection makes an agent overreach',
              'Policy and tool server',
              'Permissions fixed when the run starts. A change needs an approval of its exact content.',
            ],
            [
              'Injected text makes a model create an agent',
              'Confirmation page',
              'Builder tools only save drafts. Turning one on needs the same signed-in person, on the hub’s own page.',
            ],
            [
              'Stolen webhook address',
              'Webhook intake',
              'Signature, time window and event ID all required.',
            ],
            [
              'Addresses aimed at internal hosts',
              'Outgoing calls',
              'Every address people or models supply is resolved first; private ranges are blocked.',
            ],
            [
              'Runaway cost',
              'Policy',
              'Time and spending limits per run, and a daily limit per endpoint.',
            ],
          ]}
        />
      </div>
    </section>
  );
}
