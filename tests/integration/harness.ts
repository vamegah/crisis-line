import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import { buildApp, type BuiltApp } from '../../src/app.js';
import { Metrics } from '../../src/observability/metrics.js';
import { InMemorySessionRepository } from '../../src/store/memory.js';
import {
  FakeStreamingModel,
  LogSink,
  makeConfig,
  makeLogger,
  makePersonas,
  makeRegistry,
  makeRubrics,
  PUBLISHED_SCENARIOS,
  sign,
  TEST_BASE_URL,
} from '../helpers.js';

/** Real app on a random local port, fakes for Twilio (signed requests) and the model. */
export const TENANT = { tenantId: 'demo-tenant' };
export const WSS_URL = 'wss://crisisline.test/relay';
export const ACTION_URL = `${TEST_BASE_URL}/voice/action`;

export interface Harness {
  built: BuiltApp;
  repo: InMemorySessionRepository;
  sink: LogSink;
  port: number;
  model: FakeStreamingModel;
  metrics: Metrics;
}

export async function startHarness(env: Record<string, string> = {}): Promise<Harness> {
  const sink = new LogSink();
  const repo = new InMemorySessionRepository();
  const model = new FakeStreamingModel();
  const metrics = new Metrics();
  const built = await buildApp({
    config: makeConfig({ RECONNECT_GRACE_MS: '200', ...env }),
    logger: makeLogger(sink),
    store: repo,
    registry: makeRegistry(),
    personas: makePersonas(),
    rubrics: makeRubrics(),
    publishedScenarios: new Set(PUBLISHED_SCENARIOS),
    model,
    metrics,
  });
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  const port = (built.app.server.address() as AddressInfo).port;
  return { built, repo, sink, port, model, metrics };
}

export function voiceBody(callSid: string, from: string): Record<string, string> {
  return { CallSid: callSid, AccountSid: 'ACXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX', From: from, To: '+12065550199', CallStatus: 'ringing', Direction: 'inbound' };
}

/** `path` may include a query string (the G6/G13 setup callbacks); Twilio signs the full URL. */
export async function postSigned(h: Harness, path: string, body: Record<string, string>) {
  return h.built.app.inject({
    method: 'POST',
    url: path,
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': sign(`${TEST_BASE_URL}${path}`, body) },
    payload: new URLSearchParams(body).toString(),
  });
}

export function connect(h: Harness): Promise<WebSocket> {
  const ws = new WebSocket(`ws://127.0.0.1:${String(h.port)}/relay`, { headers: { 'x-twilio-signature': sign(WSS_URL) } });
  return new Promise((resolve, reject) => {
    ws.once('open', () => {
      resolve(ws);
    });
    ws.once('error', reject);
  });
}

/** Collects every message, so tests can wait for one without racing listeners. */
export class Inbox {
  readonly messages: Record<string, unknown>[] = [];
  constructor(readonly ws: WebSocket) {
    ws.on('message', (data: Buffer) => {
      this.messages.push(JSON.parse(data.toString('utf8')) as Record<string, unknown>);
    });
  }
  async next(timeoutMs = 3000): Promise<Record<string, unknown>> {
    const start = this.taken;
    const deadline = Date.now() + timeoutMs;
    while (this.messages.length <= start) {
      if (Date.now() > deadline) throw new Error('no message');
      await new Promise((r) => setTimeout(r, 5));
    }
    this.taken += 1;
    const m = this.messages[start];
    if (!m) throw new Error('no message');
    return m;
  }
  private taken = 0;
  send(msg: Record<string, unknown>): void {
    this.ws.send(JSON.stringify(msg));
  }
  async say(voicePrompt: string): Promise<Record<string, unknown>> {
    this.send({ type: 'prompt', voicePrompt, last: true });
    return this.next();
  }
}

export function closed(ws: WebSocket): Promise<number> {
  return new Promise((resolve) => ws.once('close', (code: number) => { resolve(code); }));
}
