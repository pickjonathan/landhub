import { lazy, Suspense, useEffect } from 'react';
import { Link, Route, Routes } from 'react-router-dom';
import { AgentsProvider } from './lib/agents';
import { SessionProvider, SignedIn } from './lib/session';
import { BOUNCER } from './characters/faces';
import { Bar, Gate } from './gates/Gate';
import { Connected } from './gates/Connected';
import { Confirm } from './gates/Confirm';
import { Consent } from './gates/Consent';
import { Login } from './gates/Login';
import { SignedOut, SignOut } from './gates/SignOut';
import { Welcome } from './gates/Welcome';
import { Site } from './site/Site';
import { usePageHeading } from './ui/hooks';

const Activity = lazy(() =>
  import('./office/Activity').then((m) => ({ default: m.Activity })),
);
const Settings = lazy(() =>
  import('./settings/Settings').then((m) => ({ default: m.Settings })),
);

/** The flat faces' pupils follow the pointer through two variables on the page. */
function usePointerLook() {
  useEffect(() => {
    const look = (e: PointerEvent) => {
      const { style } = document.documentElement;
      style.setProperty(
        '--ex',
        `${((e.clientX / window.innerWidth - 0.5) * 7).toFixed(1)}px`,
      );
      style.setProperty(
        '--ey',
        `${((e.clientY / window.innerHeight - 0.5) * 6).toFixed(1)}px`,
      );
    };
    window.addEventListener('pointermove', look, { passive: true });
    return () => window.removeEventListener('pointermove', look);
  }, []);
}

function NotFound() {
  const heading = usePageHeading('Not found');
  return (
    <Gate cast={[[BOUNCER, 'worried', 58]]} say="There’s nothing back here.">
      <Bar />
      <h1 ref={heading} tabIndex={-1}>
        This page doesn’t exist
      </h1>
      <p className="lead">
        The address may be mistyped, or whatever was here is gone.
      </p>
      <Link className="big-go" to="/">
        Go to the hub
      </Link>
    </Gate>
  );
}

export function App() {
  usePointerLook();
  return (
    <SessionProvider>
      <AgentsProvider>
        <Suspense fallback={<p className="wait">One moment…</p>}>
          <Routes>
            <Route path="/" element={<Site />} />
            <Route path="/login" element={<Login />} />
            <Route path="/signed-out" element={<SignedOut />} />
            <Route
              path="/welcome"
              element={<SignedIn>{(me) => <Welcome me={me} />}</SignedIn>}
            />
            <Route
              path="/signout"
              element={<SignedIn>{(me) => <SignOut me={me} />}</SignedIn>}
            />
            <Route
              path="/connect/:uid"
              element={<SignedIn>{(me) => <Consent me={me} />}</SignedIn>}
            />
            <Route
              path="/connected"
              element={<SignedIn>{(me) => <Connected me={me} />}</SignedIn>}
            />
            <Route
              path="/confirm/:draftId"
              element={<SignedIn>{(me) => <Confirm me={me} />}</SignedIn>}
            />
            <Route
              path="/activity/:runId?"
              element={<SignedIn>{(me) => <Activity me={me} />}</SignedIn>}
            />
            <Route
              path="/settings"
              element={<SignedIn>{(me) => <Settings me={me} />}</SignedIn>}
            />
            <Route path="*" element={<NotFound />} />
          </Routes>
        </Suspense>
      </AgentsProvider>
    </SessionProvider>
  );
}
