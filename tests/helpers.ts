import twilio from 'twilio';
import { loadConfig, type AppConfig } from '../src/config/env.js';
import { createLogger } from '../src/observability/logger.js';
import type { DialogueInput, DialogueModel } from '../src/characters/dialogue-types.js';
import { loadPersonaDirectory, type Persona, type PersonaRegistry } from '../src/characters/persona.js';
import { loadScenarioDirectory, type ScenarioRegistry } from '../src/scenarios/registry.js';
import type { ScenarioDefinition } from '../src/scenarios/schema.js';
import { HandoffController } from '../src/handoffs/controller.js';
import { ConversationMemory } from '../src/memory/conversation.js';
import { DialogueService, type DialogueServiceDeps } from '../src/simulation/dialogue-service.js';
import { ScenarioService } from '../src/simulation/scenario-service.js';
import { SessionService, type Clock, type Timers } from '../src/simulation/session-service.js';
import { InMemorySessionRepository } from '../src/store/memory.js';
import type { Store } from '../src/store/types.js';
import { ConsentService } from '../src/consent/service.js';
import { TranscriptService } from '../src/memory/transcript.js';
import { loadRubricDirectory, type RubricRegistry } from '../src/scoring/rubric.js';
import { ScoringService } from '../src/scoring/service.js';

export const DEMO_SCENARIO = { id: 'harbor-freight-ransomware', version: '1.0.0' };
/** Every scenario version in `content.lock.json` (kept equal by tests/unit/admin.test.ts). */
export const PUBLISHED_SCENARIOS = [
  'brightline-contaminated-batch@1.0.0',
  'cobalt-ridge-billing-dispute@1.0.0',
  'harbor-freight-ransomware@1.0.0',
  'harbor-freight-ransomware@1.1.0',
  'kestrel-lane-outage-bridge@1.0.0',
] as const;

let personaCache: PersonaRegistry | undefined;
export function makePersonas(): PersonaRegistry {
  personaCache ??= loadPersonaDirectory(makeRegistry());
  return personaCache;
}

export function persona(id: string): Persona {
  const p = makePersonas().get(DEMO_SCENARIO.id, DEMO_SCENARIO.version, id);
  if (!p) throw new Error(`persona ${id} missing`);
  return p;
}

/** Scripted response that never resolves until the call is aborted. */
export const HANG = { hang: true } as const;
type Scripted = string | Error | typeof HANG;

/**
 * Scripted dialogue model for tests. Each call takes the next scripted response; when the
 * script is empty it returns a numbered valid reply. Every input is recorded.
 */
export class FakeDialogueModel implements DialogueModel {
  readonly name = 'fake';
  readonly inputs: DialogueInput[] = [];
  private readonly script: Scripted[] = [];
  private n = 0;

  enqueue(...items: Scripted[]): this {
    this.script.push(...items);
    return this;
  }

  /** Convenience: enqueue a valid JSON turn. */
  reply(turn: { speech: string; observations?: { signal: string; quote: string }[]; discloseFacts?: string[]; requestTransition?: { to: string; reason: string } }): this {
    return this.enqueue(JSON.stringify({ observations: [], discloseFacts: [], ...turn }));
  }

  generate(input: DialogueInput, signal: AbortSignal): Promise<string> {
    this.inputs.push(input);
    const next = this.script.shift();
    this.n += 1;
    if (next === undefined) return Promise.resolve(JSON.stringify({ speech: `Fake reply ${String(this.n)}.`, observations: [], discloseFacts: [] }));
    if (next instanceof Error) return Promise.reject(next);
    if (typeof next === 'object') {
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          reject(new Error('aborted'));
        });
      });
    }
    return Promise.resolve(next);
  }
}

/** One scripted streamed reply: text pieces, then optionally an error or a hang until aborted. */
export interface ScriptedStream {
  pieces: string[];
  then?: 'complete' | 'hang' | Error;
}

/**
 * Streaming fake (decision 0016). `stream()` yields scripted pieces; `generate()` behaves like
 * FakeDialogueModel. Records whether each stream saw its signal aborted.
 */
export class FakeStreamingModel extends FakeDialogueModel {
  private readonly streams: ScriptedStream[] = [];
  readonly streamInputs: DialogueInput[] = [];
  readonly aborted: boolean[] = [];

  enqueueStream(...items: ScriptedStream[]): this {
    this.streams.push(...items);
    return this;
  }

  /** Convenience: a valid turn with speech last, split into pieces of `size` characters. */
  streamReply(
    turn: { speech: string; observations?: { signal: string; quote: string }[]; discloseFacts?: string[]; requestTransition?: { to: string; reason: string } | null },
    size = 4,
    then: ScriptedStream['then'] = 'complete',
  ): this {
    const text = JSON.stringify({ observations: turn.observations ?? [], discloseFacts: turn.discloseFacts ?? [], requestTransition: turn.requestTransition ?? null, speech: turn.speech });
    const pieces: string[] = [];
    for (let i = 0; i < text.length; i += size) pieces.push(text.slice(i, i + size));
    return this.enqueueStream({ pieces, then });
  }

  async *stream(input: DialogueInput, signal: AbortSignal): AsyncGenerator<string> {
    this.streamInputs.push(input);
    const index = this.aborted.push(false) - 1;
    // "Aborted" means stopped before the scripted end: by the signal, or by the consumer closing
    // the stream early. Cleanup after a finished stream does not count.
    let finished = false;
    signal.addEventListener('abort', () => {
      if (!finished) this.aborted[index] = true;
    });
    const next = this.streams.shift() ?? { pieces: [JSON.stringify({ observations: [], discloseFacts: [], requestTransition: null, speech: 'Fake streamed reply.' })] };
    try {
      for (const piece of next.pieces) {
        await Promise.resolve();
        if (signal.aborted) throw new Error('aborted');
        yield piece;
      }
      if (next.then instanceof Error) {
        finished = true;
        throw next.then;
      }
      if (next.then === 'hang') {
        await new Promise<void>((_resolve, reject) => {
          if (signal.aborted) reject(new Error('aborted'));
          signal.addEventListener('abort', () => {
            reject(new Error('aborted'));
          });
        });
      }
      finished = true;
    } finally {
      if (!finished) this.aborted[index] = true;
      finished = true;
    }
  }
}

let registryCache: ScenarioRegistry | undefined;
/** Loads the real scenario files from scenarios/. */
export function makeRegistry(): ScenarioRegistry {
  registryCache ??= loadScenarioDirectory();
  return registryCache;
}

let rubricCache: RubricRegistry | undefined;
/** Loads the real rubric files from rubrics/. */
export function makeRubrics(): RubricRegistry {
  rubricCache ??= loadRubricDirectory(makeRegistry());
  return rubricCache;
}

export function demoScenario(): ScenarioDefinition {
  const d = makeRegistry().get(DEMO_SCENARIO.id, DEMO_SCENARIO.version);
  if (!d) throw new Error('demo scenario missing');
  return d;
}

/** Dummy token for tests only. It doubles as a log canary: it must never appear in log output. */
export const TEST_AUTH_TOKEN = 'canary-auth-token-0f1e2d3c4b5a69788796a5b4c3d2e1f0';
/** Dummy trainee key secret for tests only; also a log canary. */
export const TEST_TRAINEE_SECRET = 'canary-trainee-secret-1a2b3c4d5e6f708192a3b4c5d6e7f8091';
/** Dummy 32-byte encryption key for tests only (base64); also a log canary. */
export const TEST_ENCRYPTION_KEY = Buffer.from('canary-encryption-key-32-bytes!!', 'utf8').toString('base64');
export const TEST_BASE_URL = 'https://crisisline.test';
/** Fictional numbers in the reserved 555-0100..0199 range. */
export const FICTIONAL_CALLER = '+12065550142';
export const FICTIONAL_CALLED = '+12065550199';

export function testCallSid(n = 1): string {
  return `CA${n.toString(16).padStart(32, '0')}`;
}

export function makeConfig(overrides: Record<string, string> = {}): AppConfig {
  return loadConfig({
    PUBLIC_BASE_URL: TEST_BASE_URL,
    TWILIO_AUTH_TOKEN: TEST_AUTH_TOKEN,
    LOG_LEVEL: 'debug',
    RECONNECT_GRACE_MS: '1000',
    DATABASE_PATH: ':memory:',
    SILENCE_TIMEOUT_MS: '0',
    TRAINEE_KEY_SECRET: TEST_TRAINEE_SECRET,
    TRANSCRIPT_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
    PURGE_INTERVAL_MS: '0',
    // Most tests describe the published 1.0.0 content; tests for 1.1.0 voices set it explicitly.
    DEFAULT_SCENARIO_VERSION: DEMO_SCENARIO.version,
    ...overrides,
  });
}

export function sign(url: string, params: Record<string, string> = {}, token = TEST_AUTH_TOKEN): string {
  return twilio.getExpectedTwilioSignature(token, url, params);
}

export class LogSink {
  readonly lines: string[] = [];
  write(line: string): void {
    this.lines.push(line);
  }
  get text(): string {
    return this.lines.join('');
  }
  records(): Record<string, unknown>[] {
    return this.lines.map((l) => JSON.parse(l) as Record<string, unknown>);
  }
}

export function makeLogger(sink: LogSink, secrets: string[] = [TEST_AUTH_TOKEN, TEST_TRAINEE_SECRET, TEST_ENCRYPTION_KEY]) {
  return createLogger({ level: 'debug', secrets, dest: sink });
}

export class FakeClock implements Clock {
  constructor(private t = Date.parse('2026-12-29T12:00:00.000Z')) {}
  now(): Date {
    return new Date(this.t);
  }
  advance(ms: number): void {
    this.t += ms;
  }
}

/** Manually driven timers. `runAll()` fires every pending callback. */
export class FakeTimers implements Timers {
  private nextId = 1;
  readonly pending = new Map<number, { fn: () => void; ms: number }>();
  setTimeout(fn: () => void, ms: number): unknown {
    const id = this.nextId++;
    this.pending.set(id, { fn, ms });
    return id;
  }
  clearTimeout(handle: unknown): void {
    this.pending.delete(handle as number);
  }
  runAll(): void {
    const items = [...this.pending.values()];
    this.pending.clear();
    for (const t of items) t.fn();
  }
}

/** Builds the session, scenario, dialogue and handoff services over an in-memory store. */
export function makeStack(
  opts: {
    modelTimeoutMs?: number;
    maxFailures?: number;
    handoffTimeoutMs?: number;
    memoryTurns?: number;
    repo?: Store;
    /** Decision 0016: a streaming fake model and DIALOGUE_STREAMING on. */
    streaming?: boolean;
    modelTurnMaxMs?: number;
    /** Decision 0017: a past-call memory loader. */
    pastCalls?: DialogueServiceDeps['pastCalls'];
  } = {},
) {
  const repo = opts.repo ?? new InMemorySessionRepository();
  const sink = new LogSink();
  const logger = makeLogger(sink);
  const clock = new FakeClock();
  const timers = new FakeTimers();
  const sessions = new SessionService({
    repo,
    clock,
    newId: sequentialIds(),
    timers,
    logger,
    reconnectGraceMs: 1000,
    defaultScenario: DEMO_SCENARIO,
  });
  const scenarios = new ScenarioService({ registry: makeRegistry(), events: repo, clock, logger });
  const model = new FakeStreamingModel();
  const memory = new ConversationMemory(opts.memoryTurns ?? 20);
  const transcripts = new TranscriptService({ repo, clock, logger });
  const consent = new ConsentService({ repo, clock, logger, maxUnclearAnswers: 1 });
  const handoffs = new HandoffController({
    scenarios,
    sessions,
    personas: makePersonas(),
    memory,
    transcripts,
    timers,
    logger,
    timeoutMs: opts.handoffTimeoutMs ?? 20_000,
  });
  const dialogue = new DialogueService({
    scenarios,
    personas: makePersonas(),
    model,
    memory,
    logger,
    modelTimeoutMs: opts.modelTimeoutMs ?? 1000,
    maxConsecutiveFailures: opts.maxFailures ?? 3,
    handoffs,
    transcripts,
    streaming: opts.streaming ?? false,
    modelTurnMaxMs: opts.modelTurnMaxMs ?? 15_000,
    ...(opts.pastCalls === undefined ? {} : { pastCalls: opts.pastCalls }),
  });
  const scoring = new ScoringService({
    repo,
    scenarios: makeRegistry(),
    rubrics: makeRubrics(),
    clock,
    newId: sequentialIds('score'),
    logger,
  });
  return { repo, sink, logger, clock, timers, sessions, scenarios, model, memory, handoffs, dialogue, transcripts, consent, scoring };
}

export function sequentialIds(prefix = 'id'): () => string {
  let n = 0;
  return () => `${prefix}-${String(++n)}`;
}

/** Waits until a predicate holds, for async event-driven tests. */
export async function waitFor(pred: () => boolean | Promise<boolean>, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!(await pred())) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}
