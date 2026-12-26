import type { Me } from '@landhub/shared';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { api, HttpError, whenSignedOut } from './api';

interface Session {
  /** undefined while it is being looked up, null when signed out. */
  me: Me | null | undefined;
  refresh: () => Promise<void>;
  setMe: (me: Me | null) => void;
  /** The hub inside the desktop app: one person, no companies. */
  desktop: boolean;
}
const Context = createContext<Session>({
  me: undefined,
  refresh: async () => undefined,
  setMe: () => undefined,
  desktop: false,
});
export const useSession = () => useContext(Context);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null | undefined>();
  const [mode, setMode] = useState(false);
  const refresh = useCallback(async () => {
    try {
      setMe(await api.me());
    } catch (e) {
      // Signed out, or the hub is unreachable: then keep who we knew, and start as signed out.
      setMe((was) =>
        e instanceof HttpError && e.status === 401 ? null : (was ?? null),
      );
    }
  }, []);
  useEffect(() => {
    whenSignedOut(() => setMe(null));
    void refresh();
  }, [refresh]);
  useEffect(() => {
    if (me !== null) return;
    const stop = new AbortController();
    api.mode(stop.signal).then(
      (m) => setMode(m.desktop),
      () => undefined,
    );
    return () => stop.abort();
  }, [me]);
  // The session ends at a known time: say so then, not at the next click.
  useEffect(() => {
    if (!me) return;
    const left = Date.parse(me.sessionEndsAt) - Date.now();
    if (!Number.isFinite(left)) return;
    const timer = setTimeout(
      () => void refresh(),
      Math.min(Math.max(left, 0) + 1000, 2 ** 31 - 1),
    );
    return () => clearTimeout(timer);
  }, [me, refresh]);
  const desktop = me?.desktop ?? mode;
  const value = useMemo(
    () => ({ me, refresh, setMe, desktop }),
    [me, refresh, desktop],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export const loginPath = (back: string) =>
  `/login?return=${encodeURIComponent(back)}`;

/** A page for signed-in people: anyone else signs in first and comes back. */
export function SignedIn({ children }: { children: (me: Me) => ReactNode }) {
  const { me } = useSession();
  const at = useLocation();
  if (me === undefined)
    return (
      <p className="wait" role="status">
        One moment…
      </p>
    );
  if (!me)
    return (
      <Navigate to={loginPath(at.pathname + at.search + at.hash)} replace />
    );
  return children(me);
}
