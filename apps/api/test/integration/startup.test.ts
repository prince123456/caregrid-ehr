import { inject } from "vitest";
import { describe, expect, it } from "vitest";
import { startApp } from "../support/harness.js";

describe("startup safety", () => {
  it("refuses to start when DATABASE_URL uses a role that could bypass RLS", async () => {
    await expect(startApp({ DATABASE_URL: inject("ownerUrl") })).rejects.toThrow(
      /restricted caregrid_app role/,
    );
    await expect(startApp({ DATABASE_URL: inject("superUrl") })).rejects.toThrow(
      /restricted caregrid_app role/,
    );
  });
});
