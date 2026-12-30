/**
 * Local load test (P8.5). Runs N simultaneous scripted calls against the real server on this
 * machine: signed webhook, WebSocket setup, DTMF consent, then T caller turns each waiting for the
 * reply. The dialogue model is an instant scripted stand-in, so the figures show server overhead
 * only, not Twilio speech recognition, network, text-to-speech or a real model.
 *
 * Usage: node --import tsx tests/load/load-test.ts [calls=20] [turns=10]
 */
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { cpus, freemem, platform, release, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import twilio from 'twilio';
import WebSocket from 'ws';
import { buildApp } from '../../src/app.js';
import type { DialogueModel } from '../../src/characters/dialogue-types.js';
import { loadPersonaDirectory } from '../../src/characters/persona.js';
import { loadConfig } from '../../src/config/env.js';
import { Metrics } from '../../src/observability/metrics.js';
import { createLogger } from '../../src/observability/logger.js';
import { generateKey } from '../../src/privacy/encryption.js';
import { loadScenarioDirectory } from '../../src/scenarios/registry.js';
import { loadRubricDirectory } from '../../src/scoring/rubric.js';
import { SqliteStore } from '../../src/store/sqlite.js';

const CALLS = Math.min(100, Number(process.argv[2] ?? '20'));
const TURNS = Number(process.argv[3] ?? '10');
const TOKEN = 'load-test-dummy-token-not-a-secret-0000000000';
const BASE = 'https://crisisline.test';
const LINES = ['Hello, this is the incident lead.', 'What would it take to get more time?', 'It sounds like you are under pressure.', 'How do we know you have our data?'];

/** Instant valid replies with unique text, so the repeat guard never triggers. */
class InstantModel implements DialogueModel {
  readonly name = 'load-instant';
  private n = 0;
  generate(): Promise<string> {
    this.n += 1;
    return Promise.resolve(JSON.stringify({ speech: `Reply number ${String(this.n)}.`, observations: [], discloseFacts: [] }));
  }
}

const summarize = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const rank = (p: number) => s[Math.max(0, Math.ceil((p / 100) * s.length) - 1)] ?? 0;
  const r = (x: number) => Math.round(x * 100) / 100;
  return { count: s.length, p50: r(rank(50)), p95: r(rank(95)), max: r(s.at(-1) ?? 0) };
};

async function main(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'crisisline-load-'));
  const store = new SqliteStore(join(dir, 'load.sqlite'));
  const registry = loadScenarioDirectory();
  const metrics = new Metrics();
  const config = loadConfig({
    PUBLIC_BASE_URL: BASE,
    TWILIO_AUTH_TOKEN: TOKEN,
    LOG_LEVEL: 'silent',
    DATABASE_PATH: join(dir, 'load.sqlite'),
    SILENCE_TIMEOUT_MS: '0',
    PURGE_INTERVAL_MS: '0',
    RATE_LIMIT_PER_MINUTE: '10000',
    MAX_CONCURRENT_CALLS_PER_TENANT: String(CALLS),
    TRAINEE_KEY_SECRET: 'load-test-trainee-secret-not-real-000000000',
    TRANSCRIPT_ENCRYPTION_KEY: generateKey(),
  });
  const built = await buildApp({
    config,
    logger: createLogger({ level: 'silent', secrets: [TOKEN] }),
    store,
    registry,
    personas: loadPersonaDirectory(registry),
    rubrics: loadRubricDirectory(registry),
    publishedScenarios: new Set(['harbor-freight-ransomware@1.0.0']),
    model: new InstantModel(),
    metrics,
  });
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  const port = (built.app.server.address() as AddressInfo).port;
  const roundTrips: number[] = [];
  const errors: string[] = [];

  const call = async (i: number) => {
    const callSid = `CA${(i + 1).toString(16).padStart(32, '0')}`;
    // Fictional numbers in the reserved 555-0100..0199 range; supports up to 100 calls.
    const from = `+120655501${(i % 100).toString().padStart(2, '0')}`;
    const body = { CallSid: callSid, AccountSid: 'ACXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX', From: from, To: '+12065550199', CallStatus: 'ringing' };
    const res = await fetch(`http://127.0.0.1:${String(port)}/voice`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': twilio.getExpectedTwilioSignature(TOKEN, `${BASE}/voice`, body) },
      body: new URLSearchParams(body).toString(),
    });
    const twiml = await res.text();
    if (!twiml.includes('<ConversationRelay')) throw new Error(`call ${String(i)}: no relay TwiML`);
    const ws = new WebSocket(`ws://127.0.0.1:${String(port)}/relay`, {
      headers: { 'x-twilio-signature': twilio.getExpectedTwilioSignature(TOKEN, 'wss://crisisline.test/relay', {}) },
    });
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => { resolve(); });
      ws.once('error', reject);
    });
    const inbox: string[] = [];
    let wake: (() => void) | undefined;
    ws.on('message', (d: Buffer) => {
      inbox.push(d.toString('utf8'));
      wake?.();
    });
    const next = async () => {
      const deadline = Date.now() + 10_000;
      while (inbox.length === 0) {
        if (Date.now() > deadline) throw new Error('reply timeout');
        await new Promise<void>((r) => {
          wake = r;
          setTimeout(r, 50);
        });
      }
      return inbox.shift() ?? '';
    };
    ws.send(JSON.stringify({ type: 'setup', sessionId: `VX${String(i)}`, callSid }));
    await new Promise((r) => setTimeout(r, 20));
    ws.send(JSON.stringify({ type: 'dtmf', digit: '1' }));
    await next();
    for (let t = 0; t < TURNS; t++) {
      const start = performance.now();
      ws.send(JSON.stringify({ type: 'prompt', voicePrompt: `${LINES[t % LINES.length] ?? 'Hello.'} (${String(t)})`, last: true }));
      await next();
      roundTrips.push(performance.now() - start);
    }
    await new Promise<void>((resolve) => {
      ws.once('close', () => { resolve(); });
      ws.close(1000);
    });
  };

  const started = performance.now();
  const results = await Promise.allSettled(Array.from({ length: CALLS }, (_, i) => call(i)));
  const elapsedMs = performance.now() - started;
  for (const r of results) if (r.status === 'rejected') errors.push(r.reason instanceof Error ? r.reason.message : String(r.reason));
  await new Promise((r) => setTimeout(r, 300)); // let session-end scoring finish
  const snap = metrics.snapshot();
  const report = {
    environment: {
      node: process.version,
      platform: `${platform()} ${release()}`,
      cpu: cpus()[0]?.model ?? 'unknown',
      cores: cpus().length,
      memoryGb: Math.round((totalmem() / 1024 ** 3) * 10) / 10,
      freeMemoryGb: Math.round((freemem() / 1024 ** 3) * 10) / 10,
      store: 'SQLite file in the OS temp folder',
      model: 'instant scripted stand-in (no provider)',
      network: 'loopback only; no Twilio',
    },
    calls: CALLS,
    turnsPerCall: TURNS,
    completedCalls: results.filter((r) => r.status === 'fulfilled').length,
    errors,
    elapsedMs: Math.round(elapsedMs),
    serverTurnLatencyMs: snap.turnLatencyMs.byKind.npc ?? snap.turnLatencyMs.all,
    clientRoundTripMs: summarize(roundTrips),
    sessionsEnded: snap.counters.sessions_ended ?? 0,
  };
  await built.app.close();
  store.close();
  rmSync(dir, { recursive: true, force: true });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (errors.length > 0) process.exitCode = 1;
}

main().catch((err: unknown) => {
  process.stderr.write(`load test failed: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
});
