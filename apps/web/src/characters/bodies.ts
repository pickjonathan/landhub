import type { Shape } from '@landhub/shared';
import { BufferAttribute, SphereGeometry, Vector3 } from 'three';

/** Bodies are distance fields, traced outward into smooth meshes. */
type Field = (x: number, y: number, z: number) => number;
const len = Math.hypot;
const mix = (a: number, b: number, k: number) => {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
};
const smoothMax = (a: number, b: number, k: number) => -mix(-a, -b, k);
const ball = (
  x: number,
  y: number,
  z: number,
  a: number,
  b: number,
  c: number,
  r: number,
) => len(x - a, y - b, z - c) - r;

const FIELDS: Record<Shape, Field> = {
  round: (x, y, z) => len(x, y, z) - 0.98,
  square: (x, y, z) => {
    const a = Math.abs(x) - 0.5;
    const b = Math.abs(y) - 0.5;
    const c = Math.abs(z) - 0.34;
    return (
      len(Math.max(a, 0), Math.max(b, 0), Math.max(c, 0)) +
      Math.min(Math.max(a, b, c), 0) -
      0.44
    );
  },
  flower: (x, y, z) => {
    let d = len(x, y, z * 1.15) - 0.76;
    for (let i = 0; i < 7; i++)
      d = mix(
        d,
        ball(
          x,
          y,
          z,
          0.63 * Math.sin(i * 0.8976),
          0.63 * Math.cos(i * 0.8976),
          0,
          0.42,
        ),
        0.13,
      );
    return d;
  },
  cloud: (x, y, z) =>
    mix(
      mix(
        mix(
          ball(x, y, z, -0.52, -0.3, 0, 0.6),
          ball(x, y, z, 0.52, -0.3, 0, 0.6),
          0.12,
        ),
        mix(
          ball(x, y, z, -0.24, 0.32, 0, 0.61),
          ball(x, y, z, 0.36, 0.2, 0, 0.55),
          0.12,
        ),
        0.12,
      ),
      ball(x, y, z, 0, -0.22, 0.16, 0.72),
      0.14,
    ),
  ghost: (x, y, z) => {
    const q = len(x, z);
    const b = y > 0 ? len(x, y * 0.93, z) - 0.9 : q - 0.9 + 0.07 * y;
    return smoothMax(
      b,
      -0.93 +
        0.1 * Math.sin(6 * Math.atan2(z, x) + 1.57) * Math.min(1, q / 0.5) -
        y,
      0.16,
    );
  },
  egg: (x, y, z) => {
    const a = 0.9 - 0.2 * y;
    return (len(x / a, y / 1.07, z / a) - 1) * 0.7;
  },
};

export interface Form {
  geometry: SphereGeometry;
  /** The surface's depth at (x, y), its half-width at a height, and its top at x. */
  z: (x: number, y: number) => number;
  x: (y: number) => number;
  top: (x?: number) => number;
}

const forms = new Map<Shape, Form>();

export function formOf(name: string | undefined): Form {
  const shape = name && Object.hasOwn(FIELDS, name) ? (name as Shape) : 'round';
  const made = forms.get(shape);
  if (made) return made;
  const f = FIELDS[shape];
  const geometry = new SphereGeometry(1, 112, 84);
  const p = geometry.attributes.position as BufferAttribute;
  const normal = geometry.attributes.normal as BufferAttribute;
  const shade = new Float32Array(p.count * 3);
  const v = new Vector3();
  const e = 0.004;
  const out = (x: number, y: number, z: number) => {
    let t = 0.05;
    for (let i = 0; i < 70; i++) {
      const d = f(x * t, y * t, z * t);
      if (Math.abs(d) < 0.0008) break;
      t -= d * 0.7;
    }
    return t;
  };
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i).normalize();
    v.multiplyScalar(out(v.x, v.y, v.z));
    p.setXYZ(i, v.x, v.y, v.z);
    const c = f(v.x, v.y, v.z);
    const a = f(v.x + e, v.y, v.z) - c;
    const b = f(v.x, v.y + e, v.z) - c;
    const d = f(v.x, v.y, v.z + e) - c;
    const l = len(a, b, d) || 1;
    normal.setXYZ(i, a / l, b / l, d / l);
    const s = 0.72 + 0.28 * Math.min(1, Math.max(0, (v.y + 1.05) / 0.8));
    shade.set([s, s, s], i * 3);
  }
  geometry.setAttribute('color', new BufferAttribute(shade, 3));
  const into = (q: [number, number, number], k: 0 | 1 | 2) => {
    for (let i = 0; i < 90; i++) {
      const d = f(...q);
      if (d < 0.001) break;
      q[k] -= d * 0.7;
      if (q[k] < -1) break;
    }
    return q[k];
  };
  const form: Form = {
    geometry,
    z: (x, y) => into([x, y, 2], 2),
    x: (y) => into([2, y, 0], 0),
    top: (x = 0) => into([x, 2.2, 0], 1),
  };
  forms.set(shape, form);
  return form;
}
