import type { Logger } from 'pino';
import type { AppConfig } from '../config/env.js';
import type { RetentionPolicy } from '../privacy/retention.js';
import type { ScenarioRegistry } from '../scenarios/registry.js';
import type { TenantContext, TenantRepository } from '../store/types.js';
import { E164 } from './settings.js';

/** One phone menu entry (G6). */
export interface MenuEntry {
  id: string;
  version: string;
  title: string;
}

/** Settings of one tenant after applying environment defaults (decision 0011). */
export interface EffectiveTenant {
  tenant: TenantContext;
  retention: RetentionPolicy;
  callLimits: { perTenant: number; perCaller: number };
  autoEnrollCohortId: string | undefined;
  menu: MenuEntry[];
  /**
   * Scenario versions this tenant may assign. Undefined means any published version: only a
   * tenant row with its own scenario menu restricts assignments.
   */
  assignable: ReadonlySet<string> | undefined;
}

export interface TenantDirectoryDeps {
  store: TenantRepository;
  config: AppConfig;
  registry: ScenarioRegistry;
  publishedScenarios: ReadonlySet<string>;
  /** The environment menu, already validated at startup. */
  defaultMenu: MenuEntry[];
  logger: Logger;
}

/**
 * G10: resolves the tenant of a call and its settings. The tenant of a new call comes from the
 * dialed number (Twilio's signed `To`); every later callback and the Relay WebSocket find it
 * from the call's session by CallSid. It is never taken from a request field that names a
 * tenant. Unmapped numbers use DEFAULT_TENANT_ID (decision 0009, Q17).
 */
export class TenantDirectory {
  constructor(private readonly deps: TenantDirectoryDeps) {}

  get defaultTenant(): TenantContext {
    return { tenantId: this.deps.config.defaultTenantId };
  }

  async forNumber(to: string | undefined): Promise<TenantContext> {
    if (to === undefined || !E164.test(to)) return this.defaultTenant;
    const tenantId = await this.deps.store.findTenantForNumber(to);
    return tenantId === undefined ? this.defaultTenant : { tenantId };
  }

  async forCall(callSid: string): Promise<TenantContext | undefined> {
    const tenantId = await this.deps.store.findTenantForCall(callSid);
    return tenantId === undefined ? undefined : { tenantId };
  }

  /** The default tenant and every tenant row, for jobs such as the retention purge. */
  async all(): Promise<TenantContext[]> {
    const ids = new Set([this.deps.config.defaultTenantId, ...(await this.deps.store.listTenants()).map((t) => t.id)]);
    return [...ids].sort().map((tenantId) => ({ tenantId }));
  }

  async settings(ctx: TenantContext): Promise<EffectiveTenant> {
    const { config } = this.deps;
    const s = (await this.deps.store.getTenant(ctx.tenantId))?.settings ?? {};
    let menu = this.deps.defaultMenu;
    let assignable: ReadonlySet<string> | undefined;
    if (s.scenarioMenu !== undefined) {
      const usable: MenuEntry[] = [];
      for (const key of s.scenarioMenu) {
        const [id = '', version = ''] = key.split('@');
        const def = this.deps.registry.get(id, version);
        if (def && this.deps.publishedScenarios.has(key)) usable.push({ id, version, title: def.title });
        else this.deps.logger.warn({ tenantId: ctx.tenantId, scenario: key }, 'tenant scenario menu entry is not published; skipped');
      }
      if (usable.length > 0) menu = usable;
      else this.deps.logger.warn({ tenantId: ctx.tenantId }, 'tenant scenario menu has no published entry; using the default menu');
      assignable = new Set(usable.map((m) => `${m.id}@${m.version}`));
    }
    return {
      tenant: ctx,
      retention: {
        transcriptDays: s.transcriptRetentionDays ?? config.retention.transcriptDays,
        auditDays: s.auditRetentionDays ?? config.retention.auditDays,
        scoreDays: s.scoreRetentionDays ?? config.retention.scoreDays,
      },
      callLimits: {
        perTenant: s.maxConcurrentCalls ?? config.callLimits.perTenant,
        perCaller: s.maxConcurrentCallsPerCaller ?? config.callLimits.perCaller,
      },
      // AUTO_ENROLL_COHORT_ID names a cohort of the default tenant, so only that tenant inherits it.
      autoEnrollCohortId: s.autoEnrollCohortId ?? (ctx.tenantId === config.defaultTenantId ? config.autoEnrollCohortId : undefined),
      menu,
      assignable,
    };
  }
}
