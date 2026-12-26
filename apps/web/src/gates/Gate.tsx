import type { Mood } from '@landhub/shared';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Face } from '../characters/Face';
import { HOST, type LooseLook } from '../characters/faces';

export type Cast = [look: LooseLook, mood: Mood, width: number][];

export const Bar = ({
  to = '/',
  label = 'Back to main site',
}: {
  to?: string;
  label?: string;
}) => (
  <div className="bar">
    <Link className="home" to="/">
      <Face look={HOST} />
      Multi-agent hub
    </Link>
    <Link className="alt" to={to}>
      {label}
    </Link>
  </div>
);

/** A full-screen page with somebody at the door on the left. */
export function Gate({
  cast,
  say,
  open,
  party,
  scene,
  children,
}: {
  cast: Cast;
  say?: string;
  open?: boolean;
  party?: ReactNode;
  scene?: ReactNode;
  children: ReactNode;
}) {
  return (
    <main className="gate">
      <div
        className={['scene', open && 'open', scene && 'wired']
          .filter(Boolean)
          .join(' ')}
      >
        <div className="arch" />
        {say && (
          <p className="bub" aria-live="polite">
            {say}
          </p>
        )}
        {scene}
        <div className="cast">
          {cast.map(([look, mood, width], i) => (
            <div
              key={i}
              style={{
                width: `${width}%`,
                flex: 'none',
                marginInline: '-1.8%',
              }}
            >
              <Face look={look} mood={mood} live seed={i} />
            </div>
          ))}
        </div>
        {party}
      </div>
      <div className="panel">{children}</div>
    </main>
  );
}
