/**
 * Role-based access control: the roles from spec §3 and the permissions each one holds.
 *
 * Permissions are coarse capabilities ("may read clinical notes"). Whether a user may exercise a
 * permission for a *specific patient* is decided by the attribute-based policy in access-policy.ts.
 */

export const Role = {
  SUPER_ADMIN: "SUPER_ADMIN",
  ORG_ADMIN: "ORG_ADMIN",
  FACILITY_ADMIN: "FACILITY_ADMIN",
  PHYSICIAN: "PHYSICIAN",
  NURSE_PRACTITIONER: "NURSE_PRACTITIONER",
  PHYSICIAN_ASSISTANT: "PHYSICIAN_ASSISTANT",
  REGISTERED_NURSE: "REGISTERED_NURSE",
  MEDICAL_ASSISTANT: "MEDICAL_ASSISTANT",
  FRONT_DESK: "FRONT_DESK",
  SCHEDULER: "SCHEDULER",
  BILLING_SPECIALIST: "BILLING_SPECIALIST",
  MEDICAL_CODER: "MEDICAL_CODER",
  LAB_TECH: "LAB_TECH",
  PHARMACIST: "PHARMACIST",
  BEHAVIORAL_HEALTH_CLINICIAN: "BEHAVIORAL_HEALTH_CLINICIAN",
  COMPLIANCE_OFFICER: "COMPLIANCE_OFFICER",
  PATIENT: "PATIENT",
  PROXY: "PROXY",
  INTERPRETER: "INTERPRETER",
} as const;
export type Role = (typeof Role)[keyof typeof Role];
export const ALL_ROLES = Object.values(Role) as Role[];

/** Roles that are workforce members (staff). Staff must use MFA (spec §6). */
export const STAFF_ROLES: ReadonlySet<Role> = new Set(
  ALL_ROLES.filter((r) => r !== Role.PATIENT && r !== Role.PROXY && r !== Role.INTERPRETER),
);

/** Licensed clinicians that can hold a care-team relationship with a patient. */
export const CLINICIAN_ROLES: ReadonlySet<Role> = new Set<Role>([
  Role.PHYSICIAN,
  Role.NURSE_PRACTITIONER,
  Role.PHYSICIAN_ASSISTANT,
  Role.REGISTERED_NURSE,
  Role.MEDICAL_ASSISTANT,
  Role.LAB_TECH,
  Role.PHARMACIST,
  Role.BEHAVIORAL_HEALTH_CLINICIAN,
]);

/** Clinicians allowed to invoke break-the-glass emergency access. */
export const BREAK_GLASS_ROLES: ReadonlySet<Role> = new Set<Role>([
  Role.PHYSICIAN,
  Role.NURSE_PRACTITIONER,
  Role.PHYSICIAN_ASSISTANT,
  Role.REGISTERED_NURSE,
  Role.BEHAVIORAL_HEALTH_CLINICIAN,
  Role.SUPER_ADMIN,
  Role.COMPLIANCE_OFFICER,
]);

export const Permission = {
  // Platform & tenant administration
  PLATFORM_MANAGE: "platform:manage",
  ORG_MANAGE: "org:manage",
  ORG_READ: "org:read",
  FACILITY_MANAGE: "facility:manage",
  FACILITY_READ: "facility:read",
  USER_MANAGE: "user:manage",
  // Patient data. PATIENT_RECORD_ACCESS lets a role *ask* for a patient record; the ABAC policy
  // then decides per category (below) and per patient, including break-the-glass.
  PATIENT_RECORD_ACCESS: "patient:access",
  // Patient data, split by "minimum necessary" category
  PATIENT_DEMOGRAPHICS_READ: "patient.demographics:read",
  PATIENT_DEMOGRAPHICS_WRITE: "patient.demographics:write",
  PATIENT_INSURANCE_READ: "patient.insurance:read",
  PATIENT_INSURANCE_WRITE: "patient.insurance:write",
  PATIENT_CLINICAL_READ: "patient.clinical:read",
  PATIENT_CLINICAL_WRITE: "patient.clinical:write",
  PATIENT_PSYCHOTHERAPY_READ: "patient.psychotherapy:read",
  PATIENT_PSYCHOTHERAPY_WRITE: "patient.psychotherapy:write",
  PATIENT_BILLING_READ: "patient.billing:read",
  PATIENT_BILLING_WRITE: "patient.billing:write",
  // Care relationships & emergency access
  CARE_TEAM_MANAGE: "care_team:manage",
  BREAK_GLASS: "break_glass:invoke",
  // Scheduling and telehealth
  SCHEDULE_READ: "schedule:read",
  SCHEDULE_MANAGE: "schedule:manage",
  TELEHEALTH_HOST: "telehealth:host",
  NOTE_SIGN: "note:sign",
  ECR_READ: "ecr:read",
  // Compliance
  AUDIT_READ: "audit:read",
  AUDIT_VERIFY: "audit:verify",
  COMPLIANCE_ALERT_READ: "compliance_alert:read",
  // Self-service
  SELF_SESSIONS_MANAGE: "self:sessions",
} as const;
export type Permission = (typeof Permission)[keyof typeof Permission];

const P = Permission;

const CLINICAL_BASE: Permission[] = [
  P.FACILITY_READ,
  P.SCHEDULE_READ,
  P.SCHEDULE_MANAGE,
  P.PATIENT_DEMOGRAPHICS_READ,
  P.PATIENT_INSURANCE_READ,
  P.PATIENT_CLINICAL_READ,
  P.PATIENT_CLINICAL_WRITE,
  P.SELF_SESSIONS_MANAGE,
];

/**
 * The role → permission matrix. Kept as data so it can be rendered in the admin console and
 * reviewed by compliance. Patient-facing roles (PATIENT, PROXY, INTERPRETER) get their access
 * through portal/visit-scoped grants, not through staff permissions.
 */
export const ROLE_PERMISSIONS: Readonly<Record<Role, ReadonlySet<Permission>>> = {
  // Super Admin runs the platform but cannot read PHI without break-the-glass (spec §4).
  SUPER_ADMIN: new Set([
    P.PLATFORM_MANAGE,
    P.ORG_MANAGE,
    P.ORG_READ,
    P.FACILITY_MANAGE,
    P.FACILITY_READ,
    P.USER_MANAGE,
    P.BREAK_GLASS,
    P.AUDIT_READ,
    P.AUDIT_VERIFY,
    P.SELF_SESSIONS_MANAGE,
  ]),
  ORG_ADMIN: new Set([
    P.ORG_READ,
    P.SCHEDULE_READ,
    P.ORG_MANAGE,
    P.FACILITY_MANAGE,
    P.FACILITY_READ,
    P.USER_MANAGE,
    P.CARE_TEAM_MANAGE,
    P.SELF_SESSIONS_MANAGE,
  ]),
  FACILITY_ADMIN: new Set([
    P.ORG_READ,
    P.FACILITY_MANAGE,
    P.FACILITY_READ,
    P.USER_MANAGE,
    P.CARE_TEAM_MANAGE,
    P.SELF_SESSIONS_MANAGE,
  ]),
  PHYSICIAN: new Set([
    ...CLINICAL_BASE,
    P.TELEHEALTH_HOST,
    P.NOTE_SIGN,
    P.ECR_READ,
    P.PATIENT_DEMOGRAPHICS_WRITE,
    P.BREAK_GLASS,
    P.CARE_TEAM_MANAGE,
  ]),
  NURSE_PRACTITIONER: new Set([
    ...CLINICAL_BASE,
    P.TELEHEALTH_HOST,
    P.NOTE_SIGN,
    P.ECR_READ,
    P.PATIENT_DEMOGRAPHICS_WRITE,
    P.BREAK_GLASS,
  ]),
  PHYSICIAN_ASSISTANT: new Set([
    ...CLINICAL_BASE,
    P.TELEHEALTH_HOST,
    P.NOTE_SIGN,
    P.ECR_READ,
    P.PATIENT_DEMOGRAPHICS_WRITE,
    P.BREAK_GLASS,
  ]),
  REGISTERED_NURSE: new Set([...CLINICAL_BASE, P.BREAK_GLASS]),
  MEDICAL_ASSISTANT: new Set([...CLINICAL_BASE]),
  BEHAVIORAL_HEALTH_CLINICIAN: new Set([
    ...CLINICAL_BASE,
    P.TELEHEALTH_HOST,
    P.NOTE_SIGN,
    P.PATIENT_PSYCHOTHERAPY_READ,
    P.PATIENT_PSYCHOTHERAPY_WRITE,
    P.BREAK_GLASS,
  ]),
  LAB_TECH: new Set([
    P.FACILITY_READ,
    P.PATIENT_DEMOGRAPHICS_READ,
    P.PATIENT_CLINICAL_READ,
    P.SELF_SESSIONS_MANAGE,
  ]),
  PHARMACIST: new Set([
    P.FACILITY_READ,
    P.PATIENT_DEMOGRAPHICS_READ,
    P.PATIENT_CLINICAL_READ,
    P.SELF_SESSIONS_MANAGE,
  ]),
  // Minimum necessary: front desk sees demographics and insurance, never clinical notes.
  FRONT_DESK: new Set([
    P.FACILITY_READ,
    P.SCHEDULE_READ,
    P.SCHEDULE_MANAGE,
    P.PATIENT_DEMOGRAPHICS_READ,
    P.PATIENT_DEMOGRAPHICS_WRITE,
    P.PATIENT_INSURANCE_READ,
    P.PATIENT_INSURANCE_WRITE,
    P.SELF_SESSIONS_MANAGE,
  ]),
  SCHEDULER: new Set([
    P.FACILITY_READ,
    P.SCHEDULE_READ,
    P.SCHEDULE_MANAGE,
    P.PATIENT_DEMOGRAPHICS_READ,
    P.SELF_SESSIONS_MANAGE,
  ]),
  // Billing sees codes and diagnoses (billing category), not psychotherapy notes or full clinical notes.
  BILLING_SPECIALIST: new Set([
    P.FACILITY_READ,
    P.PATIENT_DEMOGRAPHICS_READ,
    P.PATIENT_INSURANCE_READ,
    P.PATIENT_INSURANCE_WRITE,
    P.PATIENT_BILLING_READ,
    P.PATIENT_BILLING_WRITE,
    P.SELF_SESSIONS_MANAGE,
  ]),
  MEDICAL_CODER: new Set([
    P.FACILITY_READ,
    P.PATIENT_DEMOGRAPHICS_READ,
    P.PATIENT_BILLING_READ,
    P.PATIENT_BILLING_WRITE,
    P.SELF_SESSIONS_MANAGE,
  ]),
  COMPLIANCE_OFFICER: new Set([
    P.ORG_READ,
    P.ECR_READ,
    P.FACILITY_READ,
    P.AUDIT_READ,
    P.AUDIT_VERIFY,
    P.COMPLIANCE_ALERT_READ,
    P.BREAK_GLASS,
    P.SELF_SESSIONS_MANAGE,
  ]),
  PATIENT: new Set([P.SELF_SESSIONS_MANAGE]),
  PROXY: new Set([P.SELF_SESSIONS_MANAGE]),
  INTERPRETER: new Set([]),
};

// Any role that can read some patient category, or break the glass, may request patient records.
for (const perms of Object.values(ROLE_PERMISSIONS)) {
  const set = perms as Set<Permission>;
  if ([...set].some((p) => p.startsWith("patient.") || p === Permission.BREAK_GLASS))
    set.add(Permission.PATIENT_RECORD_ACCESS);
}

export function roleHasPermission(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].has(permission);
}

export function anyRoleHasPermission(roles: Iterable<Role>, permission: Permission): boolean {
  for (const role of roles) if (roleHasPermission(role, permission)) return true;
  return false;
}

export function isStaffRole(role: Role): boolean {
  return STAFF_ROLES.has(role);
}

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ALL_ROLES as string[]).includes(value);
}
