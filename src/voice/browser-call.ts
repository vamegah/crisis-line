import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { VoiceTokenSigner } from '../adapters/twilio/access-token.js';
import type { FailureCounter, FixedWindowRateLimiter } from './rate-limit.js';

/**
 * Browser calling with a judge passcode (task B1, decision 0018). A small page places a call
 * with the Twilio Voice JavaScript SDK; Twilio then requests our TwiML App's Voice URL
 * (`/voice`), and the call runs exactly like a phone call: signature check, notice, consent,
 * scenario, limits. Registered only when every browser-calling setting is present.
 */

/** Page files: `<repo>/public/call/`. Same depth from src/ and dist/. */
export const DEFAULT_CALL_PAGE_DIR = fileURLToPath(new URL('../../public/call/', import.meta.url));
/** SDK 2.19.2 browser bundle, served from our own origin (no third-party script host). */
export const DEFAULT_SDK_FILE = fileURLToPath(new URL('../../node_modules/@twilio/voice-sdk/dist/twilio.min.js', import.meta.url));

/**
 * Same strict policy as the dashboard, plus the Twilio hosts the Voice JavaScript SDK needs:
 * signalling (`voice-js.*.twilio.com`, wss), Insights (`eventgw*.twilio.com`) and device sounds
 * (`sdk.twilio.com`) per "Voice SDKs Network Connectivity Requirements" (read 2026-12-30).
 * Media is WebRTC and is not governed by these directives.
 */
export const CALL_PAGE_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; " +
  "connect-src 'self' https://*.twilio.com wss://*.twilio.com; media-src 'self' https://sdk.twilio.com; " +
  "base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/** Token lifetime. Long enough to place the call; a call already connected is not cut off. */
export const BROWSER_TOKEN_TTL_S = 300;

export interface BrowserCallDeps {
  passcode: string;
  signer: VoiceTokenSigner;
  /** Token requests per client IP (5 per minute). */
  rateLimiter: FixedWindowRateLimiter;
  /** Wrong passcodes across all clients (50 per hour turns the endpoint off for that hour). */
  failures: FailureCounter;
  /** Test seam. */
  newIdentity?: () => string;
  pageDir?: string;
  sdkFile?: string;
}

const TokenBody = z.strictObject({ passcode: z.string().min(1).max(256) });
const ALL_CLIENTS = 'all';

const digest = (s: string) => createHash('sha256').update(s, 'utf8').digest();

export function registerBrowserCall(app: FastifyInstance, deps: BrowserCallDeps): void {
  const dir = deps.pageDir ?? DEFAULT_CALL_PAGE_DIR;
  const files: Record<string, { body: string; type: string }> = {
    '/call': { body: readFileSync(join(dir, 'index.html'), 'utf8'), type: 'text/html; charset=utf-8' },
    '/call/app.js': { body: readFileSync(join(dir, 'app.js'), 'utf8'), type: 'text/javascript; charset=utf-8' },
    '/call/style.css': { body: readFileSync(join(dir, 'style.css'), 'utf8'), type: 'text/css; charset=utf-8' },
    '/call/twilio.min.js': { body: readFileSync(deps.sdkFile ?? DEFAULT_SDK_FILE, 'utf8'), type: 'text/javascript; charset=utf-8' },
  };
  for (const [path, { body, type }] of Object.entries(files)) {
    app.get(path, async (_req, reply) =>
      reply
        .header('content-security-policy', CALL_PAGE_CSP)
        .header('x-content-type-options', 'nosniff')
        .header('referrer-policy', 'no-referrer')
        .header('x-frame-options', 'DENY')
        .header('permissions-policy', 'microphone=(self), camera=(), geolocation=()')
        .header('cache-control', 'no-cache')
        .type(type)
        .send(body),
    );
  }

  const expected = digest(deps.passcode);
  const newIdentity = deps.newIdentity ?? (() => `browser_${randomBytes(16).toString('hex')}`);

  app.post('/call/token', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    if (!deps.rateLimiter.allow(`call-token:${req.ip}`)) {
      req.log.warn('browser call token rejected: rate limit');
      return reply.code(429).send({ error: 'too many requests' });
    }
    if (deps.failures.blocked(ALL_CLIENTS)) {
      req.log.warn('browser call token rejected: too many wrong passcodes this hour');
      return reply.code(503).send({ error: 'browser calling is paused; try again later' });
    }
    const body = TokenBody.safeParse(req.body);
    // Constant-time comparison of fixed-length digests; the passcode itself is never logged.
    if (!body.success || !timingSafeEqual(digest(body.data.passcode), expected)) {
      deps.failures.record(ALL_CLIENTS);
      req.log.warn('browser call token rejected: wrong passcode');
      return reply.code(401).send({ error: 'wrong passcode' });
    }
    const token = deps.signer.sign(newIdentity(), BROWSER_TOKEN_TTL_S);
    req.log.info('browser call token issued');
    return reply.send({ token, ttlSeconds: BROWSER_TOKEN_TTL_S });
  });
}
