import twilio from 'twilio';

/**
 * Twilio request signature validation (X-Twilio-Signature).
 * Webhook rule: https://www.twilio.com/docs/usage/webhooks/webhooks-security
 * WebSocket handshake: Conversation Relay sends X-Twilio-Signature on the upgrade request
 * (https://www.twilio.com/docs/voice/conversationrelay/onboarding).
 */
export interface SignatureValidator {
  /** Validates a signature for a URL and (for form POSTs) its body parameters. */
  isValid(signature: string | undefined, url: string, params: Record<string, string | string[]>): boolean;
}

export function createTwilioSignatureValidator(authToken: string): SignatureValidator {
  return {
    isValid(signature, url, params) {
      if (signature === undefined || signature.length === 0) return false;
      return twilio.validateRequest(authToken, signature, url, params);
    },
  };
}

/**
 * Candidate URLs Twilio may have signed for the WebSocket handshake.
 * UNVERIFIED: the docs say "use your auth token and the request URL" but do not state whether
 * the wss:// form from the TwiML or an https:// form is signed. Both candidates are our own
 * configured URL and still require a valid HMAC, so accepting either does not weaken the check.
 * The live smoke test (task P1.13) records which form matches, and this list is then reduced.
 */
export function websocketSignatureUrls(wssUrl: string): string[] {
  return [wssUrl, wssUrl.replace(/^wss:/, 'https:')];
}
