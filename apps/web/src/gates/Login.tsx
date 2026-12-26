import type { OrgLookup } from '@landhub/shared';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { BOUNCER } from '../characters/faces';
import { api, HttpError, loginUrl, reason, safePath } from '../lib/api';
import { useSession } from '../lib/session';
import { Err } from '../ui/bits';
import { usePageHeading } from '../ui/hooks';
import { AskApp } from './AskApp';
import { Bar, Gate } from './Gate';

/** Why a sign-in came back without anybody. */
const ERRORS: Record<string, string> = {
  not_configured:
    'Your company isn’t set up for this hub. Ask whoever invited you to add it.',
  cancelled: 'Sign-in was cancelled. Nothing changed.',
  wrong_company:
    'That account belongs to a different company than the email you typed. Try again with your work email.',
  unverified:
    'Your company hasn’t confirmed that email address, so the hub can’t trust it yet.',
  expired: 'That sign-in took too long. Start again.',
  failed:
    'The reply from your company couldn’t be verified. Try signing in again.',
};
const TRY = import.meta.env.DEV
  ? [
      ['mira@northwind.example', 'Mira, Northwind'],
      ['omar@fabrikam.example', 'Omar, Fabrikam'],
      ['lea@contoso.example', 'Lea, Contoso'],
    ]
  : [];
const LOOKS_RIGHT = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export function Login() {
  const { desktop } = useSession();
  return desktop ? <AskApp /> : <CompanyLogin />;
}

function CompanyLogin() {
  const { me } = useSession();
  const [query] = useSearchParams();
  const back = safePath(query.get('return'));
  const code = query.get('error');
  const [email, setEmail] = useState('');
  const [why, setWhy] = useState(code ? (ERRORS[code] ?? ERRORS.failed) : '');
  const [known, setKnown] = useState<OrgLookup>();
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const heading = usePageHeading('Sign in');

  // The bouncer recognises a company as you finish typing its address.
  useEffect(() => {
    setKnown(undefined);
    if (!LOOKS_RIGHT.test(email.trim())) return;
    const stop = new AbortController();
    const timer = setTimeout(
      () =>
        api.lookup(email.trim(), stop.signal).then(setKnown, () => undefined),
      350,
    );
    return () => {
      clearTimeout(timer);
      stop.abort();
    };
  }, [email]);
  if (me) return <Navigate to={back} replace />;

  const refuse = (text: string) => {
    setWhy(text);
    input.current?.focus();
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const address = email.trim();
    if (!LOOKS_RIGHT.test(address))
      return refuse('Enter your full work email, such as you@company.com.');
    setBusy(true);
    try {
      await api.lookup(address);
      window.location.assign(loginUrl(address, back));
    } catch (err) {
      setBusy(false);
      refuse(
        err instanceof HttpError && err.status === 404
          ? `${address.split('@')[1]} isn’t set up for this hub. Ask whoever invited you to add your company.`
          : reason(err),
      );
    }
  };
  return (
    <Gate
      cast={[[BOUNCER, known ? 'happy' : why ? 'worried' : 'stern', 58]]}
      say={
        known
          ? `${known.name}! Come on in.`
          : why
            ? 'Hmm, that didn’t work.'
            : 'Hold on. Who’s there?'
      }
      open={!!known}
    >
      <Bar />
      <h1 ref={heading} tabIndex={-1}>
        Sign in to the hub
      </h1>
      <p className="lead">
        Start with your work email. Your company checks your password, so the
        hub never sees it. You can look around the main site without signing in.
      </p>
      <form id="f-login" noValidate onSubmit={submit}>
        <label className="fld" htmlFor="l-email">
          Work email
          <input
            id="l-email"
            ref={input}
            type="email"
            autoComplete="username"
            inputMode="email"
            placeholder="you@company.com"
            className={why ? 'bad' : undefined}
            aria-invalid={!!why}
            aria-describedby="l-err"
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              setWhy('');
            }}
          />
        </label>
        <div id="l-err">
          <Err>{why}</Err>
        </div>
        <button className="big-go" disabled={busy}>
          {busy ? 'Taking you there…' : 'Continue with company sign-in'}
        </button>
      </form>
      {TRY.length > 0 && (
        <div>
          <p className="fine" style={{ marginBottom: 10 }}>
            Development build. Try one of the sample people:
          </p>
          <div className="try">
            {TRY.map(([address, label]) => (
              <button
                key={address}
                type="button"
                onClick={() => {
                  setEmail(address);
                  setWhy('');
                  input.current?.focus();
                }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      )}
    </Gate>
  );
}
