import { isFinal, type RunDetail } from '@landhub/shared';
import { useCallback, useEffect, useState } from 'react';
import { api, followRun, reason } from './api';

/** A run, kept up to date by its stream until it can't change any more. */
export function useRun(id: string | undefined) {
  const [run, setRun] = useState<RunDetail>();
  const [error, setError] = useState('');
  const current = run?.id === id ? run : undefined;
  // A late answer never overwrites a newer log.
  const update = useCallback(
    (next: RunDetail) =>
      setRun((was) =>
        was?.id === next.id && was.events.length > next.events.length
          ? was
          : next,
      ),
    [],
  );
  const over = !!current && isFinal(current.state);
  useEffect(() => {
    setError('');
    if (!id) return;
    const stop = new AbortController();
    api
      .run(id, stop.signal)
      .then(update, (e) => !stop.signal.aborted && setError(reason(e)));
    return () => stop.abort();
  }, [id, update]);
  useEffect(
    () => (id && !over && !error ? followRun(id, update) : undefined),
    [id, over, error, update],
  );
  return { run: current, error, update };
}
