import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { FieldCipher } from "../src/crypto/field-cipher.js";
import { aesGcmOpen, aesGcmSeal, LocalKeyManagementService } from "../src/crypto/kms.js";
import { checkPasswordPolicy, hashPassword, verifyPassword } from "../src/crypto/password.js";
import {
  base32Decode,
  base32Encode,
  generateTotp,
  generateTotpSecret,
  hotp,
  otpauthUri,
  verifyTotp,
} from "../src/crypto/totp.js";
import { canonicalJson, chainHash, findChainBreak, GENESIS_HASH } from "../src/audit-chain.js";

const k1 = randomBytes(32);
const k2 = randomBytes(32);

describe("LocalKeyManagementService", () => {
  it("wraps and unwraps data keys, supporting rotation", async () => {
    const old = new LocalKeyManagementService({ k1 }, "k1");
    const { wrapped, plaintext } = await old.generateDataKey();
    const rotated = LocalKeyManagementService.fromEnv(
      `k2:${k2.toString("base64")},k1:${k1.toString("base64")}`,
    );
    expect(await rotated.unwrapDataKey("k1", wrapped)).toEqual(plaintext);
    expect((await rotated.generateDataKey()).keyId).toBe("k2");
  });

  it("rejects bad configuration", () => {
    expect(() => new LocalKeyManagementService({ k1: randomBytes(16) }, "k1")).toThrow(/32 bytes/);
    expect(() => new LocalKeyManagementService({ k1 }, "nope")).toThrow(/not configured/);
    expect(() => LocalKeyManagementService.fromEnv("")).toThrow(/No master keys/);
    expect(() => LocalKeyManagementService.fromEnv("garbage")).toThrow(/32 bytes/);
    expect(() => LocalKeyManagementService.fromEnv(":abc")).toThrow(/Invalid/);
    expect(LocalKeyManagementService.fromEnv(Buffer.alloc(32, 7).toString("base64"))).toBeInstanceOf(
      LocalKeyManagementService,
    );
  });

  it("fails on unknown key ids and tampering", async () => {
    const kms = new LocalKeyManagementService({ k1 }, "k1");
    const { wrapped } = await kms.generateDataKey();
    await expect(kms.unwrapDataKey("k9", wrapped)).rejects.toThrow(/Unknown/);
    wrapped[wrapped.length - 1]! ^= 1;
    await expect(kms.unwrapDataKey("k1", wrapped)).rejects.toThrow();
    expect(() => aesGcmOpen(k1, Buffer.alloc(10), Buffer.alloc(0))).toThrow(/too short/);
    expect(
      aesGcmOpen(k1, aesGcmSeal(k1, Buffer.from("hi"), Buffer.from("a")), Buffer.from("a")).toString(),
    ).toBe("hi");
  });
});

describe("FieldCipher", () => {
  const cipher = new FieldCipher(new LocalKeyManagementService({ k1 }, "k1"), randomBytes(32));

  it("round-trips and produces distinct ciphertexts", async () => {
    const a = await cipher.encrypt("123-45-6789", "patient:1:ssn");
    const b = await cipher.encrypt("123-45-6789", "patient:1:ssn");
    expect(a).not.toBe(b);
    expect(a).not.toContain("6789");
    expect(await cipher.decrypt(a, "patient:1:ssn")).toBe("123-45-6789");
  });

  it("binds ciphertext to its context", async () => {
    const a = await cipher.encrypt("secret", "user:1:totp");
    await expect(cipher.decrypt(a, "user:2:totp")).rejects.toThrow();
    await expect(cipher.decrypt("v0.x.y.z", "user:1:totp")).rejects.toThrow(/Unsupported/);
  });

  it("computes purpose-scoped blind indexes", () => {
    expect(cipher.blindIndex(" 6789 ", "ssn4")).toBe(cipher.blindIndex("6789", "ssn4"));
    expect(cipher.blindIndex("6789", "ssn4")).not.toBe(cipher.blindIndex("6789", "phone4"));
    expect(() => new FieldCipher(new LocalKeyManagementService({ k1 }, "k1"), randomBytes(8))).toThrow();
  });
});

describe("passwords", () => {
  const cheap = { N: 2 ** 10, r: 8, p: 1 };
  it("hashes and verifies", async () => {
    const h = await hashPassword("correct horse battery staple", cheap);
    expect(h.startsWith("scrypt$1024$8$1$")).toBe(true);
    expect(await verifyPassword("correct horse battery staple", h)).toBe(true);
    expect(await verifyPassword("wrong", h)).toBe(false);
    expect(await verifyPassword("x", "bcrypt$...")).toBe(false);
  });

  it("enforces the password policy", () => {
    expect(checkPasswordPolicy("correct horse battery staple").ok).toBe(true);
    expect(checkPasswordPolicy("short").problems).toContain("Password must be at least 12 characters.");
    expect(checkPasswordPolicy("aaaaaaaaaaaaaa").ok).toBe(false);
    expect(checkPasswordPolicy("mypassword-is-long").ok).toBe(false);
    expect(checkPasswordPolicy("maya.patel-rocks-2026", ["maya.patel"]).ok).toBe(false);
    expect(checkPasswordPolicy("x".repeat(300) + "yz").ok).toBe(false);
  });
});

describe("TOTP (RFC 6238)", () => {
  const rfcSecret = base32Encode(Buffer.from("12345678901234567890"));

  it("matches RFC 6238 SHA-1 test vectors (8 digits)", () => {
    const vectors: Array<[number, string]> = [
      [59, "94287082"],
      [1111111109, "07081804"],
      [1234567890, "89005924"],
      [2000000000, "69279037"],
    ];
    for (const [t, code] of vectors) expect(generateTotp(rfcSecret, t * 1000, { digits: 8 })).toBe(code);
  });

  it("matches RFC 4226 HOTP vectors", () => {
    expect(hotp(Buffer.from("12345678901234567890"), 0)).toBe("755224");
    expect(hotp(Buffer.from("12345678901234567890"), 9)).toBe("520489");
  });

  it("base32 round-trips", () => {
    const buf = randomBytes(20);
    expect(base32Decode(base32Encode(buf))).toEqual(buf);
    expect(() => base32Decode("!!")).toThrow();
    expect(generateTotpSecret()).toMatch(/^[A-Z2-7]{32}$/);
  });

  it("verifies within the window and blocks replays", () => {
    const secret = generateTotpSecret();
    const now = 1_700_000_000_000;
    const code = generateTotp(secret, now);
    const counter = verifyTotp(code, secret, now + 25_000);
    expect(counter).not.toBeNull();
    expect(verifyTotp(code, secret, now, { lastUsedCounter: counter })).toBeNull();
    expect(verifyTotp(code, secret, now + 5 * 60_000)).toBeNull();
    expect(verifyTotp("12ab56", secret, now)).toBeNull();
  });

  it("builds an otpauth URI", () => {
    expect(otpauthUri({ issuer: "CareGrid", account: "dr.patel", secret: "ABC" })).toBe(
      "otpauth://totp/CareGrid%3Adr.patel?secret=ABC&issuer=CareGrid&algorithm=SHA1&digits=6&period=30",
    );
  });
});

describe("audit chain", () => {
  it("canonicalises JSON deterministically", () => {
    expect(canonicalJson({ b: 1, a: [2, { d: null, c: "x" }], u: undefined })).toBe(
      '{"a":[2,{"c":"x","d":null}],"b":1}',
    );
  });

  it("detects a broken link", () => {
    const links = [];
    let prev = GENESIS_HASH;
    for (let i = 1; i <= 5; i++) {
      const payload = canonicalJson({ i });
      const hash = chainHash(prev, payload);
      links.push({ seq: i, payload, prevHash: prev, hash });
      prev = hash;
    }
    expect(findChainBreak(links)).toBeNull();
    links[2]!.payload = canonicalJson({ i: 99 });
    expect(findChainBreak(links)).toBe(3);
  });
});
