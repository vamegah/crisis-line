import { createHmac } from 'node:crypto';

/** `From` of a browser call placed with a token from /call/token (decision 0018). */
export const BROWSER_CALLER = /^client:(browser_[0-9a-f]{32})$/;

/**
 * Pseudonymous caller key: HMAC-SHA256 of the caller number with a server secret.
 * The raw number is never stored. The key is still personal data (it links calls from one
 * phone), so it is deleted with the trainee (R7.5). Rotating the secret breaks the link to
 * earlier trainees.
 */
export function callerKey(secret: string, callerNumber: string): string | undefined {
  // Decision 0018: our own browser identities (one per token, so one per visit). A different
  // input prefix from phone numbers, so a browser key can never equal a phone key.
  const browser = BROWSER_CALLER.exec(callerNumber);
  if (browser) return createHmac('sha256', secret).update(`browser:${browser[1] ?? ''}`).digest('hex');
  const normalized = callerNumber.replace(/[^\d+]/g, '');
  // Twilio sends E.164 for phone callers; anything else (client:, sip:, anonymous) gets no key.
  if (!/^\+\d{7,15}$/.test(normalized)) return undefined;
  return createHmac('sha256', secret).update(`caller:${normalized}`).digest('hex');
}
