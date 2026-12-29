import { normalize } from '../safety/detect.js';

/**
 * Deterministic reading of the caller's answer to the transcript consent question (AC2.5).
 * DTMF: 1 = agree, 2 = decline. Voice: short agree or decline phrases. Declines are checked
 * first, so "I do not agree" is never read as agreement.
 */
export type ConsentAnswer = 'granted' | 'declined' | 'unclear';

const DECLINE = [
  'no',
  'nope',
  'i do not agree',
  'i dont agree',
  'do not agree',
  'dont agree',
  'i disagree',
  'disagree',
  'decline',
  'i decline',
  'do not record',
  'dont record',
  'do not save',
  'dont save',
  'no thanks',
  'no thank you',
];
const AGREE = ['yes', 'yeah', 'yep', 'i agree', 'agree', 'i consent', 'consent', 'ok', 'okay', 'sure', 'yes i agree'];

function has(n: string, phrase: string): boolean {
  return ` ${n} `.includes(` ${phrase} `);
}

export function classifyConsentSpeech(text: string): ConsentAnswer {
  const n = normalize(text);
  if (n.length === 0) return 'unclear';
  if (DECLINE.some((p) => has(n, p))) return 'declined';
  if (AGREE.some((p) => has(n, p))) return 'granted';
  return 'unclear';
}

export function classifyConsentDigit(digit: string): ConsentAnswer {
  if (digit === '1') return 'granted';
  if (digit === '2') return 'declined';
  return 'unclear';
}
