import type { AgentView } from '@landhub/shared';
import { useCallback, useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { Face } from '../characters/Face';
import { useAgents } from '../lib/agents';
import { Connect } from './Connect';
import { Console } from './Console';
import { Create } from './Create';
import { Guard, Hooks, Identity, Layers, RunStates } from './HowItWorks';
import { Nav } from './Nav';
import { Sky } from './Sky';
import { Team } from './Team';

/** A job handed to the console from elsewhere on the page. `turn` makes the same job twice two different jobs. */
export interface Job {
  agent: string;
  turn: number;
}

export function Site() {
  const { agents } = useAgents();
  const { hash, key } = useLocation();
  const [job, setJob] = useState<Job>();
  const give = useCallback((agent: string) => {
    setJob({ agent, turn: Date.now() });
    document.getElementById('console')?.scrollIntoView();
  }, []);
  const ready = !!agents;
  useEffect(() => {
    if (!hash) return;
    const frame = requestAnimationFrame(() =>
      document.getElementById(hash.slice(1))?.scrollIntoView(),
    );
    return () => cancelAnimationFrame(frame);
  }, [hash, key, ready]);
  const crew = (agents ?? []).filter((a) => a.status === 'live').slice(0, 5);
  return (
    <div id="site">
      <Nav />
      <header className="hero">
        <Sky />
        <div className="in">
          <div>
            <h1>Plug in over MCP and put your agents to work</h1>
            <p>
              Sign in from any MCP client, pick an agent and hand it a job. The
              hub checks who is calling, runs the agent on your behalf and
              records everything it does in your name.
            </p>
          </div>
          <Crew crew={crew} onPick={give} />
        </div>
        <div className="ledge" />
      </header>
      <main>
        <Console job={job} />
        <Team onPick={give} />
        <Create onRun={give} />
        <Connect />
        <Layers />
        <Identity />
        <RunStates />
        <Hooks />
        <Guard />
      </main>
      <footer>
        <div className="in">
          <div>
            <h3>Multi-agent hub</h3>
            <p>Agents that work for you, under your name, with your say.</p>
          </div>
          <div>
            <h3>Specifications</h3>
            <a href="https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization">
              MCP authorization
            </a>
            <a href="https://a2a-protocol.org/latest/specification/">
              A2A protocol
            </a>
          </div>
          <div>
            <h3>On this page</h3>
            <a href="#console">Give an agent a job</a>
            <a href="#create">Make your own agent</a>
          </div>
        </div>
      </footer>
    </div>
  );
}

function Crew({
  crew,
  onPick,
}: {
  crew: AgentView[];
  onPick: (id: string) => void;
}) {
  return (
    <div id="crew">
      {crew.length > 0 && <p id="hey">Got a job for me?</p>}
      {crew.map((a, i) => (
        <button
          key={a.id}
          type="button"
          onClick={() => onPick(a.id)}
          aria-label={`Give ${a.name} a job`}
        >
          <Face
            look={a.look}
            mood={i === 2 ? 'happy' : 'awake'}
            live
            seed={i}
          />
        </button>
      ))}
    </div>
  );
}
