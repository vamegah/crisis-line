import { z } from 'zod';
import { FieldCipher, type KeySpec } from '../privacy/encryption.js';

function parsePreviousKeys(raw: string | undefined): KeySpec[] {
  if (raw === undefined) return [];
  return raw.split(',').map((entry) => {
    const i = entry.indexOf(':');
    if (i <= 0) throw new Error('TRANSCRIPT_ENCRYPTION_PREVIOUS_KEYS entries must be id:base64');
    return { id: entry.slice(0, i).trim(), base64: entry.slice(i + 1).trim() };
  });
}

/** Empty strings in .env mean "not set". */
const optionalString = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v === undefined || v === '' ? undefined : v));

const optionalBoolean = optionalString.pipe(
  z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === 'true')),
);

/**
 * G12 store selection (decision 0013), shared by the server and the admin CLI. DATABASE_URL
 * holds a password: messages name the variable only, and secretValues() masks it in logs.
 */
export type StoreConfig =
  | { kind: 'sqlite'; path: string }
  | { kind: 'postgres'; url: string; ssl: 'require' | 'disable'; poolMax: number };

const StoreEnvSchema = z
  .object({
    STORE: optionalString.pipe(z.enum(['sqlite', 'postgres']).default('sqlite')),
    DATABASE_PATH: optionalString.pipe(z.string().min(1).default('./data/crisisline.sqlite')),
    DATABASE_URL: optionalString,
    DATABASE_SSL: optionalString.pipe(z.enum(['require', 'disable']).default('require')),
    DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  })
  .superRefine((e, ctx) => {
    if (e.STORE !== 'postgres') return;
    if (e.DATABASE_URL === undefined) {
      ctx.addIssue({ code: 'custom', path: ['DATABASE_URL'], message: 'is required when STORE=postgres' });
      return;
    }
    if (!isPostgresUrl(e.DATABASE_URL)) ctx.addIssue({ code: 'custom', path: ['DATABASE_URL'], message: 'must be a postgres:// or postgresql:// URL' });
  });

function isPostgresUrl(value: string): boolean {
  try {
    return ['postgres:', 'postgresql:'].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

export function parseStoreEnv(env: Record<string, string | undefined>): StoreConfig {
  const parsed = StoreEnvSchema.safeParse(env);
  if (!parsed.success) throw new ConfigError(parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`));
  const e = parsed.data;
  return e.STORE === 'postgres'
    ? { kind: 'postgres', url: e.DATABASE_URL ?? '', ssl: e.DATABASE_SSL, poolMax: e.DATABASE_POOL_MAX }
    : { kind: 'sqlite', path: e.DATABASE_PATH };
}

/** Values below are from the <ConversationRelay> TwiML reference (see docs/integration-evidence.md). */
const interruptMode = z.enum(['none', 'dtmf', 'speech', 'any']);

const EnvSchema = z
  .object({
    PUBLIC_BASE_URL: z
      .url({ protocol: /^https$/ })
      .transform((v) => v.replace(/\/+$/, '')),
    TWILIO_AUTH_TOKEN: z.string().min(1),
    PORT: z.coerce.number().int().min(0).max(65535).default(8080),
    HOST: z.string().default('0.0.0.0'),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    TRUST_PROXY: optionalBoolean.transform((v) => v ?? false),
    DEFAULT_TENANT_ID: z.string().min(1).default('demo-tenant'),

    TTS_PROVIDER: optionalString.pipe(z.enum(['Google', 'Amazon', 'ElevenLabs']).optional()),
    TTS_VOICE: optionalString,
    CR_LANGUAGE: optionalString,
    CR_INTERRUPT_SENSITIVITY: optionalString.pipe(z.enum(['high', 'medium', 'low']).optional()),
    CR_IGNORE_BACKCHANNEL: optionalBoolean,
    CR_TURN_DETECTION: optionalBoolean,
    CR_TURN_MIN_SILENCE_MS: optionalString
      .transform((v) => (v === undefined ? undefined : Number(v)))
      .pipe(z.number().int().min(100).max(2000).optional()),
    CR_WELCOME_GREETING_INTERRUPTIBLE: optionalString.pipe(interruptMode.default('none')),
    CR_APPLICATION_RECONNECT: optionalBoolean.transform((v) => v ?? true),

    RECONNECT_GRACE_MS: z.coerce.number().int().min(0).max(120_000).default(15_000),
    RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(10_000).default(30),
    DASHBOARD_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(10_000).default(120),
    DASHBOARD_TENANT_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(100_000).default(600),
    MAX_CONCURRENT_CALLS_PER_CALLER: z.coerce.number().int().min(1).max(100).default(1),
    MAX_CONCURRENT_CALLS_PER_TENANT: z.coerce.number().int().min(1).max(10_000).default(10),
    /** 0 disables the cap. */
    MAX_CALL_DURATION_MS: z.coerce.number().int().min(0).max(14_400_000).default(1_200_000),
    SAFETY_END_DELAY_MS: z.coerce.number().int().min(0).max(60_000).default(12_000),
    HANDOFF_END_DELAY_MS: z.coerce.number().int().min(0).max(30_000).default(4_000),
    HANDOFF_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(120_000).default(20_000),
    SILENCE_TIMEOUT_MS: z.coerce.number().int().min(0).max(120_000).default(15_000),
    SILENCE_MAX_PROMPTS: z.coerce.number().int().min(0).max(10).default(2),
    MODEL_TIMEOUT_MS: z.coerce.number().int().min(500).max(60_000).default(8_000),
    MODEL_MAX_CONSECUTIVE_FAILURES: z.coerce.number().int().min(1).max(20).default(3),
    /** Decision 0016: speak each checked sentence while the model still writes. Off by default. */
    DIALOGUE_STREAMING: optionalBoolean.transform((v) => v ?? false),
    /** With streaming, the longest one reply may run. MODEL_TIMEOUT_MS bounds the first sentence. */
    MODEL_TURN_MAX_MS: z.coerce.number().int().min(1_000).max(60_000).default(15_000),
    /**
     * Decision 0017: characters may know how the trainee's earlier calls in the same scenario
     * went (outcomes and rubric results, no words). Off by default; adds a sentence to the notice.
     * Needs calls linked to trainees (TRAINEE_KEY_SECRET or PIN entry).
     */
    PAST_CALL_MEMORY: optionalBoolean.transform((v) => v ?? false),
    /** offline: fixed holding lines, no network. openai: the OpenAI adapter (decision 0014). */
    DIALOGUE_PROVIDER: z.enum(['offline', 'openai']).default('offline'),
    /** Secret. Required when DIALOGUE_PROVIDER=openai; masked in logs, never echoed. */
    OPENAI_API_KEY: optionalString,
    OPENAI_MODEL: optionalString.pipe(z.string().regex(/^[A-Za-z0-9._:-]{1,80}$/).default('gpt-6.1-terra')),
    OPENAI_REASONING_EFFORT: optionalString.pipe(z.enum(['none', 'minimal', 'low', 'medium', 'high']).default('none')),

    DATABASE_PATH: z.string().min(1).default('./data/crisisline.sqlite'),
    /** HMAC secret for pseudonymous trainee keys. Unset: calls are not linked to a trainee. */
    TRAINEE_KEY_SECRET: optionalString.pipe(z.string().min(32, 'must be at least 32 characters').optional()),
    /** G9: base64 of 32 random bytes. Required: transcripts and summaries are encrypted at rest. */
    TRANSCRIPT_ENCRYPTION_KEY: z.string().trim().min(1, 'is required (base64 of 32 bytes; generate with: npm run admin -- generate-key)'),
    TRANSCRIPT_ENCRYPTION_KEY_ID: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/).default('k1'),
    /** Older keys still needed for reading, as `id:base64,id:base64`. */
    TRANSCRIPT_ENCRYPTION_PREVIOUS_KEYS: optionalString,
    /** When set, every caller's trainee joins this cohort (decision 0008, judging). Needs TRAINEE_KEY_SECRET. */
    AUTO_ENROLL_COHORT_ID: optionalString.pipe(z.string().regex(/^[A-Za-z0-9._-]{1,120}$/).optional()),
    TRANSCRIPT_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(30),
    AUDIT_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(90),
    SCORE_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(365),
    /** 0 disables the scheduled purge. */
    PURGE_INTERVAL_MS: z.coerce.number().int().min(0).max(604_800_000).default(3_600_000),
    DEFAULT_SCENARIO_ID: z.string().min(1).default('harbor-freight-ransomware'),
    /** 1.1.0 adds distinct voices per character (G8). 1.0.0 stays published for older sessions. */
    DEFAULT_SCENARIO_VERSION: z.string().regex(/^\d+\.\d+\.\d+$/).default('1.1.0'),
    /**
     * G6: phone menu, as `id@version,id@version` in key order (1 to 9). Unset means the default
     * scenario only, and no menu is played.
     */
    SCENARIO_MENU: optionalString.pipe(
      z
        .string()
        .regex(/^[a-z0-9-]+@\d+\.\d+\.\d+(,[a-z0-9-]+@\d+\.\d+\.\d+){0,8}$/, 'must be id@version entries separated by commas, at most 9')
        .optional(),
    ),
    /** G13: ask callers for an optional trainee PIN after the notice. Off by default. */
    PIN_ENTRY_ENABLED: optionalBoolean.transform((v) => v ?? false),
    /*
     * Decision 0018 (B1): browser calling with a judge passcode. On only when all five are set.
     * The API key secret and the passcode are secrets: masked in logs, never echoed.
     */
    TWILIO_ACCOUNT_SID: optionalString.pipe(z.string().regex(/^AC[0-9a-f]{32}$/, 'must be AC followed by 32 hex characters').optional()),
    TWILIO_API_KEY_SID: optionalString.pipe(z.string().regex(/^SK[0-9a-f]{32}$/, 'must be SK followed by 32 hex characters').optional()),
    TWILIO_API_KEY_SECRET: optionalString.pipe(z.string().min(16, 'must be at least 16 characters').optional()),
    TWILIO_TWIML_APP_SID: optionalString.pipe(z.string().regex(/^AP[0-9a-f]{32}$/, 'must be AP followed by 32 hex characters').optional()),
    BROWSER_CALL_PASSCODE: optionalString.pipe(z.string().min(12, 'must be at least 12 characters').max(128).optional()),
    /** Tenant of browser calls. Unset: DEFAULT_TENANT_ID. The page never chooses it. */
    // Same rule as TENANT_ID_PATTERN in tenancy/settings.ts.
    BROWSER_TENANT_ID: optionalString.pipe(z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/).optional()),
  })
  .superRefine((env, ctx) => {
    const browser = ['TWILIO_ACCOUNT_SID', 'TWILIO_API_KEY_SID', 'TWILIO_API_KEY_SECRET', 'TWILIO_TWIML_APP_SID', 'BROWSER_CALL_PASSCODE'] as const;
    const set = browser.filter((k) => env[k] !== undefined);
    if (set.length > 0 && set.length < browser.length) {
      ctx.addIssue({
        code: 'custom',
        path: ['BROWSER_CALL_PASSCODE'],
        message: `browser calling needs all of ${browser.join(', ')}; missing: ${browser.filter((k) => env[k] === undefined).join(', ')}`,
      });
    }
    try {
      new FieldCipher({ id: env.TRANSCRIPT_ENCRYPTION_KEY_ID, base64: env.TRANSCRIPT_ENCRYPTION_KEY }, parsePreviousKeys(env.TRANSCRIPT_ENCRYPTION_PREVIOUS_KEYS));
    } catch (err) {
      // Messages name the key id only, never the key.
      ctx.addIssue({ code: 'custom', path: ['TRANSCRIPT_ENCRYPTION_KEY'], message: err instanceof Error ? err.message : 'invalid key' });
    }
    if (env.AUTO_ENROLL_COHORT_ID !== undefined && env.TRAINEE_KEY_SECRET === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['AUTO_ENROLL_COHORT_ID'],
        message: 'AUTO_ENROLL_COHORT_ID requires TRAINEE_KEY_SECRET (calls must be linked to trainees)',
      });
    }
    if (env.DIALOGUE_PROVIDER === 'openai' && env.OPENAI_API_KEY === undefined) {
      ctx.addIssue({ code: 'custom', path: ['OPENAI_API_KEY'], message: 'is required when DIALOGUE_PROVIDER=openai' });
    }
    if (env.SCENARIO_MENU !== undefined) {
      const entries = env.SCENARIO_MENU.split(',');
      if (new Set(entries).size !== entries.length) {
        ctx.addIssue({ code: 'custom', path: ['SCENARIO_MENU'], message: 'entries must be unique' });
      }
    }
    if (env.CR_TURN_MIN_SILENCE_MS !== undefined && env.CR_TURN_DETECTION !== true) {
      ctx.addIssue({
        code: 'custom',
        path: ['CR_TURN_MIN_SILENCE_MS'],
        message: 'turnMinSilence applies only when CR_TURN_DETECTION=true',
      });
    }
    if (env.TTS_VOICE !== undefined && env.TTS_PROVIDER === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['TTS_VOICE'],
        message: 'TTS_VOICE requires TTS_PROVIDER',
      });
    }
  });

export interface AppConfig {
  publicBaseUrl: string;
  twilioAuthToken: string;
  port: number;
  host: string;
  logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';
  trustProxy: boolean;
  defaultTenantId: string;
  relay: {
    ttsProvider: 'Google' | 'Amazon' | 'ElevenLabs' | undefined;
    voice: string | undefined;
    language: string | undefined;
    interruptSensitivity: 'high' | 'medium' | 'low' | undefined;
    ignoreBackchannel: boolean | undefined;
    turnDetection: boolean | undefined;
    turnMinSilenceMs: number | undefined;
    welcomeGreetingInterruptible: 'none' | 'dtmf' | 'speech' | 'any';
    applicationReconnect: boolean;
  };
  reconnectGraceMs: number;
  rateLimitPerMinute: number;
  dashboardRateLimitPerMinute: number;
  dashboardTenantRateLimitPerMinute: number;
  callLimits: { perCaller: number; perTenant: number };
  maxCallDurationMs: number;
  safetyEndDelayMs: number;
  handoffEndDelayMs: number;
  handoffTimeoutMs: number;
  silenceTimeoutMs: number;
  silenceMaxPrompts: number;
  modelTimeoutMs: number;
  modelMaxConsecutiveFailures: number;
  dialogueStreaming: boolean;
  pastCallMemory: boolean;
  modelTurnMaxMs: number;
  dialogueProvider: 'offline' | 'openai';
  /** Set when dialogueProvider is openai. */
  openai: { apiKey: string; model: string; reasoningEffort: 'none' | 'minimal' | 'low' | 'medium' | 'high' } | undefined;
  databasePath: string;
  /** G12: which store the server opens. */
  store: StoreConfig;
  defaultScenario: { id: string; version: string };
  /** Phone menu in key order. Always at least one entry; one entry means no menu. */
  scenarioMenu: { id: string; version: string }[];
  pinEntryEnabled: boolean;
  /** Decision 0018: set only when all browser-calling settings are present. */
  browserCall:
    | { accountSid: string; apiKeySid: string; apiKeySecret: string; twimlAppSid: string; passcode: string; tenantId: string }
    | undefined;
  traineeKeySecret: string | undefined;
  autoEnrollCohortId: string | undefined;
  encryption: { active: KeySpec; previous: KeySpec[] };
  retention: { transcriptDays: number; auditDays: number; scoreDays: number };
  purgeIntervalMs: number;
}

export class ConfigError extends Error {
  constructor(public readonly issues: string[]) {
    // Issue text names variables and rules only, never values.
    super(`Invalid configuration:\n- ${issues.join('\n- ')}`);
    this.name = 'ConfigError';
  }
}

export function loadConfig(env: Record<string, string | undefined>): AppConfig {
  const parsed = EnvSchema.safeParse(env);
  const storeIssues: string[] = [];
  let store: StoreConfig | undefined;
  try {
    store = parseStoreEnv(env);
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
    storeIssues.push(...err.issues);
  }
  if (!parsed.success || store === undefined) {
    throw new ConfigError([
      ...(parsed.success ? [] : parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)),
      ...storeIssues,
    ]);
  }
  const e = parsed.data;
  return {
    publicBaseUrl: e.PUBLIC_BASE_URL,
    twilioAuthToken: e.TWILIO_AUTH_TOKEN,
    port: e.PORT,
    host: e.HOST,
    logLevel: e.LOG_LEVEL,
    trustProxy: e.TRUST_PROXY,
    defaultTenantId: e.DEFAULT_TENANT_ID,
    relay: {
      ttsProvider: e.TTS_PROVIDER,
      voice: e.TTS_VOICE,
      language: e.CR_LANGUAGE,
      interruptSensitivity: e.CR_INTERRUPT_SENSITIVITY,
      ignoreBackchannel: e.CR_IGNORE_BACKCHANNEL,
      turnDetection: e.CR_TURN_DETECTION,
      turnMinSilenceMs: e.CR_TURN_MIN_SILENCE_MS,
      welcomeGreetingInterruptible: e.CR_WELCOME_GREETING_INTERRUPTIBLE,
      applicationReconnect: e.CR_APPLICATION_RECONNECT,
    },
    reconnectGraceMs: e.RECONNECT_GRACE_MS,
    rateLimitPerMinute: e.RATE_LIMIT_PER_MINUTE,
    dashboardRateLimitPerMinute: e.DASHBOARD_RATE_LIMIT_PER_MINUTE,
    dashboardTenantRateLimitPerMinute: e.DASHBOARD_TENANT_RATE_LIMIT_PER_MINUTE,
    callLimits: { perCaller: e.MAX_CONCURRENT_CALLS_PER_CALLER, perTenant: e.MAX_CONCURRENT_CALLS_PER_TENANT },
    maxCallDurationMs: e.MAX_CALL_DURATION_MS,
    safetyEndDelayMs: e.SAFETY_END_DELAY_MS,
    handoffEndDelayMs: e.HANDOFF_END_DELAY_MS,
    handoffTimeoutMs: e.HANDOFF_TIMEOUT_MS,
    silenceTimeoutMs: e.SILENCE_TIMEOUT_MS,
    silenceMaxPrompts: e.SILENCE_MAX_PROMPTS,
    modelTimeoutMs: e.MODEL_TIMEOUT_MS,
    modelMaxConsecutiveFailures: e.MODEL_MAX_CONSECUTIVE_FAILURES,
    dialogueStreaming: e.DIALOGUE_STREAMING,
    pastCallMemory: e.PAST_CALL_MEMORY,
    modelTurnMaxMs: e.MODEL_TURN_MAX_MS,
    dialogueProvider: e.DIALOGUE_PROVIDER,
    openai:
      e.DIALOGUE_PROVIDER === 'openai' && e.OPENAI_API_KEY !== undefined
        ? { apiKey: e.OPENAI_API_KEY, model: e.OPENAI_MODEL, reasoningEffort: e.OPENAI_REASONING_EFFORT }
        : undefined,
    databasePath: e.DATABASE_PATH,
    store,
    defaultScenario: { id: e.DEFAULT_SCENARIO_ID, version: e.DEFAULT_SCENARIO_VERSION },
    scenarioMenu:
      e.SCENARIO_MENU === undefined
        ? [{ id: e.DEFAULT_SCENARIO_ID, version: e.DEFAULT_SCENARIO_VERSION }]
        : e.SCENARIO_MENU.split(',').map((entry) => {
            const [id = '', version = ''] = entry.split('@');
            return { id, version };
          }),
    pinEntryEnabled: e.PIN_ENTRY_ENABLED,
    browserCall:
      e.TWILIO_ACCOUNT_SID !== undefined &&
      e.TWILIO_API_KEY_SID !== undefined &&
      e.TWILIO_API_KEY_SECRET !== undefined &&
      e.TWILIO_TWIML_APP_SID !== undefined &&
      e.BROWSER_CALL_PASSCODE !== undefined
        ? {
            accountSid: e.TWILIO_ACCOUNT_SID,
            apiKeySid: e.TWILIO_API_KEY_SID,
            apiKeySecret: e.TWILIO_API_KEY_SECRET,
            twimlAppSid: e.TWILIO_TWIML_APP_SID,
            passcode: e.BROWSER_CALL_PASSCODE,
            tenantId: e.BROWSER_TENANT_ID ?? e.DEFAULT_TENANT_ID,
          }
        : undefined,
    traineeKeySecret: e.TRAINEE_KEY_SECRET,
    autoEnrollCohortId: e.AUTO_ENROLL_COHORT_ID,
    encryption: {
      active: { id: e.TRANSCRIPT_ENCRYPTION_KEY_ID, base64: e.TRANSCRIPT_ENCRYPTION_KEY },
      previous: parsePreviousKeys(e.TRANSCRIPT_ENCRYPTION_PREVIOUS_KEYS),
    },
    retention: { transcriptDays: e.TRANSCRIPT_RETENTION_DAYS, auditDays: e.AUDIT_RETENTION_DAYS, scoreDays: e.SCORE_RETENTION_DAYS },
    purgeIntervalMs: e.PURGE_INTERVAL_MS,
  };
}

/** Values that must never appear in logs. */
export function secretValues(config: AppConfig): string[] {
  return [
    config.twilioAuthToken,
    config.traineeKeySecret ?? '',
    config.encryption.active.base64,
    ...config.encryption.previous.map((k) => k.base64),
    ...storeSecrets(config.store),
    config.openai?.apiKey ?? '',
    config.browserCall?.apiKeySecret ?? '',
    config.browserCall?.passcode ?? '',
  ].filter((s) => s.length > 0);
}

/** The database URL and its password, in raw and decoded form (G12). */
export function storeSecrets(store: StoreConfig): string[] {
  if (store.kind !== 'postgres') return [];
  const password = new URL(store.url).password;
  return [store.url, password, password === '' ? '' : decodeURIComponent(password)];
}
