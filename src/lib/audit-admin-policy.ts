export type AuditSoftDeleteTarget = "activity_log" | "booking_activities" | "booking_payment_activities";

export function isAuditSuperAdminEmail(email?: string | null): boolean {
  const normalized = (email ?? "").trim().toLowerCase();
  if (!normalized) return false;
  return normalized === "shobhan.india@gmail.com" || normalized.includes("shoban");
}

export function assertSuperAdmin(user: { id?: string | null; email?: string | null } | null | undefined): asserts user is { id: string; email: string } {
  if (!user?.id || !isAuditSuperAdminEmail(user.email)) {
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
