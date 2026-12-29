import { createHmac } from 'node:crypto';

/**
 * Pseudonymous caller key: HMAC-SHA256 of the caller number with a server secret.
 * The raw number is never stored. The key is still personal data (it links calls from one
 * phone), so it is deleted with the trainee (R7.5). Rotating the secret breaks the link to
 * earlier trainees.
 */
export function callerKey(secret: string, callerNumber: string): string | undefined {
  const normalized = callerNumber.replace(/[^\d+]/g, '');
  // Twilio sends E.164 for phone callers; anything else (client:, sip:, anonymous) gets no key.
  if (!/^\+\d{7,15}$/.test(normalized)) return undefined;
  return createHmac('sha256', secret).update(`caller:${normalized}`).digest('hex');
}
