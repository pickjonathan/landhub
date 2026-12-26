import type { Mood } from '@landhub/shared';
import { memo, useEffect, useRef, useSyncExternalStore } from 'react';
import { useCalm } from '../ui/hooks';
import { faceMarkup, keyOf, type LooseLook } from './faces';
import { canAnimate, shotOf, studioNow, subscribe, wantShot } from './shots';

interface Props {
  look: LooseLook;
  mood?: Mood;
  /** Moves: looks at the pointer, blinks, waves. */
  live?: boolean;
  seed?: number;
}

/** An agent's face. Decorative: the text beside it always names the agent. */
export const Face = memo(function Face({
  look,
  mood = 'awake',
  live = false,
  seed = 0,
}: Props) {
  const calm = useCalm();
  const key = keyOf(look, mood);
  const shot = useSyncExternalStore(subscribe, () => shotOf(key));
  const moving = useSyncExternalStore(subscribe, canAnimate) && live && !calm;
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => wantShot(key), [key]);
  useEffect(
    () =>
      moving && canvas.current
        ? studioNow()?.live(canvas.current, key, seed)
        : undefined,
    [moving, key, seed],
  );
  return (
    <span className={live ? 'face live' : 'face'} aria-hidden="true">
      {moving ? (
        <canvas ref={canvas} />
      ) : shot ? (
        <img src={shot} alt="" />
      ) : (
        // Our own constant drawing: faceMarkup ignores any look it doesn't know.
        <svg
          viewBox="0 0 100 104"
          dangerouslySetInnerHTML={{ __html: faceMarkup(look, mood) }}
        />
      )}
    </span>
  );
});
