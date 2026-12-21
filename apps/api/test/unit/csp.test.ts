import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { inlineScriptHashes } from "../../src/bootstrap.js";

const sha = (s: string) => `'sha256-${createHash("sha256").update(s).digest("base64")}'`;

describe("inlineScriptHashes", () => {
  it("hashes inline scripts in every HTML file, skipping external ones", () => {
    const dir = mkdtempSync(join(tmpdir(), "csp-"));
    mkdirSync(join(dir, "app"));
    writeFileSync(join(dir, "index.html"), `<script src="/a.js"></script><script>self.a=1</script>`);
    writeFileSync(
      join(dir, "app", "index.html"),
      `<script id="_R_">self.b=2</script><script>self.a=1</script>`,
    );
    writeFileSync(join(dir, "app", "x.txt"), `<script>ignored</script>`);
    expect(inlineScriptHashes(dir)).toEqual([sha("self.a=1"), sha("self.b=2")].sort());
  });
});
