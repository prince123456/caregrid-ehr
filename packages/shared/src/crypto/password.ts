import { randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from "node:crypto";

const scrypt = (password: string, salt: Buffer, keylen: number, options: ScryptOptions) =>
  new Promise<Buffer>((resolve, reject) =>
    scryptCb(password, salt, keylen, options, (err, key) => (err ? reject(err) : resolve(key))),
  );

export interface PasswordHashParams {
  N: number;
  r: number;
  p: number;
}

/** OWASP-recommended scrypt parameters (N=2^17, r=8, p=1). Tests may pass cheaper ones. */
export const DEFAULT_SCRYPT: PasswordHashParams = { N: 2 ** 17, r: 8, p: 1 };
const KEYLEN = 32;

export async function hashPassword(
  password: string,
  params: PasswordHashParams = DEFAULT_SCRYPT,
): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, KEYLEN, { ...params, maxmem: 256 * params.N * params.r });
  return [
    "scrypt",
    params.N,
    params.r,
    params.p,
    salt.toString("base64url"),
    hash.toString("base64url"),
  ].join("$");
}

export async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  const parts = encoded.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [, n, r, p, salt, expected] = parts as [string, string, string, string, string, string];
  const params = { N: Number(n), r: Number(r), p: Number(p) };
  const expectedBuf = Buffer.from(expected, "base64url");
  const actual = await scrypt(password, Buffer.from(salt, "base64url"), expectedBuf.length, {
    ...params,
    maxmem: 256 * params.N * params.r,
  });
  return actual.length === expectedBuf.length && timingSafeEqual(actual, expectedBuf);
}

export interface PasswordPolicyResult {
  ok: boolean;
  problems: string[];
}

/** NIST SP 800-63B style: length over complexity, block obvious and context-specific passwords. */
export function checkPasswordPolicy(password: string, context: string[] = []): PasswordPolicyResult {
  const problems: string[] = [];
  if (password.length < 12) problems.push("Password must be at least 12 characters.");
  if (password.length > 256) problems.push("Password must be at most 256 characters.");
  const lower = password.toLowerCase();
  if (/^(.)\1+$/.test(password)) problems.push("Password cannot be a single repeated character.");
  for (const word of ["password", "caregrid", "123456", "qwerty", "letmein"]) {
    if (lower.includes(word)) problems.push("Password contains a commonly used word.");
  }
  for (const c of context) {
    if (c && c.length >= 4 && lower.includes(c.toLowerCase()))
      problems.push("Password cannot contain your user name or email.");
  }
  return { ok: problems.length === 0, problems: [...new Set(problems)] };
}
