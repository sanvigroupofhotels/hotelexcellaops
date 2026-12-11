import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { assertSuperAdmin } from "@/lib/audit-admin-policy";

export async function clearPaymentAuditFlagServer(
  paymentId: string,
  caller: { id: string; email?: string | null } | null,
  dbClient: any,
) {
  assertSuperAdmin(caller);
  const cleanId = paymentId.trim();
  if (!cleanId) throw new Error("paymentId is required");

  const clearedAt = new Date().toISOString();
  const { data, error } = await dbClient
    .from("booking_payments")
    .update({
      ocr_flag_cleared_at: clearedAt,
      ocr_flag_cleared_by: caller!.id,
    })
    .eq("id", cleanId)
    .select("*")
    .single();

  if (error) throw new Error(error.message);
  return data;
}

/**
 * Super Admin 1-click audit approval: stamps `ocr_flag_cleared_at` and
 * `ocr_flag_cleared_by` on a flagged payment while retaining historical OCR metadata.
 */
export const clearPaymentAuditFlag = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => z.object({ paymentId: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: userRes, error } = await supabaseAdmin.auth.admin.getUserById(context.userId);
    if (error) throw new Error(error.message);
    const caller = userRes?.user
      ? { id: userRes.user.id, email: userRes.user.email ?? null }
      : null;
    return clearPaymentAuditFlagServer(data.paymentId, caller, supabaseAdmin);
  });
