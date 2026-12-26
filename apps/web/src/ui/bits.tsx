import { COLORS } from '@landhub/shared';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { isCalm } from './hooks';

const ICONS = {
  chat: 'M4 5h16v11H11l-5 4v-4H4z',
  bell: 'M6 16V10a6 6 0 0 1 12 0v6l2 2H4zM10 21h4',
  code: 'M8 7l-5 5 5 5M16 7l5 5-5 5M13.5 4l-3 16',
  flask: 'M9 3h6M10 3v6L4 20h16L14 9V3',
  plug: 'M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4',
  person: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0',
  doc: 'M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6',
  arrow: 'M5 12h14M13 6l6 6-6 6',
};
export type IconName = keyof typeof ICONS;
export const Icon = ({ name, bold }: { name: string; bold?: boolean }) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={bold ? 3 : 2}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path
      d={Object.hasOwn(ICONS, name) ? ICONS[name as IconName] : ICONS.chat}
    />
  </svg>
);

/** Confetti over the element around it, each time `when` turns into a new value. */
export function Party({ when }: { when: unknown }) {
  const [bits, setBits] = useState<
    {
      left: string;
      background: string;
      '--x': string;
      '--r': string;
      animationDelay: string;
    }[]
  >([]);
  useEffect(() => {
    if (!when || isCalm()) return;
    const colors = Object.values(COLORS);
    setBits(
      Array.from({ length: 26 }, (_, i) => ({
        left: `${8 + Math.random() * 84}%`,
        background: colors[i % colors.length],
        '--x': `${Math.round(Math.random() * 160 - 80)}px`,
        '--r': `${Math.round(Math.random() * 700 - 350)}deg`,
        animationDelay: `${(Math.random() * 0.25).toFixed(2)}s`,
      })),
    );
    const timer = setTimeout(() => setBits([]), 2200);
    return () => clearTimeout(timer);
  }, [when]);
  return bits.length ? (
    <div className="party" aria-hidden="true">
      {bits.map((style, i) => (
        <i key={i} style={style} />
      ))}
    </div>
  ) : null;
}

export function CopyButton({
  text,
  label = 'Copy',
  className,
}: {
  text: string;
  label?: string;
  className?: string;
}) {
  const [said, setSaid] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    let ok = true;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      ok = false;
    }
    setSaid(ok ? 'Copied' : 'Select it instead');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setSaid(''), 1600);
  };
  return (
    <button type="button" className={className} onClick={copy}>
      <span aria-live="polite">{said || label}</span>
    </button>
  );
}

export const Code = ({
  text,
  id,
  wrap,
  line,
}: {
  text: string;
  id?: string;
  wrap?: boolean;
  /** One short value: the button sits beside it, not above. */
  line?: boolean;
}) => (
  <div className={line ? 'code wrap line' : wrap ? 'code wrap' : 'code'}>
    <CopyButton text={text} />
    <pre id={id} tabIndex={0}>
      {text}
    </pre>
  </div>
);

export const Wait = ({
  children = 'One moment…',
}: {
  children?: ReactNode;
}) => (
  <p className="wait" role="status">
    {children}
  </p>
);

/** An error that arrives, or nothing. The element stays so that screen readers announce the change. */
export const Err = ({ children }: { children?: ReactNode }) => (
  <p className="err" role="alert">
    {children}
  </p>
);
