import { normalize } from '../safety/detect.js';

/**
 * Deterministic detection of a request to speak to someone else (R6). It needs both a request
 * phrase and a target phrase, so "your boss will not like this" does not trigger a handoff.
 * Works without a dialogue model. The engine still decides whether the handoff is allowed.
 */
const TARGETS = [
  'your boss',
  'your supervisor',
  'your manager',
  'your superior',
  'your leader',
  'someone in charge',
  'the person in charge',
  'whoever is in charge',
  'who is in charge',
  'someone else',
  'someone higher up',
  'someone above you',
  // G7: legal escalation ("escalate to legal", "talk to your lawyer"). " to legal " needs the
  // preposition, so "is this legal" does not count.
  'to legal',
  'your legal team',
  'your legal department',
  'your lawyer',
  'your attorney',
  'your counsel',
  'your legal counsel',
  'your vp',
  'your director',
  'your account holder',
  'the account holder',
];
const REQUESTS = [
  'speak to',
  'speak with',
  'talk to',
  'talk with',
  'put on',
  'get me',
  'connect me',
  'let me speak',
  'let me talk',
  'i want',
  'i need',
  'can i',
  'could i',
  'escalate',
];

export function isHandoffRequest(text: string): boolean {
  const n = ` ${normalize(text)} `;
  return TARGETS.some((t) => n.includes(` ${t} `)) && REQUESTS.some((r) => n.includes(` ${r} `));
}
