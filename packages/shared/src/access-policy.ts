/**
 * Attribute-based access policy for patient data (spec §3).
 *
 * This is a pure function so it can be exhaustively unit tested and reused by the API, the
 * realtime gateway and (later) the FHIR server. Callers gather the facts (roles, care
 * relationships, active break-the-glass session, labels) and the policy returns a decision plus
 * obligations that the caller MUST honour (e.g. flag the audit event for review).
 *
 * Rules that vary by state or organization live in a rule table (`SensitivityRuleTable`), never
 * in branching logic here.
 */
import { anyRoleHasPermission, Permission, Role } from "./rbac.js";

export const DataCategory = {
  DEMOGRAPHICS: "DEMOGRAPHICS",
  INSURANCE: "INSURANCE",
  CLINICAL: "CLINICAL",
  PSYCHOTHERAPY: "PSYCHOTHERAPY",
  BILLING: "BILLING",
} as const;
export type DataCategory = (typeof DataCategory)[keyof typeof DataCategory];

export type AccessMode = "read" | "write";

export const SensitivityLabel = {
  PSYCHOTHERAPY_NOTE: "PSYCHOTHERAPY_NOTE",
  SUD_PART2: "SUD_PART2",
  HIV: "HIV",
  GENETIC: "GENETIC",
  REPRODUCTIVE_HEALTH: "REPRODUCTIVE_HEALTH",
  MINOR_CONFIDENTIAL: "MINOR_CONFIDENTIAL",
  VIP_RESTRICTED: "VIP_RESTRICTED",
} as const;
export type SensitivityLabel = (typeof SensitivityLabel)[keyof typeof SensitivityLabel];

export const Obligation = {
  /** Every access is flagged for compliance review (VIP / restricted patients). */
  FLAG_FOR_REVIEW: "FLAG_FOR_REVIEW",
  /** Access happened under break-the-glass; audit must be flagged. */
  BREAK_GLASS_ACCESS: "BREAK_GLASS_ACCESS",
  /** 42 CFR Part 2 data: any output must carry the redisclosure notice. */
  PART2_REDISCLOSURE_NOTICE: "PART2_REDISCLOSURE_NOTICE",
  /** Sensitive label accessed; audit event records the label. */
  SENSITIVE_LABEL_ACCESS: "SENSITIVE_LABEL_ACCESS",
} as const;
export type Obligation = (typeof Obligation)[keyof typeof Obligation];

export const DenyReason = {
  CROSS_TENANT: "CROSS_TENANT",
  MISSING_PERMISSION: "MISSING_PERMISSION",
  NO_CARE_RELATIONSHIP: "NO_CARE_RELATIONSHIP",
  AUTHOR_ONLY: "AUTHOR_ONLY",
  LABEL_RESTRICTED: "LABEL_RESTRICTED",
  HIDDEN_FROM_PROXY: "HIDDEN_FROM_PROXY",
  BREAK_GLASS_READ_ONLY: "BREAK_GLASS_READ_ONLY",
} as const;
export type DenyReason = (typeof DenyReason)[keyof typeof DenyReason];

export type AllowBasis = "CARE_RELATIONSHIP" | "BREAK_GLASS" | "ADMINISTRATIVE" | "AUTHOR";

export interface LabelRule {
  /** Only the author of the resource (or users it was explicitly shared with) may read it. */
  authorOnly: boolean;
  /** An active care relationship is required; administrative (non-clinical) access is not enough. */
  requiresCareRelationship: boolean;
  /** Whether break-the-glass can unlock this label. */
  breakGlassAllowed: boolean;
  /** Whether a PROXY (e.g. parent) can ever see it. */
  visibleToProxy: boolean;
  obligations: Obligation[];
}

export type SensitivityRuleTable = Readonly<Record<SensitivityLabel, LabelRule>>;

/**
 * Platform default label rules. Organizations / states override individual entries; the
 * assumptions behind each default are documented in docs/policy-assumptions.md.
 */
export const DEFAULT_SENSITIVITY_RULES: SensitivityRuleTable = {
  PSYCHOTHERAPY_NOTE: {
    authorOnly: true,
    requiresCareRelationship: true,
    breakGlassAllowed: false,
    visibleToProxy: false,
    obligations: [Obligation.SENSITIVE_LABEL_ACCESS],
  },
  SUD_PART2: {
    authorOnly: false,
    requiresCareRelationship: true,
    // 42 CFR §2.51 permits disclosure to medical personnel in a bona fide medical emergency.
    breakGlassAllowed: true,
    visibleToProxy: false,
    obligations: [Obligation.SENSITIVE_LABEL_ACCESS, Obligation.PART2_REDISCLOSURE_NOTICE],
  },
  HIV: {
    authorOnly: false,
    requiresCareRelationship: true,
    breakGlassAllowed: true,
    visibleToProxy: false,
    obligations: [Obligation.SENSITIVE_LABEL_ACCESS],
  },
  GENETIC: {
    authorOnly: false,
    requiresCareRelationship: true,
    breakGlassAllowed: true,
    visibleToProxy: false,
    obligations: [Obligation.SENSITIVE_LABEL_ACCESS],
  },
  REPRODUCTIVE_HEALTH: {
    authorOnly: false,
    requiresCareRelationship: true,
    breakGlassAllowed: true,
    visibleToProxy: false,
    obligations: [Obligation.SENSITIVE_LABEL_ACCESS],
  },
  MINOR_CONFIDENTIAL: {
    authorOnly: false,
    requiresCareRelationship: true,
    breakGlassAllowed: true,
    visibleToProxy: false,
    obligations: [Obligation.SENSITIVE_LABEL_ACCESS],
  },
  VIP_RESTRICTED: {
    authorOnly: false,
    requiresCareRelationship: false,
    breakGlassAllowed: true,
    visibleToProxy: true,
    obligations: [Obligation.FLAG_FOR_REVIEW],
  },
};

export interface AccessSubject {
  userId: string;
  /** Roles the user holds in the active organization/facility context. */
  roles: readonly Role[];
  organizationId: string | null;
  /** Facilities in the active organization where the user is affiliated. */
  affiliatedFacilityIds: readonly string[];
}

export interface AccessPatient {
  id: string;
  organizationId: string;
  /** Patient-level labels (e.g. VIP_RESTRICTED). */
  labels: readonly SensitivityLabel[];
}

export interface AccessResource {
  /** Resource-level labels (e.g. a single SUD_PART2 note). */
  labels: readonly SensitivityLabel[];
  authorUserId?: string;
  sharedWithUserIds?: readonly string[];
}

export interface AccessFacts {
  /** Facilities where the subject has an active care relationship with this patient. */
  careRelationshipFacilityIds: readonly string[];
  /** Whether the subject has an unexpired break-the-glass session for this patient. */
  activeBreakGlass: boolean;
}

export interface AccessRequest {
  subject: AccessSubject;
  patient: AccessPatient;
  category: DataCategory;
  mode: AccessMode;
  resource?: AccessResource;
  facts: AccessFacts;
  rules?: SensitivityRuleTable;
}

export type AccessDecision =
  | { allow: true; basis: AllowBasis; obligations: Obligation[] }
  | { allow: false; reason: DenyReason; canBreakGlass: boolean };

const CATEGORY_PERMISSION: Record<DataCategory, Record<AccessMode, Permission>> = {
  DEMOGRAPHICS: { read: Permission.PATIENT_DEMOGRAPHICS_READ, write: Permission.PATIENT_DEMOGRAPHICS_WRITE },
  INSURANCE: { read: Permission.PATIENT_INSURANCE_READ, write: Permission.PATIENT_INSURANCE_WRITE },
  CLINICAL: { read: Permission.PATIENT_CLINICAL_READ, write: Permission.PATIENT_CLINICAL_WRITE },
  PSYCHOTHERAPY: {
    read: Permission.PATIENT_PSYCHOTHERAPY_READ,
    write: Permission.PATIENT_PSYCHOTHERAPY_WRITE,
  },
  BILLING: { read: Permission.PATIENT_BILLING_READ, write: Permission.PATIENT_BILLING_WRITE },
};

/** Categories that always require a treatment relationship (or break-the-glass). */
const CARE_RELATIONSHIP_CATEGORIES: ReadonlySet<DataCategory> = new Set([
  DataCategory.CLINICAL,
  DataCategory.PSYCHOTHERAPY,
]);

/** What break-the-glass unlocks: emergency read of the core chart, never psychotherapy notes. */
const BREAK_GLASS_CATEGORIES: ReadonlySet<DataCategory> = new Set([
  DataCategory.DEMOGRAPHICS,
  DataCategory.INSURANCE,
  DataCategory.CLINICAL,
]);

function deny(reason: DenyReason, canBreakGlass = false): AccessDecision {
  return { allow: false, reason, canBreakGlass };
}

export function evaluateAccess(req: AccessRequest): AccessDecision {
  const rules = req.rules ?? DEFAULT_SENSITIVITY_RULES;
  const { subject, patient, category, mode, facts } = req;
  const labels = new Set<SensitivityLabel>([...patient.labels, ...(req.resource?.labels ?? [])]);
  const labelRules = [...labels].map((l) => rules[l]);
  const obligations = new Set<Obligation>(labelRules.flatMap((r) => r.obligations));

  // 1. Tenant isolation. Cross-organization access goes through the consent/EMPI workflow, never here.
  if (subject.organizationId === null || subject.organizationId !== patient.organizationId) {
    return deny(DenyReason.CROSS_TENANT);
  }

  // 2. Proxies never see labels that are hidden from proxies (e.g. adolescent-confidential care).
  if (subject.roles.includes(Role.PROXY) && labelRules.some((r) => !r.visibleToProxy)) {
    return deny(DenyReason.HIDDEN_FROM_PROXY);
  }

  const hasCategoryPermission = anyRoleHasPermission(subject.roles, CATEGORY_PERMISSION[category][mode]);
  const mayBreakGlass = anyRoleHasPermission(subject.roles, Permission.BREAK_GLASS);
  const affiliated = new Set(subject.affiliatedFacilityIds);
  const hasCareRelationship = facts.careRelationshipFacilityIds.some((f) => affiliated.has(f));

  // 3. Author-only labels (psychotherapy notes): only the author or explicit share recipients.
  if (labelRules.some((r) => r.authorOnly)) {
    const res = req.resource;
    const isAuthor = res?.authorUserId === subject.userId;
    const isShared = res?.sharedWithUserIds?.includes(subject.userId) ?? false;
    if (!isAuthor && !isShared) return deny(DenyReason.AUTHOR_ONLY);
    if (!hasCategoryPermission) return deny(DenyReason.MISSING_PERMISSION);
    return { allow: true, basis: "AUTHOR", obligations: [...obligations] };
  }

  const needsCareRelationship =
    CARE_RELATIONSHIP_CATEGORIES.has(category) || labelRules.some((r) => r.requiresCareRelationship);
  const labelsAllowBreakGlass = labelRules.every((r) => r.breakGlassAllowed);
  const breakGlassCoversCategory = BREAK_GLASS_CATEGORIES.has(category);
  const breakGlassEligible = mayBreakGlass && labelsAllowBreakGlass && breakGlassCoversCategory;

  // 4. Normal path: permission + (care relationship when required).
  if (hasCategoryPermission && (!needsCareRelationship || hasCareRelationship)) {
    return {
      allow: true,
      basis: needsCareRelationship ? "CARE_RELATIONSHIP" : "ADMINISTRATIVE",
      obligations: [...obligations],
    };
  }

  // 5. Break-the-glass path: time-boxed emergency read access only.
  if (facts.activeBreakGlass && breakGlassEligible) {
    if (mode === "write") return deny(DenyReason.BREAK_GLASS_READ_ONLY);
    obligations.add(Obligation.BREAK_GLASS_ACCESS);
    return { allow: true, basis: "BREAK_GLASS", obligations: [...obligations] };
  }

  const canBreakGlass = breakGlassEligible && mode === "read";
  if (!hasCategoryPermission) return deny(DenyReason.MISSING_PERMISSION, canBreakGlass);
  if (!labelsAllowBreakGlass && labels.size > 0 && !hasCareRelationship) {
    return deny(DenyReason.LABEL_RESTRICTED, false);
  }
  return deny(DenyReason.NO_CARE_RELATIONSHIP, canBreakGlass);
}
