/** An agent's face: a body shape, a colour and one accessory. */
export const COLORS = {
  coral: '#f4633f',
  sun: '#fbb63a',
  sky: '#58aee6',
  violet: '#a184ee',
  mint: '#86d6ab',
  pink: '#ff8cc6',
} as const;
export const SHAPES = ['round', 'square', 'flower', 'cloud', 'ghost', 'egg'] as const;
export const EXTRAS = ['none', 'antenna', 'ears', 'headphones', 'glasses', 'cap', 'sprout'] as const;
export const MOODS = ['awake', 'happy', 'ask', 'sleep', 'worried', 'stern'] as const;

export type Color = keyof typeof COLORS;
export type Shape = (typeof SHAPES)[number];
export type Extra = (typeof EXTRAS)[number];
export type Mood = (typeof MOODS)[number];

export interface Look {
  shape: Shape;
  color: Color;
  extra: Extra;
}

export const COLOR_NAMES = Object.keys(COLORS) as Color[];
