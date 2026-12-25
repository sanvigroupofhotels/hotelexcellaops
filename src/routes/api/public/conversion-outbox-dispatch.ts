/**
 * Trusted Server-Side Conversion Outbox Worker.
 *
 * Route: POST /api/public/conversion-outbox-dispatch
 * Auth:  `x-dispatch-secret` header matching `process.env.CONVERSION_DISPATCH_SECRET`
 *        using constant-time comparison safe for unequal buffer lengths.
 */
import { createFileRoute } from "@tanstack/react-router";
import { createHash, timingSafeEqual } from "crypto";
import {
  dispatchConversionEventRow,
  logConversionOutboxEvent,
  reconcileVerifiedRefundsForBooking,
  type ConversionOutboxRow,
} from "@/lib/conversion-dispatcher.server";

export function verifyDispatchSecret(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  // Hash both sides to fixed 32-byte digests so timingSafeEqual never throws on length mismatch
  // and does not leak secret length via early return.
  const a = createHash("sha256").update(provided, "utf8").digest();
  const b = createHash("sha256").update(expected, "utf8").digest();
  return timingSafeEqual(a, b);
}

export async function handleConversionOutboxDispatchRequest(
  request: Request,
  deps?: {
    expectedSecret?: string;
    dispatchEnabled?: boolean;
    supabaseAdmin?: any;
    fetchImpl?: typeof fetch;
    ga4MeasurementId?: string;
    ga4ApiSecret?: string;
  },
): Promise<Response> {
  if (request.method.toUpperCase() !== "POST") {
    return new Response(JSON.stringify({ ok: false, error: "method_not_allowed" }), {
      status: 405,
      headers: { "content-type": "application/json", Allow: "POST" },
    });
  }

  const headerSecret = request.headers.get("x-dispatch-secret") ?? "";
  const expected = deps?.expectedSecret ?? process.env.CONVERSION_DISPATCH_SECRET ?? "";
  if (!verifyDispatchSecret(headerSecret, expected)) {
    return new Response(JSON.stringify({ ok: false, error: "unauthorized" }), {
      status: 401,
      headers: { "content-type": "application/json" },
    });
  }

  const dispatchEnabled =
    deps?.dispatchEnabled ??
    (typeof process !== "undefined" &&
      process.env?.CONVERSION_OUTBOX_DISPATCH_ENABLED?.trim().toLowerCase() === "true");
  if (!dispatchEnabled) {
    logConversionOutboxEvent("info", {
      action: "worker_disabled",
      status: "skipped",
    });
    return Response.json(
      {
        ok: true,
        skipped: true,
        reason: "dispatch_disabled",
        claimed: 0,
        sent: 0,
        failed: 0,
        skipped_count: 0,
      },
      {
        headers: {
          "x-conversion-dispatch-status": "skipped",
        },
      },
    );
  }

  const body = await request.json().catch(() => ({}));
  const limit = Math.max(1, Math.min(100, Number((body as any)?.limit) || 25));
  const leaseSeconds = Math.max(15, Math.min(900, Number((body as any)?.lease_seconds) || 120));

  const supabaseAdmin =
    deps?.supabaseAdmin ?? (await import("@/integrations/supabase/client.server")).supabaseAdmin;

  const { data: claimed, error: claimErr } = await supabaseAdmin.rpc("claim_due_conversion_events", {
    p_limit: limit,
    p_lease_seconds: leaseSeconds,
  });
  if (claimErr) {
    logConversionOutboxEvent("error", {
      action: "worker_claim_failed",
      error: claimErr.message ?? String(claimErr),
    });
    return Response.json({ ok: false, error: "claim_failed" }, { status: 500 });
  }

  const rows = (claimed ?? []) as ConversionOutboxRow[];
  let sent = 0;
  let failed = 0;
  let skipped = 0;

  for (const row of rows) {
    const res = await dispatchConversionEventRow({
      supabaseAdmin,
      row,
      fetchImpl: deps?.fetchImpl,
      ga4MeasurementId: deps?.ga4MeasurementId,
      ga4ApiSecret: deps?.ga4ApiSecret,
    });
    if (res.status === "sent") sent += 1;
    else if (res.status === "skipped") skipped += 1;
    else failed += 1;

    if (res.status === "sent" && row.event_name === "purchase" && row.booking_id) {
      try {
        await reconcileVerifiedRefundsForBooking({
          supabaseAdmin,
          bookingId: row.booking_id,
        });
      } catch (refundErr: any) {
        logConversionOutboxEvent("error", {
          action: "post_purchase_refund_reconcile_failed",
          booking_id: row.booking_id,
          booking_reference: row.booking_reference,
          event_name: "refund",
          channel: row.channel,
          error: refundErr?.message ?? String(refundErr),
        });
      }
    }

    logConversionOutboxEvent(res.status === "failed" ? "error" : "info", {
      action: "worker_dispatched",
      event_id: row.id,
      booking_id: row.booking_id,
      booking_reference: row.booking_reference,
      event_name: row.event_name,
      channel: row.channel,
      attempt: row.attempts,
      status: res.status,
      error: res.error ?? null,
    });
  }

  return Response.json({ ok: true, claimed: rows.length, sent, failed, skipped });
}

export const Route = createFileRoute("/api/public/conversion-outbox-dispatch")({
  server: {
    handlers: {
      POST: ({ request }) => handleConversionOutboxDispatchRequest(request),
      ANY: ({ request }) => handleConversionOutboxDispatchRequest(request),
    },
  },
});
