import { createHash } from "node:crypto";

/**
 * Hash chain used by the append-only audit log. The database trigger computes the same value
 * (see migrations/…_audit_log); this TypeScript twin is used by tests and by offline verifiers
 * that check an exported audit archive.
 *
 * hash_n = SHA-256( hash_{n-1} || "|" || canonical(event_n) )
 */
export const GENESIS_HASH = "0".repeat(64);

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

export function chainHash(prevHash: string, payload: string): string {
  return createHash("sha256").update(`${prevHash}|${payload}`).digest("hex");
}

export interface ChainLink {
  seq: bigint | number;
  payload: string;
  prevHash: string;
  hash: string;
}

/** Returns the sequence number of the first broken link, or null if the chain is intact. */
export function findChainBreak(
  links: Iterable<ChainLink>,
  startPrevHash = GENESIS_HASH,
): bigint | number | null {
  let prev = startPrevHash;
  for (const link of links) {
    if (link.prevHash !== prev || chainHash(prev, link.payload) !== link.hash) return link.seq;
    prev = link.hash;
  }
  return null;
}
