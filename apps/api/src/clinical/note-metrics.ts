import { createHash } from "node:crypto";

export interface SoapFields {
  subjective: string;
  objective: string;
  assessment: string;
  plan: string;
}

export function noteText(n: SoapFields): string {
  return `S:${n.subjective}\nO:${n.objective}\nA:${n.assessment}\nP:${n.plan}`;
}

/** sha256 of the signed content, stored with the signature so later tampering is detectable. */
export function contentHash(n: SoapFields): string {
  return createHash("sha256").update(noteText(n)).digest("hex");
}

/**
 * How much the clinician changed the AI draft, 0–100, by word-level edit distance. Recorded at
 * signing so compliance can spot rubber-stamped AI notes.
 */
export function editedPercent(draft: SoapFields, final: SoapFields): number {
  const a = noteText(draft).split(/\s+/).filter(Boolean);
  const b = noteText(final).split(/\s+/).filter(Boolean);
  if (a.length === 0 && b.length === 0) return 0;
  // Levenshtein over words with two rows (notes are short; O(n*m) is fine).
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return Math.min(100, Math.round((prev[b.length]! / Math.max(a.length, b.length)) * 100));
}
