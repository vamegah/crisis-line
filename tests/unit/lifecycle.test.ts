import { describe, expect, it } from 'vitest';
import {
  assertTransition,
  canTransition,
  InvalidTransitionError,
  isTerminal,
  type SessionStatus,
} from '../../src/simulation/lifecycle.js';

const ALL: SessionStatus[] = [
  'CREATED',
  'ACTIVE',
  'PAUSED',
  'HANDOFF_PENDING',
  'DEBRIEF',
  'DISCONNECTED',
  'ENDED',
  'STOPPED_BY_TRAINEE',
  'SAFETY_STOPPED',
];

describe('session lifecycle state machine (P1.8, design 3.1)', () => {
  it('allows the main path CREATED -> ACTIVE -> DEBRIEF -> ENDED', () => {
    expect(() => {
      assertTransition('CREATED', 'ACTIVE');
      assertTransition('ACTIVE', 'DEBRIEF');
      assertTransition('DEBRIEF', 'ENDED');
    }).not.toThrow();
  });

  it('allows a drop and reconnect', () => {
    expect(canTransition('ACTIVE', 'DISCONNECTED')).toBe(true);
    expect(canTransition('DISCONNECTED', 'ACTIVE')).toBe(true);
  });

  it('rejects skipping states', () => {
    expect(() => {
      assertTransition('CREATED', 'DEBRIEF');
    }).toThrow(InvalidTransitionError);
    expect(canTransition('CREATED', 'HANDOFF_PENDING')).toBe(false);
  });

  it('terminal states have no outgoing transitions', () => {
    for (const t of ALL.filter(isTerminal)) {
      for (const to of ALL) expect(canTransition(t, to)).toBe(false);
    }
    expect(ALL.filter(isTerminal)).toEqual(['ENDED', 'STOPPED_BY_TRAINEE', 'SAFETY_STOPPED']);
  });

  it('no state transitions to itself', () => {
    for (const s of ALL) expect(canTransition(s, s)).toBe(false);
  });
});
