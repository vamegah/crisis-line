import { afterEach, describe, expect, it } from 'vitest';
import { DecryptionError, FieldCipher, generateKey, parseKey, withFieldEncryption } from '../../src/privacy/encryption.js';
import { SqliteStore } from '../../src/store/sqlite.js';

const A = { tenantId: 'tenant-a' };
const B = { tenantId: 'tenant-b' };
const NOW = '2026-12-29T12:00:00.000Z';
const k1 = { id: 'k1', base64: generateKey() };
const k2 = { id: 'k2', base64: generateKey() };

const stores: SqliteStore[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
});

describe('field cipher (G9)', () => {
  it('round-trips, uses a fresh IV each time, and names the key', () => {
    const c = new FieldCipher(k1);
    const a = c.encrypt('My name is [name].', 'aad');
    const b = c.encrypt('My name is [name].', 'aad');
    expect(a).not.toBe(b);
    expect(a.startsWith('enc:v1:k1:')).toBe(true);
    expect(a).not.toContain('name');
    expect(c.decrypt(a, 'aad')).toBe('My name is [name].');
  });

  it('rejects wrong associated data, tampering, unknown keys and plain text', () => {
    const c = new FieldCipher(k1);
    const v = c.encrypt('secret words', 'tenant-a|s1|transcript');
    expect(() => c.decrypt(v, 'tenant-a|s2|transcript')).toThrow(DecryptionError);
    const parts = v.split(':');
    const ct = Buffer.from(parts[5] ?? '', 'base64');
    ct[0] = (ct[0] ?? 0) ^ 1;
    parts[5] = ct.toString('base64');
    expect(() => c.decrypt(parts.join(':'), 'tenant-a|s1|transcript')).toThrow(/authentication failed/);
    expect(() => new FieldCipher(k2).decrypt(v, 'tenant-a|s1|transcript')).toThrow(/unknown key id k1/);
    expect(() => c.decrypt('plain text', 'x')).toThrow(/not an encrypted value/);
  });

  it('rotates: new values use the active key, older values still read with a previous key', () => {
    const old = new FieldCipher(k1).encrypt('before rotation', 'x');
    const rotated = new FieldCipher(k2, [k1]);
    expect(rotated.decrypt(old, 'x')).toBe('before rotation');
    expect(rotated.encrypt('after', 'x').startsWith('enc:v1:k2:')).toBe(true);
  });

  it('accepts only base64 of exactly 32 bytes and never echoes the key', () => {
    const bad = Buffer.from('short').toString('base64');
    expect(() => parseKey({ id: 'k1', base64: bad })).toThrow(/exactly 32 bytes/);
    try {
      parseKey({ id: 'k1', base64: bad });
    } catch (e) {
      expect(String(e)).not.toContain(bad);
    }
    expect(() => parseKey({ id: 'bad id!', base64: k1.base64 })).toThrow(/key id/);
    expect(() => new FieldCipher(k1, [k1])).toThrow(/duplicate/);
  });
});

describe('encrypted store wrapper over SQLite (G9)', () => {
  function setup() {
    const raw = new SqliteStore(':memory:');
    stores.push(raw);
    return { raw, store: withFieldEncryption(raw, new FieldCipher(k1)) };
  }

  it('stores ciphertext and returns plain text through the wrapper; other methods pass through', async () => {
    const { raw, store } = setup();
    await store.appendTranscript(A, { sessionId: 's1', turnId: 'T1', speaker: 'trainee', characterId: undefined, text: 'Hello there.', at: NOW });
    await store.saveSummary(A, { sessionId: 's1', summary: 'Stage: rapport-building.', at: NOW });
    const rawTurns = await raw.listTranscript(A, 's1');
    expect(rawTurns[0]?.text.startsWith('enc:v1:k1:')).toBe(true);
    expect(JSON.stringify(rawTurns)).not.toContain('Hello there');
    expect((await raw.getSummary(A, 's1'))?.summary).not.toContain('rapport');
    expect((await store.listTranscript(A, 's1'))[0]?.text).toBe('Hello there.');
    expect((await store.getSummary(A, 's1'))?.summary).toBe('Stage: rapport-building.');
    await expect(store.ping()).resolves.toBeUndefined();
    expect(await store.listTranscript(B, 's1')).toEqual([]);
  });

  it('a value copied into another session or tenant does not decrypt', async () => {
    const { raw, store } = setup();
    await store.appendTranscript(A, { sessionId: 's1', turnId: 'T1', speaker: 'trainee', characterId: undefined, text: 'private', at: NOW });
    const [stolen] = await raw.listTranscript(A, 's1');
    if (!stolen) throw new Error('missing');
    await raw.appendTranscript(A, { ...stolen, sessionId: 's2' });
    await raw.appendTranscript(B, { ...stolen });
    await expect(store.listTranscript(A, 's2')).rejects.toThrow(DecryptionError);
    await expect(store.listTranscript(B, 's1')).rejects.toThrow(DecryptionError);
  });
});
