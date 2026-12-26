import { Face } from '../characters/Face';
import { Code } from '../ui/bits';
import { useSession } from '../lib/session';

const TOOLS: [string, string][] = [
  [
    'find_agents',
    'Search the agents you may use, with what they do, their limits and whether they need approval.',
  ],
  [
    'run_agent',
    'Start a run in your name. Returns its result, or a run ID if it takes longer.',
  ],
  ['get_run', 'Status and result of a run.'],
  [
    'reply_to_run',
    'Answer an agent’s question. Approvals are always put to you, not to the model.',
  ],
  [
    'create_endpoint',
    'Get a private webhook address that starts one agent on your behalf.',
  ],
  [
    'draft_agent',
    'Create or change a draft. Mistakes come back as readable errors, so the model can fix them. Needs agents:write.',
  ],
  [
    'publish_agent',
    'Send you to the hub’s confirmation page, which turns the draft on.',
  ],
];

export function Connect() {
  const { desktop } = useSession();
  const origin = window.location.origin;
  const metadata = JSON.stringify(
    {
      resource: `${origin}/mcp`,
      authorization_servers: [origin],
      scopes_supported: ['agents:read', 'agents:run', 'agents:write'],
      bearer_methods_supported: ['header'],
    },
    null,
    2,
  );
  return (
    <section id="connect" className="band" style={{ background: 'var(--sky)' }}>
      <div className="in">
        <div className="peek">
          <Face look={{ shape: 'egg', color: 'sun', extra: 'headphones' }} />
        </div>
        <h2>Clients see seven tools, however many agents you add</h2>
        <p className="lead">
          Exposing each agent as its own tool fills the client’s context and
          breaks when the catalog changes. A fixed set with search stays small.
        </p>
        <div className="two">
          <div>
            <h3>The MCP surface</h3>
            <p>
              Results only ever hold what you may see.
              {!desktop &&
                ' The last two tools are listed only for people whose company lets them build agents.'}
            </p>
            <dl>
              {TOOLS.map(([name, what]) => (
                <div key={name}>
                  <dt>
                    <code>{name}</code>
                  </dt>
                  <dd>{what}</dd>
                </div>
              ))}
            </dl>
          </div>
          <div>
            <h3>Joining from a client</h3>
            <p>
              Add one address. The client finds the sign-in server by itself,
              and you approve it in your browser.
              {desktop &&
                ' The app asks you first whether that browser is yours. The address works while the app is open.'}
            </p>
            <Code
              text={`claude mcp add --transport http hub \\\n  ${origin}/mcp`}
            />
            <h3 style={{ marginTop: 28 }}>What the client reads first</h3>
            <p>
              <code>GET /.well-known/oauth-protected-resource/mcp</code>
            </p>
            <Code text={metadata} />
            <p style={{ marginTop: 14 }}>
              Clients introduce themselves with a Client ID Metadata Document.
              Older ones can still register themselves; the page where you
              approve them says which kind it is.
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}
