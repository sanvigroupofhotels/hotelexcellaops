import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { sendTransactionalEmail } from "@/lib/email-service";
import { renderBookingConfirmationEmail } from "@/lib/email-templates/booking-confirmation";
import { renderInvoiceShareEmail } from "@/lib/email-templates/invoice-share";
import { DEFAULT_PROPERTY_ID, getGuestPortalUrl } from "@/lib/property-domain";
import { resolvePropertyBranding } from "@/lib/branding";
import { buildInvoiceDocument } from "@/lib/invoice-document";
import { formatGuestParty } from "@/lib/pricing";

export async function assertBookingEmailAuthorized(
  callerSupabase: any,
  bookingId: string,
): Promise<void> {
  if (!callerSupabase || !bookingId) {
    throw new Error("Unauthorized");
  }
  const [{ data: canAccess, error: roleErr }, { data: visibleBooking, error: visErr }] =
    await Promise.all([
      callerSupabase.rpc("can_access_frontdesk_data"),
      callerSupabase.from("bookings").select("id").eq("id", bookingId).maybeSingle(),
    ]);
  if (roleErr) throw roleErr;
  if (visErr) throw visErr;
  if (!canAccess || !visibleBooking?.id) {
    throw new Error("Forbidden: not authorized to email this booking.");
  }
}

export const sendBookingConfirmationEmailFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z.object({
      booking_id: z.string().uuid(),
      to_email: z.string().trim().email().optional(),
    }).parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertBookingEmailAuthorized(context.supabase, data.booking_id);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: booking, error } = await supabaseAdmin
      .from("bookings")
      .select("*")
      .eq("id", data.booking_id)
      .maybeSingle();
    if (error) throw error;
    if (!booking) throw new Error("Booking not found");

    const targetEmail = (data.to_email || (booking as any).email || "").trim();
    if (!targetEmail) throw new Error("Guest email address is required");

    if (data.to_email && !(booking as any).email) {
      await supabaseAdmin.from("bookings").update({ email: data.to_email } as any).eq("id", data.booking_id);
    }

    const propertyId = String((booking as any).property_id || DEFAULT_PROPERTY_ID);
    const { data: brandingRow } = await supabaseAdmin
      .from("app_settings" as any)
      .select("value")
      .eq("key", `branding:${propertyId}`)
      .maybeSingle();
    const hotel = resolvePropertyBranding(propertyId, (brandingRow as any)?.value ?? {});

    const portalToken = (booking as any).portal_token as string | undefined;
    const portalUrl = portalToken ? getGuestPortalUrl(propertyId, portalToken) : null;

    const totalAmount = Number((booking as any).amount || 0);
    const advancePaid = Number((booking as any).advance_paid || 0);
    const rendered = renderBookingConfirmationEmail({
      hotelName: hotel.name,
      hotelAddress: hotel.address,
      receptionPhone: hotel.phone,
      guestName: String((booking as any).guest_name || "Guest"),
      bookingReference: String((booking as any).booking_reference || ""),
      roomCategory: String((booking as any).room_details || "Standard Room"),
      checkIn: String((booking as any).check_in || ""),
      checkOut: String((booking as any).check_out || ""),
      nights: Number((booking as any).nights || 1),
      guestSummary: formatGuestParty({
        adults: Number((booking as any).adults || 1),
        children: Number((booking as any).children || 0),
      }),
      totalAmount,
      advancePaid,
      balanceDue: Math.max(0, totalAmount - advancePaid),
      portalUrl,
    });

    const res = await sendTransactionalEmail({
      to: targetEmail,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      propertyId,
    });

    await supabaseAdmin.from("booking_activities" as any).insert({
      booking_id: data.booking_id,
      actor_name: "Staff",
      actor_role: "staff",
      action: "note",
      notes: `Booking confirmation emailed to ${targetEmail}${res.simulated ? " (simulated)" : ""}`,
    } as any);

    return { ...res, to: targetEmail };
  });

export const sendInvoiceEmailFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z.object({
      booking_id: z.string().uuid(),
      to_email: z.string().trim().email().optional(),
    }).parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertBookingEmailAuthorized(context.supabase, data.booking_id);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const [{ data: booking }, { data: items }, { data: payments }, { data: charges }] = await Promise.all([
      supabaseAdmin.from("bookings").select("*").eq("id", data.booking_id).maybeSingle(),
      supabaseAdmin.from("booking_items").select("*").eq("booking_id", data.booking_id),
      supabaseAdmin.from("booking_payments").select("*").eq("booking_id", data.booking_id),
      supabaseAdmin.from("booking_charges").select("*").eq("booking_id", data.booking_id),
    ]);
    if (!booking) throw new Error("Booking not found");

    const targetEmail = (data.to_email || (booking as any).email || "").trim();
    if (!targetEmail) throw new Error("Guest email address is required");

    const propertyId = String((booking as any).property_id || DEFAULT_PROPERTY_ID);
    const { data: brandingRow } = await supabaseAdmin
      .from("app_settings" as any)
      .select("value")
      .eq("key", `branding:${propertyId}`)
      .maybeSingle();
    const hotel = resolvePropertyBranding(propertyId, (brandingRow as any)?.value ?? {});

    const model = buildInvoiceDocument({
      booking: booking as any,
      items: (items ?? []) as any,
      payments: (payments ?? []) as any,
      charges: (charges ?? []) as any,
      branding: hotel,
    });

    const portalToken = (booking as any).portal_token as string | undefined;
    const portalUrl = portalToken ? getGuestPortalUrl(propertyId, portalToken) : null;

    const rendered = renderInvoiceShareEmail({
      hotelName: hotel.name,
      invoiceTitle: model.kind,
      invoiceNumber: model.number,
      bookingReference: String((booking as any).booking_reference || ""),
      guestName: String((booking as any).guest_name || "Guest"),
      checkIn: String((booking as any).check_in || ""),
      checkOut: String((booking as any).check_out || ""),
      subtotal: model.totals.subtotal,
      taxes: model.totals.taxes,
      grandTotal: model.totals.total,
      paidAmount: model.totals.paid,
      balanceDue: model.totals.balance,
      portalUrl,
    });

    const res = await sendTransactionalEmail({
      to: targetEmail,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      propertyId,
    });

    await supabaseAdmin.from("booking_activities" as any).insert({
      booking_id: data.booking_id,
      actor_name: "Staff",
      actor_role: "staff",
      action: "note",
      notes: `${model.kind} emailed to ${targetEmail}${res.simulated ? " (simulated)" : ""}`,
    } as any);

    return { ...res, to: targetEmail };
  });

export const sendFabHotelsManualCheckinEmailFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z
      .object({
        booking_id: z.string().uuid(),
        document_id: z.string().uuid(),
        side: z.enum(["front", "back"]),
        idempotency_key: z.string().trim().min(8).max(128),
        resend_of_activity_id: z.string().uuid().optional().nullable(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { executeSendFabHotelsManualCheckinEmail } = await import(
      "@/lib/fabhotels-manual-checkin-server"
    );
    return executeSendFabHotelsManualCheckinEmail({
      data,
      context: { supabase: context.supabase, userId: context.userId },
    });
  });

export const sendFabHotelsMobileRequestEmailFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z
      .object({
        booking_id: z.string().uuid(),
        idempotency_key: z.string().trim().min(8).max(128),
        resend_of_activity_id: z.string().uuid().optional().nullable(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { executeSendFabHotelsMobileRequestEmail } = await import(
      "@/lib/fabhotels-manual-checkin-server"
    );
    return executeSendFabHotelsMobileRequestEmail({
      data,
      context: { supabase: context.supabase, userId: context.userId },
    });
  });

export const sendFabHotelsBulkMobileRequestEmailFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z
      .object({
        booking_ids: z
          .array(z.string().uuid())
          .min(1)
          .max(100)
          .transform((ids) => Array.from(new Set(ids))),
        idempotency_key: z.string().trim().min(8).max(128),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { executeSendFabHotelsBulkMobileRequestEmail } = await import(
      "@/lib/fabhotels-manual-checkin-server"
    );
    return executeSendFabHotelsBulkMobileRequestEmail({
      data,
      context: { supabase: context.supabase, userId: context.userId },
    });
  });
