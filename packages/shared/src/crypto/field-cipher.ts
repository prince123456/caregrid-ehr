import { createHmac } from "node:crypto";
import { aesGcmOpen, aesGcmSeal, type KeyManagementService } from "./kms.js";

const VERSION = "v1";

/**
 * Field-level envelope encryption for high-risk values (SSN, MFA secrets, Part 2 and psychotherapy
 * content, full DOB in search indexes). Each value gets its own data key, wrapped by the KMS.
 *
 * `context` is bound as additional authenticated data, so a ciphertext copied into a different
 * column or row (e.g. "user:<id>:totp") fails to decrypt.
 *
 * Wire format: v1.<keyId>.<wrappedKey b64url>.<sealed b64url>
 */
export class FieldCipher {
  constructor(
    private readonly kms: KeyManagementService,
    private readonly blindIndexKey: Buffer,
  ) {
    if (blindIndexKey.length < 32) throw new Error("Blind index key must be at least 32 bytes");
  }

  async encrypt(plaintext: string, context: string): Promise<string> {
    const { keyId, plaintext: dataKey, wrapped } = await this.kms.generateDataKey();
    try {
      const sealed = aesGcmSeal(dataKey, Buffer.from(plaintext, "utf8"), Buffer.from(context, "utf8"));
      return [VERSION, keyId, wrapped.toString("base64url"), sealed.toString("base64url")].join(".");
    } finally {
      dataKey.fill(0);
    }
  }

  async decrypt(token: string, context: string): Promise<string> {
    const parts = token.split(".");
    if (parts.length !== 4 || parts[0] !== VERSION) throw new Error("Unsupported ciphertext format");
    const [, keyId, wrapped, sealed] = parts as [string, string, string, string];
    const dataKey = await this.kms.unwrapDataKey(keyId, Buffer.from(wrapped, "base64url"));
    try {
      return aesGcmOpen(dataKey, Buffer.from(sealed, "base64url"), Buffer.from(context, "utf8")).toString(
        "utf8",
      );
    } finally {
      dataKey.fill(0);
    }
  }

  /**
   * Deterministic keyed hash for equality search over encrypted values (e.g. "find by SSN last 4"),
   * scoped by a purpose string so indexes for different fields are not correlatable.
   */
  blindIndex(value: string, purpose: string): string {
    const normalised = value.trim().toLowerCase();
    return createHmac("sha256", this.blindIndexKey)
      .update(`${purpose}\u0000${normalised}`)
      .digest("base64url");
  }
}
