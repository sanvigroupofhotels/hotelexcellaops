import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  buildPostStayFollowupMessage,
  canTransitionPostStayFollowup,
  POST_STAY_FOLLOWUP_STATUSES,
  type PostStayFollowupRow,
  type PostStayFollowupStatus,
} from "@/lib/post-stay-followups-core";
import { normalizePropertyId } from "@/lib/property-domain";

function isMissingTableError(err: any): boolean {
  const msg = String(err?.message ?? err?.details ?? "").toLowerCase();
  return msg.includes("post_stay_followups") && (msg.includes("does not exist") || msg.includes("could not find"));
}

async function assertPropertyAccess(supabase: any, propertyId: string): Promise<void> {
  const { data, error } = await supabase.rpc("has_property_access", { _property_id: propertyId });
  if (error || !data) {
    throw new Error("Forbidden — no access to this property.");
  }
}

export async function ensurePostStayFollowupDraftServer(
  supabaseAdmin: any,
  bookingId: string,
): Promise<{ created: boolean; reason?: string; row?: PostStayFollowupRow }> {
  const cleanBookingId = (bookingId ?? "").trim();
  if (!cleanBookingId) return { created: false, reason: "missing_booking_id" };

  const { data: booking, error: bookingErr } = await supabaseAdmin
    .from("bookings")
    .select("id, property_id, booking_reference, customer_id, guest_name, status")
    .eq("id", cleanBookingId)
    .maybeSingle();

  if (bookingErr || !booking) {
    return { created: false, reason: "booking_not_found" };
  }
  if (!booking.customer_id) {
    return { created: false, reason: "no_customer" };
  }
  if (booking.status !== "Checked-Out" && booking.status !== "Stay Completed") {
    return { created: false, reason: "not_checked_out" };
  }
  const propertyId = normalizePropertyId(booking.property_id);

  const { data: existing, error: existingErr } = await supabaseAdmin
    .from("post_stay_followups")
    .select("*")
    .eq("property_id", propertyId)
    .eq("booking_id", booking.id)
    .maybeSingle();

  if (existingErr) {
    if (isMissingTableError(existingErr)) return { created: false, reason: "table_not_migrated" };
    throw existingErr;
  }
  if (existing) {
    return { created: false, reason: "already_exists", row: existing as PostStayFollowupRow };
  }

  const messageText = buildPostStayFollowupMessage({
    guestName: booking.guest_name,
    propertyId,
    bookingReference: booking.booking_reference,
  });

  const { data: inserted, error: insertErr } = await supabaseAdmin
    .from("post_stay_followups")
    .upsert(
      {
        property_id: propertyId,
        booking_id: booking.id,
        booking_reference: booking.booking_reference,
        customer_id: booking.customer_id,
        status: "Pending Approval",
        message_text: messageText,
      },
      { onConflict: "property_id,booking_id", ignoreDuplicates: true },
    )
    .select("*")
    .maybeSingle();

  if (insertErr) {
    if (isMissingTableError(insertErr)) return { created: false, reason: "table_not_migrated" };
    throw insertErr;
  }

  return { created: Boolean(inserted), row: (inserted ?? undefined) as PostStayFollowupRow | undefined };
}

export const createPostStayFollowupDraftFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ bookingId: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: booking } = await supabaseAdmin
      .from("bookings" as any)
      .select("property_id")
      .eq("id", data.bookingId)
      .maybeSingle();
    if (!booking) return { created: false, reason: "booking_not_found" };
    await assertPropertyAccess((context as any).supabase, normalizePropertyId((booking as any).property_id));
    return ensurePostStayFollowupDraftServer(supabaseAdmin, data.bookingId);
  });

export const listCustomerPostStayFollowupsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({ customerId: z.string().uuid(), propertyId: z.string().optional() }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const ctxSupabase = (context as any).supabase;
    let query = ctxSupabase
      .from("post_stay_followups")
      .select("*")
      .eq("customer_id", data.customerId)
      .order("created_at", { ascending: false });

    const prop = (data.propertyId ?? "").trim();
    if (prop && prop !== "all") {
      query = query.eq("property_id", normalizePropertyId(prop));
    }

    const { data: rows, error } = await query;
    if (error) {
      if (isMissingTableError(error)) return [] as PostStayFollowupRow[];
      throw error;
    }
    return (rows ?? []) as PostStayFollowupRow[];
  });

export const listPropertyPostStayFollowupsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({ propertyId: z.string().min(1) }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const ctxSupabase = (context as any).supabase;
    const pid = normalizePropertyId(data.propertyId);
    await assertPropertyAccess(ctxSupabase, pid);

    const { data: rows, error } = await ctxSupabase
      .from("post_stay_followups")
      .select("*")
      .eq("property_id", pid)
      .in("status", ["Pending Approval", "Approved"])
      .order("created_at", { ascending: false })
      .limit(100);

    if (error) {
      if (isMissingTableError(error)) return [] as PostStayFollowupRow[];
      throw error;
    }
    return (rows ?? []) as PostStayFollowupRow[];
  });

export const updatePostStayFollowupFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        id: z.string().uuid(),
        message_text: z.string().trim().min(1).max(2000).optional(),
        status: z.enum(POST_STAY_FOLLOWUP_STATUSES).optional(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const ctxSupabase = (context as any).supabase;
    const userId = (context as any).userId as string;

    const { data: existing, error: fetchErr } = await ctxSupabase
      .from("post_stay_followups")
      .select("*")
      .eq("id", data.id)
      .maybeSingle();

    if (fetchErr) throw fetchErr;
    if (!existing) throw new Error("Follow-up draft not found.");

    const currentStatus = existing.status as PostStayFollowupStatus;
    const nextStatus = (data.status ?? currentStatus) as PostStayFollowupStatus;
    if (!canTransitionPostStayFollowup(currentStatus, nextStatus)) {
      throw new Error(`Cannot change follow-up status from ${currentStatus} to ${nextStatus}.`);
    }

    const now = new Date().toISOString();
    const patch: Record<string, any> = {
      updated_at: now,
    };
    if (data.message_text !== undefined) {
      if (currentStatus === "Sent") {
        throw new Error("Cannot edit a follow-up that has already been marked Sent.");
      }
      patch.message_text = data.message_text;
    }
    if (data.status !== undefined && data.status !== currentStatus) {
      patch.status = nextStatus;
      if (nextStatus === "Approved") {
        patch.approved_by = userId;
        patch.approved_at = now;
      } else if (nextStatus === "Sent") {
        patch.sent_at = now;
        if (!existing.approved_by) {
          patch.approved_by = userId;
          patch.approved_at = now;
        }
      }
    }

    const { data: updated, error: updateErr } = await ctxSupabase
      .from("post_stay_followups")
      .update(patch)
      .eq("id", data.id)
      .select("*")
      .single();

    if (updateErr) throw updateErr;
    return updated as PostStayFollowupRow;
  });
