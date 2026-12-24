import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  FABHOTELS_MANUAL_CHECKIN_FROM,
  FABHOTELS_MANUAL_CHECKIN_FROM_EMAIL,
  sanitizeHeaderValue,
} from "@/lib/fabhotels-manual-checkin";
import {
  FABHOTELS_PRICE_ADJUSTMENT_CC,
} from "@/lib/fabhotels-rates";
import {
  resolveCallerActor,
  sendViaGmailGateway,
} from "@/lib/fabhotels-manual-checkin-server";

function encodeBase64UrlUtf8(input: string): string {
  return Buffer.from(input, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

async function assertBookingsEditPermission(callerSupabase: any, userId: string) {
  const { data: perms } = await callerSupabase.rpc("my_permissions");
  const permList = ((perms as any[]) ?? []).map((r) =>
    typeof r === "string" ? r : String(r?.my_permissions ?? ""),
  );
  if (permList.includes("bookings.edit")) return;
  const { data: roles } = await callerSupabase
    .from("user_roles")
    .select("role")
    .eq("user_id", userId);
  const hasAdmin = ((roles as any[]) ?? []).some((r) =>
    ["admin", "owner"].includes(String(r?.role ?? "").toLowerCase()),
  );
  if (!hasAdmin) {
    throw new Error("Forbidden: bookings.edit permission required.");
  }
}

export const sendFabHotelsPriceAdjustmentEmail = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z
      .object({
        booking_id: z.string().uuid(),
        to: z.string().email().default("inventory@fabhotels.com"),
        cc: z.array(z.string().email()).default([...FABHOTELS_PRICE_ADJUSTMENT_CC]),
        subject: z.string().trim().min(3).max(250),
        body: z.string().trim().min(10).max(8000),
        shortfall_total: z.number().nonnegative().optional(),
        idempotency_key: z.string().trim().min(8).max(128).optional(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertBookingsEditPermission(context.supabase, context.userId);
    const actor = await resolveCallerActor(context.supabase, context.userId);

    const gatewayKey = process.env.LOVABLE_API_KEY?.trim() ?? "";
    const gmailKey = process.env.GOOGLE_MAIL_API_KEY?.trim() ?? "";
    if (!gatewayKey || !gmailKey) {
      throw new Error("Gmail credentials (LOVABLE_API_KEY / GOOGLE_MAIL_API_KEY) are not configured.");
    }

    const safeTo = sanitizeHeaderValue(data.to);
    const senderLower = FABHOTELS_MANUAL_CHECKIN_FROM_EMAIL.toLowerCase();
    const seenCc = new Set<string>();
    const ccList: string[] = [];
    for (const raw of data.cc) {
      const cleaned = sanitizeHeaderValue(raw).trim();
      const lower = cleaned.toLowerCase();
      if (!cleaned || lower === senderLower || seenCc.has(lower)) continue;
      seenCc.add(lower);
      ccList.push(cleaned);
    }
    const safeCc = ccList.join(", ");
    const safeSubject = sanitizeHeaderValue(data.subject);

    const rawMime = [
      `From: ${FABHOTELS_MANUAL_CHECKIN_FROM}`,
      `Reply-To: ${FABHOTELS_MANUAL_CHECKIN_FROM_EMAIL}`,
      `To: ${safeTo}`,
      ...(safeCc ? [`Cc: ${safeCc}`] : []),
      `Subject: ${safeSubject}`,
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=UTF-8",
      "",
      data.body,
    ].join("\r\n");

    const encoded = encodeBase64UrlUtf8(rawMime);
    const sendResult = await sendViaGmailGateway(encoded, gatewayKey, gmailKey);

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    await supabaseAdmin.from("booking_activities" as any).insert({
      booking_id: data.booking_id,
      actor_id: actor.id,
      actor_name: actor.name,
      actor_role: actor.role,
      action: "fabhotels_price_adjustment_email",
      notes: `Price adjustment email sent from ${FABHOTELS_MANUAL_CHECKIN_FROM_EMAIL} to ${safeTo} · ${safeSubject}`,
      metadata: {
        status: "sent",
        from: FABHOTELS_MANUAL_CHECKIN_FROM,
        to: safeTo,
        cc: ccList,
        subject: safeSubject,
        shortfall_total: data.shortfall_total ?? null,
        message_id: sendResult.id,
        provider_message_id: sendResult.id,
        provider_thread_id: sendResult.threadId ?? null,
        provider: "gmail",
        simulated: false,
        idempotency_key: data.idempotency_key ?? null,
      },
    } as any);

    return { ok: true, ...sendResult, simulated: false };
  });

export const resolveFabHotelsPriceAdjustment = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z
      .object({
        booking_id: z.string().uuid(),
        notes: z.string().trim().max(1000).optional().default(""),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertBookingsEditPermission(context.supabase, context.userId);
    const actor = await resolveCallerActor(context.supabase, context.userId);

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const noteText =
      data.notes?.trim() || "FabHotels rate discrepancy marked resolved.";
    const { error } = await supabaseAdmin.from("booking_activities" as any).insert({
      booking_id: data.booking_id,
      actor_id: actor.id,
      actor_name: actor.name,
      actor_role: actor.role,
      action: "fabhotels_price_adjustment_resolved",
      notes: noteText,
      metadata: {
        resolved_at: new Date().toISOString(),
        resolved_by: actor.name,
      },
    } as any);
    if (error) throw new Error(error.message);
    return { ok: true };
  });
