export type AuditSoftDeleteTarget = "activity_log" | "booking_activities" | "booking_payment_activities";

export function isAuditSuperAdminEmail(email?: string | null, role?: string | null): boolean {
  if ((role ?? "").trim().toLowerCase() === "admin") return true;
  const normalized = (email ?? "").trim().toLowerCase();
  if (!normalized) return false;
  return normalized === "shobhan.india@gmail.com";
}

export const isAuditSuperAdmin = isAuditSuperAdminEmail;

export function assertSuperAdmin(
  user: { id?: string | null; email?: string | null; role?: string | null; roles?: readonly string[] | null } | null | undefined,
): asserts user is { id: string; email: string } {
  const hasAdminRole =
    (user?.role ?? "").trim().toLowerCase() === "admin" ||
    (user?.roles ?? []).some((r) => (r ?? "").trim().toLowerCase() === "admin");
  if (!user?.id || (!hasAdminRole && !isAuditSuperAdminEmail(user.email, user.role))) {
    throw new Error("Forbidden: Super Admin access required");
  }
}

export async function softDeleteAuditEntryServer(
  input: { target: AuditSoftDeleteTarget; id: string },
  user: { id?: string | null; email?: string | null } | null | undefined,
  db: any,
) {
  assertSuperAdmin(user);
  const nowIso = new Date().toISOString();
  const { data, error } = await db
    .from(input.target)
    .update({
      deleted_at: nowIso,
      deleted_by: user.id,
    })
    .eq("id", input.id)
    .select()
    .single();
  if (error) throw new Error(error.message);
  return data;
}

export async function restoreAuditEntryServer(
  input: { target: AuditSoftDeleteTarget; id: string },
  user: { id?: string | null; email?: string | null } | null | undefined,
  db: any,
) {
  assertSuperAdmin(user);
  const { data, error } = await db
    .from(input.target)
    .update({
      deleted_at: null,
      deleted_by: null,
    })
    .eq("id", input.id)
    .select()
    .single();
  if (error) throw new Error(error.message);
  return data;
}
