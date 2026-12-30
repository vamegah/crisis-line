import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { classifyConsentDigit, classifyConsentSpeech } from '../../src/consent/consent.js';
import { buildSessionSummary } from '../../src/memory/summary.js';
import { redact } from '../../src/privacy/redact.js';
import { RetentionService } from '../../src/privacy/retention.js';
import { callerKey } from '../../src/privacy/trainee-key.js';
import { initialState, stateHash } from '../../src/scenarios/engine.js';
import { SqliteStore } from '../../src/store/sqlite.js';
import type { Store } from '../../src/store/types.js';
import { CONSENT_DECLINED_MESSAGE, CONSENT_GRANTED_MESSAGE, CONSENT_REPEAT_MESSAGE } from '../../src/safety/notices.js';
import { demoScenario, FakeTimers, makeStack, testCallSid, waitFor } from '../helpers.js';

const T = { tenantId: 'tenant-a' };
const DAY = 24 * 60 * 60 * 1000;

describe('redaction before persistence (P5.5, AC7.8)', () => {
  it.each([
    ['email me at jordan.lee@example.test', 'email me at [email]', 'email'],
    ['call +1 (206) 555-0142 now', 'call [phone] now', 'phone'],
    ['my badge is 99231', 'my badge is [number]', 'number'],
    ['My name is Jordan Lee.', 'My name is [name].', 'name'],
    ["Hi, I'm Jordan from legal.", "Hi, I'm [name] from legal.", 'name'],
    ['call me jordan', 'call me [name]', 'name'],
  ] as const)('redacts %s', (input, output, category) => {
    const r = redact(input);
    expect(r.text).toBe(output);
    expect(r.counts[category]).toBe(1);
  });

  it.each(["I'm worried about the deadline.", 'I am sorry.', 'This is not a negotiation.', 'Two million, in 48 hours.', 'We need $2,000,000.'])(
    'leaves ordinary speech alone: %s',
    (input) => {
      expect(redact(input).text).toBe(input);
    },
  );
});

describe('pseudonymous trainee key (P5.7)', () => {
  const secret = 'x'.repeat(32);
  it('is stable for one number, differs by secret, and hides the number', () => {
    const a = callerKey(secret, '+12065550142');
    expect(a).toBe(callerKey(secret, '+1 206 555 0142'));
    expect(a).not.toBe(callerKey('y'.repeat(32), '+12065550142'));
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).not.toContain('5550142');
  });
  it.each(['client:alice', 'anonymous', '', '+123'])('gives no key for %s', (from) => {
    expect(callerKey(secret, from)).toBeUndefined();
  });
});

describe('consent answers (P5.4)', () => {
  it.each([
    ['I agree', 'granted'],
    ['yes', 'granted'],
    ['Okay, sure.', 'granted'],
    ['No.', 'declined'],
    ['I do not agree', 'declined'],
    ["don't record this", 'declined'],
    ['what?', 'unclear'],
    ['', 'unclear'],
  ] as const)('"%s" is %s', (text, answer) => {
    expect(classifyConsentSpeech(text)).toBe(answer);
  });
  it('maps digits 1 and 2 only', () => {
    expect(['1', '2', '3', '*'].map(classifyConsentDigit)).toEqual(['granted', 'declined', 'unclear', 'unclear']);
  });
});

async function stackWithCall(opts: Parameters<typeof makeStack>[0] = {}, traineeId?: string, n = 1) {
  const stack = makeStack(opts);
  const session = await stack.sessions.registerCall(T, testCallSid(n), traineeId === undefined ? {} : { traineeId });
  await stack.sessions.attachConnection(T, { callSid: testCallSid(n), relaySessionId: `VX${String(n)}`, reconnect: false });
  return { ...stack, session };
}

describe('ConsentService (P5.4, AC2.5)', () => {
  it('records the decision, updates the session and writes an audit entry with ids only', async () => {
    const s = await stackWithCall({}, 'trainee-1');
    const r = await s.consent.respond(T, s.session.id, { method: 'dtmf', answer: 'granted' });
    expect(r).toEqual({ status: 'granted', message: CONSENT_GRANTED_MESSAGE });
    expect((await s.repo.findById(T, s.session.id))?.consentStatus).toBe('granted');
    const [entry] = await s.repo.listAudit(T);
    expect(entry).toMatchObject({
      actor: 'trainee:trainee-1',
      action: 'consent.granted',
      target: `session:${s.session.id}`,
      correlationId: s.session.correlationId,
    });
    expect(JSON.parse(entry?.details ?? '{}')).toEqual({ kind: 'transcript', method: 'dtmf' });
  });

  it('ignores later answers once decided', async () => {
    const s = await stackWithCall();
    await s.consent.respond(T, s.session.id, { method: 'voice', answer: 'declined' });
    expect(await s.consent.respond(T, s.session.id, { method: 'dtmf', answer: 'granted' })).toEqual({ status: 'declined', message: undefined });
    expect(await s.repo.listConsents(T, s.session.id)).toHaveLength(1);
  });

  it('repeats the question for an unclear answer', async () => {
    const s = await stackWithCall();
    expect(await s.consent.respond(T, s.session.id, { method: 'voice', answer: 'unclear' })).toEqual({
      status: 'pending',
      message: CONSENT_REPEAT_MESSAGE,
    });
    expect((await s.consent.respond(T, s.session.id, { method: 'voice', answer: 'declined' })).message).toBe(CONSENT_DECLINED_MESSAGE);
  });
});

describe('transcript persistence (P5.1, AC2.5, AC7.1)', () => {
  it('stores nothing while consent is pending or declined', async () => {
    const s = await stackWithCall();
    s.model.reply({ speech: 'Talk.' });
    await s.dialogue.handleTurn(T, s.session, 'Hello, my name is Jordan.');
    expect(await s.repo.listTranscript(T, s.session.id)).toEqual([]);
    await s.consent.respond(T, s.session.id, { method: 'voice', answer: 'declined' });
    await s.dialogue.handleTurn(T, s.session, 'Hello again.');
    expect(await s.repo.listTranscript(T, s.session.id)).toEqual([]);
  });

  it('stores redacted turns with engine turn ids after consent, including handoff turns', async () => {
    const s = await stackWithCall();
    await s.consent.respond(T, s.session.id, { method: 'dtmf', answer: 'granted' });
    s.model.reply({ speech: 'Talk.' });
    await s.dialogue.handleTurn(T, s.session, 'Hello, I am Jordan.');
    s.model.reply({ speech: 'Go on.', observations: [{ signal: 'acknowledged-emotion', quote: 'i hear you' }] });
    await s.dialogue.handleTurn(T, s.session, 'I hear you.');
    const h = await s.dialogue.handleTurn(T, s.session, 'Can I speak to your boss?');
    if (!h.handoff) throw new Error('expected handoff');
    await s.sessions.beginHandoff(T, s.session.id, h.handoff.handoffId);
    await s.handoffs.onConnectEnded(T, { callSid: testCallSid(1), sessionStatus: 'ended', handoffData: h.handoff.handoffData });

    const turns = await s.repo.listTranscript(T, s.session.id);
    expect(turns.map((t) => `${t.turnId}:${t.speaker}:${t.characterId ?? ''}`)).toEqual([
      'T1:trainee:',
      'N2:npc:mara-voss',
      'T3:trainee:',
      'N4:npc:mara-voss',
      'T5:trainee:',
      'N7:npc:mara-voss',
      'G8:npc:dale-pruitt',
    ]);
    expect(turns[0]?.text).toBe('Hello, I am [name].');
    // Every T/N id is a turn the engine counted.
    const events = await s.repo.listScenarioEvents(T, s.session.id);
    const counted = events.flatMap((e) => (JSON.parse(e.records) as { kind: string; turnId?: string }[]).filter((r) => r.kind === 'turn_counted').map((r) => r.turnId));
    for (const t of turns.filter((x) => !x.turnId.startsWith('G'))) expect(counted).toContain(t.turnId);
  });

  it('a transcript write failure does not break the turn', async () => {
    const s = await stackWithCall();
    await s.consent.respond(T, s.session.id, { method: 'dtmf', answer: 'granted' });
    const original = s.repo.appendTranscript.bind(s.repo);
    s.repo.appendTranscript = () => Promise.reject(new Error('disk full'));
    s.model.reply({ speech: 'Talk.' });
    expect((await s.dialogue.handleTurn(T, s.session, 'Hello.')).speech).toBe('Talk.');
    s.repo.appendTranscript = original;
    expect(s.sink.text).toContain('transcript write failed');
  });
});

describe('session summaries for long sessions (P5.3)', () => {
  it('is deterministic and lists only disclosed facts', () => {
    const def = demoScenario();
    const s = { ...initialState(def), disclosedFacts: ['stolen-data-scope'] };
    const a = buildSessionSummary(def, s);
    expect(a).toBe(buildSessionSummary(def, s));
    expect(a).toContain(def.facts.find((f) => f.id === 'stolen-data-scope')?.text);
    for (const f of def.facts.filter((x) => x.visibility === 'hidden' && x.id !== 'stolen-data-scope')) expect(a).not.toContain(f.text);
  });

  it('adds the summary to the prompt once turns fall out of memory and stores it with consent', async () => {
    const s = await stackWithCall({ memoryTurns: 4 });
    await s.consent.respond(T, s.session.id, { method: 'dtmf', answer: 'granted' });
    for (let i = 0; i < 2; i++) await s.dialogue.handleTurn(T, s.session, `Turn ${String(i)}.`);
    expect(s.model.inputs.at(-1)?.system).not.toContain('SUMMARY OF THE CALL');
    await s.dialogue.handleTurn(T, s.session, 'Turn 2.');
    await s.dialogue.handleTurn(T, s.session, 'Turn 3.');
    expect(s.model.inputs.at(-1)?.system).toContain('SUMMARY OF THE CALL SO FAR');
    expect((await s.repo.getSummary(T, s.session.id))?.summary).toContain('Stage:');
  });
});

describe('resume after a restart (P5.2, AC7.2)', () => {
  let dir: string | undefined;
  const stores: SqliteStore[] = [];
  afterEach(() => {
    for (const st of stores.splice(0)) st.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it('rebuilds the same state hash and the consented history from the database', async () => {
    dir = mkdtempSync(join(tmpdir(), 'crisisline-resume-'));
    const path = join(dir, 'db.sqlite');
    const first = new SqliteStore(path);
    stores.push(first);
    const a = await stackWithCall({ repo: first });
    await a.consent.respond(T, a.session.id, { method: 'dtmf', answer: 'granted' });
    a.model.reply({ speech: 'Two million.' });
    await a.dialogue.handleTurn(T, a.session, 'What do you want?');
    const before = stateHash((await a.scenarios.load(T, a.session)).state);
    first.close();

    // A new process: new store handle, new services, empty memory.
    const second = new SqliteStore(path);
    stores.push(second);
    const b = makeStack({ repo: second });
    const session = await b.sessions.findById(T, a.session.id);
    if (!session) throw new Error('session lost');
    expect(stateHash((await b.scenarios.load(T, session)).state)).toBe(before);
    await b.dialogue.handleTurn(T, session, 'How did you get in?');
    expect(b.model.inputs[0]?.messages).toEqual([
      { role: 'user', content: 'What do you want?' },
      { role: 'assistant', content: 'Two million.' },
      { role: 'user', content: 'How did you get in?' },
    ]);
  });
});

describe('cross-session memory is off (AC7.6)', () => {
  it("a trainee's second call starts without the first call's history", async () => {
    const s = await stackWithCall({}, 'trainee-1');
    await s.consent.respond(T, s.session.id, { method: 'dtmf', answer: 'granted' });
    s.model.reply({ speech: 'First call line.' });
    await s.dialogue.handleTurn(T, s.session, 'First call words.');
    await s.sessions.end(T, s.session.id, 'done');

    const second = await s.sessions.registerCall(T, testCallSid(2), { traineeId: 'trainee-1' });
    await s.dialogue.handleTurn(T, second, 'Second call words.');
    expect(s.model.inputs.at(-1)?.messages).toEqual([{ role: 'user', content: 'Second call words.' }]);
    expect(s.model.inputs.at(-1)?.system).not.toContain('First call');
  });
});

describe('retention purge (P5.6, AC7.4)', () => {
  function retention(repo: Store, s: ReturnType<typeof makeStack>) {
    return new RetentionService({
      repo,
      clock: s.clock,
      logger: s.logger,
      policyFor: (ctx) => (ctx.tenantId === T.tenantId ? { transcriptDays: 30, auditDays: 90, scoreDays: 365 } : undefined),
    });
  }

  it('deletes transcripts after 30 days and audit entries after 90, and audits each run', async () => {
    const s = await stackWithCall();
    await s.consent.respond(T, s.session.id, { method: 'dtmf', answer: 'granted' });
    await s.dialogue.handleTurn(T, s.session, 'Hello.');
    const svc = retention(s.repo, s);

    s.clock.advance(29 * DAY);
    expect(await svc.purge(T)).toEqual({ transcriptTurns: 0, summaries: 0, auditEntries: 0, scores: 0 });
    s.clock.advance(2 * DAY);
    expect(await svc.purge(T)).toEqual({ transcriptTurns: 2, summaries: 0, auditEntries: 0, scores: 0 });
    expect(await s.repo.listTranscript(T, s.session.id)).toEqual([]);
    // Scenario events have no speech and are kept.
    expect((await s.repo.listScenarioEvents(T, s.session.id)).length).toBeGreaterThan(0);

    // Day 91: only the day-0 consent entry is older than 90 days.
    s.clock.advance(60 * DAY);
    const counts = await svc.purge(T);
    expect(counts?.auditEntries).toBe(1);
    const audit = await s.repo.listAudit(T);
    expect(audit.map((a) => a.action)).toEqual(['retention.purge', 'retention.purge', 'retention.purge']);
    expect(audit.map((a) => a.seq)).toEqual([2, 3, 4]); // numbering continues after a purge
    expect(JSON.parse(audit.at(-1)?.details ?? '{}')).toMatchObject({ auditEntries: 1, transcriptDays: 30, auditDays: 90 });
  });

  it('skips tenants without a policy and never touches another tenant', async () => {
    const s = await stackWithCall();
    const B = { tenantId: 'tenant-b' };
    await s.repo.appendAudit(B, { actor: 'x', action: 'a', target: 't', details: '{}', correlationId: undefined, at: '2000-01-01T00:00:00.000Z' });
    const svc = retention(s.repo, s);
    expect(await svc.purge(B)).toBeUndefined();
    await svc.purge(T);
    expect(await s.repo.listAudit(B)).toHaveLength(1);
  });

  it('runs on a schedule until stopped', async () => {
    const s = makeStack();
    const timers = new FakeTimers();
    const stop = retention(s.repo, s).schedule(T, timers, 1000);
    await waitFor(async () => (await s.repo.listAudit(T)).length === 1);
    await waitFor(() => timers.pending.size === 1);
    timers.runAll();
    await waitFor(async () => (await s.repo.listAudit(T)).length === 2);
    await waitFor(() => timers.pending.size === 1);
    stop();
    expect(timers.pending.size).toBe(0);
  });
});

describe('trainee deletion (P5.7, AC7.5)', () => {
  it("removes the trainee's sessions and transcripts, keeps others, and audits without personal content", async () => {
    const s = makeStack();
    const t1 = await s.repo.getOrCreateTrainee(T, { callerKey: 'k1', newId: 'trainee-1', now: s.clock.now().toISOString() });
    await s.repo.getOrCreateTrainee(T, { callerKey: 'k2', newId: 'trainee-2', now: s.clock.now().toISOString() });
    const ids: string[] = [];
    for (const [n, trainee] of [[1, 'trainee-1'], [2, 'trainee-1'], [3, 'trainee-2']] as const) {
      const session = await s.sessions.registerCall(T, testCallSid(n), { traineeId: trainee });
      await s.sessions.attachConnection(T, { callSid: testCallSid(n), relaySessionId: `VX${String(n)}`, reconnect: false });
      await s.consent.respond(T, session.id, { method: 'dtmf', answer: 'granted' });
      await s.dialogue.handleTurn(T, session, 'My name is Jordan.');
      await s.sessions.end(T, session.id, 'done');
      ids.push(session.id);
    }
    const svc = new RetentionService({ repo: s.repo, clock: s.clock, logger: s.logger, policyFor: () => undefined });
    const r = await svc.deleteTrainee(T, t1.id, 'admin:test');
    expect(r).toEqual({ deleted: true, counts: { sessions: 2, transcriptTurns: 4, consents: 2, scores: 0 } });
    for (const id of ids.slice(0, 2)) {
      expect(await s.repo.findById(T, id)).toBeUndefined();
      expect(await s.repo.listTranscript(T, id)).toEqual([]);
      expect(await s.repo.listScenarioEvents(T, id)).toEqual([]);
    }
    expect(await s.repo.findTrainee(T, t1.id)).toBeUndefined();
    expect(await s.repo.listTranscript(T, ids[2] ?? '')).toHaveLength(2);
    const entry = (await s.repo.listAudit(T)).at(-1);
    expect(entry).toMatchObject({ actor: 'admin:test', action: 'trainee.deleted', target: 'trainee:trainee-1' });
    expect(JSON.stringify(entry)).not.toMatch(/Jordan|k1/);
  });

  it('refuses while a session is live and reports unknown trainees', async () => {
    const s = makeStack();
    await s.repo.getOrCreateTrainee(T, { callerKey: 'k1', newId: 'trainee-1', now: s.clock.now().toISOString() });
    await s.sessions.registerCall(T, testCallSid(1), { traineeId: 'trainee-1' });
    const svc = new RetentionService({ repo: s.repo, clock: s.clock, logger: s.logger, policyFor: () => undefined });
    expect(await svc.deleteTrainee(T, 'trainee-1', 'admin:test')).toEqual({ deleted: false, reason: 'active_session' });
    expect(await svc.deleteTrainee(T, 'nobody', 'admin:test')).toEqual({ deleted: false, reason: 'not_found' });
    expect(await svc.deleteTrainee({ tenantId: 'tenant-b' }, 'trainee-1', 'admin:test')).toEqual({ deleted: false, reason: 'not_found' });
  });
});
