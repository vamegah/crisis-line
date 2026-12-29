import twilio from 'twilio';
import { loadConfig, type AppConfig } from '../src/config/env.js';
import { createLogger } from '../src/observability/logger.js';
import type { DialogueInput, DialogueModel } from '../src/characters/dialogue-types.js';
import { loadPersonaDirectory, type Persona, type PersonaRegistry } from '../src/characters/persona.js';
import { loadScenarioDirectory, type ScenarioRegistry } from '../src/scenarios/registry.js';
import type { ScenarioDefinition } from '../src/scenarios/schema.js';
import type { Clock, Timers } from '../src/simulation/session-service.js';

export const DEMO_SCENARIO = { id: 'harbor-freight-ransomware', version: '1.0.0' };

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

let registryCache: ScenarioRegistry | undefined;
/** Loads the real scenario files from scenarios/. */
export function makeRegistry(): ScenarioRegistry {
  registryCache ??= loadScenarioDirectory();
  return registryCache;
}

export function demoScenario(): ScenarioDefinition {
  const d = makeRegistry().get(DEMO_SCENARIO.id, DEMO_SCENARIO.version);
  if (!d) throw new Error('demo scenario missing');
  return d;
}

/** Dummy token for tests only. It doubles as a log canary: it must never appear in log output. */
export const TEST_AUTH_TOKEN = 'canary-auth-token-0f1e2d3c4b5a69788796a5b4c3d2e1f0';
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

export function makeLogger(sink: LogSink, secrets: string[] = [TEST_AUTH_TOKEN]) {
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
