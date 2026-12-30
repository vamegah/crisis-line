import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { Store, TenantContext } from '../store/types.js';

/**
 * Encryption of transcript text and session summaries at rest (G9, brief section 6:
 * "encrypted transcript storage"). AES-256-GCM with a random 96-bit IV per value.
 *
 * Stored format: `enc:v1:<keyId>:<iv base64>:<tag base64>:<ciphertext base64>`.
 * The associated data binds each value to its tenant, session and field, so a value copied to
 * another row or tenant fails to decrypt. Key rotation: new values use the active key; older
 * keys stay listed for reading until their data has been purged.
 */
const PREFIX = 'enc:v1:';
const KEY_ID = /^[A-Za-z0-9_-]{1,32}$/;

export class DecryptionError extends Error {
  constructor(reason: string) {
    super(`stored value could not be decrypted: ${reason}`);
    this.name = 'DecryptionError';
  }
}

export interface KeySpec {
  id: string;
  /** Base64 of exactly 32 bytes. */
  base64: string;
}

/** Parses a base64 key; throws if it is not exactly 32 bytes. The value is never echoed. */
export function parseKey(spec: KeySpec): { id: string; key: Buffer } {
  if (!KEY_ID.test(spec.id)) throw new Error('encryption key id must be 1 to 32 letters, digits, - or _');
  const key = Buffer.from(spec.base64, 'base64');
  if (key.length !== 32 || key.toString('base64') !== spec.base64.trim()) throw new Error(`encryption key ${spec.id} must be base64 of exactly 32 bytes`);
  return { id: spec.id, key };
}

export class FieldCipher {
  private readonly keys = new Map<string, Buffer>();
  private readonly activeId: string;

  constructor(active: KeySpec, previous: readonly KeySpec[] = []) {
    const a = parseKey(active);
    this.activeId = a.id;
    this.keys.set(a.id, a.key);
    for (const p of previous) {
      const k = parseKey(p);
      if (this.keys.has(k.id)) throw new Error(`duplicate encryption key id ${k.id}`);
      this.keys.set(k.id, k.key);
    }
  }

  encrypt(plaintext: string, aad: string): string {
    const key = this.keys.get(this.activeId);
    if (!key) throw new Error('active key missing');
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(aad, 'utf8'));
    const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${PREFIX}${this.activeId}:${iv.toString('base64')}:${tag.toString('base64')}:${ct.toString('base64')}`;
  }

  decrypt(stored: string, aad: string): string {
    if (!stored.startsWith(PREFIX)) throw new DecryptionError('not an encrypted value');
    const parts = stored.slice(PREFIX.length).split(':');
    if (parts.length !== 4) throw new DecryptionError('malformed value');
    const [keyId = '', ivB64 = '', tagB64 = '', ctB64 = ''] = parts;
    const key = this.keys.get(keyId);
    if (!key) throw new DecryptionError(`unknown key id ${keyId}`);
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64'));
      decipher.setAAD(Buffer.from(aad, 'utf8'));
      decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
      return Buffer.concat([decipher.update(Buffer.from(ctB64, 'base64')), decipher.final()]).toString('utf8');
    } catch {
      throw new DecryptionError('authentication failed (wrong key, or the value or its row was changed)');
    }
  }
}

const aadFor = (ctx: TenantContext, sessionId: string, field: 'transcript' | 'summary') => `${ctx.tenantId}|${sessionId}|${field}`;

/**
 * Wraps a store so transcript text and summaries are encrypted before they are written and
 * decrypted after they are read. Every other method passes through unchanged. Applied once,
 * where the server is assembled, so all readers and writers go through it.
 */
export function withFieldEncryption<S extends Store>(store: S, cipher: FieldCipher): S {
  const overrides: Partial<Store> = {
    appendTranscript: (ctx, turn) =>
      store.appendTranscript(ctx, { ...turn, text: cipher.encrypt(turn.text, aadFor(ctx, turn.sessionId, 'transcript')) }),
    listTranscript: async (ctx, sessionId) =>
      (await store.listTranscript(ctx, sessionId)).map((t) => ({ ...t, text: cipher.decrypt(t.text, aadFor(ctx, sessionId, 'transcript')) })),
    saveSummary: (ctx, s) => store.saveSummary(ctx, { ...s, summary: cipher.encrypt(s.summary, aadFor(ctx, s.sessionId, 'summary')) }),
    getSummary: async (ctx, sessionId) => {
      const s = await store.getSummary(ctx, sessionId);
      return s ? { ...s, summary: cipher.decrypt(s.summary, aadFor(ctx, sessionId, 'summary')) } : undefined;
    },
  };
  return new Proxy(store, {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && prop in overrides) return overrides[prop as keyof Store];
      const value: unknown = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
}

/** For the admin CLI: a new random key, base64. */
export function generateKey(): string {
  return randomBytes(32).toString('base64');
}
