import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * Key-management adapter used for envelope encryption. Production binds an AWS KMS
 * implementation (HIPAA-eligible); local development and tests use `LocalKeyManagementService`.
 */
export interface KeyManagementService {
  /** Returns a fresh 256-bit data key, both in plaintext and wrapped by the master key. */
  generateDataKey(): Promise<{ keyId: string; plaintext: Buffer; wrapped: Buffer }>;
  /** Unwraps a data key previously produced by `generateDataKey`. */
  unwrapDataKey(keyId: string, wrapped: Buffer): Promise<Buffer>;
}

/**
 * Local master-key KMS. Supports several master keys so keys can be rotated: new data keys are
 * wrapped with `activeKeyId`, old ciphertexts still decrypt with their original key.
 */
export class LocalKeyManagementService implements KeyManagementService {
  private readonly keys: Map<string, Buffer>;

  constructor(
    masterKeys: Record<string, Buffer>,
    private readonly activeKeyId: string,
  ) {
    this.keys = new Map(Object.entries(masterKeys));
    for (const [id, key] of this.keys) {
      if (key.length !== 32) throw new Error(`Master key ${id} must be 32 bytes`);
    }
    if (!this.keys.has(activeKeyId)) throw new Error(`Active master key ${activeKeyId} not configured`);
  }

  /** Parses `id1:base64key,id2:base64key` (env var format). The first entry is the active key. */
  static fromEnv(spec: string): LocalKeyManagementService {
    const entries = spec
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((pair) => {
        const idx = pair.indexOf(":");
        // A bare base64 key (no id) is accepted as key "k1", for platforms that generate secrets.
        if (idx === -1) return ["k1", Buffer.from(pair, "base64")] as const;
        if (idx === 0) throw new Error("Invalid master key spec; expected id:base64");
        return [pair.slice(0, idx), Buffer.from(pair.slice(idx + 1), "base64")] as const;
      });
    if (entries.length === 0) throw new Error("No master keys configured");
    return new LocalKeyManagementService(Object.fromEntries(entries), entries[0]![0]);
  }

  async generateDataKey() {
    const plaintext = randomBytes(32);
    return {
      keyId: this.activeKeyId,
      plaintext,
      wrapped: aesGcmSeal(this.master(this.activeKeyId), plaintext, Buffer.from(this.activeKeyId)),
    };
  }

  async unwrapDataKey(keyId: string, wrapped: Buffer) {
    return aesGcmOpen(this.master(keyId), wrapped, Buffer.from(keyId));
  }

  private master(keyId: string): Buffer {
    const key = this.keys.get(keyId);
    if (!key) throw new Error(`Unknown master key id ${keyId}`);
    return key;
  }
}

/** AES-256-GCM: returns iv(12) | tag(16) | ciphertext. */
export function aesGcmSeal(key: Buffer, plaintext: Buffer, aad: Buffer): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(aad);
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ct]);
}

export function aesGcmOpen(key: Buffer, sealed: Buffer, aad: Buffer): Buffer {
  if (sealed.length < 28) throw new Error("Ciphertext too short");
  const iv = sealed.subarray(0, 12);
  const tag = sealed.subarray(12, 28);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(aad);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]);
}
