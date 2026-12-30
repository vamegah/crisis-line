import type { Principal } from '../admin/auth.js';
import type { PersonaRegistry } from '../characters/persona.js';
import type { ScenarioRegistry } from '../scenarios/registry.js';
import type { RubricRegistry } from '../scoring/rubric.js';
import type { Clock } from '../simulation/session-service.js';
import type { DraftRecord, Store } from '../store/types.js';
import { blankDraft, checkDraft, DraftContentSchema, draftFromPublished, type DraftCheck, type DraftContent } from './draft.js';

/**
 * G11 draft authoring for the dashboard (decision 0012). Drafts are per tenant, saved even when
 * they have problems, and protected against lost updates by a revision number. Every change
 * writes an audit entry with ids and revisions only.
 */
export interface AuthoringServiceDeps {
  store: Store;
  registry: ScenarioRegistry;
  personas: PersonaRegistry;
  rubrics: RubricRegistry;
  publishedScenarios: ReadonlySet<string>;
  clock: Clock;
  newId: () => string;
}

export interface DraftSummary {
  id: string;
  scenarioId: string;
  scenarioVersion: string;
  title: string | undefined;
  revision: number;
  status: DraftRecord['status'];
  updatedBy: string;
  updatedAt: string;
  exportedAt: string | undefined;
}

export type CreateDraftInput = { from: string; version: string } | { template: 'blank' };

export type DraftResult =
  | { ok: true; draft: DraftRecord; content: DraftContent; check: DraftCheck }
  | { ok: false; error: 'not_found' | 'conflict' }
  | { ok: false; error: 'invalid'; issues: string[] };

export class AuthoringService {
  constructor(private readonly deps: AuthoringServiceDeps) {}

  check(content: DraftContent): DraftCheck {
    return checkDraft(content, { registry: this.deps.registry, rubrics: this.deps.rubrics });
  }

  private parse(record: DraftRecord): DraftContent {
    return DraftContentSchema.parse(JSON.parse(record.content));
  }

  private async audit(p: Principal, action: string, draftId: string, details: Record<string, unknown>): Promise<void> {
    await this.deps.store.appendAudit(p.tenant, {
      actor: `user:${p.userId}`,
      action,
      target: `draft:${draftId}`,
      details: JSON.stringify(details),
      correlationId: undefined,
      at: this.deps.clock.now().toISOString(),
    });
  }

  private keyOf(content: DraftContent, check: DraftCheck): { scenarioId: string; scenarioVersion: string } {
    if (check.scenario) return { scenarioId: check.scenario.id, scenarioVersion: check.scenario.version };
    const s = content.scenario as { id?: unknown; version?: unknown } | null;
    const text = (v: unknown) => (typeof v === 'string' ? v.slice(0, 80) : '');
    return { scenarioId: text(s?.id), scenarioVersion: text(s?.version) };
  }

  async list(p: Principal): Promise<DraftSummary[]> {
    return (await this.deps.store.listDrafts(p.tenant)).map((d) => {
      const scenario = (JSON.parse(d.content) as { scenario?: { title?: unknown } }).scenario;
      return {
        id: d.id,
        scenarioId: d.scenarioId,
        scenarioVersion: d.scenarioVersion,
        title: typeof scenario?.title === 'string' ? scenario.title : undefined,
        revision: d.revision,
        status: d.status,
        updatedBy: d.updatedBy,
        updatedAt: d.updatedAt,
        exportedAt: d.exportedAt,
      };
    });
  }

  async create(p: Principal, input: CreateDraftInput): Promise<DraftResult> {
    let content: DraftContent;
    if ('template' in input) content = blankDraft();
    else {
      const [id = '', version = ''] = input.from.split('@');
      const def = this.deps.registry.get(id, version);
      if (!def || !this.deps.publishedScenarios.has(input.from)) return { ok: false, error: 'invalid', issues: [`from: ${input.from} is not a published scenario version`] };
      content = draftFromPublished(def, this.deps.personas, this.deps.rubrics, input.version);
    }
    const check = this.check(content);
    const now = this.deps.clock.now().toISOString();
    const by = `user:${p.userId}`;
    const draft: DraftRecord = {
      id: `draft-${this.deps.newId()}`,
      ...this.keyOf(content, check),
      content: JSON.stringify(content),
      revision: 1,
      status: 'draft',
      createdBy: by,
      updatedBy: by,
      createdAt: now,
      updatedAt: now,
      exportedAt: undefined,
    };
    await this.deps.store.createDraft(p.tenant, draft);
    await this.audit(p, 'draft.created', draft.id, { revision: 1, from: 'from' in input ? input.from : 'template' });
    return { ok: true, draft, content, check };
  }

  async get(p: Principal, id: string): Promise<DraftResult> {
    const draft = await this.deps.store.getDraft(p.tenant, id);
    if (!draft) return { ok: false, error: 'not_found' };
    const content = this.parse(draft);
    return { ok: true, draft, content, check: this.check(content) };
  }

  async update(p: Principal, id: string, revision: number, content: DraftContent): Promise<DraftResult> {
    const check = this.check(content);
    const r = await this.deps.store.updateDraft(p.tenant, id, revision, {
      ...this.keyOf(content, check),
      content: JSON.stringify(content),
      updatedBy: `user:${p.userId}`,
      updatedAt: this.deps.clock.now().toISOString(),
    });
    if (!r.ok) return { ok: false, error: r.reason };
    await this.audit(p, 'draft.updated', id, { revision: r.draft.revision, valid: check.valid });
    return { ok: true, draft: r.draft, content, check };
  }

  async remove(p: Principal, id: string): Promise<boolean> {
    const ok = await this.deps.store.deleteDraft(p.tenant, id);
    if (ok) await this.audit(p, 'draft.deleted', id, {});
    return ok;
  }
}
