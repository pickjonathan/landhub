import { describe, expect, it } from 'vitest';
import { type A2aTask, approvalsReply, finalText, HITL, pauseOf, sseData, untilAborted, usageOf, USAGE } from './a2a';

const task = (t: Partial<A2aTask>): A2aTask => ({ id: 't', contextId: 'c', status: { state: 'TASK_STATE_COMPLETED' }, ...t });
async function* chunks(...parts: string[]) {
  for (const p of parts) yield new TextEncoder().encode(p);
}

it('reads server-sent events cut at any byte', async () => {
  const whole = 'id: 1\ndata: {"a":\ndata: "é"}\n\n: beat\n\ndata: 2\r\n\r\n';
  const bytes = new TextEncoder().encode(whole);
  async function* byByte() {
    for (const b of bytes) yield Uint8Array.of(b);
  }
  const all: string[] = [];
  for await (const d of sseData(byByte())) all.push(d);
  expect(all).toEqual(['{"a":\n"é"}', '2']);
  await expect(async () => {
    for await (const _ of sseData(chunks('x'.repeat(50)), 10));
  }).rejects.toThrow('too much');
});

describe('a task', () => {
  it('says its last words, without tool calls and thoughts', () => {
    const artifacts = [
      { artifactId: '1', parts: [{ text: 'first' }] },
      { artifactId: '2', parts: [{ text: 'hm', metadata: { 'kagent.dev/a2a/thought': true } }, { text: 'answer' }] },
      { artifactId: '3', parts: [{ data: { name: 'slack_post' } }] },
    ];
    expect(finalText(task({ artifacts }))).toBe('answer');
    expect(finalText(task({ status: { state: 'x', message: { messageId: 'm', role: 'ROLE_AGENT', parts: [{ text: 'said' }] } } }))).toBe('said');
    expect(finalText(task({ history: [{ messageId: 'm', role: 'ROLE_USER', parts: [{ text: 'mine' }] }] }))).toBe('');
  });
  it('pauses for tools, and gets one decision for each', () => {
    const paused = task({ status: { state: 'TASK_STATE_INPUT_REQUIRED', message: { messageId: 'm', role: 'ROLE_AGENT', parts: [], metadata: { [HITL]: { type: 'tool_approval_request', tools: [{ id: 'adk-1', call_id: 'c', name: 'slack_post', args: { text: 'x' } }] } } } } });
    expect(pauseOf(paused)).toEqual({ type: 'tools', tools: [{ id: 'adk-1', name: 'slack_post', args: { text: 'x' } }] });
    const reply = approvalsReply(paused, [{ id: 'adk-1', approved: false, rejection_reason: 'no' }]);
    // kagent silently ignores the decision unless the extension is named as well.
    expect(reply).toMatchObject({ taskId: 't', contextId: 'c', extensions: [HITL], metadata: { [HITL]: { type: 'tool_approval_response' } } });
    expect(pauseOf(task({}))).toBeUndefined();
  });
  it('counts what it used', () => {
    expect(usageOf({ [USAGE]: { inputTokens: 5, outputTokens: 2 } })).toEqual({ input: 5, output: 2 });
    expect(usageOf({})).toBeUndefined();
  });
});

it('stops waiting when told, also for a stream that never ends', async () => {
  async function* stuck() {
    yield 1;
    await new Promise(() => undefined);
  }
  const stop = new AbortController();
  const seen: number[] = [];
  const reading = (async () => {
    for await (const n of untilAborted(stuck(), stop.signal)) {
      seen.push(n);
      stop.abort('cost');
    }
  })();
  await expect(reading).rejects.toBe('cost');
  expect(seen).toEqual([1]);
});
