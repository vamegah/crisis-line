import { afterEach, describe, expect, it } from 'vitest';
import { addToCohort, createUser, type AdminContext } from '../../src/admin/commands.js';
import { loadConfig } from '../../src/config/env.js';
import { sequentialIds, TEST_AUTH_TOKEN, TEST_BASE_URL, TEST_ENCRYPTION_KEY, testCallSid } from '../helpers.js';
import { postSigned, startHarness, TENANT, voiceBody, type Harness } from './harness.js';

/** Decision 0008: optional automatic cohort enrollment for judging. */
let current: Harness | undefined;
afterEach(async () => {
  await current?.built.app.close();
  current = undefined;
});

const JUDGE_A = '+12065550121';
const JUDGE_B = '+12065550122';

async function judgesSetup(h: Harness) {
  await h.repo.createCohort(TENANT, { id: 'cohort-judges', name: 'Judges', createdAt: new Date().toISOString() });
  const a: AdminContext = { store: h.repo, tenant: TENANT, now: () => new Date(), newId: sequentialIds('j') };
  const judge = await createUser(a, { role: 'trainer', label: 'judges', days: 1 });
  await addToCohort(a, { cohortId: 'cohort-judges', trainerUserId: judge.user.id });
  return judge.token;
}

async function visibleSessions(h: Harness, token: string): Promise<string[]> {
  const res = await h.built.app.inject({ method: 'GET', url: '/api/sessions', headers: { authorization: `Bearer ${token}` } });
  return res.json<{ sessions: { id: string }[] }>().sessions.map((s) => s.id).sort();
}

describe('automatic cohort enrollment (decision 0008)', () => {
  it('puts every caller into the cohort, once, so the judges token sees each call right away', async () => {
    const h = await startHarness({ AUTO_ENROLL_COHORT_ID: 'cohort-judges', MAX_CONCURRENT_CALLS_PER_CALLER: '5' });
    current = h;
    const token = await judgesSetup(h);
    await postSigned(h, '/voice', voiceBody(testCallSid(1), JUDGE_A));
    await postSigned(h, '/voice', voiceBody(testCallSid(2), JUDGE_B));
    await postSigned(h, '/voice', voiceBody(testCallSid(3), JUDGE_A)); // same judge calls again
    const ids = await Promise.all([1, 2, 3].map(async (n) => (await h.repo.findByCallSid(TENANT, testCallSid(n)))?.id ?? ''));
    expect(await visibleSessions(h, token)).toEqual([...ids].sort());
    const trainees = (await h.repo.listCohortMembers(TENANT, 'cohort-judges')).filter((m) => m.kind === 'trainee');
    expect(trainees).toHaveLength(2);
    const audit = (await h.repo.listAudit(TENANT)).filter((e) => e.actor === 'system:auto-enroll');
    expect(audit).toHaveLength(2);
    expect(JSON.stringify(audit)).not.toContain('555012');
  });

  it('is off by default: the judges token sees no calls', async () => {
    const h = await startHarness();
    current = h;
    const token = await judgesSetup(h);
    await postSigned(h, '/voice', voiceBody(testCallSid(1), JUDGE_A));
    expect(await visibleSessions(h, token)).toEqual([]);
  });

  it('a missing cohort never blocks the call', async () => {
    const h = await startHarness({ AUTO_ENROLL_COHORT_ID: 'cohort-missing' });
    current = h;
    const res = await postSigned(h, '/voice', voiceBody(testCallSid(1), JUDGE_A));
    expect(res.body).toContain('<ConversationRelay');
    expect(h.sink.text).toContain('auto-enroll into cohort failed');
  });

  it('requires the trainee key secret', () => {
    expect(() =>
      loadConfig({
        PUBLIC_BASE_URL: TEST_BASE_URL,
        TWILIO_AUTH_TOKEN: TEST_AUTH_TOKEN,
        TRANSCRIPT_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
        AUTO_ENROLL_COHORT_ID: 'cohort-judges',
      }),
    ).toThrow(
      /AUTO_ENROLL_COHORT_ID requires TRAINEE_KEY_SECRET/,
    );
  });
});
