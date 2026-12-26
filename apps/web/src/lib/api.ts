import type {
  AgentDraft,
  AgentView,
  AuditRow,
  ClientView,
  ConnectionView,
  ConsentView,
  DraftView,
  EndpointCreated,
  EndpointInput,
  EndpointView,
  DesktopAsk,
  LocalChange,
  LocalView,
  Me,
  OrgLookup,
  ProviderId,
  RunDetail,
  RunView,
} from '@landhub/shared';

/** A refused or failed request, with a sentence a person can read. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly problems: string[] = [],
  ) {
    super(message);
  }
}

const FALLBACK: Record<number, string> = {
  0: 'The hub can’t be reached. Check your connection and try again.',
  401: 'Your session has ended. Sign in again to carry on.',
  403: 'You’re not allowed to do that.',
  404: 'That isn’t here any more.',
  409: 'That changed in the meantime. Reload and try again.',
  429: 'Too many requests. Wait a moment and try again.',
};
const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

/** An error response's body, which may not be ours (a proxy's page, nothing at all). */
export function toHttpError(status: number, body: unknown): HttpError {
  const said =
    isObject(body) && typeof body.error === 'string' ? body.error.trim() : '';
  const problems =
    isObject(body) && Array.isArray(body.problems)
      ? body.problems.filter((p): p is string => typeof p === 'string')
      : [];
  return new HttpError(
    status,
    said || FALLBACK[status] || 'Something went wrong at the hub. Try again.',
    problems,
  );
}

/** Called when a signed-in request turns out not to be signed in. */
let onSignedOut: () => void = () => undefined;
export const whenSignedOut = (f: () => void) => (onSignedOut = f);

async function call<R>(
  method: string,
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<R> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      signal,
      credentials: 'same-origin',
      headers: {
        accept: 'application/json',
        ...(method !== 'GET' && { 'x-hub-request': '1' }),
        ...(body !== undefined && { 'content-type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw toHttpError(0, undefined);
  }
  const text = await res.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = undefined;
  }
  if (!res.ok) {
    if (res.status === 401 && path !== '/v1/me') onSignedOut();
    // A dev proxy or load balancer answers 502–504 when the API is down.
    throw res.status >= 502 && res.status <= 504 && !isObject(data)
      ? toHttpError(0, undefined)
      : toHttpError(res.status, data);
  }
  return data as R;
}

const at = (id: string) => encodeURIComponent(id);
type Signal = AbortSignal | undefined;

export const api = {
  lookup: (email: string, s?: Signal) =>
    call<OrgLookup>('GET', `/auth/lookup?email=${at(email)}`, undefined, s),
  logout: (everywhere: boolean) =>
    call<{ ok: true; idpLogoutUrl?: string }>('POST', '/auth/logout', {
      everywhere,
    }),
  mode: (s?: Signal) =>
    call<{ desktop: boolean }>('GET', '/auth/mode', undefined, s),
  askApp: () => call<DesktopAsk>('POST', '/auth/desktop/ask'),
  askedApp: (id: string, s?: Signal) =>
    call<{ state: 'waiting' | 'allowed' | 'refused' | 'expired' }>(
      'GET',
      `/auth/desktop/ask/${at(id)}`,
      undefined,
      s,
    ),
  local: (s?: Signal) => call<LocalView>('GET', '/v1/local', undefined, s),
  localAgain: () => call<LocalView>('GET', '/v1/local?fresh=1'),
  changeLocal: (change: LocalChange) =>
    call<LocalView>('PUT', '/v1/local', change),
  me: (s?: Signal) => call<Me>('GET', '/v1/me', undefined, s),
  setBuddy: (buddy: number) => call<unknown>('PUT', '/v1/me/buddy', { buddy }),

  agents: (s?: Signal) => call<AgentView[]>('GET', '/v1/agents', undefined, s),
  agentAction: (id: string, action: 'pause' | 'resume' | 'approve') =>
    call<AgentView>('POST', `/v1/agents/${at(id)}/${action}`),
  deleteAgent: (id: string) => call<unknown>('DELETE', `/v1/agents/${at(id)}`),
  saveDraft: (draft: AgentDraft, agentId?: string) =>
    call<DraftView>('POST', '/v1/drafts', {
      draft,
      ...(agentId && { agent_id: agentId }),
    }),
  draft: (id: string, s?: Signal) =>
    call<DraftView>('GET', `/v1/drafts/${at(id)}`, undefined, s),
  publish: (draftId: string) =>
    call<AgentView>('POST', `/v1/drafts/${at(draftId)}/publish`),
  deleteDraft: (id: string) => call<unknown>('DELETE', `/v1/drafts/${at(id)}`),

  startRun: (agent: string, input: string) =>
    call<RunView>('POST', '/v1/runs', { agent, input }),
  runs: (whose: 'me' | 'org', s?: Signal) =>
    call<RunView[]>('GET', `/v1/runs?whose=${whose}`, undefined, s),
  run: (id: string, s?: Signal) =>
    call<RunDetail>('GET', `/v1/runs/${at(id)}`, undefined, s),
  answer: (
    id: string,
    answer: { approval: string; yes?: boolean; text?: string },
  ) => call<RunDetail>('POST', `/v1/runs/${at(id)}/answer`, answer),
  cancel: (id: string) => call<RunDetail>('POST', `/v1/runs/${at(id)}/cancel`),
  retry: (id: string) => call<RunView>('POST', `/v1/runs/${at(id)}/retry`),
  audit: (id: string, s?: Signal) =>
    call<AuditRow[]>('GET', `/v1/runs/${at(id)}/audit`, undefined, s),

  endpoints: (s?: Signal) =>
    call<EndpointView[]>('GET', '/v1/endpoints', undefined, s),
  createEndpoint: (input: EndpointInput) =>
    call<EndpointCreated>('POST', '/v1/endpoints', input),
  changeEndpoint: (
    id: string,
    change: Partial<EndpointInput> & { on?: boolean },
  ) => call<EndpointView>('PATCH', `/v1/endpoints/${at(id)}`, change),
  deleteEndpoint: (id: string) =>
    call<unknown>('DELETE', `/v1/endpoints/${at(id)}`),
  testEndpoint: (id: string, text: string) =>
    call<RunView>('POST', `/v1/endpoints/${at(id)}/test`, { text }),

  connections: (s?: Signal) =>
    call<ConnectionView[]>('GET', '/v1/connections', undefined, s),
  connect: (provider: ProviderId, token: string) =>
    call<ConnectionView>('PUT', `/v1/connections/${provider}`, { token }),
  disconnect: (provider: ProviderId) =>
    call<unknown>('DELETE', `/v1/connections/${provider}`),
  clients: (s?: Signal) =>
    call<ClientView[]>('GET', '/v1/clients', undefined, s),
  disconnectClient: (id: string) =>
    call<unknown>('DELETE', `/v1/clients/${at(id)}`),

  consent: (uid: string, s?: Signal) =>
    call<ConsentView>('GET', `/v1/consent/${at(uid)}`, undefined, s),
  answerConsent: (uid: string, allow: boolean) =>
    call<{ redirect: string }>('POST', `/v1/consent/${at(uid)}`, { allow }),
};

export const loginUrl = (email: string, back: string) =>
  `/auth/login?email=${at(email)}&return=${at(back)}`;
/** Only a path on this site: never `//elsewhere` or another scheme. */
export const safePath = (
  raw: string | null | undefined,
  otherwise = '/welcome',
) =>
  raw && /^\/(?![/\\])/.test(raw) && !/[\r\n\t]/.test(raw) ? raw : otherwise;
export const reason = (e: unknown) =>
  e instanceof HttpError ? e.message : 'Something went wrong. Try again.';

/**
 * Follow a server-sent stream until the returned function is called. EventSource reconnects by itself after a dropped
 * connection, but not after an error answer (a restart behind a proxy), so that is retried here.
 */
export function follow<D>(
  path: string,
  event: string,
  onData: (data: D) => void,
  onOpen?: () => void,
): () => void {
  let source: EventSource | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let wait = 1000;
  let over = false;
  const open = () => {
    source = new EventSource(path);
    source.onopen = () => {
      wait = 1000;
      onOpen?.();
    };
    source.addEventListener(event, (e) => {
      let data: D;
      try {
        data = JSON.parse((e as MessageEvent<string>).data) as D;
      } catch {
        return;
      }
      onData(data);
    });
    source.onerror = () => {
      if (over || source?.readyState !== EventSource.CLOSED) return;
      timer = setTimeout(open, wait);
      wait = Math.min(wait * 2, 30_000);
    };
  };
  open();
  return () => {
    over = true;
    clearTimeout(timer);
    source?.close();
  };
}
export const followRun = (id: string, onRun: (run: RunDetail) => void) =>
  follow<RunDetail>(`/v1/runs/${at(id)}/stream`, 'run', onRun);
export const followRuns = (onChange: () => void) =>
  follow<{ id: string }>('/v1/runs/stream', 'changed', onChange, onChange);
