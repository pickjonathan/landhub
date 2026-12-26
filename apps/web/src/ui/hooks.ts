import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { reason } from '../lib/api';

const reduced = matchMedia('(prefers-reduced-motion:reduce)');
export const isCalm = () => reduced.matches;
export const useCalm = () =>
  useSyncExternalStore((l) => {
    reduced.addEventListener('change', l);
    return () => reduced.removeEventListener('change', l);
  }, isCalm);

export interface Loaded<D> {
  data: D | undefined;
  error: string;
  reload: () => void;
  set: (data: D) => void;
}
/** Load something, and again when `key` changes. The previous answer stays on screen while the next one loads. */
export function useLoad<D>(
  load: (signal: AbortSignal) => Promise<D>,
  key: string | null,
): Loaded<D> {
  const [data, set] = useState<D>();
  const [error, setError] = useState('');
  const [turn, setTurn] = useState(0);
  const latest = useRef(load);
  latest.current = load;
  useEffect(() => {
    if (key === null) return;
    const stop = new AbortController();
    latest.current(stop.signal).then(
      (d) => {
        if (stop.signal.aborted) return;
        set(d);
        setError('');
      },
      (e) => !stop.signal.aborted && setError(reason(e)),
    );
    return () => stop.abort();
  }, [key, turn]);
  const reload = useCallback(() => setTurn((t) => t + 1), []);
  return { data, error, reload, set };
}

/** One action at a time: `busy` while it runs, and its error as a sentence. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const running = useRef(false);
  const act = useCallback(async (work: () => Promise<unknown>) => {
    if (running.current) return false;
    running.current = true;
    setBusy(true);
    setError('');
    try {
      await work();
      return true;
    } catch (e) {
      setError(reason(e));
      return false;
    } finally {
      running.current = false;
      setBusy(false);
    }
  }, []);
  return { busy, error, act, setError };
}

/** The page's heading takes the focus when a person arrives, so a screen reader starts there. */
export function usePageHeading(title: string) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    document.title = `${title} · Multi-agent hub`;
    return () => {
      document.title = 'Multi-agent hub';
    };
  }, [title]);
  useEffect(() => {
    window.scrollTo(0, 0);
    ref.current?.focus({ preventScroll: true });
  }, []);
  return ref;
}
