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
import { verifyGuestIdImageWithAI, type GuestIdOcrResult } from "@/lib/guest-id-verification.server";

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

export const FABHOTELS_ACTIVE_VERIFICATION_STATUSES = [
  "Pending",
  "Confirmed",
  "Advance Paid",
  "Full Paid",
  "Checked-In",
] as const;

async function resolveFabHotelsVerificationBookings(
  supabase: any,
  opts: { bookingId?: string | null; customerId?: string | null },
): Promise<{ bookings: any[]; isFabHotels: boolean }> {
  if (opts.bookingId) {
    const { data: booking, error } = await supabase
      .from("bookings")
      .select("id, property_id, guest_name, lead_source, source_channel, booking_reference")
      .eq("id", opts.bookingId)
      .maybeSingle();
    if (error) throw error;
    if (!booking) throw new Error("Booking not found or access denied.");
    return { bookings: [booking], isFabHotels: isFabHotelsChannelBooking(booking as any) };
  }

  if (opts.customerId) {
    const { data: rows, error } = await supabase
      .from("bookings")
      .select("id, property_id, guest_name, lead_source, source_channel, booking_reference, status, check_in, created_at")
      .eq("customer_id", opts.customerId)
      .is("deleted_at", null)
      .in("status", [...FABHOTELS_ACTIVE_VERIFICATION_STATUSES])
      .order("check_in", { ascending: true })
      .order("created_at", { ascending: false });
    if (error) throw error;
    const fabBookings = ((rows as any[]) ?? []).filter((b) => isFabHotelsChannelBooking(b));
    return { bookings: fabBookings, isFabHotels: fabBookings.length > 0 };
  }

  return { bookings: [], isFabHotels: false };
}

function evaluateFabHotelsBookingsMatch(
  fabBookings: ReadonlyArray<any>,
  ocr: GuestIdOcrResult,
) {
  const failures: Array<{ booking: any; reason: GuestIdMatchReason }> = [];
  const distinctNames: string[] = [];
  for (const b of fabBookings) {
    const name = String(b?.guest_name ?? "").trim();
    if (name && !distinctNames.includes(name)) distinctNames.push(name);
    const match = matchGuestIdName(name, ocr.extracted_name, {
      readable: ocr.readable,
      isIdDocument: ocr.is_id_document,
    });
    if (!match.matched) {
      failures.push({ booking: b, reason: match.reason });
    }
  }
  const primaryReason: GuestIdMatchReason = failures[0]?.reason ?? "exact";
  return {
    matched: failures.length === 0,
    reason: primaryReason,
    bookingGuestName: distinctNames.join(" / "),
    failures,
  };
}

export async function executeVerifyFabHotelsGuestId({
  data,
  context,
  verifyFn = verifyGuestIdImageWithAI,
}: {
  data: { bookingId?: string | null; customerId?: string | null; imageData: string };
  context: { supabase: any };
  verifyFn?: (imageDataUrl: string) => Promise<GuestIdOcrResult>;
}): Promise<VerifyFabHotelsGuestIdResult> {
  const { bookings, isFabHotels } = await resolveFabHotelsVerificationBookings(context.supabase, {
    bookingId: data.bookingId,
    customerId: data.customerId,
  });

  if (bookings.length === 0 || !isFabHotels) {
    const bookingGuestName = String(bookings[0]?.guest_name ?? "").trim();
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

  const ocr = await verifyFn(data.imageData.trim());
  const evalRes = evaluateFabHotelsBookingsMatch(bookings, ocr);

  const message = evalRes.matched
    ? null
    : evalRes.reason === "unreadable"
      ? FABHOTELS_ID_UNREADABLE_MESSAGE
      : FABHOTELS_ID_MISMATCH_MESSAGE;

  return {
    required: true,
    skipped: false,
    matched: evalRes.matched,
    reason: evalRes.reason,
    bookingGuestName: evalRes.bookingGuestName,
    extractedName: ocr.extracted_name,
    docTypeDetected: ocr.doc_type_detected,
    confidence: ocr.confidence,
    ocrReason: ocr.reason,
    message,
  };
}

export const verifyFabHotelsGuestId = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z
      .object({
        bookingId: z.string().uuid().nullable().optional(),
        customerId: z.string().uuid().nullable().optional(),
        imageData: z.string().min(20).refine((s) => s.trim().startsWith("data:image/"), {
          message: "imageData must be an image data URL",
        }),
      })
      .refine((v) => Boolean(v.bookingId || v.customerId), {
        message: "bookingId or customerId is required",
      })
      .parse(input),
  )
  .handler(async ({ data, context }): Promise<VerifyFabHotelsGuestIdResult> =>
    executeVerifyFabHotelsGuestId({ data, context }),
  );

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

const uploadFilePayloadSchema = z.object({
  dataUrl: z.string().min(20).refine((s) => s.trim().startsWith("data:image/"), {
    message: "File must be an image data URL",
  }),
  contentType: z.string().trim().min(3).max(80).default("image/jpeg"),
  ext: z.string().trim().min(2).max(10).default("jpg"),
});

export const createVerifiedGuestDocumentSchema = z.object({
  bookingId: z.string().uuid().nullable().optional(),
  customerId: z.string().uuid().nullable().optional(),
  docType: z.string().trim().min(1).max(60),
  notes: z.string().max(1000).nullable().optional(),
  uploadedByName: z.string().max(120).nullable().optional(),
  source: z.string().max(60).nullable().optional(),
  allowMissingFront: z.boolean().optional().default(false),
  front: uploadFilePayloadSchema.nullable().optional(),
  back: uploadFilePayloadSchema.nullable().optional(),
  selfie: uploadFilePayloadSchema.nullable().optional(),
  overrideReason: z.string().max(500).nullable().optional(),
});

export type CreateVerifiedGuestDocumentInput = z.infer<typeof createVerifiedGuestDocumentSchema>;

function decodeImageDataUrl(dataUrl: string): Uint8Array {
  const idx = dataUrl.indexOf("base64,");
  if (idx === -1) throw new Error("Invalid image data URL.");
  const b64 = dataUrl.slice(idx + 7).trim();
  return new Uint8Array(Buffer.from(b64, "base64"));
}

export async function executeCreateVerifiedGuestDocument({
  data,
  context,
  verifyFn = verifyGuestIdImageWithAI,
  adminDb,
}: {
  data: CreateVerifiedGuestDocumentInput;
  context: { supabase: any; userId: string; claims?: any };
  verifyFn?: (imageDataUrl: string) => Promise<GuestIdOcrResult>;
  adminDb?: any;
}) {
  if (!data.bookingId && !data.customerId) {
    throw new Error("Document must be linked to a booking or a customer");
  }
  if (!data.front && !data.allowMissingFront) {
    throw new Error("Front side is mandatory");
  }
  if (!data.front && !data.back && !data.selfie) {
    throw new Error("Please choose at least one file to upload");
  }

  const { bookings, isFabHotels } = data.front
    ? await resolveFabHotelsVerificationBookings(context.supabase, {
        bookingId: data.bookingId,
        customerId: data.customerId,
      })
    : { bookings: [], isFabHotels: false };

  if (bookings.length > 0 && data.front && isFabHotels) {
    const ocr = await verifyFn(data.front.dataUrl.trim());
    const evalRes = evaluateFabHotelsBookingsMatch(bookings, ocr);

    if (!evalRes.matched) {
      const reasonTrimmed = String(data.overrideReason ?? "").trim();
      if (reasonTrimmed.length < 5) {
        throw new Error(
          evalRes.reason === "unreadable"
            ? FABHOTELS_ID_UNREADABLE_MESSAGE
            : FABHOTELS_ID_MISMATCH_MESSAGE,
        );
      }

      const [{ data: roleRows, error: roleErr }, { data: profile }] = await Promise.all([
        context.supabase.from("user_roles").select("role").eq("user_id", context.userId),
        context.supabase
          .from("profiles")
          .select("display_name, email")
          .eq("id", context.userId)
          .maybeSingle(),
      ]);
      if (roleErr) throw roleErr;

      const roles = ((roleRows as any[]) ?? []).map((r) => String(r?.role ?? "").toLowerCase());
      const isAdminOrOwner = roles.some((r) => r === "admin" || r === "owner");
      if (!isAdminOrOwner) {
        throw new Error("Only Admin or Owner can override a FabHotels ID name mismatch.");
      }

      const actorName = String(
        (profile as any)?.display_name ||
          (profile as any)?.email ||
          (context.claims as any)?.email ||
          data.uploadedByName ||
          "Admin",
      );
      const actorRole = roles.includes("owner") ? "owner" : "admin";
      const resolvedAdmin =
        adminDb ?? (await import("@/integrations/supabase/client.server")).supabaseAdmin;
      for (const failure of evalRes.failures) {
        const failedGuestName = String(failure.booking?.guest_name ?? "").trim();
        const matchStatus = failure.reason === "unreadable" ? "unreadable" : "mismatch";
        const { error: actErr } = await resolvedAdmin.from("booking_activities" as any).insert({
          booking_id: failure.booking.id,
          actor_id: context.userId,
          actor_name: actorName,
          actor_role: actorRole,
          action: "fabhotels_id_name_override",
          notes: `FabHotels ID name override (${matchStatus}) by ${actorName}: ${reasonTrimmed}`,
          metadata: {
            match_status: matchStatus,
            booking_guest_name: failedGuestName,
            extracted_name: ocr.extracted_name ?? null,
            reason: reasonTrimmed,
            source: data.source === "copilot" ? "copilot" : "reception",
          },
        } as any);
        if (actErr) throw actErr;
      }
    }
  }

  const insertRes = await context.supabase
    .from("guest_documents" as any)
    .insert({
      booking_id: data.bookingId ?? null,
      customer_id: data.customerId ?? null,
      doc_type: data.docType,
      notes: data.notes ?? null,
      uploaded_by: context.userId,
      uploaded_by_name: data.uploadedByName ?? (context.claims as any)?.email ?? "Staff",
      source: data.source ?? "Reception",
      user_id: context.userId,
    } as any)
    .select()
    .single();
  if (insertRes.error) throw insertRes.error;
  const row = insertRes.data as any;

  const scope = data.bookingId ? `${data.bookingId}` : `customer/${data.customerId}`;
  const patch: Record<string, string> = {};
  try {
    for (const kind of ["front", "back", "selfie"] as const) {
      const f = data[kind];
      if (!f) continue;
      const ext = f.ext.replace(/[^a-z0-9]/gi, "").toLowerCase() || "jpg";
      const storagePath = `${scope}/${row.id}/${kind}.${ext}`;
      const bytes = decodeImageDataUrl(f.dataUrl);
      const { error: upErr } = await context.supabase.storage
        .from("guest-documents")
        .upload(storagePath, bytes, {
          upsert: true,
          cacheControl: "3600",
          contentType: f.contentType || "image/jpeg",
        });
      if (upErr) throw upErr;
      patch[`${kind}_path`] = storagePath;
    }

    const { data: updated, error: updErr } = await context.supabase
      .from("guest_documents" as any)
      .update(patch as any)
      .eq("id", row.id)
      .select()
      .single();
    if (updErr) throw updErr;
    return updated;
  } catch (err) {
    await context.supabase.from("guest_documents" as any).delete().eq("id", row.id);
    throw err;
  }
}

export const createVerifiedGuestDocumentFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => createVerifiedGuestDocumentSchema.parse(input))
  .handler(async ({ data, context }) =>
    executeCreateVerifiedGuestDocument({ data, context }),
  );
