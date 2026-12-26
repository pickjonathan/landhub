import type { Studio } from './studio';

/** What the page knows of the studio: stills by key, and whether anybody may be animated. A small external store. */
const shots = new Map<string, string>();
const wanted = new Set<string>();
const listeners = new Set<() => void>();
let studio: Studio | undefined;
let state: 'off' | 'loading' | 'ready' | 'stills' = 'off';
const tell = () => listeners.forEach((l) => l());

export const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
export const shotOf = (key: string) => shots.get(key);
export const canAnimate = () => state === 'ready';
export const studioNow = () => studio;

function ask(key: string) {
  studio?.want(key, (url) => {
    shots.set(key, url);
    wanted.delete(key);
    tell();
  });
}

/** Ask for a still. The first ask loads the studio once the browser is idle. */
export function wantShot(key: string) {
  if (shots.has(key) || wanted.has(key)) return;
  wanted.add(key);
  if (studio) ask(key);
  else if (state === 'off') {
    state = 'loading';
    const load = () =>
      import('./studio')
        .then(({ openStudio }) => {
          studio = openStudio(() => {
            state = 'stills';
            tell();
          });
          state = studio ? 'ready' : 'stills';
          for (const k of wanted) ask(k);
          tell();
        })
        .catch(() => (state = 'stills'));
    if ('requestIdleCallback' in window)
      requestIdleCallback(load, { timeout: 800 });
    else setTimeout(load, 200);
  }
}
