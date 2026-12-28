import { supabase } from "@/integrations/supabase/client";

export interface CashAuditClose {
  id: string;
  property_id?: string;
  closed_through_date: string;
  closed_by: string | null;
  closed_by_name: string | null;
  closed_at: string;
  reopened_by: string | null;
  reopened_by_name: string | null;
  reopened_at: string | null;
  reopen_reason: string | null;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface CashAuditActivity {
  id: string;
  audit_close_id: string | null;
  actor_id: string | null;
  actor_name: string | null;
  actor_role: string | null;
  action: "audit_closed" | "audit_reopened" | "audit_closed_again";
  closed_through_date: string | null;
  reason: string | null;
  summary: string | null;
  created_at: string;
}

export async function listCashAuditCloses(propertyIdOrContext?: string | unknown): Promise<CashAuditClose[]> {
  const raw = typeof propertyIdOrContext === "string" ? propertyIdOrContext.trim() : undefined;
  const propertyId = raw && raw !== "all" ? raw : undefined;
  let q = supabase
    .from("cash_audit_closes" as any)
    .select("*");
  if (propertyId) q = q.eq("property_id", propertyId);
  const { data, error } = await q.order("closed_at", { ascending: false });
  if (error) throw error;
  return (data ?? []) as unknown as CashAuditClose[];
}

export async function getActiveAuditClose(propertyIdOrContext?: string | unknown): Promise<CashAuditClose | null> {
  const raw = typeof propertyIdOrContext === "string" ? propertyIdOrContext.trim() : undefined;
  const propertyId = raw && raw !== "all" ? raw : undefined;
  let q = supabase
    .from("cash_audit_closes" as any)
    .select("*")
    .eq("active", true);
  if (propertyId) q = q.eq("property_id", propertyId);
  const { data, error } = await q
    .order("closed_through_date", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return (data ?? null) as unknown as CashAuditClose | null;
}

export async function createCashAuditClose(closedThroughDate: string, propertyId?: string): Promise<CashAuditClose> {
  const { data: { user } } = await supabase.auth.getUser();
  const display = (user?.user_metadata as any)?.display_name || user?.email || null;
  let effectivePropertyId = propertyId;
  if (!effectivePropertyId && typeof window !== "undefined") {
    const { getRawActivePropertyIdSnapshot } = await import("@/context/property-context");
    effectivePropertyId = getRawActivePropertyIdSnapshot();
  }
  if (!effectivePropertyId || effectivePropertyId === "all") {
    throw new Error("Please select a specific property to record cash transactions or close cash audit.");
  }
  // Deactivate any prior active close for this property first
  let deactivate = supabase.from("cash_audit_closes" as any).update({ active: false } as any).eq("active", true);
  if (effectivePropertyId) deactivate = deactivate.eq("property_id", effectivePropertyId);
  await deactivate;
  const { data, error } = await supabase
    .from("cash_audit_closes" as any)
    .insert({
      closed_through_date: closedThroughDate,
      closed_by: user?.id ?? null,
      closed_by_name: display,
      active: true,
      ...(effectivePropertyId ? { property_id: effectivePropertyId } : {}),
    } as any)
    .select()
    .single();
  if (error) throw error;
  return data as unknown as CashAuditClose;
}

export async function reopenCashAuditClose(id: string, reason: string): Promise<void> {
  if (!reason?.trim()) throw new Error("Reopen reason is required");
  const { data: { user } } = await supabase.auth.getUser();
  const display = (user?.user_metadata as any)?.display_name || user?.email || null;
  const { error } = await supabase
    .from("cash_audit_closes" as any)
    .update({
      active: false,
      reopened_by: user?.id ?? null,
      reopened_by_name: display,
      reopened_at: new Date().toISOString(),
      reopen_reason: reason.trim(),
    } as any)
    .eq("id", id);
  if (error) throw error;
}

export async function listCashAuditActivities(propertyId?: string | null): Promise<CashAuditActivity[]> {
  let q = propertyId && propertyId !== "all"
    ? supabase
        .from("cash_audit_activities" as any)
        .select("*, cash_audit_closes!inner(property_id)")
        .eq("cash_audit_closes.property_id", propertyId)
    : supabase
        .from("cash_audit_activities" as any)
        .select("*");
  const { data, error } = await q
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) throw error;
  return (data ?? []) as unknown as CashAuditActivity[];
}

const istYmdFormatter = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" });

/** Check (client-side) whether a tx date is covered by the active audit close. */
export function isTxLocked(occurredAt: string, activeClose: CashAuditClose | null): boolean {
  if (!activeClose) return false;
  const d = new Date(occurredAt);
  // Fail closed on invalid timestamps when an active audit close exists.
  if (Number.isNaN(d.getTime())) return true;
  const ymd = istYmdFormatter.format(d);
  return ymd <= activeClose.closed_through_date;
}
