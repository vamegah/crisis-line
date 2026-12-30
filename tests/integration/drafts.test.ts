import { afterEach, describe, expect, it } from 'vitest';
import { createUser, type AdminContext } from '../../src/admin/commands.js';
import type { Role } from '../../src/store/types.js';
import { sequentialIds } from '../helpers.js';
import { startHarness, TENANT, type Harness } from './harness.js';

/** G11 drafts API (decision 0012): roles, tenant scope, revisions, checks, audit. */
let current: Harness | undefined;
afterEach(async () => {
  await current?.built.app.close();
  current = undefined;
});

const OTHER = { tenantId: 'other-tenant' };

interface ApiBody {
  draft: { id: string; revision: number; content: { scenario: Record<string, unknown>; personas: { id: string }[] } };
  check: { valid: boolean; issues: string[] };
  drafts: { scenarioId: string; scenarioVersion: string }[];
  scenarios: { id: string }[];
  issues?: string[];
}

async function world() {
  const h = await startHarness({ DASHBOARD_RATE_LIMIT_PER_MINUTE: '1000' });
  current = h;
  const ids = sequentialIds('adm');
  const mk = async (role: Role, tenant = TENANT) =>
    (await createUser({ store: h.repo, tenant, now: () => new Date(), newId: ids } satisfies AdminContext, { role, label: `${role}-${tenant.tenantId}`, days: 1 })).token;
  const tokens = {
    author: await mk('scenario_author'),
    admin: await mk('tenant_admin'),
    trainer: await mk('trainer'),
    trainee: await mk('trainee'),
    otherAuthor: await mk('scenario_author', OTHER),
  };
  const call = async (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, token: string, payload?: unknown) => {
    const res = await h.built.app.inject({
      method,
      url,
      headers: { authorization: `Bearer ${token}`, ...(payload === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(payload === undefined ? {} : { payload: JSON.stringify(payload) }),
    });
    // The union of response shapes these tests read; each test reads only the fields its route returns.
    return { status: res.statusCode, body: res.json<ApiBody>() };
  };
  return { h, tokens, call };
}

describe('drafts API (G11)', () => {
  it('only Scenario Authors and Tenant Admins can read or write drafts', async () => {
    const w = await world();
    for (const t of [w.tokens.trainer, w.tokens.trainee]) {
      expect((await w.call('GET', '/api/drafts', t)).status).toBe(403);
      expect((await w.call('POST', '/api/drafts', t, { template: 'blank' })).status).toBe(403);
    }
    expect((await w.call('POST', '/api/drafts', w.tokens.author, { template: 'blank' })).status).toBe(201);
    expect((await w.call('GET', '/api/drafts', w.tokens.admin)).body.drafts).toHaveLength(1);
  });

  it('creates from a template or a published version, and refuses an unpublished source', async () => {
    const w = await world();
    const blank = await w.call('POST', '/api/drafts', w.tokens.author, { template: 'blank' });
    expect(blank.body.check).toMatchObject({ valid: true, issues: [] });
    expect(blank.body.draft.revision).toBe(1);
    const copy = await w.call('POST', '/api/drafts', w.tokens.author, { from: 'cobalt-ridge-billing-dispute@1.0.0', version: '1.1.0' });
    expect(copy.status).toBe(201);
    expect(copy.body.check.valid).toBe(true);
    expect(copy.body.draft.content.personas.map((p: { id: string }) => p.id)).toEqual(['renee-holloway', 'gus-ferreira']);
    const nope = await w.call('POST', '/api/drafts', w.tokens.author, { from: 'nope@1.0.0', version: '1.1.0' });
    expect(nope.status).toBe(400);
    const list = await w.call('GET', '/api/drafts', w.tokens.author);
    expect(list.body.drafts.map((d: { scenarioId: string; scenarioVersion: string }) => `${d.scenarioId}@${d.scenarioVersion}`).sort()).toEqual([
      'cobalt-ridge-billing-dispute@1.1.0',
      'new-scenario@1.0.0',
    ]);
  });

  it('saves drafts with problems, reports them by path, and refuses a stale revision', async () => {
    const w = await world();
    const created = await w.call('POST', '/api/drafts', w.tokens.author, { template: 'blank' });
    const id = created.body.draft.id;
    const content = created.body.draft.content as { scenario: Record<string, unknown>; personas: unknown[] };
    const broken = { ...content, scenario: { ...content.scenario, initialStage: 'nowhere' } };
    const saved = await w.call('PUT', `/api/drafts/${id}`, w.tokens.author, { revision: 1, content: broken });
    expect(saved.status).toBe(200);
    expect(saved.body.draft.revision).toBe(2);
    expect(saved.body.check.valid).toBe(false);
    expect(saved.body.check.issues).toContain('scenario: initialStage: unknown stage "nowhere"');
    // Another author still on revision 1 cannot overwrite.
    const stale = await w.call('PUT', `/api/drafts/${id}`, w.tokens.admin, { revision: 1, content });
    expect(stale.status).toBe(409);
    expect((await w.call('GET', `/api/drafts/${id}`, w.tokens.admin)).body.draft.content.scenario.initialStage).toBe('nowhere');
    expect((await w.call('PUT', `/api/drafts/${id}`, w.tokens.author, { revision: 2, content: { scenario: {} } })).status).toBe(400);
  });

  it('keeps drafts inside their tenant', async () => {
    const w = await world();
    const id = (await w.call('POST', '/api/drafts', w.tokens.author, { template: 'blank' })).body.draft.id;
    expect((await w.call('GET', `/api/drafts/${id}`, w.tokens.otherAuthor)).status).toBe(404);
    expect((await w.call('PUT', `/api/drafts/${id}`, w.tokens.otherAuthor, { revision: 1, content: { scenario: {}, personas: [] } })).status).toBe(404);
    expect((await w.call('DELETE', `/api/drafts/${id}`, w.tokens.otherAuthor)).status).toBe(404);
    expect((await w.call('GET', '/api/drafts', w.tokens.otherAuthor)).body.drafts).toEqual([]);
    expect((await w.call('DELETE', `/api/drafts/${id}`, w.tokens.author)).status).toBe(200);
    expect((await w.call('GET', `/api/drafts/${id}`, w.tokens.author)).status).toBe(404);
  });

  it('limits the body size and audits ids and revisions only', async () => {
    const w = await world();
    const created = await w.call('POST', '/api/drafts', w.tokens.author, { template: 'blank' });
    const id = created.body.draft.id;
    const content = created.body.draft.content as { scenario: Record<string, unknown>; personas: unknown[] };
    const huge = { ...content, scenario: { ...content.scenario, summary: 'x'.repeat(300 * 1024) } };
    expect((await w.call('PUT', `/api/drafts/${id}`, w.tokens.author, { revision: 1, content: huge })).status).toBe(413);
    await w.call('PUT', `/api/drafts/${id}`, w.tokens.author, { revision: 1, content: { ...content, scenario: { ...content.scenario, title: 'Secret plot twist title' } } });
    await w.call('DELETE', `/api/drafts/${id}`, w.tokens.author);
    const audit = (await w.h.repo.listAudit(TENANT)).filter((e) => e.action.startsWith('draft.'));
    expect(audit.map((e) => e.action)).toEqual(['draft.created', 'draft.updated', 'draft.deleted']);
    expect(JSON.stringify(audit)).not.toContain('Secret plot twist');
  });

  it('a draft never reaches calls: the server keeps using published content only', async () => {
    const w = await world();
    await w.call('POST', '/api/drafts', w.tokens.author, { template: 'blank' });
    const list = await w.call('GET', '/api/scenarios', w.tokens.author);
    expect(list.body.scenarios.map((s: { id: string }) => s.id)).not.toContain('new-scenario');
  });
});
