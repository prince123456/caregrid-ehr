import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { createLogger } from "../src/logger.js";
import { isPhiKey, redact, REDACTED, redactString, stripQuery } from "../src/redaction.js";

describe("redaction", () => {
  it("redacts PHI keys in any casing style", () => {
    const out = redact({
      firstName: "Ana",
      last_name: "Diaz",
      DOB: "1990-01-01",
      ssn: "123-45-6789",
      nested: { Email: "a@b.co" },
    });
    expect(out).toEqual({
      firstName: REDACTED,
      last_name: REDACTED,
      DOB: REDACTED,
      ssn: REDACTED,
      nested: { Email: REDACTED },
    });
  });

  it("scrubs PHI patterns from free text", () => {
    const s = redactString(
      "Pt SSN 123-45-6789, call (303) 555-0100 or ana@example.com, born 04/12/1988, MRN: A-99812",
    );
    expect(s).not.toMatch(/6789|555-0100|example\.com|1988|99812/);
    expect(s).toContain("[SSN]");
    expect(s).toContain("[PHONE]");
    expect(s).toContain("[EMAIL]");
    expect(s).toContain("[DATE]");
    expect(s).toContain("[MRN]");
  });

  it("strips query strings from URL fields", () => {
    expect(stripQuery("/api/patients?name=Ana#x")).toBe("/api/patients");
    expect(stripQuery("/api/health")).toBe("/api/health");
    expect(redact({ req: { url: "/api/search?lastName=Diaz" } })).toEqual({ req: { url: "/api/search" } });
  });

  it("handles arrays, dates, buffers, errors, cycles and depth", () => {
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic.self = cyclic;
    let deep: Record<string, unknown> = { v: 1 };
    for (let i = 0; i < 12; i++) deep = { d: deep };
    const out = redact({
      list: ["x 123-45-6789"],
      when: new Date(),
      buf: Buffer.from("x"),
      err: new Error("bad ssn 123-45-6789"),
      cyclic,
      deep,
    }) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(out.list).toEqual(["x [SSN]"]);
    expect(out.when).toBe("[DATE]");
    expect(out.buf).toBe("[BINARY]");
    expect(out.err.message).toBe("bad ssn [SSN]");
    expect(out.cyclic.self).toBe("[CIRCULAR]");
    expect(JSON.stringify(out.deep)).toContain("[TRUNCATED]");
  });

  it("does not mutate input and passes primitives through", () => {
    const input = { name: "x" };
    redact(input);
    expect(input.name).toBe("x");
    expect(redact(5)).toBe(5);
    expect(redact(null)).toBe(null);
  });

  it("recognises PHI keys", () => {
    expect(isPhiKey("date_of_birth")).toBe(true);
    expect(isPhiKey("facilityId")).toBe(false);
  });
});

describe("createLogger", () => {
  function capture() {
    const lines: string[] = [];
    const destination = new Writable({
      write(chunk, _enc, cb) {
        lines.push(chunk.toString());
        cb();
      },
    });
    return { lines, logger: createLogger({ name: "test", level: "debug", destination }) };
  }

  it("redacts objects and messages before they are written", () => {
    const { lines, logger } = capture();
    logger.info(
      { patient: { firstName: "Ana", ssn: "123-45-6789" }, url: "/x?dob=1990-01-01" },
      "lookup for ana@example.com",
    );
    const rec = JSON.parse(lines[0]!);
    expect(rec.patient).toEqual({ firstName: REDACTED, ssn: REDACTED });
    expect(rec.url).toBe("/x");
    expect(rec.msg).toBe("lookup for [EMAIL]");
    expect(rec.service).toBe("test");
    expect(lines[0]).not.toMatch(/Ana|6789|1990|example/);
  });

  it("redacts errors", () => {
    const { lines, logger } = capture();
    logger.error({ err: new Error("ssn 123-45-6789 invalid") }, "failed");
    expect(lines[0]).not.toContain("6789");
  });
});
