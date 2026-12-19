/**
 * PHI redaction for logs, error reports and anything else that leaves the trust boundary.
 *
 * Two layers:
 *  1. Key-based: any property whose (normalised) name is a known PHI/secret field is replaced.
 *  2. Value-based: free-text strings are scanned for SSNs, emails, phone numbers, dates and MRNs.
 *
 * Over-redaction is acceptable; under-redaction is a reportable incident. Keep this list broad.
 */

export const REDACTED = "[REDACTED]";

const PHI_KEYS = new Set([
  // identity
  "ssn",
  "socialsecuritynumber",
  "ssnlast4",
  "last4ssn",
  "dob",
  "dateofbirth",
  "birthdate",
  "birthday",
  "name",
  "firstname",
  "lastname",
  "middlename",
  "fullname",
  "givenname",
  "familyname",
  "patientname",
  "preferredname",
  "maidenname",
  // contact
  "address",
  "addressline1",
  "addressline2",
  "line1",
  "line2",
  "street",
  "postalcode",
  "zip",
  "zipcode",
  "phone",
  "phonenumber",
  "mobile",
  "mobilephone",
  "homephone",
  "fax",
  "email",
  "emailaddress",
  // record identifiers
  "mrn",
  "medicalrecordnumber",
  "memberid",
  "subscriberid",
  "policynumber",
  "accountnumber",
  "driverslicense",
  "licensenumber",
  "ipaddress",
  // clinical free text
  "note",
  "notes",
  "notetext",
  "narrative",
  "transcript",
  "chiefcomplaint",
  "diagnosistext",
  // secrets
  "password",
  "passwordhash",
  "newpassword",
  "currentpassword",
  "secret",
  "totpsecret",
  "mfacode",
  "otp",
  "code",
  "token",
  "accesstoken",
  "refreshtoken",
  "idtoken",
  "sessiontoken",
  "authorization",
  "cookie",
  "setcookie",
  "apikey",
  "privatekey",
]);

const normaliseKey = (k: string) => k.toLowerCase().replace(/[^a-z0-9]/g, "");

export function isPhiKey(key: string): boolean {
  return PHI_KEYS.has(normaliseKey(key));
}

const VALUE_PATTERNS: Array<[RegExp, string]> = [
  [/\b\d{3}-\d{2}-\d{4}\b/g, "[SSN]"],
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "[EMAIL]"],
  [/(?:\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/g, "[PHONE]"],
  [/\b\d{4}-\d{2}-\d{2}(?:T[\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?\b/g, "[DATE]"],
  [/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g, "[DATE]"],
  [/\bMRN[:#\s-]*[A-Z0-9-]+\b/gi, "[MRN]"],
];

export function redactString(value: string): string {
  let out = value;
  for (const [pattern, replacement] of VALUE_PATTERNS) out = out.replace(pattern, replacement);
  return out;
}

/** Removes the query string and fragment from a URL or path. PHI must never travel in URLs. */
export function stripQuery(url: string): string {
  const cut = url.search(/[?#]/);
  return cut === -1 ? url : url.slice(0, cut);
}

const URL_KEYS = new Set(["url", "originalurl", "path", "href", "referer", "referrer"]);
const MAX_DEPTH = 8;

/** Deep-copies `input` with PHI removed. Never mutates the input. Handles cycles and errors. */
export function redact<T>(input: T): T {
  return walk(input, 0, new WeakSet()) as T;
}

function walk(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (typeof value === "string") return redactString(value);
  if (value === null || typeof value !== "object") return value;
  if (depth >= MAX_DEPTH) return "[TRUNCATED]";
  if (seen.has(value)) return "[CIRCULAR]";
  seen.add(value);

  if (value instanceof Date) return "[DATE]";
  if (value instanceof Error) {
    return {
      type: value.name,
      message: redactString(value.message),
      stack: value.stack ? redactString(value.stack) : undefined,
    };
  }
  if (Array.isArray(value)) return value.map((v) => walk(v, depth + 1, seen));
  if (Buffer.isBuffer(value)) return "[BINARY]";

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const nk = normaliseKey(k);
    if (PHI_KEYS.has(nk)) out[k] = REDACTED;
    else if (URL_KEYS.has(nk) && typeof v === "string") out[k] = redactString(stripQuery(v));
    else out[k] = walk(v, depth + 1, seen);
  }
  return out;
}
