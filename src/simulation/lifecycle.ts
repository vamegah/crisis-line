/**
 * Call/session lifecycle state machine (design.md section 3.1).
 * Pure: no I/O, no clock. Invalid transitions throw.
 */
export type SessionStatus =
  | 'CREATED'
  | 'ACTIVE'
  | 'PAUSED'
  | 'HANDOFF_PENDING'
  | 'DEBRIEF'
  | 'DISCONNECTED'
  | 'ENDED'
  | 'STOPPED_BY_TRAINEE'
  | 'SAFETY_STOPPED';

/**
 * NOTICE from the design is folded into CREATED -> ACTIVE: the training notice is the TwiML
 * welcomeGreeting, which Twilio speaks before or while the WebSocket connects.
 * DISCONNECTED is the reconnect grace window after an unexpected WebSocket drop.
 */
const TRANSITIONS: Readonly<Record<SessionStatus, readonly SessionStatus[]>> = {
  CREATED: ['ACTIVE', 'ENDED'],
  ACTIVE: ['PAUSED', 'HANDOFF_PENDING', 'DEBRIEF', 'DISCONNECTED', 'ENDED', 'STOPPED_BY_TRAINEE', 'SAFETY_STOPPED'],
  PAUSED: ['ACTIVE', 'DISCONNECTED', 'ENDED', 'STOPPED_BY_TRAINEE', 'SAFETY_STOPPED'],
  HANDOFF_PENDING: ['ACTIVE', 'DISCONNECTED', 'ENDED', 'STOPPED_BY_TRAINEE', 'SAFETY_STOPPED'],
  DEBRIEF: ['ENDED', 'DISCONNECTED'],
  DISCONNECTED: ['ACTIVE', 'PAUSED', 'HANDOFF_PENDING', 'DEBRIEF', 'ENDED'],
  ENDED: [],
  STOPPED_BY_TRAINEE: [],
  SAFETY_STOPPED: [],
};

export const TERMINAL_STATUSES: ReadonlySet<SessionStatus> = new Set([
  'ENDED',
  'STOPPED_BY_TRAINEE',
  'SAFETY_STOPPED',
]);

export class InvalidTransitionError extends Error {
  constructor(
    public readonly from: SessionStatus,
    public readonly to: SessionStatus,
  ) {
    super(`Invalid session transition ${from} -> ${to}`);
    this.name = 'InvalidTransitionError';
  }
}

export function canTransition(from: SessionStatus, to: SessionStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export function assertTransition(from: SessionStatus, to: SessionStatus): void {
  if (!canTransition(from, to)) throw new InvalidTransitionError(from, to);
}

export function isTerminal(status: SessionStatus): boolean {
  return TERMINAL_STATUSES.has(status);
}
