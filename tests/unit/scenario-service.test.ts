import { describe, expect, it } from 'vitest';
import { stateHash } from '../../src/scenarios/engine.js';
import { ScenarioIntegrityError, ScenarioService, UnknownScenarioError } from '../../src/simulation/scenario-service.js';
import { SessionService } from '../../src/simulation/session-service.js';
import { InMemorySessionRepository } from '../../src/store/memory.js';
import { SqliteStore } from '../../src/store/sqlite.js';
import type { Store } from '../../src/store/types.js';
import { DEMO_SCENARIO, FakeClock, FakeTimers, LogSink, makeLogger, makeRegistry, sequentialIds, testCallSid } from '../helpers.js';

const T = { tenantId: 'tenant-a' };

async function setup(store: Store) {
  const logger = makeLogger(new LogSink());
  const clock = new FakeClock();
  const sessions = new SessionService({
    repo: store,
    clock,
    newId: sequentialIds(),
    timers: new FakeTimers(),
    logger,
    reconnectGraceMs: 1000,
    defaultScenario: DEMO_SCENARIO,
  });
  const scenarios = new ScenarioService({ registry: makeRegistry(), events: store, clock, logger });
  const session = await sessions.registerCall(T, testCallSid(1));
  return { scenarios, session };
}

describe('ScenarioService (P2.2, P2.7, AC3.3, AC7.2)', () => {
  it('persists events and rebuilds identical state from storage', async () => {
    const store = new SqliteStore(':memory:');
    const { scenarios, session } = await setup(store);
    await scenarios.apply(T, session, { type: 'trainee_turn', signals: [] });
    await scenarios.apply(T, session, { type: 'trainee_turn', signals: ['acknowledged-emotion'] });
    const last = await scenarios.apply(T, session, { type: 'trainee_turn', signals: ['open-question'] });

    const rows = await store.listScenarioEvents(T, session.id);
    expect(rows.map((r) => r.seq)).toEqual([1, 2, 3]);
    expect(rows.at(-1)?.stateHash).toBe(stateHash(last.state));
    expect(JSON.parse(rows[0]?.records ?? '[]')).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: 'transition', to: 'initial-contact' })]),
    );

    // A fresh service (as after a restart) reaches the same state.
    const reloaded = await new ScenarioService({
      registry: makeRegistry(),
      events: store,
      clock: new FakeClock(),
      logger: makeLogger(new LogSink()),
    }).load(T, session);
    expect(stateHash(reloaded.state)).toBe(stateHash(last.state));
    expect(reloaded.state.stage).toBe('information-gathering');
    store.close();
  });

  it('detects tampering with a stored event', async () => {
    const store = new InMemorySessionRepository();
    const { scenarios, session } = await setup(store);
    await scenarios.apply(T, session, { type: 'trainee_turn', signals: [] });
    await scenarios.apply(T, session, { type: 'trainee_turn', signals: ['open-question'] });
    store.tamperScenarioEvent(T, session.id, 2, { payload: JSON.stringify({ type: 'trainee_turn', signals: ['acknowledged-emotion'] }) });
    await expect(scenarios.load(T, session)).rejects.toThrow(ScenarioIntegrityError);
  });

  it('uses the scenario version stored on the session', async () => {
    const store = new InMemorySessionRepository();
    const { scenarios, session } = await setup(store);
    expect(() => scenarios.definitionFor({ ...session, scenarioVersion: '9.9.9' })).toThrow(UnknownScenarioError);
  });
});
