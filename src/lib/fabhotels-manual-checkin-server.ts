import { z } from "zod";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { GUEST_DOC_BUCKET, type GuestDocumentRow } from "@/lib/guest-documents-api";
import {
  buildFabHotelsBulkMobileRequestEmail,
  buildFabHotelsManualCheckinEmail,
  buildFabHotelsMobileRequestEmail,
  buildMimeMessage,
  buildMimeMessageWithAttachment,
  canRequestFabHotelsMobileNumber,
  isFabHotelsBooking,
  isGuestDocumentUsableForManualCheckin,
  sanitizeAttachmentFilename,
} from "@/lib/fabhotels-manual-checkin";

const GMAIL_BASE = "https://connector-gateway.lovable.dev/google_mail/gmail/v1";

export const fabHotelsManualCheckinInputSchema = z.object({
  booking_id: z.string().uuid(),
  document_id: z.string().uuid(),
  side: z.enum(["front", "back"]),
  idempotency_key: z.string().trim().min(8).max(128),
  resend_of_activity_id: z.string().uuid().optional().nullable(),
});

export type FabHotelsManualCheckinInput = z.infer<typeof fabHotelsManualCheckinInputSchema>;

export const fabHotelsMobileRequestInputSchema = z.object({
  booking_id: z.string().uuid(),
  idempotency_key: z.string().trim().min(8).max(128),
  resend_of_activity_id: z.string().uuid().optional().nullable(),
});

export type FabHotelsMobileRequestInput = z.infer<typeof fabHotelsMobileRequestInputSchema>;

export const fabHotelsBulkMobileRequestInputSchema = z.object({
  booking_ids: z
    .array(z.string().uuid())
    .min(1, "Select at least one booking.")
    .max(100, "Maximum 100 bookings per batch.")
    .transform((ids) => Array.from(new Set(ids))),
  idempotency_key: z.string().trim().min(8).max(128),
});

export type FabHotelsBulkMobileRequestInput = z.infer<typeof fabHotelsBulkMobileRequestInputSchema>;

export type FabHotelsSendContext = {
  supabase: any;
  userId: string;
};

export interface GmailSendResult {
  id: string;
  threadId?: string | null;
}

export async function sendViaGmailGateway(
  rawBase64Url: string,
  gatewayKey: string,
  connectionKey: string,
): Promise<GmailSendResult> {
  const res = await fetch(`${GMAIL_BASE}/users/me/messages/send`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${gatewayKey}`,
      "X-Connection-Api-Key": connectionKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ raw: rawBase64Url }),
  });
  if (!res.ok) {
    const bodyText = await res.text().catch(() => "");
    throw new Error(`Gmail send failed (${res.status}): ${bodyText.slice(0, 300) || res.statusText}`);
  }
  const json = (await res.json()) as { id?: string; threadId?: string };
  if (!json?.id) {
    throw new Error("Gmail send succeeded without returning a message ID.");
  }
  return { id: json.id, threadId: json.threadId ?? null };
}

function inferContentTypeAndExt(path: string, blobType?: string): { contentType: string; ext: string } {
  const extMatch = path.match(/\.([a-z0-9]+)$/i);
  const ext = (extMatch?.[1] || "jpg").toLowerCase();
  if (blobType && blobType !== "application/octet-stream") {
    return { contentType: blobType, ext };
  }
  const map: Record<string, string> = {
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
    webp: "image/webp",
    pdf: "application/pdf",
  };
  return { contentType: map[ext] || "image/jpeg", ext };
}

export async function resolveCallerActor(callerSupabase: any, userId: string) {
  const [{ data: prof }, { data: roles }] = await Promise.all([
    callerSupabase.from("profiles").select("display_name,email").eq("id", userId).maybeSingle(),
    callerSupabase.from("user_roles").select("role").eq("user_id", userId),
  ]);
  const roleList = (roles ?? []).map((r: any) => r.role);
  const role =
    roleList.find((r: string) => r === "admin") ??
    roleList.find((r: string) => r === "owner") ??
    roleList[0] ??
    "fo_staff";
  return {
    id: userId,
    name: String((prof as any)?.display_name || (prof as any)?.email || "Staff"),
    role: String(role),
  };
}

export async function executeSendFabHotelsManualCheckinEmail({
  data,
  context,
  gmailSendFn,
  adminDb = supabaseAdmin,
}: {
  data: FabHotelsManualCheckinInput;
  context: FabHotelsSendContext;
  gmailSendFn?: (rawBase64Url: string) => Promise<GmailSendResult>;
  adminDb?: any;
}) {
  if (!context?.userId || !context?.supabase) {
    throw new Error("Unauthorized");
  }

  // 1. Caller authorization via caller-scoped Supabase client.
  const [{ data: canFrontdesk, error: fdErr }, { data: hasEdit, error: permErr }] = await Promise.all([
    context.supabase.rpc("can_access_frontdesk_data"),
    context.supabase.rpc("has_permission", {
      _permission_key: "bookings.edit",
      _user_id: context.userId,
    }),
  ]);
  if (fdErr) throw fdErr;
  if (permErr) throw permErr;
  if (!canFrontdesk || !hasEdit) {
    throw new Error("Forbidden: bookings.edit frontdesk permission is required.");
  }

  // 2. Load booking through caller-scoped client (enforces property RLS).
  const { data: booking, error: bookingErr } = await context.supabase
    .from("bookings")
    .select("*")
    .eq("id", data.booking_id)
    .maybeSingle();
  if (bookingErr) throw bookingErr;
  if (!booking) {
    throw new Error("Booking not found or access denied.");
  }

  if (!isFabHotelsBooking(booking)) {
    throw new Error("Manual check-in request is only available for FabHotels bookings.");
  }

  const externalRef = String((booking as any).external_ref ?? "").trim();
  if (!externalRef) {
    throw new Error("FabHotels booking ID (external_ref) is missing on this booking.");
  }

  // 3. Re-read selected guest document through caller-scoped client.
  const { data: docRow, error: docErr } = await context.supabase
    .from("guest_documents")
    .select("*")
    .eq("id", data.document_id)
    .maybeSingle();
  if (docErr) throw docErr;
  if (!docRow) {
    throw new Error("Selected guest document not found or access denied.");
  }
  const doc = docRow as unknown as GuestDocumentRow;
  const belongsToBooking =
    doc.booking_id === booking.id ||
    (Boolean(booking.customer_id) && doc.customer_id === booking.customer_id);
  if (!belongsToBooking) {
    throw new Error("Selected document does not belong to this booking or guest.");
  }
  if (!isGuestDocumentUsableForManualCheckin(doc)) {
    throw new Error("Selected document is deleted, expired, or has no front/back ID file.");
  }

  const selectedPath = data.side === "front" ? doc.front_path : doc.back_path;
  if (!selectedPath) {
    throw new Error(`Selected document does not have a ${data.side} side file.`);
  }

  // 4. Idempotency check before any external call.
  const { data: existingAttempts, error: existingErr } = await adminDb
    .from("booking_activities")
    .select("*")
    .eq("booking_id", booking.id)
    .eq("action", "fabhotels_manual_checkin_email")
    .is("deleted_at", null)
    .order("created_at", { ascending: false })
    .limit(20);
  if (existingErr) throw existingErr;
  const matchedExisting = (existingAttempts ?? []).find(
    (a: any) => a?.metadata?.idempotency_key === data.idempotency_key,
  );
  if (matchedExisting) {
    const existingStatus = matchedExisting.metadata?.status;
    if (existingStatus === "sent" || existingStatus === "sending") {
      return {
        ok: true as const,
        deduplicated: true,
        activityId: matchedExisting.id as string,
        providerMessageId: (matchedExisting.metadata?.provider_message_id as string) ?? null,
        providerThreadId: (matchedExisting.metadata?.provider_thread_id as string) ?? null,
        externalRef,
        to: matchedExisting.metadata?.to,
        cc: matchedExisting.metadata?.cc,
        subject: matchedExisting.metadata?.subject,
      };
    }
  }

  // 5. Ensure Gmail credentials exist when using the real gateway.
  const gatewayKey = process.env.LOVABLE_API_KEY?.trim() ?? "";
  const gmailKey = process.env.GOOGLE_MAIL_API_KEY?.trim() ?? "";
  if (!gmailSendFn && (!gatewayKey || !gmailKey)) {
    throw new Error("Gmail credentials (LOVABLE_API_KEY / GOOGLE_MAIL_API_KEY) are not configured.");
  }

  // 6. Download private storage object through caller-authorized client.
  const { data: blob, error: dlErr } = await context.supabase.storage
    .from(GUEST_DOC_BUCKET)
    .download(selectedPath);
  if (dlErr || !blob) {
    throw new Error(dlErr?.message || "Failed to download guest ID attachment from private storage.");
  }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const { contentType, ext } = inferContentTypeAndExt(selectedPath, (blob as any).type);
  const filename = sanitizeAttachmentFilename(
    `fabhotels-${externalRef}-${doc.doc_type}-${data.side}.${ext}`,
  );

  // 7. Build email & MIME payload.
  const guestName = String((booking as any).guest_name ?? "").trim() || "Guest";
  const email = buildFabHotelsManualCheckinEmail(externalRef, guestName);
  const { rawBase64Url } = buildMimeMessageWithAttachment({
    from: email.from,
    to: email.to,
    cc: email.cc,
    subject: email.subject,
    text: email.text,
    html: email.html,
    attachment: { filename, contentType, bytes },
  });

  // 8. Reserve 'sending' activity row (without storing storage paths or signed URLs).
  const actor = await resolveCallerActor(context.supabase, context.userId);
  const baseMetadata = {
    status: "sending",
    idempotency_key: data.idempotency_key,
    external_ref: externalRef,
    document_id: doc.id,
    document_type: doc.doc_type,
    side: data.side,
    to: email.to,
    cc: email.cc,
    from: email.from,
    subject: email.subject,
    provider: "gmail",
    resend_of_activity_id: data.resend_of_activity_id ?? null,
    requested_at: new Date().toISOString(),
  };

  const { data: reservedRow, error: reserveErr } = await adminDb
    .from("booking_activities")
    .insert({
      booking_id: booking.id,
      actor_id: actor.id,
      actor_name: actor.name,
      actor_role: actor.role,
      action: "fabhotels_manual_checkin_email",
      from_status: booking.status,
      to_status: booking.status,
      notes: `Sending FabHotels manual check-in email to ${email.to} (${externalRef})`,
      metadata: baseMetadata,
    })
    .select("*")
    .single();

  let activeReservedRow = reservedRow;

  if (reserveErr) {
    if ((reserveErr as any)?.code === "23505") {
      const { data: dupRows } = await adminDb
        .from("booking_activities")
        .select("*")
        .eq("booking_id", booking.id)
        .eq("action", "fabhotels_manual_checkin_email")
        .is("deleted_at", null)
        .order("created_at", { ascending: false })
        .limit(20);
      const dup = (dupRows ?? []).find((a: any) => a?.metadata?.idempotency_key === data.idempotency_key);
      if (dup) {
        const dupStatus = dup.metadata?.status;
        if (dupStatus === "sent" || dupStatus === "sending") {
          return {
            ok: true as const,
            deduplicated: true,
            activityId: dup.id as string,
            providerMessageId: (dup.metadata?.provider_message_id as string) ?? null,
            providerThreadId: (dup.metadata?.provider_thread_id as string) ?? null,
            externalRef,
            to: email.to,
            cc: email.cc,
            subject: email.subject,
          };
        }
        if (dupStatus === "failed") {
          const { data: retriedRow, error: retryErr } = await adminDb
            .from("booking_activities")
            .update({
              notes: `Sending FabHotels manual check-in email to ${email.to} (${externalRef})`,
              metadata: baseMetadata,
            })
            .eq("id", dup.id)
            .select("*")
            .single();
          if (retryErr || !retriedRow) {
            throw retryErr || new Error("Failed to re-reserve failed FabHotels manual check-in email row.");
          }
          activeReservedRow = retriedRow;
        }
      }
    }
    if (!activeReservedRow) throw reserveErr;
  }

  // 9. Dispatch via Gmail API and update audit row.
  try {
    const sent = gmailSendFn
      ? await gmailSendFn(rawBase64Url)
      : await sendViaGmailGateway(rawBase64Url, gatewayKey, gmailKey);

    await adminDb
      .from("booking_activities")
      .update({
        notes: `FabHotels manual check-in email sent to ${email.to} (${externalRef})`,
        metadata: {
          ...baseMetadata,
          status: "sent",
          provider_message_id: sent.id,
          provider_thread_id: sent.threadId ?? null,
          sent_at: new Date().toISOString(),
        },
      })
      .eq("id", activeReservedRow.id);

    return {
      ok: true as const,
      deduplicated: false,
      activityId: activeReservedRow.id as string,
      providerMessageId: sent.id,
      providerThreadId: sent.threadId ?? null,
      externalRef,
      to: email.to,
      cc: email.cc,
      subject: email.subject,
    };
  } catch (err: any) {
    const message = err?.message ? String(err.message) : "Failed to send email via Gmail.";
    await adminDb
      .from("booking_activities")
      .update({
        notes: `FabHotels manual check-in email failed (${externalRef}): ${message.slice(0, 200)}`,
        metadata: {
          ...baseMetadata,
          status: "failed",
          error: message.slice(0, 500),
          failed_at: new Date().toISOString(),
        },
      })
      .eq("id", activeReservedRow.id);
    throw new Error(message);
  }
}

export async function executeSendFabHotelsMobileRequestEmail({
  data,
  context,
  gmailSendFn,
  adminDb = supabaseAdmin,
}: {
  data: FabHotelsMobileRequestInput;
  context: FabHotelsSendContext;
  gmailSendFn?: (rawBase64Url: string) => Promise<GmailSendResult>;
  adminDb?: any;
}) {
  if (!context?.userId || !context?.supabase) {
    throw new Error("Unauthorized");
  }

  // 1. Caller authorization via caller-scoped Supabase client.
  const [{ data: canFrontdesk, error: fdErr }, { data: hasEdit, error: permErr }] = await Promise.all([
    context.supabase.rpc("can_access_frontdesk_data"),
    context.supabase.rpc("has_permission", {
      _permission_key: "bookings.edit",
      _user_id: context.userId,
    }),
  ]);
  if (fdErr) throw fdErr;
  if (permErr) throw permErr;
  if (!canFrontdesk || !hasEdit) {
    throw new Error("Forbidden: bookings.edit frontdesk permission is required.");
  }

  // 2. Load booking through caller-scoped client (enforces property RLS).
  const { data: booking, error: bookingErr } = await context.supabase
    .from("bookings")
    .select("*")
    .eq("id", data.booking_id)
    .maybeSingle();
  if (bookingErr) throw bookingErr;
  if (!booking) {
    throw new Error("Booking not found or access denied.");
  }

  if (!isFabHotelsBooking(booking)) {
    throw new Error("Mobile number request is only available for FabHotels bookings.");
  }
  if (!canRequestFabHotelsMobileNumber(booking)) {
    throw new Error("Mobile number request is only available prior to check-in.");
  }

  const externalRef = String((booking as any).external_ref ?? "").trim();
  if (!externalRef) {
    throw new Error("FabHotels booking ID (external_ref) is missing on this booking.");
  }

  // 3. Idempotency check before any external call.
  const action = "fabhotels_mobile_request_email";
  const { data: existingAttempts, error: existingErr } = await adminDb
    .from("booking_activities")
    .select("*")
    .eq("booking_id", booking.id)
    .eq("action", action)
    .is("deleted_at", null)
    .order("created_at", { ascending: false })
    .limit(20);
  if (existingErr) throw existingErr;
  const matchedExisting = (existingAttempts ?? []).find(
    (a: any) => a?.metadata?.idempotency_key === data.idempotency_key,
  );
  if (matchedExisting) {
    const existingStatus = matchedExisting.metadata?.status;
    if (existingStatus === "sent" || existingStatus === "sending") {
      return {
        ok: true as const,
        deduplicated: true,
        activityId: matchedExisting.id as string,
        providerMessageId: (matchedExisting.metadata?.provider_message_id as string) ?? null,
        providerThreadId: (matchedExisting.metadata?.provider_thread_id as string) ?? null,
        externalRef,
        to: matchedExisting.metadata?.to,
        cc: matchedExisting.metadata?.cc,
        subject: matchedExisting.metadata?.subject,
      };
    }
  }

  // 4. Ensure Gmail credentials exist when using the real gateway.
  const gatewayKey = process.env.LOVABLE_API_KEY?.trim() ?? "";
  const gmailKey = process.env.GOOGLE_MAIL_API_KEY?.trim() ?? "";
  if (!gmailSendFn && (!gatewayKey || !gmailKey)) {
    throw new Error("Gmail credentials (LOVABLE_API_KEY / GOOGLE_MAIL_API_KEY) are not configured.");
  }

  // 5. Build email & MIME payload.
  const guestName = String((booking as any).guest_name ?? "").trim() || "Guest";
  const email = buildFabHotelsMobileRequestEmail(externalRef, guestName);
  const { rawBase64Url } = buildMimeMessage({
    from: email.from,
    to: email.to,
    cc: email.cc,
    subject: email.subject,
    text: email.text,
    html: email.html,
  });

  // 6. Reserve 'sending' activity row.
  const actor = await resolveCallerActor(context.supabase, context.userId);
  const baseMetadata = {
    status: "sending",
    idempotency_key: data.idempotency_key,
    external_ref: externalRef,
    to: email.to,
    cc: email.cc,
    from: email.from,
    subject: email.subject,
    provider: "gmail",
    resend_of_activity_id: data.resend_of_activity_id ?? null,
    requested_at: new Date().toISOString(),
  };

  const { data: reservedRow, error: reserveErr } = await adminDb
    .from("booking_activities")
    .insert({
      booking_id: booking.id,
      actor_id: actor.id,
      actor_name: actor.name,
      actor_role: actor.role,
      action,
      from_status: booking.status,
      to_status: booking.status,
      notes: `Sending FabHotels mobile number request email to ${email.to} (${externalRef})`,
      metadata: baseMetadata,
    })
    .select("*")
    .single();

  let activeReservedRow = reservedRow;

  if (reserveErr) {
    if ((reserveErr as any)?.code === "23505") {
      const { data: dupRows } = await adminDb
        .from("booking_activities")
        .select("*")
        .eq("booking_id", booking.id)
        .eq("action", action)
        .is("deleted_at", null)
        .order("created_at", { ascending: false })
        .limit(20);
      const dup = (dupRows ?? []).find((a: any) => a?.metadata?.idempotency_key === data.idempotency_key);
      if (dup) {
        const dupStatus = dup.metadata?.status;
        if (dupStatus === "sent" || dupStatus === "sending") {
          return {
            ok: true as const,
            deduplicated: true,
            activityId: dup.id as string,
            providerMessageId: (dup.metadata?.provider_message_id as string) ?? null,
            providerThreadId: (dup.metadata?.provider_thread_id as string) ?? null,
            externalRef,
            to: email.to,
            cc: email.cc,
            subject: email.subject,
          };
        }
        if (dupStatus === "failed") {
          const { data: retriedRow, error: retryErr } = await adminDb
            .from("booking_activities")
            .update({
              notes: `Sending FabHotels mobile number request email to ${email.to} (${externalRef})`,
              metadata: baseMetadata,
            })
            .eq("id", dup.id)
            .select("*")
            .single();
          if (retryErr || !retriedRow) {
            throw retryErr || new Error("Failed to re-reserve failed FabHotels mobile number request email row.");
          }
          activeReservedRow = retriedRow;
        }
      }
    }
    if (!activeReservedRow) throw reserveErr;
  }

  // 7. Dispatch via Gmail API and update audit row.
  try {
    const sent = gmailSendFn
      ? await gmailSendFn(rawBase64Url)
      : await sendViaGmailGateway(rawBase64Url, gatewayKey, gmailKey);

    await adminDb
      .from("booking_activities")
      .update({
        notes: `FabHotels mobile number request email sent to ${email.to} (${externalRef})`,
        metadata: {
          ...baseMetadata,
          status: "sent",
          provider_message_id: sent.id,
          provider_thread_id: sent.threadId ?? null,
          sent_at: new Date().toISOString(),
        },
      })
      .eq("id", activeReservedRow.id);

    return {
      ok: true as const,
      deduplicated: false,
      activityId: activeReservedRow.id as string,
      providerMessageId: sent.id,
      providerThreadId: sent.threadId ?? null,
      externalRef,
      to: email.to,
      cc: email.cc,
      subject: email.subject,
    };
  } catch (err: any) {
    const message = err?.message ? String(err.message) : "Failed to send email via Gmail.";
    await adminDb
      .from("booking_activities")
      .update({
        notes: `FabHotels mobile number request email failed (${externalRef}): ${message.slice(0, 200)}`,
        metadata: {
          ...baseMetadata,
          status: "failed",
          error: message.slice(0, 500),
          failed_at: new Date().toISOString(),
        },
      })
      .eq("id", activeReservedRow.id);
    throw new Error(message);
  }
}

export async function executeSendFabHotelsBulkMobileRequestEmail({
  data,
  context,
  gmailSendFn,
  adminDb = supabaseAdmin,
}: {
  data: FabHotelsBulkMobileRequestInput;
  context: FabHotelsSendContext;
  gmailSendFn?: (rawBase64Url: string) => Promise<GmailSendResult>;
  adminDb?: any;
}) {
  if (!context?.userId || !context?.supabase) {
    throw new Error("Unauthorized");
  }

  // 1. Caller authorization via caller-scoped Supabase client.
  const [{ data: canFrontdesk, error: fdErr }, { data: hasEdit, error: permErr }] = await Promise.all([
    context.supabase.rpc("can_access_frontdesk_data"),
    context.supabase.rpc("has_permission", {
      _permission_key: "bookings.edit",
      _user_id: context.userId,
    }),
  ]);
  if (fdErr) throw fdErr;
  if (permErr) throw permErr;
  if (!canFrontdesk || !hasEdit) {
    throw new Error("Forbidden: bookings.edit frontdesk permission is required.");
  }

  const bookingIds = Array.from(new Set(data.booking_ids));
  if (bookingIds.length === 0) {
    throw new Error("Select at least one booking.");
  }

  // 2. Load all bookings through caller-scoped client (enforces property RLS).
  const { data: bookingRows, error: bookingsErr } = await context.supabase
    .from("bookings")
    .select("*")
    .in("id", bookingIds);
  if (bookingsErr) throw bookingsErr;

  const byId = new Map<string, any>(((bookingRows as any[]) ?? []).map((b) => [b.id, b]));
  const orderedBookings: any[] = [];
  for (const bid of bookingIds) {
    const b = byId.get(bid);
    if (!b || b.deleted_at) {
      throw new Error(`Booking ${bid} not found or access denied.`);
    }
    if (!isFabHotelsBooking(b)) {
      throw new Error(`Booking ${b.booking_reference ?? bid} is not a FabHotels booking.`);
    }
    if (!canRequestFabHotelsMobileNumber(b)) {
      throw new Error(
        `Booking ${b.booking_reference ?? bid} is not eligible (only pre-check-in FabHotels bookings are allowed).`,
      );
    }
    const externalRef = String(b.external_ref ?? "").trim();
    if (!externalRef) {
      throw new Error(`FabHotels booking ID (external_ref) is missing on booking ${b.booking_reference ?? bid}.`);
    }
    orderedBookings.push(b);
  }

  // 3. Batch idempotency check before any external call.
  const action = "fabhotels_mobile_request_email";
  const { data: existingAttempts, error: existingErr } = await adminDb
    .from("booking_activities")
    .select("*")
    .in("booking_id", bookingIds)
    .eq("action", action)
    .is("deleted_at", null)
    .order("created_at", { ascending: false })
    .limit(200);
  if (existingErr) throw existingErr;

  const matchedExisting = ((existingAttempts as any[]) ?? []).filter(
    (a) => a?.metadata?.idempotency_key === data.idempotency_key,
  );
  const activeExisting = matchedExisting.find(
    (a) => a?.metadata?.status === "sent" || a?.metadata?.status === "sending",
  );
  if (activeExisting) {
    return {
      ok: true as const,
      deduplicated: true,
      batchId: (activeExisting.metadata?.batch_id as string) ?? null,
      activityIds: matchedExisting.map((a) => a.id as string),
      providerMessageId: (activeExisting.metadata?.provider_message_id as string) ?? null,
      providerThreadId: (activeExisting.metadata?.provider_thread_id as string) ?? null,
      count: bookingIds.length,
      to: activeExisting.metadata?.to,
      cc: activeExisting.metadata?.cc,
      subject: activeExisting.metadata?.subject,
    };
  }

  // 4. Ensure Gmail credentials exist when using the real gateway.
  const gatewayKey = process.env.LOVABLE_API_KEY?.trim() ?? "";
  const gmailKey = process.env.GOOGLE_MAIL_API_KEY?.trim() ?? "";
  if (!gmailSendFn && (!gatewayKey || !gmailKey)) {
    throw new Error("Gmail credentials (LOVABLE_API_KEY / GOOGLE_MAIL_API_KEY) are not configured.");
  }

  // 5. Build one combined email & MIME payload.
  const email = buildFabHotelsBulkMobileRequestEmail(
    orderedBookings.map((b) => ({
      bookingId: b.id,
      externalRef: String(b.external_ref ?? "").trim(),
      guestName: String(b.guest_name ?? "").trim() || "Guest",
      checkIn: String(b.check_in ?? "").slice(0, 10),
    })),
  );
  const { rawBase64Url } = buildMimeMessage({
    from: email.from,
    to: email.to,
    cc: email.cc,
    subject: email.subject,
    text: email.text,
    html: email.html,
  });

  // 6. Reserve 'sending' activity row per booking.
  const actor = await resolveCallerActor(context.supabase, context.userId);
  const batchId =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `fh_batch_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  const requestedAt = new Date().toISOString();

  const reservedRows: Array<{ id: string; bookingId: string; externalRef: string; metadata: Record<string, any> }> = [];
  for (const b of orderedBookings) {
    const externalRef = String(b.external_ref ?? "").trim();
    const baseMetadata = {
      status: "sending",
      bulk: true,
      batch_id: batchId,
      batch_size: orderedBookings.length,
      idempotency_key: data.idempotency_key,
      external_ref: externalRef,
      to: email.to,
      cc: email.cc,
      from: email.from,
      subject: email.subject,
      provider: "gmail",
      requested_at: requestedAt,
    };

    const existingFailed = matchedExisting.find(
      (a) => a.booking_id === b.id && a?.metadata?.status === "failed",
    );
    if (existingFailed) {
      const { data: retried, error: retryErr } = await adminDb
        .from("booking_activities")
        .update({
          notes: `Sending bulk FabHotels mobile number request email to ${email.to} (${externalRef})`,
          metadata: baseMetadata,
        })
        .eq("id", existingFailed.id)
        .select("*")
        .single();
      if (retryErr || !retried) {
        throw retryErr || new Error("Failed to re-reserve failed FabHotels bulk mobile request row.");
      }
      reservedRows.push({ id: retried.id, bookingId: b.id, externalRef, metadata: baseMetadata });
      continue;
    }

    const { data: reserved, error: reserveErr } = await adminDb
      .from("booking_activities")
      .insert({
        booking_id: b.id,
        actor_id: actor.id,
        actor_name: actor.name,
        actor_role: actor.role,
        action,
        from_status: b.status,
        to_status: b.status,
        notes: `Sending bulk FabHotels mobile number request email to ${email.to} (${externalRef})`,
        metadata: baseMetadata,
      })
      .select("*")
      .single();
    if (reserveErr || !reserved) {
      throw reserveErr || new Error("Failed to reserve FabHotels bulk mobile request audit row.");
    }
    reservedRows.push({ id: reserved.id, bookingId: b.id, externalRef, metadata: baseMetadata });
  }

  // 7. Dispatch ONE Gmail message and update all audit rows.
  try {
    const sent = gmailSendFn
      ? await gmailSendFn(rawBase64Url)
      : await sendViaGmailGateway(rawBase64Url, gatewayKey, gmailKey);

    const sentAt = new Date().toISOString();
    await Promise.all(
      reservedRows.map((row) =>
        adminDb
          .from("booking_activities")
          .update({
            notes: `Bulk FabHotels mobile number request email sent to ${email.to} (${row.externalRef})`,
            metadata: {
              ...row.metadata,
              status: "sent",
              provider_message_id: sent.id,
              provider_thread_id: sent.threadId ?? null,
              sent_at: sentAt,
            },
          })
          .eq("id", row.id),
      ),
    );

    return {
      ok: true as const,
      deduplicated: false,
      batchId,
      activityIds: reservedRows.map((r) => r.id),
      providerMessageId: sent.id,
      providerThreadId: sent.threadId ?? null,
      count: reservedRows.length,
      to: email.to,
      cc: email.cc,
      subject: email.subject,
    };
  } catch (err: any) {
    const message = err?.message ? String(err.message) : "Failed to send email via Gmail.";
    const failedAt = new Date().toISOString();
    await Promise.all(
      reservedRows.map((row) =>
        adminDb
          .from("booking_activities")
          .update({
            notes: `Bulk FabHotels mobile number request email failed (${row.externalRef}): ${message.slice(0, 200)}`,
            metadata: {
              ...row.metadata,
              status: "failed",
              error: message.slice(0, 500),
              failed_at: failedAt,
            },
          })
          .eq("id", row.id),
      ),
    );
    throw new Error(message);
  }
}
