import type { DesktopAsk } from '@landhub/shared';
import { useEffect, useState } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { BOUNCER } from '../characters/faces';
import { api, safePath } from '../lib/api';
import { useSession } from '../lib/session';
import { Err, Wait } from '../ui/bits';
import { useAction, usePageHeading } from '../ui/hooks';
import { Bar, Gate } from './Gate';

/** The desktop app's way in for another browser: the person says yes in the app, where nothing else on the computer can. */
export function AskApp() {
  const { me, refresh } = useSession();
  const [query] = useSearchParams();
  const heading = usePageHeading('Let this browser in');
  const { busy, error, act, setError } = useAction();
  const [asked, setAsked] = useState<DesktopAsk>();
  useEffect(() => {
    if (!asked) return;
    const stop = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const look = async () => {
      try {
        const { state } = await api.askedApp(asked.id, stop.signal);
        if (state === 'allowed') return void refresh();
        if (state !== 'waiting') {
          setAsked(undefined);
          setError(
            state === 'refused'
              ? 'You said no in the app, so this browser stays out.'
              : 'Nobody answered in the app. Ask again when you’re there.',
          );
          return;
        }
      } catch {
        if (stop.signal.aborted) return;
        setAsked(undefined);
        setError('The app didn’t answer. Is Agent hub still open?');
        return;
      }
      timer = setTimeout(look, 1000);
    };
    void look();
    return () => {
      stop.abort();
      clearTimeout(timer);
    };
  }, [asked, refresh, setError]);
  if (me) return <Navigate to={safePath(query.get('return'))} replace />;
  return (
    <Gate
      cast={[[BOUNCER, asked ? 'ask' : error ? 'worried' : 'stern', 58]]}
      say={asked ? 'Is that you, in the app?' : 'Hold on. Who’s there?'}
    >
      <Bar />
      <h1 ref={heading} tabIndex={-1}>
        Let this browser in
      </h1>
      <p className="lead">
        This hub lives in the Agent hub app on this computer. Say yes there, and
        this browser can use it as you for eight hours.
      </p>
      {asked ? (
        <div role="status">
          <p className="lead">Agent hub is asking you now. It should show:</p>
          <p className="code-big">{asked.code}</p>
          <Wait>Waiting for your answer in the app…</Wait>
        </div>
      ) : (
        <>
          <Err>{error}</Err>
          <button
            type="button"
            className="big-go"
            disabled={busy}
            onClick={() => act(async () => setAsked(await api.askApp()))}
          >
            Ask in the app
          </button>
        </>
      )}
    </Gate>
  );
}
