import { randomUUID } from 'node:crypto';

/** The parts of A2A 1.0 (JSON-RPC binding) the hub uses, to agents on kagent and to partners' own. */
export const HITL = 'https://kagent.dev/extensions/hitl/v1';
export const USAGE = 'https://kagent.dev/extensions/usage/v1';

export interface Part {
  text?: string;
  data?: unknown;
  metadata?: Record<string, unknown>;
}
export interface A2aMessage {
  messageId: string;
  role: 'ROLE_USER' | 'ROLE_AGENT';
  parts: Part[];
  taskId?: string;
  contextId?: string;
  extensions?: string[];
  metadata?: Record<string, unknown>;
}
export interface A2aTask {
  id: string;
  contextId: string;
  status: { state: string; message?: A2aMessage };
  artifacts?: { artifactId: string; parts?: Part[]; metadata?: Record<string, unknown> }[];
  history?: A2aMessage[];
  metadata?: Record<string, unknown>;
}
export interface A2aEvent {
  task?: A2aTask;
  message?: A2aMessage;
  statusUpdate?: { taskId: string; contextId: string; status: A2aTask['status']; metadata?: Record<string, unknown> };
  artifactUpdate?: { taskId: string; contextId: string; artifact?: { artifactId: string; metadata?: Record<string, unknown> } };
}

/** The agent's turn is over: it finished, or it waits. */
export const atRest = (state?: string) => !!state && !WORKING.includes(state);
export const WORKING = ['TASK_STATE_SUBMITTED', 'TASK_STATE_WORKING'];

export const userMessage = (text: string, extra: Partial<A2aMessage> = {}): A2aMessage => ({ messageId: randomUUID(), role: 'ROLE_USER', parts: [{ text }], ...extra });

export class A2aError extends Error {
  constructor(
    message: string,
    readonly code?: number,
  ) {
    super(message);
  }
}

type AnyFetch = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{ status: number; headers: { get(name: string): string | null }; body: unknown; text(): Promise<string> }>;

/** Server-sent events: the data of each, joined over its lines. */
export async function* sseData(body: AsyncIterable<Uint8Array | string>, maxEvent = 8_000_000): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of body) {
    buffer += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    if (buffer.length > maxEvent) throw new A2aError('The agent sent too much at once.');
    for (let m = /\r?\n\r?\n/.exec(buffer); m; m = /\r?\n\r?\n/.exec(buffer)) {
      const event = buffer.slice(0, m.index);
      buffer = buffer.slice(m.index + m[0].length);
      const data = event.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).replace(/^ /, ''));
      if (data.length) yield data.join('\n');
    }
  }
}

export class A2aTarget {
  constructor(
    readonly url: string,
    private readonly headers: () => Promise<Record<string, string>>,
    private readonly fetcher: AnyFetch,
  ) {}

  private async post(method: string, params: unknown, accept: string, signal?: AbortSignal) {
    const res = await this.fetcher(this.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept, 'a2a-version': '1.0', ...(await this.headers()) },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal,
    });
    if (res.status !== 200) throw new A2aError(`The agent answered ${res.status}.`, res.status);
    return res;
  }

  private static unwrap<T>(raw: string): T {
    const m = JSON.parse(raw) as { result?: T; error?: { code: number; message: string } };
    if (m.error) throw new A2aError(m.error.message, m.error.code);
    return m.result as T;
  }

  async *send(message: A2aMessage, signal: AbortSignal): AsyncGenerator<A2aEvent> {
    const res = await this.post('SendStreamingMessage', { message }, 'text/event-stream', signal);
    if (!(res.headers.get('content-type') ?? '').includes('text/event-stream')) {
      yield A2aTarget.unwrap<A2aEvent>(await res.text());
      return;
    }
    for await (const data of sseData(res.body as AsyncIterable<Uint8Array>)) yield A2aTarget.unwrap<A2aEvent>(data);
  }

  async get(id: string): Promise<A2aTask> {
    return A2aTarget.unwrap(await (await this.post('GetTask', { id }, 'application/json', AbortSignal.timeout(15_000))).text());
  }

  async cancel(id: string): Promise<void> {
    await (await this.post('CancelTask', { id }, 'application/json', AbortSignal.timeout(10_000))).text();
  }
}

const words = (parts: Part[] = []) => parts.filter((p) => typeof p.text === 'string' && !p.metadata?.['kagent.dev/a2a/thought'] && !p.metadata?.['adk_thought']).map((p) => p.text).join('');

/** What the agent finally said. */
export function finalText(task: A2aTask): string {
  const artifact = (task.artifacts ?? []).map((a) => words(a.parts)).filter((t) => t.trim()).at(-1);
  const spoken = words(task.status.message?.parts).trim();
  const lastSaid = (task.history ?? []).filter((m) => m.role === 'ROLE_AGENT').map((m) => words(m.parts)).filter((t) => t.trim()).at(-1);
  return (artifact ?? (spoken || lastSaid) ?? '').trim();
}

export interface Usage {
  input: number;
  output: number;
}
export function usageOf(metadata?: Record<string, unknown>): Usage | undefined {
  const u = metadata?.[USAGE] as { inputTokens?: number; outputTokens?: number } | undefined;
  return u && { input: Number(u.inputTokens) || 0, output: Number(u.outputTokens) || 0 };
}

/** What a single call of the model used, which kagent notes on what came out of it. */
export function callUsageOf(metadata?: Record<string, unknown>): Usage | undefined {
  const u = metadata?.['kagent.dev/a2a/usage'] as { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number } | undefined;
  return u && { input: Number(u.promptTokenCount) || 0, output: (Number(u.candidatesTokenCount) || 0) + (Number(u.thoughtsTokenCount) || 0) };
}

/** Goes through `items` until the signal, whatever `items` is waiting for: an aborted stream doesn't always say so. */
export async function* untilAborted<T>(items: AsyncGenerator<T>, signal: AbortSignal): AsyncGenerator<T> {
  let stop: () => void = () => undefined;
  const aborted = new Promise<never>((_, reject) => {
    stop = () => reject(signal.reason);
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
  });
  aborted.catch(() => undefined);
  try {
    for (;;) {
      const next = await Promise.race([items.next(), aborted]);
      if (next.done) return;
      yield next.value;
    }
  } finally {
    signal.removeEventListener('abort', stop);
    void items.return(undefined).catch(() => undefined);
  }
}

export interface ToolRequest {
  id: string;
  name: string;
  args: Record<string, unknown>;
}
export type Pause = { type: 'tools'; tools: ToolRequest[] } | { type: 'questions'; id: string; questions: { question: string; choices: string[] }[] };

/** Why a kagent task stopped to wait: tool calls to decide on, or questions. */
export function pauseOf(task: A2aTask): Pause | undefined {
  const h = task.status.message?.metadata?.[HITL] as { type?: string; id?: string; tools?: ToolRequest[]; questions?: { question?: string; choices?: unknown[] }[] } | undefined;
  if (h?.type === 'tool_approval_request' && Array.isArray(h.tools)) return { type: 'tools', tools: h.tools.map((t) => ({ id: String(t.id), name: String(t.name), args: t.args ?? {} })) };
  if (h?.type === 'ask_user_request' && Array.isArray(h.questions)) return { type: 'questions', id: String(h.id), questions: h.questions.map((q) => ({ question: String(q.question ?? 'The agent has a question.'), choices: (q.choices ?? []).map(String) })) };
  return undefined;
}

export const approvalsReply = (task: A2aTask, approvals: { id: string; approved: boolean; rejection_reason?: string }[]) =>
  userMessage(approvals.every((a) => a.approved) ? 'Approved' : 'Not all approved', { taskId: task.id, contextId: task.contextId, extensions: [HITL], metadata: { [HITL]: { type: 'tool_approval_response', approvals } } });

export const answersReply = (task: A2aTask, id: string, answers: string[]) =>
  userMessage(answers.join('\n'), { taskId: task.id, contextId: task.contextId, extensions: [HITL], metadata: { [HITL]: { type: 'ask_user_response', id, answers: answers.map((a) => ({ answer: [a] })) } } });
