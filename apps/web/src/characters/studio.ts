import type { Mood } from '@landhub/shared';
import * as T from 'three';
import { formOf } from './bodies';
import { fromKey, tint, type LooseLook } from './faces';

/*
 * The 3D characters. One WebGL renderer draws everybody: stills become images, and the few that are "live" get their own
 * 2D canvas painted from it, so any number of faces costs one context. Loaded on its own, after the page is up.
 */
type P3 = [number, number, number?];
type P2 = [number, number];

interface Character {
  root: T.Group;
  head: T.Group;
  eyes: { ball: T.Group; lid: T.Group }[];
  arms: T.Group[];
  ground: T.Mesh;
  mood: Mood;
  ghost: boolean;
  free: () => void;
}
interface Motion {
  yaw?: number;
  pitch?: number;
  seed?: number;
  wave?: boolean;
  hop?: number;
}
interface Live {
  key: string;
  seed: number;
  born: number;
  visible: boolean;
  ctx: CanvasRenderingContext2D;
  yaw: number;
  pitch: number;
  over: boolean;
  hopAt: number;
}

export interface Studio {
  /** Queue a still; `done` gets a data URL. */
  want: (key: string, done: (url: string) => void) => void;
  /** Animate a canvas until the returned function is called. */
  live: (canvas: HTMLCanvasElement, key: string, seed: number) => () => void;
}

const EX = 0.33;
const EY = 0.12;
const ER = 0.245;
const SIDES = [-1, 1] as const;
const ARMS: Record<Mood, P2> = {
  awake: [0.42, 0.42],
  happy: [2.5, 2.5],
  ask: [0.42, 2.35],
  sleep: [0.18, 0.18],
  worried: [1.9, 1.9],
  stern: [0.95, 0.95],
};

/** Undefined when this browser can't draw WebGL. `onSlow` is called once if the machine can't keep up. */
export function openStudio(onSlow: () => void): Studio | undefined {
  let renderer: T.WebGLRenderer;
  try {
    renderer = new T.WebGLRenderer({
      alpha: true,
      antialias: true,
      preserveDrawingBuffer: true,
    });
  } catch {
    return undefined;
  }
  renderer.setPixelRatio(1);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  const stage = new T.Scene();
  const camera = new T.PerspectiveCamera(20.5, 100 / 104, 0.1, 40);
  camera.position.set(0, 1.75, 8.3);
  camera.lookAt(0, 0.07, 0);

  // A small photo studio: big soft boxes, reflected in the glossy skin.
  const room = new T.Scene();
  const softbox = (
    color: string,
    power: number,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
  ) => {
    const m = new T.Mesh(
      new T.PlaneGeometry(w, h),
      new T.MeshBasicMaterial({
        color: new T.Color(color).multiplyScalar(power),
        side: T.DoubleSide,
      }),
    );
    m.position.set(x, y, z);
    m.lookAt(0, 0, 0);
    room.add(m);
  };
  room.add(
    new T.Mesh(
      new T.SphereGeometry(12, 24, 16),
      new T.MeshBasicMaterial({ color: '#a39488', side: T.BackSide }),
    ),
  );
  softbox('#ffffff', 9, -4, 6, 5, 5, 3.4);
  softbox('#fff1dc', 3.5, 6, 2, 4, 2, 6);
  softbox('#ffc48a', 5, 0, 3, -8, 9, 4);
  softbox('#ffffff', 1.3, 0, -7, 2, 12, 12);
  stage.environment = new T.PMREMGenerator(renderer).fromScene(
    room,
    0.03,
  ).texture;
  const keyLight = new T.DirectionalLight('#fff6ea', 2.35);
  keyLight.position.set(-3, 5.5, 5);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(1024, 1024);
  Object.assign(keyLight.shadow.camera, {
    left: -2,
    right: 2,
    top: 2.2,
    bottom: -2,
    near: 2,
    far: 14,
  });
  keyLight.shadow.normalBias = 0.03;
  keyLight.shadow.radius = 5;
  const rim = new T.DirectionalLight('#ffae66', 2.7);
  rim.position.set(4.5, 1.2, -3.5);
  stage.add(keyLight, rim, new T.HemisphereLight('#ffffff', '#ffc9b8', 0.55));

  const skin = (
    color: T.ColorRepresentation,
    more: T.MeshPhysicalMaterialParameters = {},
  ) =>
    new T.MeshPhysicalMaterial({
      color,
      roughness: 0.42,
      clearcoat: 0.65,
      clearcoatRoughness: 0.22,
      envMapIntensity: 0.62,
      ...more,
    });
  const dark = skin('#0d0d14', {
    roughness: 0.22,
    clearcoat: 0.4,
    envMapIntensity: 0.42,
  });
  const white = skin('#ffffff', { roughness: 0.12, envMapIntensity: 0.5 });
  const blue = skin('#4a57e8');
  const navy = skin('#252d8c');
  const leaf = skin('#74b35c');
  const stem = skin('#4f8a4a');
  const sun = skin('#ffc23d');
  const tongue = skin('#ff6f5e');
  const flat = new T.MeshBasicMaterial({ color: '#fff' });
  const blush = new T.MeshBasicMaterial({
    color: '#ff3f6c',
    transparent: true,
    opacity: 0.3,
    depthWrite: false,
  });
  const unit = new T.SphereGeometry(1, 40, 28);
  const shadowPaint = document.createElement('canvas');
  shadowPaint.width = shadowPaint.height = 128;
  const sp = shadowPaint.getContext('2d');
  if (sp) {
    const g = sp.createRadialGradient(64, 64, 4, 64, 64, 62);
    g.addColorStop(0, 'rgba(12,24,30,.55)');
    g.addColorStop(0.45, 'rgba(12,24,30,.28)');
    g.addColorStop(1, 'rgba(12,24,30,0)');
    sp.fillStyle = g;
    sp.fillRect(0, 0, 128, 128);
  }
  const shade = new T.MeshBasicMaterial({
    map: new T.CanvasTexture(shadowPaint),
    transparent: true,
    depthWrite: false,
  });

  const build = (look: LooseLook, mood: Mood): Character => {
    const body = formOf(look.shape);
    const c = tint(look);
    const me = skin(c, { vertexColors: true });
    const deep = skin(new T.Color(c).multiplyScalar(0.74));
    const limb = skin(new T.Color(c).multiplyScalar(0.93));
    const root = new T.Group();
    const head = new T.Group();
    const materials: T.Material[] = [me, deep, limb];
    const geometries: T.BufferGeometry[] = [];
    const add = (
      g: T.BufferGeometry,
      mt: T.Material,
      x = 0,
      y = 0,
      z = 0,
      a = 1,
      b = a,
      d = a,
      to: T.Object3D = head,
    ) => {
      const o = new T.Mesh(g, mt);
      o.position.set(x, y, z);
      o.scale.set(a, b, d);
      o.castShadow = mt !== blush && mt !== flat;
      o.receiveShadow = true;
      to.add(o);
      if (g !== unit && g !== body.geometry) geometries.push(g);
      return o;
    };
    const line = (
      pts: P3[],
      r: number,
      mt: T.Material = dark,
      lift = 0.012,
    ) => {
      const v = pts.map(
        ([x, y, z]) => new T.Vector3(x, y, z ?? body.z(x, y) + lift),
      );
      for (const e of [v[0], v[v.length - 1]]) add(unit, mt, e.x, e.y, e.z, r);
      return add(new T.TubeGeometry(new T.CatmullRomCurve3(v), 32, r, 12), mt);
    };
    /** A decal that follows the body's surface. */
    const patch = (
      at: (u: number, v: number) => P2,
      mt: T.Material,
      lift: number,
    ) => {
      const n = 20;
      const k = 10;
      const p: number[] = [];
      const ix: number[] = [];
      for (let j = 0; j <= k; j++)
        for (let i = 0; i <= n; i++) {
          const [x, y] = at((i / n) * 2 - 1, j / k);
          p.push(x, y, body.z(x, y) + lift);
        }
      for (let j = 0; j < k; j++)
        for (let i = 0; i < n; i++) {
          const a = j * (n + 1) + i;
          const b = a + n + 1;
          ix.push(a, b, a + 1, b, b + 1, a + 1);
        }
      const g = new T.BufferGeometry();
      g.setAttribute('position', new T.Float32BufferAttribute(p, 3));
      g.setIndex(ix);
      g.computeVertexNormals();
      add(g, mt).castShadow = false;
    };
    const oval =
      (x: number, y: number, a: number, b: number) =>
      (u: number, v: number): P2 => [
        x + a * u * Math.sqrt(Math.max(0, 1 - (v * 2 - 1) ** 2)),
        y - b * (v * 2 - 1),
      ];
    const arc = (x: number, y: number, w: number, h: number): P3[] =>
      [-1, -0.6, -0.2, 0.2, 0.6, 1].map((t) => [
        x + t * w,
        y + h * (1 - t * t),
      ]);

    add(body.geometry, me);
    const eyes: Character['eyes'] = [];
    const arms: T.Group[] = [];
    const top = body.top();
    const side = body.x(-0.12);
    if (look.shape !== 'ghost')
      for (const k of SIDES)
        add(unit, deep, k * 0.38, -1.09, 0.16, 0.25, 0.17, 0.33, root);
    for (const k of SIDES) {
      const a = new T.Group();
      a.position.set(k * (side - 0.07), -0.08, 0.1);
      add(
        new T.CapsuleGeometry(0.125, 0.27, 10, 20),
        limb,
        0,
        -0.2,
        0,
        1,
        1,
        1,
        a,
      );
      head.add(a);
      arms.push(a);
    }
    for (const k of SIDES) patch(oval(k * 0.6, -0.2, 0.13, 0.085), blush, 0.01);

    if (mood === 'sleep' || mood === 'happy')
      for (const k of SIDES)
        line(
          arc(
            k * EX,
            mood === 'sleep' ? EY - 0.02 : EY - 0.04,
            0.17,
            mood === 'sleep' ? -0.1 : 0.16,
          ),
          0.038,
        );
    else
      for (const k of SIDES) {
        const eye = new T.Group();
        const b = new T.Group();
        const lid = new T.Group();
        eye.position.set(k * EX, EY, body.z(k * EX, EY) - 0.09);
        add(unit, white, 0, 0, 0, ER, ER, ER, eye);
        add(unit, dark, 0, 0, ER * 0.83, 0.142, 0.142, 0.07, b);
        eye.add(b);
        add(unit, flat, -0.055, 0.07, ER * 0.83 + 0.066, 0.038, 0.038, 0.02, b);
        add(unit, flat, 0.05, -0.06, ER * 0.83 + 0.06, 0.018, 0.018, 0.01, b);
        add(
          new T.SphereGeometry(
            ER * 1.05,
            32,
            16,
            0,
            Math.PI * 2,
            0,
            Math.PI / 2,
          ),
          limb,
          0,
          0,
          0,
          1,
          1,
          1,
          lid,
        );
        eye.add(lid);
        head.add(eye);
        eyes.push({ ball: b, lid });
      }

    if (mood === 'happy') {
      patch(
        (u, v) => [
          u * 0.23,
          -0.2 - v * 0.27 * Math.sqrt(Math.max(0, 1 - u * u)),
        ],
        dark,
        0.014,
      );
      patch(
        (u, v) => [
          u * 0.13,
          -0.345 -
            v * 0.085 * Math.sqrt(Math.max(0, 1 - u * u)) +
            0.03 * (1 - u * u) * (1 - v),
        ],
        tongue,
        0.024,
      );
    } else if (mood === 'ask') patch(oval(0, -0.3, 0.085, 0.105), dark, 0.014);
    else if (mood === 'sleep') patch(oval(0, -0.27, 0.055, 0.06), dark, 0.014);
    else if (mood === 'worried') {
      line(
        [
          [-0.17, -0.33],
          [-0.09, -0.26],
          [0, -0.31],
          [0.09, -0.35],
          [0.17, -0.28],
        ],
        0.034,
      );
      for (const k of SIDES)
        line(
          [
            [k * 0.5, 0.42],
            [k * 0.36, 0.5],
            [k * 0.22, 0.53],
          ],
          0.036,
          dark,
          0.03,
        );
    } else if (mood === 'stern') {
      line(
        [
          [-0.16, -0.32],
          [0, -0.29],
          [0.16, -0.32],
        ],
        0.036,
      );
      for (const k of SIDES)
        line(
          [
            [k * 0.54, 0.5],
            [k * 0.36, 0.45],
            [k * 0.17, 0.37],
          ],
          0.048,
          dark,
          0.07,
        );
    } else line(arc(0, -0.22, 0.17, -0.13), 0.036);

    const x = look.extra;
    if (x === 'antenna') {
      add(
        new T.CylinderGeometry(0.035, 0.05, 0.42, 16),
        dark,
        0,
        top + 0.13,
        0,
      );
      add(unit, sun, 0, top + 0.4, 0, 0.135);
    }
    if (x === 'sprout') {
      add(
        new T.CylinderGeometry(0.035, 0.045, 0.34, 16),
        stem,
        0,
        top + 0.12,
        0,
      );
      for (const k of SIDES)
        add(unit, leaf, k * 0.24, top + 0.36, 0, 0.27, 0.065, 0.15).rotation.z =
          k * 0.42;
    }
    if (x === 'ears') {
      const outer = skin(c);
      const inside = skin(new T.Color(c).lerp(new T.Color('#fff'), 0.6));
      materials.push(outer, inside);
      for (const k of SIDES) {
        const y = body.top(k * 0.58);
        add(unit, outer, k * 0.62, y + 0.08, -0.02, 0.3, 0.3, 0.2);
        add(unit, inside, k * 0.62, y + 0.08, 0.11, 0.17, 0.17, 0.1);
      }
    }
    if (x === 'headphones') {
      const w = body.x(0.08) + 0.07;
      const h = top + 0.09;
      const p: P3[] = [];
      for (let i = 0; i <= 24; i++) {
        const a = (Math.PI * i) / 24;
        p.push([w * Math.cos(a), 0.08 + (h - 0.08) * Math.sin(a), 0]);
      }
      line(p, 0.075, blue);
      for (const k of SIDES) {
        add(unit, navy, k * (w - 0.05), 0.06, 0.02, 0.13, 0.29, 0.29);
        add(unit, blue, k * (w + 0.05), 0.06, 0.02, 0.14, 0.25, 0.25);
      }
    }
    if (x === 'glasses') {
      const z = body.z(EX, EY) + 0.175;
      for (const k of SIDES) {
        add(new T.TorusGeometry(0.305, 0.042, 16, 56), dark, k * EX, EY, z);
        line(
          [
            [k * (EX + 0.3), EY + 0.04, z],
            [k * (EX + 0.46), EY + 0.06, z - 0.3],
            [k * (EX + 0.5), EY + 0.06, z - 0.75],
          ],
          0.032,
        );
      }
      line(
        [
          [-0.05, EY + 0.05, z + 0.01],
          [0, EY + 0.08, z + 0.02],
          [0.05, EY + 0.05, z + 0.01],
        ],
        0.036,
      );
    }
    if (x === 'cap') {
      const sq = look.shape === 'square';
      const y = top - (sq ? 0.2 : 0.36);
      const w = body.x(y) * (sq ? 1.2 : 1) + 0.05;
      const d = body.z(0, y) * (sq ? 1.24 : 1) + 0.05;
      add(
        new T.SphereGeometry(1, 48, 24, 0, Math.PI * 2, 0, Math.PI / 2),
        blue,
        0,
        y,
        0,
        w,
        0.5,
        d,
      );
      add(
        new T.TorusGeometry(1, 0.05, 12, 60),
        navy,
        0,
        y + 0.01,
        0,
        w,
        d,
        1,
      ).rotation.x = Math.PI / 2;
      add(unit, navy, 0, y - 0.01, d + 0.12, w * 0.74, 0.05, 0.36).rotation.x =
        0.16;
      add(unit, navy, 0, y + 0.5, 0, 0.07, 0.05, 0.07);
    }
    root.add(head);
    const ground = add(
      new T.PlaneGeometry(1, 1),
      shade,
      0,
      -1.245,
      0.02,
      2.7,
      1.7,
      1,
      root,
    );
    ground.rotation.x = -Math.PI / 2;
    ground.castShadow = false;
    return {
      root,
      head,
      eyes,
      arms,
      ground,
      mood,
      ghost: look.shape === 'ghost',
      free: () => {
        for (const g of geometries) g.dispose();
        for (const m of materials) m.dispose();
      },
    };
  };

  const cast = new Map<string, Character>();
  const character = (key: string) => {
    let c = cast.get(key);
    if (!c) {
      c = build(...fromKey(key));
      cast.set(key, c);
      if (cast.size > 40) {
        const [oldest, gone] = cast.entries().next().value as [
          string,
          Character,
        ];
        cast.delete(oldest);
        gone.free();
      }
    }
    return c;
  };

  /** `t` below 0 is a still: a flattering three-quarter turn. */
  const pose = (o: Character, t: number, a: Motion) => {
    const still = t < 0;
    const s = Math.sin;
    const m = o.mood;
    const u = t + (a.seed ?? 0) * 1.7;
    const jump = still
      ? 0
      : m === 'happy'
        ? Math.abs(s(u * 3.2)) * 0.16
        : a.hop
          ? Math.abs(s(a.hop * Math.PI * 2)) * 0.3 * (1 - a.hop)
          : 0;
    const squash = still ? 0 : s(u * (m === 'sleep' ? 1.3 : 2.1)) * 0.014;
    o.head.position.y =
      jump + (o.ghost ? 0.07 + (still ? 0 : s(u * 1.8) * 0.05) : 0);
    for (const q of o.root.children)
      if (q !== o.head && q !== o.ground) q.position.y = -1.09 + jump * 0.8;
    o.head.scale.set(1 - squash, 1 + squash, 1 - squash);
    o.root.rotation.y = still
      ? -0.2
      : (a.yaw ?? 0) * 0.75 - 0.08 + (m === 'worried' ? s(u * 26) * 0.012 : 0);
    o.head.rotation.set(
      still ? 0 : (a.pitch ?? 0) * 0.3,
      0,
      m === 'sleep' ? 0.09 : still ? 0.02 : s(u * 1.2) * 0.035,
    );
    o.ground.scale.set(2.7 - jump * 2, 1.7 - jump * 1.3, 1);
    const blink = still ? 1 : u % 4.3;
    const lid =
      m === 'stern'
        ? 0.05
        : blink < 0.16
          ? -1.35 + 2.8 * s((blink / 0.16) * Math.PI)
          : -1.35;
    for (const e of o.eyes) {
      e.ball.rotation.set(
        still ? 0.02 : (a.pitch ?? 0) * 0.55,
        still ? 0.16 : (a.yaw ?? 0) * 0.7,
        0,
      );
      e.lid.rotation.x = lid;
    }
    const [l, r] = ARMS[m] ?? ARMS.awake;
    const w = still
      ? 0
      : m === 'ask' || a.wave
        ? s(u * 7) * 0.28
        : s(u * 2) * 0.05;
    o.arms[0].rotation.z = -l - (m === 'happy' ? w : 0);
    o.arms[1].rotation.z = (a.wave && m === 'awake' ? 2.35 : r) + w;
    for (const q of o.arms)
      q.rotation.x = m === 'stern' ? -0.9 : m === 'worried' ? -0.35 : 0;
  };

  let size = '';
  const render = (key: string, w: number, t: number, a: Motion = {}) => {
    const h = Math.round(w * 1.04);
    const o = character(key);
    if (size !== `${w}x${h}`) {
      renderer.setSize(w, h, false);
      size = `${w}x${h}`;
    }
    pose(o, t, a);
    stage.add(o.root);
    renderer.render(stage, camera);
    stage.remove(o.root);
    return h;
  };

  // Stills, a few milliseconds of them at a time.
  const copy = document.createElement('canvas');
  const queue = new Map<string, (url: string) => void>();
  let ready = true;
  let busy = false;
  const develop = () => {
    const from = performance.now();
    while (ready && queue.size && performance.now() - from < 12) {
      const [key, done] = queue.entries().next().value as [
        string,
        (url: string) => void,
      ];
      queue.delete(key);
      const w = 330;
      copy.width = w;
      copy.height = render(key, w, -1);
      copy.getContext('2d')?.drawImage(renderer.domElement, 0, 0);
      done(copy.toDataURL('image/webp', 0.92));
    }
    if (ready && queue.size) setTimeout(develop, 0);
    else busy = false;
  };

  // A few of them are alive: they look at the pointer, blink, wave and hop.
  let px = window.innerWidth / 2;
  let py = window.innerHeight / 2;
  window.addEventListener(
    'pointermove',
    (e) => {
      px = e.clientX;
      py = e.clientY;
    },
    {
      passive: true,
    },
  );
  const living = new Map<HTMLCanvasElement, Live>();
  const seen = new IntersectionObserver((entries) => {
    for (const e of entries) {
      const v = living.get(e.target as HTMLCanvasElement);
      if (v) v.visible = e.isIntersecting;
    }
  });
  let cost: number[] = [];
  let last = 0;
  let ticking = false;
  const giveUp = () => {
    ready = false;
    living.clear();
    seen.disconnect();
    onSlow();
  };
  const tick = (now: number) => {
    if (!living.size || !ready) {
      ticking = false;
      return;
    }
    requestAnimationFrame(tick);
    if (busy || document.hidden || now - last < 22) return;
    last = now;
    const from = performance.now();
    let n = 0;
    for (const [canvas, v] of living) {
      if (!v.visible) continue;
      const q = canvas.getBoundingClientRect();
      if (!q.width) continue;
      const w = Math.min(
        420,
        Math.round(q.width * Math.min(2, Math.max(1.6, devicePixelRatio || 1))),
      );
      const over = !!canvas
        .closest('.card,#crew button,.who,.tell')
        ?.matches(':hover,:focus-visible');
      const dx = (px - q.left - q.width / 2) / window.innerWidth;
      const dy = (py - q.top - q.height / 2) / window.innerHeight;
      v.yaw += (Math.max(-0.5, Math.min(0.5, dx * 1.3)) - v.yaw) * 0.12;
      v.pitch += (Math.max(-0.5, Math.min(0.6, dy * 1.2)) - v.pitch) * 0.12;
      if (over && !v.over) v.hopAt = now;
      v.over = over;
      const hop = v.hopAt ? (now - v.hopAt) / 700 : 1;
      const h = render(v.key, w, (now - v.born) / 1000 + 2, {
        yaw: v.yaw,
        pitch: v.pitch,
        seed: v.seed,
        wave: over,
        hop: hop < 1 ? hop : 0,
      });
      if (canvas.width !== w) {
        canvas.width = w;
        canvas.height = h;
      }
      v.ctx.clearRect(0, 0, w, h);
      v.ctx.drawImage(renderer.domElement, 0, 0, w, h);
      n++;
    }
    if (n) {
      cost.push((performance.now() - from) / n);
      if (cost.length === 24) {
        cost.sort((a, b) => a - b);
        if (cost[12] > 14) giveUp();
        cost = [];
      }
    }
  };
  renderer.domElement.addEventListener('webglcontextlost', giveUp);

  return {
    want: (key, done) => {
      if (!ready) return;
      queue.set(key, done);
      if (!busy) {
        busy = true;
        setTimeout(develop, 0);
      }
    },
    live: (canvas, key, seed) => {
      const ctx = canvas.getContext('2d');
      if (!ctx || !ready) return () => undefined;
      living.set(canvas, {
        key,
        seed,
        ctx,
        born: performance.now(),
        visible: true,
        yaw: 0,
        pitch: 0,
        over: false,
        hopAt: 0,
      });
      seen.observe(canvas);
      if (!ticking) {
        ticking = true;
        requestAnimationFrame(tick);
      }
      return () => {
        living.delete(canvas);
        seen.unobserve(canvas);
      };
    },
  };
}
