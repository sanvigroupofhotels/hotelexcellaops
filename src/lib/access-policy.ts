/** Roles must come from the authenticated user's protected role rows. */
export function hasAdministratorAccess(roles: readonly string[]) {
  return roles.some((role) => {
    const r = (role ?? "").trim().toLowerCase();
    return r === "admin" || r === "owner";
  });
}

/** Mirrors caller-scoped front-desk data access, including legacy role aliases. */
export function canAccessFrontdeskData(roles: readonly string[]) {
  return roles.some((role) => {
    const r = (role ?? "").trim().toLowerCase();
    return ["admin", "owner", "fo_staff", "reception"].includes(r);
  });
}

export const DEFAULT_ABANDON_MINUTES = 5;

export const SUPER_ADMIN_ONLY_ERROR =
  "Forbidden: Only Super Admin can manage Administrator accounts.";

export type SuperAdminCallerInput = {
  role?: string | null;
  roles?: readonly string[] | null;
  email?: string | null;
  id?: string | null;
};

export function isSuperAdminCaller(roles: readonly string[], email?: string | null): boolean;
export function isSuperAdminCaller(caller: SuperAdminCallerInput): boolean;
export function isSuperAdminCaller(
  rolesOrCaller: readonly string[] | SuperAdminCallerInput,
  email?: string | null,
): boolean {
  const caller = Array.isArray(rolesOrCaller)
    ? undefined
    : (rolesOrCaller as SuperAdminCallerInput);
  const roles: readonly string[] = caller
    ? [...(caller.roles ?? []), ...(caller.role ? [caller.role] : [])]
    : (rolesOrCaller as readonly string[]);
  const resolvedEmail = caller ? caller.email : email;
  const hasAdminRole = roles.some((role) => (role ?? "").trim().toLowerCase() === "admin");
  if (hasAdminRole) return true;
  return (resolvedEmail ?? "").trim().toLowerCase() === "shobhan.india@gmail.com";
}

export function assertCanManageRoleTarget(opts: {
  callerRoles: readonly string[];
  callerEmail?: string | null;
  targetRoles?: readonly string[];
  nextRole?: string | null;
}) {
  if (isSuperAdminCaller(opts.callerRoles, opts.callerEmail)) return;
  const targetIsAdmin = (opts.targetRoles ?? []).some(
    (role) => (role ?? "").trim().toLowerCase() === "admin",
  );
  const assigningAdmin = (opts.nextRole ?? "").trim().toLowerCase() === "admin";
  if (targetIsAdmin || assigningAdmin) {
    throw new Error(SUPER_ADMIN_ONLY_ERROR);
  }
}

export const ALLOWED_HOUSEKEEPING_PATHS = ["/housekeeping", "/laundry", "/my-hr"] as const;

export function isHousekeepingAllowedPath(pathname: string): boolean {
  return ALLOWED_HOUSEKEEPING_PATHS.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`),
  );
}

export const ALLOWED_KITCHEN_PATHS = ["/kitchen", "/menu", "/my-hr", "/staff-management/kiosk"] as const;

export function isKitchenAllowedPath(pathname: string): boolean {
  return ALLOWED_KITCHEN_PATHS.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`),
  );
}

export function inheritedRolePermissions(role: string, matrix: readonly { role_key: string; permission_key: string }[]) {
  return new Set(matrix.filter((row) => row.role_key === role || (role === "owner" && row.role_key === "admin")).map((row) => row.permission_key));
}