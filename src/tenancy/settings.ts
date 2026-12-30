import { z } from 'zod';
import type { TenantSettings } from '../store/types.js';

/**
 * G10 tenant settings schema (decision 0011). Same bounds as the matching environment
 * variables in src/config/env.ts. Used by the CLI on write and by the store on read.
 */
export const TenantSettingsSchema = z.strictObject({
  transcriptRetentionDays: z.number().int().min(1).max(3650).optional(),
  auditRetentionDays: z.number().int().min(1).max(3650).optional(),
  scoreRetentionDays: z.number().int().min(1).max(3650).optional(),
  maxConcurrentCalls: z.number().int().min(1).max(10_000).optional(),
  maxConcurrentCallsPerCaller: z.number().int().min(1).max(100).optional(),
  autoEnrollCohortId: z.string().regex(/^[A-Za-z0-9._-]{1,120}$/).optional(),
  scenarioMenu: z
    .array(z.string().regex(/^[a-z0-9-]+@\d+\.\d+\.\d+$/))
    .min(1)
    .max(9)
    .refine((list) => new Set(list).size === list.length, 'entries must be unique')
    .optional(),
});

export const TENANT_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;

export function parseTenantSettings(raw: unknown): TenantSettings {
  return TenantSettingsSchema.parse(raw);
}

/** E.164 as Twilio sends it for phone numbers. */
export const E164 = /^\+[1-9]\d{6,14}$/;
