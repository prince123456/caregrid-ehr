import { describe, expect, it } from "vitest";
import {
  DataCategory,
  DEFAULT_SENSITIVITY_RULES,
  DenyReason,
  evaluateAccess,
  Obligation,
  SensitivityLabel,
  type AccessRequest,
} from "../src/access-policy.js";
import { Role } from "../src/rbac.js";

const ORG = "org-summit";
const FAC_DENVER = "fac-denver";
const FAC_BOULDER = "fac-boulder";

function req(overrides: Partial<AccessRequest> & { roles?: readonly Role[] } = {}): AccessRequest {
  const { roles, ...rest } = overrides;
  return {
    subject: {
      userId: "u-1",
      roles: roles ?? [Role.PHYSICIAN],
      organizationId: ORG,
      affiliatedFacilityIds: [FAC_DENVER],
    },
    patient: { id: "p-1", organizationId: ORG, labels: [] },
    category: DataCategory.CLINICAL,
    mode: "read",
    facts: { careRelationshipFacilityIds: [FAC_DENVER], activeBreakGlass: false },
    ...rest,
  };
}

describe("evaluateAccess", () => {
  it("allows a clinician with a care relationship at an affiliated facility", () => {
    expect(evaluateAccess(req())).toEqual({ allow: true, basis: "CARE_RELATIONSHIP", obligations: [] });
  });

  it("denies cross-tenant access regardless of anything else", () => {
    const d = evaluateAccess(req({ patient: { id: "p", organizationId: "org-lakeside", labels: [] } }));
    expect(d).toEqual({ allow: false, reason: DenyReason.CROSS_TENANT, canBreakGlass: false });
  });

  it("denies when the subject has no organization context (e.g. Super Admin at platform scope)", () => {
    const r = req({ roles: [Role.SUPER_ADMIN] });
    r.subject.organizationId = null;
    expect(evaluateAccess(r)).toMatchObject({ allow: false, reason: DenyReason.CROSS_TENANT });
  });

  it("denies clinical access without a care relationship but offers break-the-glass", () => {
    const d = evaluateAccess(req({ facts: { careRelationshipFacilityIds: [], activeBreakGlass: false } }));
    expect(d).toEqual({ allow: false, reason: DenyReason.NO_CARE_RELATIONSHIP, canBreakGlass: true });
  });

  it("ignores care relationships at facilities where the clinician is not affiliated", () => {
    const d = evaluateAccess(
      req({ facts: { careRelationshipFacilityIds: [FAC_BOULDER], activeBreakGlass: false } }),
    );
    expect(d).toMatchObject({ allow: false, reason: DenyReason.NO_CARE_RELATIONSHIP });
  });

  it("allows read under an active break-the-glass session with an obligation to flag it", () => {
    const d = evaluateAccess(req({ facts: { careRelationshipFacilityIds: [], activeBreakGlass: true } }));
    expect(d).toEqual({ allow: true, basis: "BREAK_GLASS", obligations: [Obligation.BREAK_GLASS_ACCESS] });
  });

  it("break-the-glass is read only", () => {
    const d = evaluateAccess(
      req({ mode: "write", facts: { careRelationshipFacilityIds: [], activeBreakGlass: true } }),
    );
    expect(d).toMatchObject({ allow: false, reason: DenyReason.BREAK_GLASS_READ_ONLY });
  });

  it("medical assistants cannot break the glass", () => {
    const d = evaluateAccess(
      req({
        roles: [Role.MEDICAL_ASSISTANT],
        facts: { careRelationshipFacilityIds: [], activeBreakGlass: true },
      }),
    );
    expect(d).toEqual({ allow: false, reason: DenyReason.NO_CARE_RELATIONSHIP, canBreakGlass: false });
  });

  describe("minimum necessary", () => {
    it("front desk reads demographics and insurance without a care relationship", () => {
      for (const category of [DataCategory.DEMOGRAPHICS, DataCategory.INSURANCE]) {
        const d = evaluateAccess(
          req({
            roles: [Role.FRONT_DESK],
            category,
            facts: { careRelationshipFacilityIds: [], activeBreakGlass: false },
          }),
        );
        expect(d).toMatchObject({ allow: true, basis: "ADMINISTRATIVE" });
      }
    });

    it("front desk never reads clinical notes", () => {
      const d = evaluateAccess(req({ roles: [Role.FRONT_DESK] }));
      expect(d).toEqual({ allow: false, reason: DenyReason.MISSING_PERMISSION, canBreakGlass: false });
    });

    it("billing reads billing data but not psychotherapy", () => {
      expect(
        evaluateAccess(req({ roles: [Role.BILLING_SPECIALIST], category: DataCategory.BILLING })),
      ).toMatchObject({ allow: true });
      expect(
        evaluateAccess(req({ roles: [Role.BILLING_SPECIALIST], category: DataCategory.PSYCHOTHERAPY })),
      ).toMatchObject({
        allow: false,
        reason: DenyReason.MISSING_PERMISSION,
      });
    });
  });

  describe("Super Admin", () => {
    it("cannot read PHI by default even inside an org context", () => {
      const d = evaluateAccess(req({ roles: [Role.SUPER_ADMIN], category: DataCategory.DEMOGRAPHICS }));
      expect(d).toEqual({ allow: false, reason: DenyReason.MISSING_PERMISSION, canBreakGlass: true });
    });

    it("can read under break-the-glass", () => {
      const d = evaluateAccess(
        req({
          roles: [Role.SUPER_ADMIN],
          facts: { careRelationshipFacilityIds: [], activeBreakGlass: true },
        }),
      );
      expect(d).toMatchObject({ allow: true, basis: "BREAK_GLASS" });
    });

    it("cannot reach psychotherapy content even under break-the-glass", () => {
      const d = evaluateAccess(
        req({
          roles: [Role.SUPER_ADMIN],
          category: DataCategory.PSYCHOTHERAPY,
          facts: { careRelationshipFacilityIds: [], activeBreakGlass: true },
        }),
      );
      expect(d).toEqual({ allow: false, reason: DenyReason.MISSING_PERMISSION, canBreakGlass: false });
    });
  });

  describe("sensitivity labels", () => {
    const bh = { roles: [Role.BEHAVIORAL_HEALTH_CLINICIAN], category: DataCategory.PSYCHOTHERAPY } as const;

    it("psychotherapy notes are author-only", () => {
      const resource = { labels: [SensitivityLabel.PSYCHOTHERAPY_NOTE], authorUserId: "u-author" };
      expect(evaluateAccess(req({ ...bh, resource }))).toMatchObject({
        allow: false,
        reason: DenyReason.AUTHOR_ONLY,
      });
      const asAuthor = req({ ...bh, resource });
      asAuthor.subject.userId = "u-author";
      expect(evaluateAccess(asAuthor)).toMatchObject({ allow: true, basis: "AUTHOR" });
    });

    it("psychotherapy notes can be explicitly shared", () => {
      const resource = {
        labels: [SensitivityLabel.PSYCHOTHERAPY_NOTE],
        authorUserId: "u-author",
        sharedWithUserIds: ["u-1"],
      };
      expect(evaluateAccess(req({ ...bh, resource }))).toMatchObject({ allow: true });
    });

    it("an author without the category permission is still denied", () => {
      const resource = { labels: [SensitivityLabel.PSYCHOTHERAPY_NOTE], authorUserId: "u-1" };
      expect(
        evaluateAccess(req({ roles: [Role.PHYSICIAN], category: DataCategory.PSYCHOTHERAPY, resource })),
      ).toMatchObject({
        allow: false,
        reason: DenyReason.MISSING_PERMISSION,
      });
    });

    it("Part 2 records carry the redisclosure obligation", () => {
      const d = evaluateAccess(req({ resource: { labels: [SensitivityLabel.SUD_PART2] } }));
      expect(d).toMatchObject({ allow: true });
      if (d.allow) expect(d.obligations).toContain(Obligation.PART2_REDISCLOSURE_NOTICE);
    });

    it("labels that require a care relationship block administrative access", () => {
      const d = evaluateAccess(
        req({
          roles: [Role.FRONT_DESK],
          category: DataCategory.DEMOGRAPHICS,
          resource: { labels: [SensitivityLabel.HIV] },
          facts: { careRelationshipFacilityIds: [], activeBreakGlass: false },
        }),
      );
      expect(d).toMatchObject({ allow: false, reason: DenyReason.NO_CARE_RELATIONSHIP });
    });

    it("a rule table can make a label non-break-glassable", () => {
      const rules = {
        ...DEFAULT_SENSITIVITY_RULES,
        GENETIC: { ...DEFAULT_SENSITIVITY_RULES.GENETIC, breakGlassAllowed: false },
      };
      const base = { resource: { labels: [SensitivityLabel.GENETIC] }, rules };
      expect(
        evaluateAccess(req({ ...base, facts: { careRelationshipFacilityIds: [], activeBreakGlass: false } })),
      ).toEqual({
        allow: false,
        reason: DenyReason.LABEL_RESTRICTED,
        canBreakGlass: false,
      });
      expect(
        evaluateAccess(req({ ...base, facts: { careRelationshipFacilityIds: [], activeBreakGlass: true } })),
      ).toMatchObject({ allow: false });
    });

    it("VIP patients: every access is flagged for review", () => {
      const d = evaluateAccess(
        req({ patient: { id: "p", organizationId: ORG, labels: [SensitivityLabel.VIP_RESTRICTED] } }),
      );
      expect(d).toMatchObject({ allow: true });
      if (d.allow) expect(d.obligations).toContain(Obligation.FLAG_FOR_REVIEW);
    });

    it("minor-confidential data is hidden from a parent proxy", () => {
      const d = evaluateAccess(
        req({ roles: [Role.PROXY], resource: { labels: [SensitivityLabel.MINOR_CONFIDENTIAL] } }),
      );
      expect(d).toEqual({ allow: false, reason: DenyReason.HIDDEN_FROM_PROXY, canBreakGlass: false });
    });
  });
});
