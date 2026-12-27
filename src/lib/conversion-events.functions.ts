import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  enqueueBookingPurchaseConversion,
  enqueueVerifiedBookingRefundConversion,
  logConversionOutboxEvent,
  reconcileMissingPurchaseConversions,
  reconcileMissingRefundConversions,
  resolveBookingAttributionWithLead,
  withdrawAnalyticsConsentForBooking,
} from "@/lib/conversion-dispatcher.server";

const pmsConversionInputSchema = z.object({
  booking_id: z.string().uuid(),
  kind: z.enum(["purchase", "refund"]),
  refunded_amount_inr: z.number().positive().optional(),
  refund_reference: z.string().trim().min(1).max(120).optional(),
});

export async function assertBookingConversionEnqueueAuthorized(
  callerSupabase: any,
  userId: string,
  bookingId: string,
): Promise<boolean> {
  if (!callerSupabase || !userId || !bookingId) {
    return false;
  }
  const [{ data: visibleBooking, error: visErr }, { data: perms, error: permErr }] =
    await Promise.all([
      callerSupabase.from("bookings").select("id").eq("id", bookingId).maybeSingle(),
      callerSupabase.rpc("my_permissions"),
    ]);

  if (visErr) throw visErr;
  if (permErr) throw permErr;
  if (!visibleBooking?.id) return false;

  const permSet = new Set(Array.isArray(perms) ? perms.map((p: unknown) => String(p)) : []);
  const allowedPerms = ["bookings.edit", "bookings.create", "bookings.checkin", "payments.record", "payments.create"];
  if (allowedPerms.some((p) => permSet.has(p))) {
    return true;
  }

  const { data: isAdmin, error: adminErr } = await callerSupabase.rpc("is_admin");
  if (adminErr) throw adminErr;
  return Boolean(isAdmin);
}

/**
 * Authenticated PMS conversion hook (best-effort, non-blocking to caller).
 * Resolves explicit/windowed lead attribution on `purchase` and verified
 * `booking_payments` refund reference on `refund`.
 */
export const enqueuePmsBookingConversion = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => pmsConversionInputSchema.parse(input))
  .handler(async ({ data, context }) => {
    try {
      const authorized = await assertBookingConversionEnqueueAuthorized(
        context.supabase,
        context.userId,
        data.booking_id,
      );
      if (!authorized) {
        return { ok: false, reason: "forbidden" };
      }

      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { data: booking, error: bErr } = await supabaseAdmin
        .from("bookings")
        .select(
          "id, property_id, booking_reference, status, amount, advance_paid, lead_source, source_channel, deleted_at, phone, created_at, attribution, attribution_captured_at",
        )
        .eq("id", data.booking_id)
        .maybeSingle();
      if (bErr) throw bErr;
      if (!booking) return { ok: false, reason: "booking_not_found" };

      if (data.kind === "refund") {
        if (!(Number(data.refunded_amount_inr) > 0) || !data.refund_reference) {
          return { ok: false, reason: "missing_refund_details" };
        }
        // Verify refund payment record server-side rather than trusting caller-supplied amount/reference.
        const { data: refundRow, error: rErr } = await supabaseAdmin
          .from("booking_payments")
          .select("id, booking_id, amount, is_refund")
          .eq("id", data.refund_reference)
          .eq("booking_id", booking.id)
          .eq("is_refund", true)
          .maybeSingle();
        if (rErr) throw rErr;
        const verifiedAmount = Number((refundRow as any)?.amount ?? 0);
        if (!refundRow || !(verifiedAmount > 0)) {
          return { ok: false, reason: "refund_payment_not_found" };
        }
        const res = await enqueueVerifiedBookingRefundConversion({
          supabaseAdmin,
          booking: booking as any,
          refundedAmountInr: verifiedAmount,
          refundReference: String((refundRow as any).id),
        });
        return { ok: true, ...res };
      }

      const { attribution } = await resolveBookingAttributionWithLead({
        supabaseAdmin,
        booking: booking as any,
      });

      if (!booking.attribution && attribution) {
        await supabaseAdmin
          .from("bookings")
          .update({
            attribution,
            attribution_captured_at: attribution.captured_at ?? new Date().toISOString(),
          } as any)
          .eq("id", booking.id)
          .is("attribution", null);
      }

      const res = await enqueueBookingPurchaseConversion({
        supabaseAdmin,
        booking: booking as any,
        attribution,
      });
      return { ok: true, ...res };
    } catch (err: any) {
      logConversionOutboxEvent("error", {
        action: "pms_enqueue_failed",
        booking_id: data.booking_id,
        event_name: data.kind,
        channel: "ga4_mp",
        error: err?.message ?? String(err),
      });
      return { ok: false, error: "enqueue_failed" };
    }
  });

export const runConversionOutboxReconciliation = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input?: { property_id?: string; limit?: number }) =>
    z
      .object({
        property_id: z.string().trim().min(1).max(80).optional(),
        limit: z.number().int().min(1).max(200).optional(),
      })
      .optional()
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { data: isAdmin } = await context.supabase.rpc("is_admin");
    if (!isAdmin) throw new Error("Forbidden: Admin or Owner access required");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const [purchases, refunds] = await Promise.all([
      reconcileMissingPurchaseConversions({
        supabaseAdmin,
        propertyId: data?.property_id,
        limit: data?.limit,
      }),
      reconcileMissingRefundConversions({
        supabaseAdmin,
        propertyId: data?.property_id,
        limit: data?.limit,
      }),
    ]);
    return { ...purchases, refunds };
  });

/**
 * Verifies caller-scoped authorization before withdrawing analytics consent for a booking:
 * caller must hold `bookings.edit` AND be able to read the booking via RLS.
 */
export async function assertBookingConsentWithdrawalAuthorized(
  callerSupabase: any,
  userId: string,
  bookingId: string,
): Promise<void> {
  if (!callerSupabase || !userId || !bookingId) {
    throw new Error("Unauthorized");
  }
  const [{ data: hasEdit, error: permErr }, { data: visibleBooking, error: visErr }] =
    await Promise.all([
      callerSupabase.rpc("has_permission", {
        _permission_key: "bookings.edit",
        _user_id: userId,
      }),
      callerSupabase.from("bookings").select("id").eq("id", bookingId).maybeSingle(),
    ]);

  if (permErr) throw permErr;
  if (visErr) throw visErr;
  if (!hasEdit || !visibleBooking?.id) {
    throw new Error("Forbidden: not authorized to modify analytics consent for this booking.");
  }
}

export const withdrawBookingAnalyticsConsent = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { booking_id: string }) =>
    z.object({ booking_id: z.string().uuid() }).parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertBookingConsentWithdrawalAuthorized(
      context.supabase,
      context.userId,
      data.booking_id,
    );
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    return withdrawAnalyticsConsentForBooking({
      supabaseAdmin,
      bookingId: data.booking_id,
    });
  });
