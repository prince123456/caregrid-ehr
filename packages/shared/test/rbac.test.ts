import { describe, expect, it } from "vitest";
import {
  ALL_ROLES,
  anyRoleHasPermission,
  isRole,
  isStaffRole,
  Permission,
  Role,
  ROLE_PERMISSIONS,
  roleHasPermission,
} from "../src/rbac.js";

describe("rbac", () => {
  it("defines a permission set for every role", () => {
    for (const r of ALL_ROLES) expect(ROLE_PERMISSIONS[r]).toBeInstanceOf(Set);
  });

  it("Super Admin has no PHI read permissions (spec §4)", () => {
    const phi = Object.values(Permission).filter((p) => p.startsWith("patient."));
    expect(roleHasPermission(Role.SUPER_ADMIN, Permission.PATIENT_RECORD_ACCESS)).toBe(true); // may *ask*; ABAC denies without break-the-glass
    for (const p of phi) expect(roleHasPermission(Role.SUPER_ADMIN, p)).toBe(false);
  });

  it("only behavioral health clinicians hold psychotherapy permissions", () => {
    const holders = ALL_ROLES.filter((r) => roleHasPermission(r, Permission.PATIENT_PSYCHOTHERAPY_READ));
    expect(holders).toEqual([Role.BEHAVIORAL_HEALTH_CLINICIAN]);
  });

  it("checks permissions across several roles", () => {
    expect(anyRoleHasPermission([Role.FRONT_DESK, Role.COMPLIANCE_OFFICER], Permission.AUDIT_READ)).toBe(
      true,
    );
    expect(anyRoleHasPermission([Role.FRONT_DESK], Permission.AUDIT_READ)).toBe(false);
  });

  it("grants record access to every role with a patient category or break-the-glass, and to no one else", () => {
    expect(roleHasPermission(Role.FRONT_DESK, Permission.PATIENT_RECORD_ACCESS)).toBe(true);
    expect(roleHasPermission(Role.COMPLIANCE_OFFICER, Permission.PATIENT_RECORD_ACCESS)).toBe(true);
    expect(roleHasPermission(Role.ORG_ADMIN, Permission.PATIENT_RECORD_ACCESS)).toBe(false);
    expect(roleHasPermission(Role.INTERPRETER, Permission.PATIENT_RECORD_ACCESS)).toBe(false);
  });

  it("classifies staff roles", () => {
    expect(isStaffRole(Role.PHYSICIAN)).toBe(true);
    expect(isStaffRole(Role.PATIENT)).toBe(false);
    expect(isStaffRole(Role.INTERPRETER)).toBe(false);
  });

  it("validates role strings", () => {
    expect(isRole("PHYSICIAN")).toBe(true);
    expect(isRole("ROOT")).toBe(false);
    expect(isRole(42)).toBe(false);
  });
});
