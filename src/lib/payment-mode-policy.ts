import { isAuditSuperAdminEmail } from "@/lib/audit-admin-policy";
import type { MasterDataRow } from "@/lib/master-data-api";

export const PAYMENT_MODE_ROLE_OPTIONS = [
  { value: "fo_staff", label: "Reception" },
  { value: "admin", label: "Admin" },
  { value: "owner", label: "Owner" },
  { value: "housekeeping", label: "Housekeeping" },
  { value: "kitchen", label: "Kitchen" },
] as const;

export const DEFAULT_COLLECTION_MODES_BY_ROLE: Record<string, readonly string[]> = {
  fo_staff: ["Cash", "UPI"],
  reception: ["Cash", "UPI"],
  admin: ["Cash", "UPI"],
  owner: ["Cash", "UPI"],
};

function normalizeRole(role: string): string {
  const r = role.trim().toLowerCase();
  return r === "reception" ? "fo_staff" : r;
}

function matchesDefaultForRole(modeLabelOrValue: string, userRoles: ReadonlyArray<string>): boolean {
  const norm = modeLabelOrValue.trim().toLowerCase();
  const normalizedRoles = userRoles.map(normalizeRole);
  for (const r of normalizedRoles) {
    const allowed = DEFAULT_COLLECTION_MODES_BY_ROLE[r];
    if (allowed?.some((m) => m.toLowerCase() === norm)) return true;
  }
  return false;
}

/**
 * Pure payment mode policy resolver shared across `usePaymentModes()` hook
 * and server/API enforcement in `createBookingPayment`.
 */
export function resolvePermittedPaymentModes(opts: {
  rows: ReadonlyArray<Pick<MasterDataRow, "label" | "value" | "active" | "allowed_roles" | "allowed_user_emails">>;
  fallbackModes: ReadonlyArray<string>;
  purpose?: "collection" | "reporting";
  userEmail?: string | null;
  userRole?: string | null;
  userRoles?: ReadonlyArray<string>;
}): string[] {
  const purpose = opts.purpose ?? "collection";
  const activeRows = opts.rows.filter((r) => r.active);
  const allLabels = activeRows.length > 0 ? activeRows.map((r) => r.label) : [...opts.fallbackModes];

  if (purpose === "reporting") {
    return allLabels;
  }

  const normalizedEmail = (opts.userEmail ?? "").trim().toLowerCase();
  const roles = [
    ...(opts.userRoles ?? []),
    ...(opts.userRole ? [opts.userRole] : []),
  ].map(normalizeRole);

  if (isAuditSuperAdminEmail(opts.userEmail)) {
    return allLabels;
  }
  if (roles.length === 0 && !normalizedEmail) {
    return [];
  }

  // If Master Data has rows, check row-level `allowed_roles` / `allowed_user_emails`
  // when configured; otherwise enforce hardcoded defaults.
  if (activeRows.length > 0) {
    const anyCustomConfigured = activeRows.some(
      (r) => r.allowed_roles != null || (r.allowed_user_emails != null && r.allowed_user_emails.length > 0),
    );
    if (anyCustomConfigured) {
      return activeRows
        .filter((r) => {
          const emailMatch =
            Boolean(normalizedEmail) &&
            (r.allowed_user_emails ?? []).some((e) => e.trim().toLowerCase() === normalizedEmail);
          if (emailMatch) return true;

          if (r.allowed_roles != null) {
            return r.allowed_roles.some((role) => roles.includes(normalizeRole(role)));
          }
          // Brand-new custom row without `allowed_roles` saved yet: fall back to role defaults if matching label/value
          return matchesDefaultForRole(r.label, roles) || matchesDefaultForRole(r.value, roles);
        })
        .map((r) => r.label);
    }
    return activeRows
      .filter((r) => matchesDefaultForRole(r.label, roles) || matchesDefaultForRole(r.value, roles))
      .map((r) => r.label);
  }

  return opts.fallbackModes.filter((m) => matchesDefaultForRole(m, roles));
}

export function isPaymentModePermittedForUser(opts: {
  mode: string;
  rows: ReadonlyArray<Pick<MasterDataRow, "label" | "value" | "active" | "allowed_roles" | "allowed_user_emails">>;
  fallbackModes: ReadonlyArray<string>;
  userEmail?: string | null;
  userRole?: string | null;
  userRoles?: ReadonlyArray<string>;
}): boolean {
  if (isAuditSuperAdminEmail(opts.userEmail)) return true;
  const target = opts.mode.trim().toLowerCase();
  if (!target) return false;

  const allowedLabels = resolvePermittedPaymentModes({
    rows: opts.rows,
    fallbackModes: opts.fallbackModes,
    purpose: "collection",
    userEmail: opts.userEmail,
    userRoles: opts.userRoles,
  });

  if (allowedLabels.some((m) => m.trim().toLowerCase() === target)) return true;

  // Also check matching `value` (e.g. "cash" vs renamed label) on permitted active rows
  const activeRows = opts.rows.filter((r) => r.active);
  return activeRows.some(
    (r) =>
      allowedLabels.includes(r.label) &&
      r.value.trim().toLowerCase() === target,
  );
}
