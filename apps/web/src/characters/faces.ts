import {
  COLORS,
  type Extra,
  type Look,
  type Mood,
  type Shape,
} from '@landhub/shared';

/** The flat drawings: they show first, and stay where WebGL is missing or slow. Constant markup only, never API text. */
const INK = '#1d0c07';
export const GREY = '#cfc3b4';

/** A look from the API may hold a value this build doesn't know. */
export type LooseLook = { shape?: string; color?: string; extra?: string };
export const NOBODY: LooseLook = { shape: 'round', color: '', extra: 'none' };
export const HOST: Look = { shape: 'round', color: 'mint', extra: 'antenna' };
export const BOUNCER: Look = { shape: 'square', color: 'coral', extra: 'cap' };

export const tint = (look?: LooseLook) =>
  look?.color && Object.hasOwn(COLORS, look.color)
    ? COLORS[look.color as keyof typeof COLORS]
    : GREY;

const petals = (f: string) =>
  [0, 1, 2, 3, 4, 5, 6]
    .map(
      (i) =>
        `<circle cx="${50 + 24 * Math.sin(i * 0.8976)}" cy="${55 - 24 * Math.cos(i * 0.8976)}" r="16.5" fill="${f}"/>`,
    )
    .join('') + `<circle cx="50" cy="55" r="27" fill="${f}"/>`;

const BODY: Record<Shape, (fill: string) => string> = {
  round: (f) => `<circle cx="50" cy="55" r="37" fill="${f}"/>`,
  square: (f) =>
    `<rect x="14" y="20" width="72" height="71" rx="24" fill="${f}"/>`,
  flower: petals,
  cloud: (f) =>
    `<g fill="${f}"><circle cx="31" cy="64" r="22"/><circle cx="69" cy="64" r="22"/><circle cx="42" cy="44" r="23"/><circle cx="62" cy="47" r="20"/><rect x="31" y="58" width="38" height="28"/></g>`,
  ghost: (f) =>
    `<path d="M14 54C14 6 86 6 86 54V88Q80 96 74 88T62 88T50 88T38 88T26 88T14 88Z" fill="${f}"/>`,
  egg: (f) =>
    `<path d="M50 15C68 15 84 42 84 62C84 82 69 92 50 92S16 82 16 62C16 42 32 15 50 15Z" fill="${f}"/>`,
};

const EXTRA: Record<Extra, (color: string) => string> = {
  none: () => '',
  antenna: () =>
    `<path d="M50 24V8" stroke="${INK}" stroke-width="4"/><circle cx="50" cy="7" r="6" fill="#ffc23d"/>`,
  ears: (c) =>
    `<circle cx="24" cy="25" r="12" fill="${c}"/><circle cx="76" cy="25" r="12" fill="${c}"/><circle cx="24" cy="25" r="6" fill="#fff" opacity=".55"/><circle cx="76" cy="25" r="6" fill="#fff" opacity=".55"/>`,
  headphones: () =>
    '<path d="M14 54C10 4 90 4 86 54" fill="none" stroke="#4b55d6" stroke-width="7"/><rect x="5" y="44" width="15" height="25" rx="7" fill="#4b55d6"/><rect x="80" y="44" width="15" height="25" rx="7" fill="#4b55d6"/>',
  glasses: () =>
    `<g fill="none" stroke="${INK}" stroke-width="3.6"><circle cx="36" cy="52" r="13"/><circle cx="64" cy="52" r="13"/><path d="M48 50q2-2 4 0"/></g>`,
  cap: () =>
    '<path d="M20 32C24 6 76 6 80 32Z" fill="#4b55d6"/><rect x="14" y="28" width="60" height="8" rx="4" fill="#323aa8"/>',
  sprout: () =>
    '<path d="M50 24V11" stroke="#4f8a4a" stroke-width="4"/><path d="M50 13C36 14 32 6 32 1C44 0 50 5 50 13C50 5 57 0 68 2C67 9 62 14 50 13Z" fill="#74b35c"/>',
};

const eyes = (m: Mood) =>
  m === 'sleep'
    ? `<path d="M29 52q7 6 14 0M57 52q7 6 14 0" fill="none" stroke="${INK}" stroke-width="3.6" stroke-linecap="round"/>`
    : m === 'happy'
      ? `<path d="M29 55q7-10 14 0M57 55q7-10 14 0" fill="none" stroke="${INK}" stroke-width="4" stroke-linecap="round"/>`
      : `<g class="ey"><circle cx="36" cy="52" r="9" fill="#fff"/><circle cx="64" cy="52" r="9" fill="#fff"/><g class="pu"><circle cx="36" cy="52" r="5" fill="${INK}"/><circle cx="64" cy="52" r="5" fill="${INK}"/></g></g>`;

const MOUTH: Record<Mood, string> = {
  sleep: `<ellipse cx="50" cy="69" rx="3.4" ry="4" fill="${INK}"/>`,
  awake: `<path d="M42 67q8 8 16 0" fill="none" stroke="${INK}" stroke-width="3.6" stroke-linecap="round"/>`,
  happy: `<path d="M38 65h24q-2 15-12 15t-12-15Z" fill="${INK}"/><path d="M44 77q6-6 12 0q-3 3-6 3t-6-3Z" fill="#ff6f5e"/>`,
  ask: `<ellipse cx="50" cy="70" rx="5" ry="6" fill="${INK}"/>`,
  worried: `<path d="M41 72q4.500-6 9 0t9 0" fill="none" stroke="${INK}" stroke-width="3.6" stroke-linecap="round"/><path d="M27 41l12-5M73 41l-12-5" stroke="${INK}" stroke-width="3.6" stroke-linecap="round"/>`,
  stern: `<path d="M42 70h16M27 37l14 5M73 37l-14 5" fill="none" stroke="${INK}" stroke-width="4" stroke-linecap="round"/>`,
};

/** The inside of a `0 0 100 104` SVG. Unknown looks fall back to a plain round body. */
export function faceMarkup(look: LooseLook, mood: Mood): string {
  const c = tint(look);
  const shape =
    look.shape && Object.hasOwn(BODY, look.shape)
      ? (look.shape as Shape)
      : 'round';
  const extra =
    look.extra && Object.hasOwn(EXTRA, look.extra)
      ? (look.extra as Extra)
      : 'none';
  const body = BODY[shape];
  const worn = EXTRA[extra](c);
  const behind = extra === 'ears' || extra === 'antenna' || extra === 'sprout';
  const legs =
    shape === 'ghost'
      ? ''
      : `<g stroke-width="8" stroke-linecap="round"><path d="M39 86v12M61 86v12" stroke="${c}"/><path d="M39 86v12M61 86v12" stroke="${INK}" stroke-opacity=".35"/></g>`;
  return `${legs}${behind ? worn : ''}<g transform="translate(0 3)">${body(c)}<g opacity=".22">${body(INK)}</g></g>${body(c)}<ellipse cx="33" cy="33" rx="9" ry="5" fill="#fff" opacity=".45" transform="rotate(-32 33 33)"/><ellipse cx="26" cy="66" rx="5.500" ry="3.500" fill="#ff3f6c" opacity=".35"/><ellipse cx="74" cy="66" rx="5.500" ry="3.500" fill="#ff3f6c" opacity=".35"/>${eyes(mood)}${MOUTH[mood]}${behind ? '' : worn}`;
}

const pickOne = <V>(list: readonly V[]) =>
  list[Math.floor(Math.random() * list.length)];
export const anyLook = (): Look => ({
  shape: pickOne(Object.keys(BODY) as Shape[]),
  color: pickOne(Object.keys(COLORS) as (keyof typeof COLORS)[]),
  extra: pickOne(Object.keys(EXTRA) as Extra[]),
});

export const keyOf = (l: LooseLook, m: Mood) =>
  [l.shape, l.color, l.extra, m].join('|');
export const fromKey = (key: string): [LooseLook, Mood] => {
  const [shape, color, extra, mood] = key.split('|');
  return [{ shape, color, extra }, mood as Mood];
};
