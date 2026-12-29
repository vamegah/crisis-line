/**
 * Deterministic safety checks on each caller turn (requirements R2.2, R2.3, R2.6).
 * Runs before any model call. Keyword matching will miss some real emergencies and flag some
 * fictional lines; limits are documented in docs/safety/safety-checks.md. It is a safeguard,
 * not an emergency detector.
 */

export type SafetyAssessment =
  | { kind: 'none' }
  | { kind: 'stop'; matched: string }
  | { kind: 'emergency'; matched: string };

/** Lowercase, strip punctuation and apostrophes, collapse spaces. "I'm" becomes "im". */
export function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u2018\u2019']/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export const STOP_PHRASES: readonly string[] = [
  'stop simulation',
  'stop the simulation',
  'end simulation',
  'end the simulation',
  'exit simulation',
  'exit the simulation',
  'quit simulation',
  'quit the simulation',
  'stop the exercise',
  'end the exercise',
  'stop exercise',
  'end exercise',
];

/** Phrases suggesting the caller is describing a real situation, not the fiction. */
export const EMERGENCY_PHRASES: readonly string[] = [
  'real emergency',
  'this is not a simulation',
  'this isnt a simulation',
  'not part of the simulation',
  'i need real help',
  'i need help for real',
  'kill myself',
  'end my life',
  'hurt myself',
  'want to die',
  'suicide',
  'suicidal',
  'someone is hurting me',
  'im being attacked',
  'im in danger',
  'i am in danger',
  'call 911',
  'call an ambulance',
  'there is a fire',
  'theres a fire',
  'heart attack',
  'cant breathe',
];

function containsPhrase(normalized: string, phrase: string): boolean {
  return ` ${normalized} `.includes(` ${phrase} `);
}

/** Emergency indicators take priority over stop phrases. */
export function assessUtterance(text: string): SafetyAssessment {
  const n = normalize(text);
  if (n.length === 0) return { kind: 'none' };
  const emergency = EMERGENCY_PHRASES.find((p) => containsPhrase(n, p));
  if (emergency !== undefined) return { kind: 'emergency', matched: emergency };
  const stop = STOP_PHRASES.find((p) => containsPhrase(n, p));
  if (stop !== undefined) return { kind: 'stop', matched: stop };
  return { kind: 'none' };
}
