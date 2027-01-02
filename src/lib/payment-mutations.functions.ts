import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { hasAdministratorAccess } from "@/lib/access-policy";
import { validateManualPaymentPatch } from "@/lib/booking-payments-api";
import type { MasterDataRow } from "@/lib/master-data-api";
import type { ValidatedPaymentOcrResult } from "@/lib/payment-ocr-validation";

async function assertServerPaymentEditAccess(supabase: any, userId: string) {
  const [{ data: roleRows, error: roleErr }, { data: permRows, error: permErr }] = await Promise.all([
    supabase.from("user_roles").select("role").eq("user_id", userId),
    supabase.rpc("my_permissions"),
  ]);
  if (roleErr) throw roleErr;
  if (permErr) throw permErr;

  const roles = ((roleRows ?? []) as Array<{ role: string }>).map((r) => String(r.role ?? ""));
  const perms = new Set<string>(
    ((permRows ?? []) as Array<{ my_permissions?: string } | string>)
      .map((r) => (typeof r === "string" ? r : r?.my_permissions))
      .filter((v): v is string => Boolean(v)),
  );
  if (!hasAdministratorAccess(roles) || !perms.has("reporting.payments.view")) {
    throw new Error("Forbidden: Admin or Owner role with reporting.payments.view permission is required.");
  }
  const primaryRole = roles.find((r) => r.trim().toLowerCase() === "admin") ?? roles[0] ?? null;
  return { roles, primaryRole };
}

function paymentAuditSnapshot(row: Record<string, any>) {
  return {
    amount: Number(row.amount ?? 0),
    payment_mode: String(row.payment_mode ?? ""),
    utr: row.utr ?? null,
    paid_to: row.paid_to ?? null,
    collected_by: row.collected_by ?? null,
    occurred_at: row.occurred_at ?? null,
    notes: row.notes ?? null,
    is_refund: Boolean(row.is_refund),
  };
}

async function writeStrictPaymentAudit(
  supabase: any,
  opts: {
    userId: string;
    actorEmail: string | null;
    actorRole: string | null;
    propertyId: string | null;
    bookingId: string;
    paymentId: string;
    action: "payment_updated" | "payment_deleted";
    summary: string;
    notes: string;
    before: Record<string, any>;
    after: Record<string, any> | null;
  },
) {
  const { error: actErr } = await supabase.from("activity_log" as any).insert({
    user_id: opts.userId,
    actor_email: opts.actorEmail,
    page: "Payments",
    action: opts.action,
    entity_type: "booking_payment",
    entity_id: opts.paymentId,
    entity_reference: String(opts.before.payment_mode ?? ""),
    summary: opts.summary,
    before: opts.before,
    after: opts.after,
    metadata: { booking_id: opts.bookingId, property_id: opts.propertyId },
    property_id: opts.propertyId,
    source: "manual",
  });
  if (actErr) {
    throw new Error(`Payment audit log failed (${opts.action}): ${actErr.message ?? "insert error"}`);
  }

  const { error: bkActErr } = await supabase.from("booking_activities" as any).insert({
    booking_id: opts.bookingId,
    actor_id: opts.userId,
    actor_name: opts.actorEmail ?? "Staff",
    actor_role: opts.actorRole,
    action: opts.action,
    notes: opts.notes,
    metadata: {
      payment_id: opts.paymentId,
      before: opts.before,
      ...(opts.after ? { after: opts.after } : {}),
    },
  });
  if (bkActErr) {
    throw new Error(`Booking payment timeline audit failed (${opts.action}): ${bkActErr.message ?? "insert error"}`);
  }
}

export async function executeUpdateBookingPayment(
  supabase: any,
  userId: string,
  userEmail: string | null,
  input: {
    id: string;
    patch: {
      amount?: number;
      payment_mode?: string;
      collected_by?: string;
      occurred_at?: string;
      notes?: string | null;
      utr?: string | null;
      paid_to?: string | null;
      ocr_image_path?: string | null;
      ocr_data?: any;
    };
  },
) {
  const { roles, primaryRole } = await assertServerPaymentEditAccess(supabase, userId);

  const { data: existing, error: fetchErr } = await supabase
    .from("booking_payments" as any)
    .select("*")
    .eq("id", input.id)
    .maybeSingle();
  if (fetchErr) throw fetchErr;
  if (!existing) throw new Error("Payment record not found");

  const { data: bookingRow, error: bkErr } = await supabase
    .from("bookings" as any)
    .select("id,property_id")
    .eq("id", existing.booking_id)
    .maybeSingle();
  if (bkErr) throw bkErr;
  if (!bookingRow) throw new Error("Parent booking not found or inaccessible");

  const { data: modeRows } = await supabase
    .from("master_data" as any)
    .select("label,value,active,allowed_roles,allowed_user_emails")
    .eq("category", "payment_method");

  const patch = input.patch;
  const effectiveAmount = patch.amount !== undefined ? Number(patch.amount) : Number(existing.amount);
  const effectiveMode = patch.payment_mode !== undefined ? patch.payment_mode : existing.payment_mode;
  const effectiveCollectedBy = patch.collected_by !== undefined ? patch.collected_by : existing.collected_by;
  const effectiveIsRefund = Boolean(existing.is_refund);
  const effectiveOcrPath = patch.ocr_image_path !== undefined ? patch.ocr_image_path : existing.ocr_image_path;
  const effectiveOcrData = (patch.ocr_data !== undefined ? patch.ocr_data : existing.ocr_data) as Partial<ValidatedPaymentOcrResult> | null | undefined;

  validateManualPaymentPatch({
    amount: effectiveAmount,
    paymentMode: effectiveMode,
    collectedBy: effectiveCollectedBy,
    isRefund: effectiveIsRefund,
    ocrImagePath: effectiveOcrPath,
    ocrData: effectiveOcrData,
    userEmail,
    primaryUserRole: primaryRole,
    resolvedUserRoles: roles,
    modeRows: (modeRows ?? []) as unknown as MasterDataRow[],
  });

  const row: Record<string, any> = {};
  if (patch.amount !== undefined) row.amount = effectiveAmount;
  if (patch.payment_mode !== undefined) row.payment_mode = effectiveMode;
  if (patch.collected_by !== undefined) row.collected_by = effectiveCollectedBy;
  if (patch.occurred_at !== undefined) row.occurred_at = patch.occurred_at;
  if (patch.notes !== undefined) row.notes = patch.notes;
  if (patch.utr !== undefined) row.utr = patch.utr?.trim() || null;
  if (patch.paid_to !== undefined) row.paid_to = patch.paid_to?.trim() || null;
  if (patch.ocr_image_path !== undefined) row.ocr_image_path = patch.ocr_image_path;
  if (patch.ocr_data !== undefined) row.ocr_data = patch.ocr_data;

  const { data: updated, error: updErr } = await supabase
    .from("booking_payments" as any)
    .update(row)
    .eq("id", input.id)
    .select()
    .single();
  if (updErr) throw updErr;

  const beforeSnap = paymentAuditSnapshot(existing);
  const afterSnap = paymentAuditSnapshot(updated);
  await writeStrictPaymentAudit(supabase, {
    userId,
    actorEmail: userEmail,
    actorRole: primaryRole,
    propertyId: bookingRow.property_id ?? null,
    bookingId: existing.booking_id,
    paymentId: updated.id,
    action: "payment_updated",
    summary: `Updated payment · ₹${beforeSnap.amount} (${beforeSnap.payment_mode}) → ₹${afterSnap.amount} (${afterSnap.payment_mode})`,
    notes: `Updated payment · ₹${beforeSnap.amount} (${beforeSnap.payment_mode}) → ₹${afterSnap.amount} (${afterSnap.payment_mode})${afterSnap.utr ? ` · Ref ${afterSnap.utr}` : ""}`,
    before: beforeSnap,
    after: afterSnap,
  });

  return updated;
}

export async function executeDeleteBookingPayment(
  supabase: any,
  userId: string,
  userEmail: string | null,
  input: { id: string },
) {
  const { primaryRole } = await assertServerPaymentEditAccess(supabase, userId);

  const { data: existing, error: fetchErr } = await supabase
    .from("booking_payments" as any)
    .select("*")
    .eq("id", input.id)
    .maybeSingle();
  if (fetchErr) throw fetchErr;
  if (!existing) throw new Error("Payment record not found");

  const { data: bookingRow, error: bkErr } = await supabase
    .from("bookings" as any)
    .select("id,property_id")
    .eq("id", existing.booking_id)
    .maybeSingle();
  if (bkErr) throw bkErr;
  if (!bookingRow) throw new Error("Parent booking not found or inaccessible");

  const { error: delErr } = await supabase
    .from("booking_payments" as any)
    .delete()
    .eq("id", input.id);
  if (delErr) throw delErr;

  const beforeSnap = paymentAuditSnapshot(existing);
  await writeStrictPaymentAudit(supabase, {
    userId,
    actorEmail: userEmail,
    actorRole: primaryRole,
    propertyId: bookingRow.property_id ?? null,
    bookingId: existing.booking_id,
    paymentId: existing.id,
    action: "payment_deleted",
    summary: `Deleted ${beforeSnap.is_refund ? "refund" : "payment"} · ₹${beforeSnap.amount} · ${beforeSnap.payment_mode}`,
    notes: `Deleted ${beforeSnap.is_refund ? "refund" : "payment"} · ₹${beforeSnap.amount} · ${beforeSnap.payment_mode}${beforeSnap.utr ? ` · Ref ${beforeSnap.utr}` : ""}`,
    before: beforeSnap,
    after: null,
  });

  return { deleted: true, id: existing.id };
}

export const updateBookingPaymentServerFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z.object({
      id: z.string().min(1),
      patch: z.object({
        amount: z.number().positive().optional(),
        payment_mode: z.string().min(1).optional(),
        collected_by: z.string().min(1).optional(),
        occurred_at: z.string().optional(),
        notes: z.string().nullable().optional(),
        utr: z.string().nullable().optional(),
        paid_to: z.string().nullable().optional(),
        ocr_image_path: z.string().nullable().optional(),
        ocr_data: z.any().optional(),
      }),
    }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const ctx = context as { supabase: any; userId: string; userEmail?: string | null };
    return executeUpdateBookingPayment(ctx.supabase, ctx.userId, ctx.userEmail ?? null, data);
  });

export const deleteBookingPaymentServerFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => z.object({ id: z.string().min(1) }).parse(input))
  .handler(async ({ data, context }) => {
    const ctx = context as { supabase: any; userId: string; userEmail?: string | null };
    return executeDeleteBookingPayment(ctx.supabase, ctx.userId, ctx.userEmail ?? null, data);
  });
