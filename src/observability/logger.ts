import { randomUUID } from 'node:crypto';
import { pino, type Logger, type DestinationStream } from 'pino';

/**
 * Phone numbers in E.164 form (+ followed by 8-15 digits). Logged values are masked so
 * only the last 2 digits remain, which is enough to tell calls apart in a demo.
 */
const PHONE_PATTERN = /\+\d{6,13}(\d{2})\b/g;

/** Masks known secret values and phone numbers in a serialized log line. */
export function scrub(line: string, secrets: readonly string[]): string {
  let out = line;
  for (const secret of secrets) {
    if (secret.length >= 4) out = out.split(secret).join('[REDACTED]');
  }
  return out.replace(PHONE_PATTERN, '+***$1');
}

/** Wraps a destination so every line is scrubbed before it is written. */
export function redactingDestination(
  secrets: readonly string[],
  dest: { write(line: string): unknown },
): DestinationStream {
  return {
    write(line: string) {
      dest.write(scrub(line, secrets));
    },
  };
}

/** Field names whose values are dropped entirely, in addition to value scrubbing. */
const REDACT_PATHS = [
  'req.headers["x-twilio-signature"]',
  'req.headers.authorization',
  'req.headers.cookie',
  'authToken',
  'token',
  'voicePrompt',
  'from',
  'to',
  'callerName',
];

export function createLogger(options: {
  level: string;
  secrets: readonly string[];
  dest?: { write(line: string): unknown };
  /** Correlation ID for lines that have no request or session context (startup, shutdown). */
  processCorrelationId?: string;
}): Logger {
  const dest = options.dest ?? process.stdout;
  const processId = options.processCorrelationId ?? `proc-${randomUUID()}`;
  return pino(
    {
      level: options.level,
      base: { service: 'crisisline' },
      redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
      timestamp: pino.stdTimeFunctions.isoTime,
      // Every line carries a correlation ID (AC10.1). Request, connection, session and job
      // loggers bind their own; anything else gets the process ID.
      mixin: (obj: object, _level: number, logger: Logger) =>
        'correlationId' in obj || 'correlationId' in logger.bindings() ? {} : { correlationId: processId },
    },
    redactingDestination(options.secrets, dest),
  );
}
