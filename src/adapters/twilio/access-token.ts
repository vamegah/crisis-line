import twilio from 'twilio';

/**
 * Voice Access Tokens for browser calling (decision 0018). Contract from
 * https://www.twilio.com/docs/iam/access-tokens (read 2026-12-30), `twilio` 6.4.1:
 * `new AccessToken(accountSid, apiKeySid, apiKeySecret, { identity, ttl })` plus a
 * `VoiceGrant({ outgoingApplicationSid, incomingAllow })`. Signed locally; no Twilio API call.
 * Lifetime is at most 24 hours; Voice identities allow only letters, digits and underscores.
 */
export interface VoiceTokenSigner {
  sign(identity: string, ttlSeconds: number): string;
}

export interface VoiceTokenOptions {
  accountSid: string;
  apiKeySid: string;
  apiKeySecret: string;
  twimlAppSid: string;
}

export class TwilioVoiceTokenSigner implements VoiceTokenSigner {
  constructor(private readonly opts: VoiceTokenOptions) {}

  sign(identity: string, ttlSeconds: number): string {
    if (!/^[A-Za-z0-9_]{1,121}$/.test(identity)) throw new Error('invalid voice identity');
    if (!Number.isInteger(ttlSeconds) || ttlSeconds < 60 || ttlSeconds > 86_400) throw new Error('invalid token lifetime');
    const { AccessToken } = twilio.jwt;
    const token = new AccessToken(this.opts.accountSid, this.opts.apiKeySid, this.opts.apiKeySecret, { identity, ttl: ttlSeconds });
    // Outgoing calls to our TwiML App only; the browser cannot receive calls.
    token.addGrant(new AccessToken.VoiceGrant({ outgoingApplicationSid: this.opts.twimlAppSid, incomingAllow: false }));
    return token.toJwt();
  }
}
