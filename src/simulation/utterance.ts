import { normalize } from '../safety/detect.js';

/**
 * Deterministic handling of caller turns that need no model call (AC5.10).
 * Conversation Relay prompt messages carry no confidence score (see integration-evidence.md),
 * so "could not understand" means empty speech or speech with no letters.
 */
export type UtteranceKind = 'unintelligible' | 'repeat_request' | 'slow_down_request' | 'dialogue';

const REPEAT_PHRASES = [
  'repeat that',
  'say that again',
  'say it again',
  'come again',
  'what did you say',
  'can you repeat',
  'could you repeat',
  'pardon',
  'sorry what',
];
const SLOW_PHRASES = ['slow down', 'speak slower', 'talk slower', 'say it slower', 'more slowly'];

export function classifyUtterance(text: string): UtteranceKind {
  const n = normalize(text);
  if (!/[a-z]/.test(n)) return 'unintelligible';
  const has = (p: string) => ` ${n} `.includes(` ${p} `);
  // Only short turns count as meta requests, so "what did you say about the data" is dialogue.
  const short = n.split(' ').length <= 6;
  if (short && SLOW_PHRASES.some(has)) return 'slow_down_request';
  if (short && REPEAT_PHRASES.some(has)) return 'repeat_request';
  return 'dialogue';
}
