/** Operations is a role group, not a literal subscription role. */
export const OPERATIONS_ROLES = ["admin", "owner", "reception", "fo_staff", "manager", "operations"];
export const SUPER_ADMIN_ROLES = ["admin", "owner", "super_admin"];
export function pushAudienceMatches(audience: string | null, roles: string[]) {
  if (!audience) return true;
  if (audience === "operations") {
    return roles.some((role) => OPERATIONS_ROLES.includes(role));
  }
  if (audience === "super_admin") {
    return roles.some((role) => SUPER_ADMIN_ROLES.includes(role));
  }
  return roles.includes(audience);
}