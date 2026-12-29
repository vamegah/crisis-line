import type { Logger } from 'pino';
import { initialState, reduce, stateHash, type EngineRecord, type ScenarioEvent, type ScenarioEventBody, type ScenarioState } from '../scenarios/engine.js';
import type { ScenarioRegistry } from '../scenarios/registry.js';
import type { ScenarioDefinition } from '../scenarios/schema.js';
import type { ScenarioEventRepository, SessionRecord, TenantContext } from '../store/types.js';
import type { Clock } from './session-service.js';

export class ScenarioIntegrityError extends Error {
  constructor(sessionId: string, seq: number) {
    super(`stored scenario state for session ${sessionId} does not match replay at seq ${String(seq)}`);
    this.name = 'ScenarioIntegrityError';
  }
}

export class UnknownScenarioError extends Error {
  constructor(id: string, version: string) {
    super(`scenario ${id}@${version} is not loaded`);
    this.name = 'UnknownScenarioError';
  }
}

export interface ScenarioServiceDeps {
  registry: ScenarioRegistry;
  events: ScenarioEventRepository;
  clock: Clock;
  logger: Logger;
}

/**
 * Applies scenario events to a session and persists them. State is always rebuilt by replaying
 * stored events with the scenario version the session started with, and every stored state
 * hash is checked against the replay.
 */
export class ScenarioService {
  constructor(private readonly deps: ScenarioServiceDeps) {}

  definitionFor(session: SessionRecord): ScenarioDefinition {
    const def = this.deps.registry.get(session.scenarioId, session.scenarioVersion);
    if (!def) throw new UnknownScenarioError(session.scenarioId, session.scenarioVersion);
    return def;
  }

  /** Rebuilds state from storage and verifies each stored hash. */
  async load(ctx: TenantContext, session: SessionRecord): Promise<{ def: ScenarioDefinition; state: ScenarioState }> {
    const def = this.definitionFor(session);
    const stored = await this.deps.events.listScenarioEvents(ctx, session.id);
    let state = initialState(def);
    for (const row of stored) {
      const body = JSON.parse(row.payload) as ScenarioEventBody;
      state = reduce(def, state, { ...body, seq: row.seq }).state;
      if (stateHash(state) !== row.stateHash) throw new ScenarioIntegrityError(session.id, row.seq);
    }
    return { def, state };
  }

  /** Applies one event and stores it with its derived records. */
  async apply(
    ctx: TenantContext,
    session: SessionRecord,
    body: ScenarioEventBody,
  ): Promise<{ state: ScenarioState; records: (EngineRecord & { triggeringSeq: number })[] }> {
    const { def, state } = await this.load(ctx, session);
    const event: ScenarioEvent = { ...body, seq: state.lastSeq + 1 };
    const result = reduce(def, state, event);
    await this.deps.events.appendScenarioEvent(ctx, {
      sessionId: session.id,
      seq: event.seq,
      type: body.type,
      payload: JSON.stringify(body),
      records: JSON.stringify(result.records),
      stateHash: stateHash(result.state),
      correlationId: session.correlationId,
      at: this.deps.clock.now().toISOString(),
    });
    for (const r of result.records) {
      if (r.kind === 'turn_counted') continue;
      this.deps.logger.info(
        { correlationId: session.correlationId, sessionId: session.id, seq: event.seq, record: r },
        'scenario record',
      );
    }
    return result;
  }
}
