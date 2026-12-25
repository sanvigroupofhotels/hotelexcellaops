import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { isFabHotelsChannelBooking } from "@/lib/fabhotels-rates";
import {
  FABHOTELS_ID_MISMATCH_MESSAGE,
  FABHOTELS_ID_UNREADABLE_MESSAGE,
  matchGuestIdName,
  type GuestIdMatchReason,
} from "@/lib/guest-id-name-match";
import { verifyGuestIdImageWithAI } from "@/lib/guest-id-verification.server";

export interface VerifyFabHotelsGuestIdResult {
  required: boolean;
  skipped: boolean;
  matched: boolean;
  reason: GuestIdMatchReason | "non_fabhotels";
  bookingGuestName: string;
  extractedName: string | null;
  docTypeDetected: string | null;
  confidence: "high" | "medium" | "low" | null;
  ocrReason: string | null;
  message: string | null;
}

export const verifyFabHotelsGuestId = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z
      .object({
        bookingId: z.string().uuid(),
        imageData: z.string().min(20).refine((s) => s.trim().startsWith("data:image/"), {
          message: "imageData must be an image data URL",
        }),
      })
      .parse(input),
  )
  .handler(async ({ data, context }): Promise<VerifyFabHotelsGuestIdResult> => {
    const { data: booking, error } = await context.supabase
      .from("bookings")
      .select("id, property_id, guest_name, lead_source, source_channel, booking_reference")
      .eq("id", data.bookingId)
      .maybeSingle();

    if (error) throw error;
    if (!booking) throw new Error("Booking not found or access denied.");

    const bookingGuestName = String((booking as any).guest_name ?? "").trim();
    if (!isFabHotelsChannelBooking(booking as any)) {
      return {
        required: false,
        skipped: true,
        matched: true,
        reason: "non_fabhotels",
        bookingGuestName,
        extractedName: null,
        docTypeDetected: null,
        confidence: null,
        ocrReason: null,
        message: null,
      };
    }

    const ocr = await verifyGuestIdImageWithAI(data.imageData.trim());
    const match = matchGuestIdName(bookingGuestName, ocr.extracted_name, {
      readable: ocr.readable,
      isIdDocument: ocr.is_id_document,
    });

    const message = match.matched
      ? null
      : match.reason === "unreadable"
        ? FABHOTELS_ID_UNREADABLE_MESSAGE
        : FABHOTELS_ID_MISMATCH_MESSAGE;

    return {
      required: true,
      skipped: false,
      matched: match.matched,
      reason: match.reason,
      bookingGuestName,
      extractedName: ocr.extracted_name,
      docTypeDetected: ocr.doc_type_detected,
      confidence: ocr.confidence,
      ocrReason: ocr.reason,
      message,
    };
  });

export const recordFabHotelsIdOverride = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z
      .object({
        bookingId: z.string().uuid(),
        extractedName: z.string().max(120).nullable().optional(),
        matchStatus: z.enum(["mismatch", "unreadable"]),
        reason: z.string().trim().min(5, "Override reason must be at least 5 characters.").max(500),
        source: z.enum(["reception", "copilot"]).optional().default("reception"),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const [{ data: roleRows, error: roleErr }, { data: booking, error: bErr }, { data: profile }] =
      await Promise.all([
        context.supabase.from("user_roles").select("role").eq("user_id", context.userId),
        context.supabase
          .from("bookings")
          .select("id, property_id, guest_name, lead_source, source_channel, booking_reference")
          .eq("id", data.bookingId)
          .maybeSingle(),
        context.supabase
          .from("profiles")
          .select("display_name, email")
          .eq("id", context.userId)
          .maybeSingle(),
      ]);

    if (roleErr) throw roleErr;
    if (bErr) throw bErr;
    if (!booking) throw new Error("Booking not found or access denied.");

    const roles = ((roleRows as any[]) ?? []).map((r) => String(r?.role ?? "").toLowerCase());
    const isAdminOrOwner = roles.some((r) => r === "admin" || r === "owner");
    if (!isAdminOrOwner) {
      throw new Error("Only Admin or Owner can override a FabHotels ID name mismatch.");
    }

    const actorName = String(
      (profile as any)?.display_name ||
        (profile as any)?.email ||
        (context.claims as any)?.email ||
        "Admin",
    );
    const actorRole = roles.includes("owner") ? "owner" : "admin";
    const bookingGuestName = String((booking as any).guest_name ?? "").trim();
    const extracted = data.extractedName?.trim() || null;

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error: actErr } = await supabaseAdmin.from("booking_activities" as any).insert({
      booking_id: data.bookingId,
      actor_id: context.userId,
      actor_name: actorName,
      actor_role: actorRole,
      action: "fabhotels_id_name_override",
      notes: `FabHotels ID name override (${data.matchStatus}) by ${actorName}: ${data.reason.trim()}`,
      metadata: {
        match_status: data.matchStatus,
        booking_guest_name: bookingGuestName,
        extracted_name: extracted,
        reason: data.reason.trim(),
        source: data.source,
      },
    } as any);
    if (actErr) throw actErr;

    return { ok: true };
  });
