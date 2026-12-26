import type { ReactNode, RefObject } from 'react';
import { Face } from '../characters/Face';
import { useAgents } from '../lib/agents';
import { Bar } from '../gates/Gate';

/** The back office's frame: a dark header with the crew peeking over it. */
export function Office({
  heading,
  title,
  sum,
  tabs,
  children,
}: {
  heading: RefObject<HTMLHeadingElement | null>;
  title: string;
  sum: ReactNode;
  tabs?: ReactNode;
  children: ReactNode;
}) {
  const { agents } = useAgents();
  return (
    <div className="office">
      <header className="ohead">
        <div className="in">
          <Bar />
          <div>
            <h1 ref={heading} tabIndex={-1}>
              {title}
            </h1>
            <p>{sum}</p>
          </div>
          <div className="owl">
            {agents?.slice(0, 3).map((a, i) => (
              <Face
                key={a.id}
                look={a.look}
                mood={i === 1 ? 'happy' : 'awake'}
                live
                seed={i}
              />
            ))}
          </div>
          {tabs}
        </div>
      </header>
      <main className="obody">
        <div className="in">{children}</div>
      </main>
    </div>
  );
}
