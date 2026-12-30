import { describe, expect, it } from 'vitest';
import { clearPin, createUser, setPin, type AdminContext } from '../../src/admin/commands.js';
import { loadConfig } from '../../src/config/env.js';
import { hashPin, issuePin, verifyPin } from '../../src/privacy/pin.js';
import { InMemorySessionRepository } from '../../src/store/memory.js';
import { FailureCounter } from '../../src/voice/rate-limit.js';
import { FakeClock, makeConfig, sequentialIds, TEST_AUTH_TOKEN, TEST_BASE_URL, TEST_ENCRYPTION_KEY } from '../helpers.js';

const A = { tenantId: 'tenant-a' };
const B = { tenantId: 'tenant-b' };
const NOW = new Date('2026-12-30T12:00:00.000Z');

describe('trainee PINs (G13, decision 0010)', () => {
  it('issues 8 random digits and stores only a salted scrypt hash of the last 4', async () => {
    const repo = new InMemorySessionRepository();
    const entry = await issuePin(repo, A, 't-1', NOW);
    expect(entry).toMatch(/^\d{8}$/);
    const stored = await repo.findPinByCode(A, entry.slice(0, 4));
    expect(stored).toMatchObject({ traineeId: 't-1', code: entry.slice(0, 4), params: 'scrypt:N=16384,r=8,p=1,len=32' });
    expect(JSON.stringify(stored)).not.toContain(entry.slice(4));
    // Same PIN, different salt, different hash.
    const [x, y] = [await hashPin('1234'), await hashPin('1234')];
    expect(x.hash).not.toBe(y.hash);
  });

  it('accepts the right entry only, in the right tenant', async () => {
    const repo = new InMemorySessionRepository();
    const entry = await issuePin(repo, A, 't-1', NOW);
    expect(await verifyPin(repo, A, entry)).toBe('t-1');
    expect(await verifyPin(repo, B, entry)).toBeUndefined();
    const wrongPin = `${entry.slice(0, 4)}${String((Number(entry.slice(4)) + 1) % 10_000).padStart(4, '0')}`;
    expect(await verifyPin(repo, A, wrongPin)).toBeUndefined();
    for (const bad of ['', '1234', entry.slice(0, 7), `${entry}1`, `${entry.slice(0, 7)}*`, 'abcdefgh']) {
      expect(await verifyPin(repo, A, bad), bad).toBeUndefined();
    }
  });

  it('a new PIN replaces the old one', async () => {
    const repo = new InMemorySessionRepository();
    const first = await issuePin(repo, A, 't-1', NOW);
    const second = await issuePin(repo, A, 't-1', NOW);
    expect(await verifyPin(repo, A, second)).toBe('t-1');
    if (first.slice(0, 4) !== second.slice(0, 4)) expect(await verifyPin(repo, A, first)).toBeUndefined();
  });
});

describe('PIN admin commands (G13)', () => {
  const ctx = (repo: InMemorySessionRepository): AdminContext => ({ store: repo, tenant: A, now: () => NOW, newId: sequentialIds('cli') });

  it('set-pin for a trainee user without a phone creates a trainee that no number can match, and audits ids only', async () => {
    const repo = new InMemorySessionRepository();
    const a = ctx(repo);
    const { user } = await createUser(a, { role: 'trainee', label: 'judge-1', days: 1 });
    const { traineeId, pin } = await setPin(a, { traineeUserId: user.id });
    expect((await repo.findUser(A, user.id))?.traineeId).toBe(traineeId);
    expect((await repo.findTrainee(A, traineeId))?.callerKey).toMatch(/^nophone-[0-9a-f]{32}$/);
    expect(await verifyPin(repo, A, pin)).toBe(traineeId);
    const audit = await repo.listAudit(A);
    expect(audit.map((e) => e.action)).toEqual(['user.created', 'user.linked_trainee', 'pin.set']);
    expect(JSON.stringify(audit)).not.toContain(pin);
    expect(await clearPin(a, traineeId)).toBe(true);
    expect(await verifyPin(repo, A, pin)).toBeUndefined();
    expect(await clearPin(a, traineeId)).toBe(false);
    expect((await repo.listAudit(A)).map((e) => e.action).at(-1)).toBe('pin.cleared');
  });

  it('refuses unknown trainees and non-trainee users', async () => {
    const repo = new InMemorySessionRepository();
    const a = ctx(repo);
    await expect(setPin(a, { traineeId: 'nobody' })).rejects.toThrow(/unknown trainee/);
    const { user } = await createUser(a, { role: 'trainer', label: 'tr', days: 1 });
    await expect(setPin(a, { traineeUserId: user.id })).rejects.toThrow(/trainee role/);
  });
});

describe('failure counter (G13)', () => {
  it('blocks after the limit within the window, and resets after it', () => {
    const clock = new FakeClock();
    const c = new FailureCounter(10, 3_600_000, clock);
    for (let i = 0; i < 9; i++) c.record('k');
    expect(c.blocked('k')).toBe(false);
    c.record('k');
    expect(c.blocked('k')).toBe(true);
    expect(c.blocked('other')).toBe(false);
    clock.advance(3_600_000);
    expect(c.blocked('k')).toBe(false);
  });
});

describe('call setup config (G6, G13)', () => {
  const base = { PUBLIC_BASE_URL: TEST_BASE_URL, TWILIO_AUTH_TOKEN: TEST_AUTH_TOKEN, TRANSCRIPT_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY };

  it('defaults to PIN entry off and a menu of the default scenario only', () => {
    const c = loadConfig(base);
    expect(c.pinEntryEnabled).toBe(false);
    expect(c.scenarioMenu).toEqual([{ id: 'harbor-freight-ransomware', version: '1.1.0' }]);
  });

  it('parses the menu in key order and rejects bad or duplicate entries', () => {
    const c = makeConfig({ SCENARIO_MENU: 'kestrel-lane-outage-bridge@1.0.0,harbor-freight-ransomware@1.1.0', PIN_ENTRY_ENABLED: 'true' });
    expect(c.scenarioMenu).toEqual([
      { id: 'kestrel-lane-outage-bridge', version: '1.0.0' },
      { id: 'harbor-freight-ransomware', version: '1.1.0' },
    ]);
    expect(c.pinEntryEnabled).toBe(true);
    expect(() => loadConfig({ ...base, SCENARIO_MENU: 'nope' })).toThrow(/SCENARIO_MENU/);
    expect(() => loadConfig({ ...base, SCENARIO_MENU: 'a@1.0.0,a@1.0.0' })).toThrow(/unique/);
    const ten = Array.from({ length: 10 }, (_, i) => `s${String(i)}@1.0.0`).join(',');
    expect(() => loadConfig({ ...base, SCENARIO_MENU: ten })).toThrow(/at most 9/);
  });
});
