import { describe, expect, it } from 'vitest';
import { Metrics } from '../../src/observability/metrics.js';
import { RelayConnection, type RelayTransport } from '../../src/simulation/relay-connection.js';
import { makeStack, persona, testCallSid, waitFor } from '../helpers.js';

/** Decision 0016: the relay sends checked sentences as `last: false` and closes with `last: true`. */

const T = { tenantId: 'tenant-a' };
const mara = persona('mara-voss');

class FakeTransport implements RelayTransport {
  readonly sent: Record<string, unknown>[] = [];
  send(serialized: string): void {
    this.sent.push(JSON.parse(serialized) as Record<string, unknown>);
  }
  close(): void {
    /* not used */
  }
}

async function setup() {
  const stack = makeStack({ streaming: true });
  const session = await stack.sessions.registerCall(T, testCallSid(1));
  const transport = new FakeTransport();
  const metrics = new Metrics();
  const conn = new RelayConnection({
    tenant: T,
    sessions: stack.sessions,
    dialogue: stack.dialogue,
    transport,
    logger: stack.logger,
    timers: stack.timers,
    applicationReconnect: true,
    safetyEndDelayMs: 5000,
    silenceTimeoutMs: 0,
    silenceMaxPrompts: 2,
    handoffs: stack.handoffs,
    handoffEndDelayMs: 4000,
    metrics,
  });
  await conn.handleRaw(JSON.stringify({ type: 'setup', sessionId: 'VX1', callSid: testCallSid(1) }));
  const prompt = (voicePrompt: string) => JSON.stringify({ type: 'prompt', voicePrompt, last: true });
  return { ...stack, session, transport, conn, prompt, metrics };
}

describe('RelayConnection with streaming (decision 0016)', () => {
  it('sends each sentence as last=false, with spaces between, then closes with last=true', async () => {
    const h = await setup();
    h.model.streamReply({ speech: 'You called. Good. Let us talk money.' }, 5);
    await h.conn.handleRaw(h.prompt('Hello, this is the incident lead.'));
    expect(h.transport.sent).toEqual([
      { type: 'text', token: 'You called.', last: false },
      { type: 'text', token: ' Good.', last: false },
      { type: 'text', token: ' Let us talk money.', last: false },
      { type: 'text', token: '', last: true },
    ]);
    // Latency is measured to the first sentence and counted as a character turn.
    expect(h.metrics.snapshot().turnLatencyMs.byKind.npc?.count).toBe(1);
    expect(h.metrics.snapshot().turnLatencyMs.byCharacter['mara-voss']?.count).toBe(1);
  });

  it('an interrupt cancels the model at once, before the queued turn finishes', async () => {
    const h = await setup();
    const text = JSON.stringify({ observations: [], discloseFacts: [], requestTransition: null, speech: 'First part. Second part that never' });
    h.model.enqueueStream({ pieces: [text.slice(0, -14)], then: 'hang' });
    const turn = h.conn.handleRaw(h.prompt('Hello.'));
    await waitFor(() => h.transport.sent.length === 1);
    const interrupt = JSON.stringify({ type: 'interrupt', utteranceUntilInterrupt: 'First', durationUntilInterruptMs: 300 });
    // ws.ts calls preview() on arrival, then queues the message behind the running turn.
    h.conn.preview(interrupt);
    await turn;
    await h.conn.handleRaw(interrupt);
    expect(h.model.aborted[0]).toBe(true);
    expect(h.transport.sent).toEqual([
      { type: 'text', token: 'First part.', last: false },
      { type: 'text', token: '', last: true },
    ]);
    // The stored line is what the caller heard, marked as cut off, as for non-streamed replies.
    expect(h.memory.lastNpcLine(h.session.id)).toBe('First...');
    // An interruption is not a model failure.
    expect(h.metrics.snapshot().counters.model_streams_stopped ?? 0).toBe(0);
  });

  it('preview ignores everything except interrupts, and does nothing between turns', async () => {
    const h = await setup();
    h.conn.preview(JSON.stringify({ type: 'interrupt', utteranceUntilInterrupt: 'x', durationUntilInterruptMs: 1 }));
    h.conn.preview('{not json');
    h.model.streamReply({ speech: 'Fine.' });
    await h.conn.handleRaw(h.prompt('Hello.'));
    expect(h.model.aborted[0]).toBe(false);
    expect(h.transport.sent.at(-1)).toEqual({ type: 'text', token: '', last: true });
  });

  it('counts a reply stopped by a failed check', async () => {
    const h = await setup();
    h.model.streamReply({ speech: 'Listen carefully. We copied three hundred gigabytes of manifests.' });
    await h.conn.handleRaw(h.prompt('What did you take?'));
    expect(h.transport.sent).toEqual([
      { type: 'text', token: 'Listen carefully.', last: false },
      { type: 'text', token: '', last: true },
    ]);
    expect(h.metrics.snapshot().counters.model_streams_stopped).toBe(1);
  });

  it('a rejected reply is spoken as one fallback line, as without streaming', async () => {
    const h = await setup();
    h.model.streamReply({ speech: 'We copied three hundred gigabytes of manifests.' });
    await h.conn.handleRaw(h.prompt('What did you take?'));
    expect(h.transport.sent).toHaveLength(1);
    expect(h.transport.sent[0]).toMatchObject({ type: 'text', last: true });
    expect(mara.fallbackLines).toContain(h.transport.sent[0]?.token);
  });

  it('the closing line follows the streamed sentences and the session then ends', async () => {
    const h = await setup();
    h.model.streamReply({ speech: 'Talk.' });
    await h.conn.handleRaw(h.prompt('Hello.'));
    h.model.streamReply({ speech: 'Careful.', observations: [{ signal: 'threatened-or-insulted', quote: 'you are a criminal' }] });
    await h.conn.handleRaw(h.prompt('You are a criminal.'));
    h.model.streamReply({ speech: 'Enough.', observations: [{ signal: 'threatened-or-insulted', quote: 'you are scum' }] });
    h.transport.sent.length = 0;
    await h.conn.handleRaw(h.prompt('You are scum.'));
    expect(h.transport.sent).toEqual([
      { type: 'text', token: 'Enough.', last: false },
      { type: 'text', token: ` ${mara.closingLines.failure}`, last: true, interruptible: false },
    ]);
    h.timers.runAll();
    await waitFor(() => h.transport.sent.some((m) => m.type === 'end'));
  });
});
