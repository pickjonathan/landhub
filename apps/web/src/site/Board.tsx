import type { AgentView, Mood } from '@landhub/shared';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { faceMarkup, keyOf, tint, type LooseLook } from '../characters/faces';
import { shotOf, subscribe, wantShot } from '../characters/shots';
import type { BoardProgress } from '../lib/story';

const SOURCES = ['This page', 'MCP client', 'Webhook'];
const CHECKS = ['Sign-in', 'Policy', 'Run'];
const cut = (t: string, n: number) =>
  t.length > n ? `${t.slice(0, n - 1).trim()}…` : t;

function BoardFace({
  look,
  mood,
  x,
  y,
  size,
}: {
  look: LooseLook;
  mood: Mood;
  x: number;
  y: number;
  size: number;
}) {
  const key = keyOf(look, mood);
  const shot = useSyncExternalStore(subscribe, () => shotOf(key));
  useEffect(() => wantShot(key), [key]);
  const big = size * 1.24;
  return shot ? (
    <image
      href={shot}
      x={x - big / 2}
      y={y - big * 0.55}
      width={big}
      height={big * 1.04}
    />
  ) : (
    <svg
      x={x - size / 2}
      y={y - size * 0.54}
      width={size}
      height={size * 1.04}
      viewBox="0 0 100 104"
      overflow="visible"
      dangerouslySetInnerHTML={{ __html: faceMarkup(look, mood) }}
    />
  );
}

/** The switchboard: the caller's cord passes the sign-in, policy and run checks to reach an agent. */
export function Board({
  agents,
  picked,
  at,
}: {
  agents: AgentView[];
  picked: string;
  at: BoardProgress;
}) {
  const ref = useRef<SVGSVGElement>(null);
  const [{ w, h }, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() =>
      setSize({ w: el.clientWidth, h: el.clientHeight }),
    );
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const shown = agents.slice(0, 8);
  const chosen = agents.find((a) => a.id === picked) ?? agents[0];
  if (chosen && !shown.includes(chosen)) shown[0] = chosen;
  const label = `Switchboard: ${chosen?.name ?? 'no agent'}, ${at.bad >= 0 ? `stopped at the ${CHECKS[at.bad].toLowerCase()} check` : at.done ? 'finished' : at.stage >= 4 ? 'connected and working' : at.stage ? `${at.stage} of 3 checks passed` : 'not connected yet'}`;
  return (
    <svg id="board" ref={ref} role="img" aria-label={label}>
      {w > 0 && chosen && <Drawing {...{ w, h, shown, chosen, at }} />}
    </svg>
  );
}

function Drawing({
  w,
  h,
  shown,
  chosen,
  at,
}: {
  w: number;
  h: number;
  shown: AgentView[];
  chosen: AgentView;
  at: BoardProgress;
}) {
  const s = w < 520;
  const n = shown.length;
  const face = Math.min(
    s ? 46 : 72,
    n > 1 ? ((h * 0.76) / (n - 1)) * 0.96 : 72,
  );
  const lx = s ? Math.min(92, w * 0.29) : w * 0.25;
  const rx = w - (s ? Math.min(96, w * 0.3) : Math.max(170, w * 0.25));
  const mx = (lx + rx) / 2 - (s ? 4 : 10);
  const r = s ? 12 : 17;
  const cy = (i: number) => h * (0.22 + i * 0.26);
  const ay = (i: number) =>
    n > 1 ? h * (0.12 + (i * 0.76) / (n - 1)) : h * 0.5;
  const my = (i: number) => h * (0.2 + i * 0.28);
  const hue = at.bad >= 0 ? '#ff6f5e' : tint(chosen.look);
  const step = s ? 26 : 32;
  const dots = [];
  for (let y = 26; y < h - 10; y += step)
    for (let x = 26; x < w - 10; x += step)
      dots.push(
        <circle key={`${x},${y}`} cx={x} cy={y} r="2.4" fill="var(--dot)" />,
      );

  const pts = [
    [lx, cy(0)],
    [mx, my(0)],
    [mx, my(1)],
    [mx, my(2)],
    [rx - face * 0.3, ay(shown.indexOf(chosen))],
  ];
  const reach = Math.min(at.bad >= 0 ? at.bad + 1 : at.stage, 4);
  const bend = s ? 22 : 50;
  let cord = '';
  for (let i = 0; i < reach; i++) {
    const [a, b] = pts[i];
    const [e, f] = pts[i + 1];
    cord +=
      i === 0
        ? `M${a} ${b}C${a + (e - a) * 0.5} ${b + 46} ${e - (e - a) * 0.4} ${f + 20} ${e} ${f}`
        : i === 3
          ? `M${a} ${b}C${a + (e - a) * 0.5} ${b + 54} ${e - (e - a) * 0.5} ${f + 44} ${e} ${f}`
          : `M${a} ${b}C${a + (i % 2 ? bend : -bend)} ${b + 10} ${e + (i % 2 ? bend : -bend)} ${f - 10} ${e} ${f}`;
  }
  const k = r * 0.42;
  return (
    <>
      {dots}
      <rect
        x={mx - (s ? 27 : 70)}
        y={h * 0.07}
        width={s ? 54 : 140}
        height={h * 0.86}
        rx={s ? 20 : 30}
        fill="var(--mint)"
      />
      {SOURCES.map((name, i) => {
        const y = cy(i);
        const on = i === 0;
        return (
          <g key={name}>
            {!on && (
              <path
                d={`M${lx} ${y}C${lx + 30} ${y + 40} ${lx + 4 + i * 9} ${h - 60} ${lx + 14 + i * 12} ${h}`}
                fill="none"
                stroke="var(--idle)"
                strokeWidth={s ? 4 : 7}
              />
            )}
            <circle
              cx={lx}
              cy={y}
              r={r}
              fill={on ? 'var(--ink)' : 'var(--idle)'}
            />
            <circle
              cx={lx}
              cy={y}
              r={r * 0.45}
              fill={on ? hue : 'var(--board)'}
            />
            <text
              x={lx - r - 8}
              y={y + 5}
              textAnchor="end"
              fillOpacity={on ? 1 : 0.75}
            >
              {s ? name.split(' ')[0] : name}
            </text>
          </g>
        );
      })}
      {cord && (
        <>
          <path
            d={cord}
            fill="none"
            stroke="#1d0c07"
            strokeWidth={s ? 9 : 15}
            strokeLinecap="round"
          />
          <path
            d={cord}
            fill="none"
            stroke={hue}
            strokeWidth={s ? 5 : 9}
            strokeLinecap="round"
          />
          {at.bad < 0 && !at.done && (
            <path
              className="run"
              d={cord}
              fill="none"
              stroke="#fff"
              strokeWidth="3"
              strokeLinecap="round"
            />
          )}
        </>
      )}
      {CHECKS.map((t, i) => {
        const y = my(i);
        const bad = at.bad === i;
        const ok = !bad && at.stage > i;
        return (
          <g key={t}>
            <circle
              cx={mx}
              cy={y}
              r={r}
              fill={bad ? '#ff6f5e' : ok ? '#8fcfa6' : 'var(--board)'}
              stroke={bad || ok ? '#1d0c07' : 'var(--idle)'}
              strokeWidth="3"
            />
            {bad ? (
              <path
                d={`M${mx - k} ${y - k}l${2 * k} ${2 * k}m0 ${-2 * k}l${-2 * k} ${2 * k}`}
                stroke="#1d0c07"
                strokeWidth="3.5"
                strokeLinecap="round"
              />
            ) : ok ? (
              <path
                d={`M${mx - k * 1.1} ${y}l${k * 0.8} ${k * 0.9}l${k * 1.4} ${-k * 1.7}`}
                fill="none"
                stroke="#1d0c07"
                strokeWidth="3.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            ) : null}
            <text
              x={i === 1 ? mx - r - 7 : mx}
              y={y + [-r - 9, -3, r + 20][i]}
              textAnchor={i === 1 ? 'end' : 'middle'}
              stroke="var(--mint)"
              strokeWidth="5"
              paintOrder="stroke"
            >
              {t}
            </text>
          </g>
        );
      })}
      {shown.map((a, i) => {
        const me = a === chosen;
        const on = me && at.stage >= 4 && at.bad < 0;
        return (
          <g key={a.id}>
            <BoardFace
              look={a.look}
              mood={
                on
                  ? at.done
                    ? 'happy'
                    : 'awake'
                  : me && at.bad >= 0
                    ? 'worried'
                    : 'sleep'
              }
              x={rx}
              y={ay(i)}
              size={face}
            />
            <text
              x={rx + face / 2 + (s ? 5 : 10)}
              y={ay(i) + 5}
              fillOpacity={me ? 1 : 0.75}
            >
              {s
                ? cut(a.name.split(' ')[0], 8)
                : cut(a.name, w < 680 ? 14 : 17)}
            </text>
          </g>
        );
      })}
    </>
  );
}
