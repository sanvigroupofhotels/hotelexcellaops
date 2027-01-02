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

  const rpcPatch: Record<string, any> = {};
  if (patch.amount !== undefined) rpcPatch.amount = effectiveAmount;
  if (patch.payment_mode !== undefined) rpcPatch.payment_mode = effectiveMode;
  if (patch.collected_by !== undefined) rpcPatch.collected_by = effectiveCollectedBy;
  if (patch.occurred_at !== undefined) rpcPatch.occurred_at = patch.occurred_at;
  if (patch.notes !== undefined) rpcPatch.notes = patch.notes;
  if (patch.utr !== undefined) rpcPatch.utr = patch.utr?.trim() || null;
  if (patch.paid_to !== undefined) rpcPatch.paid_to = patch.paid_to?.trim() || null;
  if (patch.ocr_image_path !== undefined) rpcPatch.ocr_image_path = patch.ocr_image_path;
  if (patch.ocr_data !== undefined) rpcPatch.ocr_data = patch.ocr_data;

  const { data: updated, error: rpcErr } = await supabase.rpc("update_booking_payment_atomic", {
    p_id: input.id,
    p_patch: rpcPatch,
    p_actor_email: userEmail ?? null,
  });
  if (rpcErr) throw rpcErr;
  return updated;
}

export async function executeDeleteBookingPayment(
  supabase: any,
  userId: string,
  userEmail: string | null,
  input: { id: string },
) {
  await assertServerPaymentEditAccess(supabase, userId);

  const { data: res, error: rpcErr } = await supabase.rpc("delete_booking_payment_atomic", {
    p_id: input.id,
    p_actor_email: userEmail ?? null,
  });
  if (rpcErr) throw rpcErr;
  return res ?? { deleted: true, id: input.id };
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
