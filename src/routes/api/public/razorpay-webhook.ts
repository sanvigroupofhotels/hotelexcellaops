/**
 * Razorpay webhook — receives payment events and credits booking_payments.
 *
 * URL: /api/public/razorpay-webhook  (configure in Razorpay dashboard)
 *
 * Security & correctness:
 *   1. Verify `x-razorpay-signature` (HMAC-SHA256 of raw body) with timing-safe
 *      compare. Reject 401 on mismatch, no side effects.
 *   2. Idempotency: the raw event is inserted into `razorpay_webhook_events`
 *      with a UNIQUE(event_id). Razorpay retries (or duplicate deliveries) hit
 *      the unique constraint and short-circuit with 200 OK.
 *   3. Duplicate-payment protection: `booking_payments` has a UNIQUE partial
 *      index on `razorpay_payment_id`, so even a race between webhook + client
 *      confirm cannot double-credit.
 *   4. Booking confirmation is derived by existing DB triggers on
 *      booking_payments (advance_paid recompute, status derivation, cashbook
 *      sync). Client-side checkout success is NEVER treated as final — the
 *      webhook is the source of truth.
 *
 * v1.1 UAT-025 — Convenience-fee reconciliation:
 *   Razorpay may capture MORE than the booking's due amount when the guest
 *   pays the platform convenience fee on top of the invoice. Left untouched,
 *   the folio ends up over-paid and the fee is invisible in reporting. When
 *   the captured amount exceeds the current outstanding balance, we split
 *   the credit:
 *     • booking_payment #1 = outstanding balance (paid_to = the booking)
 *     • booking_charge     = "Razorpay Charges" for the excess
 *     • booking_payment #2 = excess (marked paid, same Razorpay txn id in
 *                             notes for future reconciliation)
 *   Both payments carry `razorpay_order_id` / `razorpay_payment_id` in
 *   notes so audit trail is preserved. The unique constraint on
 *   `razorpay_payment_id` is intentionally applied to only the first
 *   payment row — the second uses NULL there and stores the ref in `utr`.
 *
 * Handled events:
 *   - payment.captured  → credit booking_payments (with fee split)
 *   - payment.authorized → credit booking_payments (auto-capture flow)
 *   - payment.failed    → mark razorpay_orders as failed (no payment row)
 *   - order.paid        → mark razorpay_orders as paid (safety net)
 *
 * Other events are acknowledged with 200 so Razorpay stops retrying.
 */
import { createFileRoute } from "@tanstack/react-router";
import { createHmac, timingSafeEqual } from "crypto";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, x-razorpay-signature, x-razorpay-event-id",
} as const;

function ok(msg = "ok") {
  return new Response(msg, { status: 200, headers: CORS_HEADERS });
}
function err(status: number, msg: string) {
  return new Response(msg, { status, headers: CORS_HEADERS });
}

export async function handleOrderPaidEvent(opts: {
  supabaseAdmin: any;
  razorpayOrderId: string;
  reconcileOrderImpl?: typeof import("@/lib/razorpay-reconcile.server").reconcileRazorpayOrder;
}) {
  const { supabaseAdmin, razorpayOrderId } = opts;
  const reconcileFn =
    opts.reconcileOrderImpl ??
    (await import("@/lib/razorpay-reconcile.server")).reconcileRazorpayOrder;

  const rec = await reconcileFn({ supabaseAdmin, orderId: razorpayOrderId });
  if (rec.status === "error") {
    throw new Error(rec.message || "Could not reconcile Razorpay order");
  }
  if (rec.status === "recorded" || rec.status === "already_recorded") {
    await supabaseAdmin
      .from("razorpay_orders")
      .update({ status: "paid", captured_at: new Date().toISOString() } as any)
      .eq("order_id", razorpayOrderId);
  }
  return rec;
}

export const Route = createFileRoute("/api/public/razorpay-webhook")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
        if (!secret) {
          console.error("RAZORPAY_WEBHOOK_SECRET not configured");
          return err(500, "Server misconfigured");
        }

        const signature = request.headers.get("x-razorpay-signature");
        const body = await request.text();
        if (!signature) return err(401, "Missing signature");

        // 1) Verify signature (timing-safe)
        const expected = createHmac("sha256", secret).update(body).digest("hex");
        try {
          const sig = Buffer.from(signature);
          const exp = Buffer.from(expected);
          if (sig.length !== exp.length || !timingSafeEqual(sig, exp)) {
            return err(401, "Invalid signature");
          }
        } catch {
          return err(401, "Invalid signature");
        }

        let payload: any;
        try {
          payload = JSON.parse(body);
        } catch {
          return err(400, "Invalid JSON");
        }

        const event = payload?.event as string | undefined;
        const paymentEntity = payload?.payload?.payment?.entity;
        const orderEntity = payload?.payload?.order?.entity;
        const paymentLinkEntity = payload?.payload?.payment_link?.entity;
        const razorpay_link_id = paymentLinkEntity?.id as string | undefined;
        const razorpay_payment_id = paymentEntity?.id as string | undefined;
        const razorpay_order_id =
          (paymentEntity?.order_id as string | undefined) ?? (orderEntity?.id as string | undefined);
        const headerEventId = request.headers.get("x-razorpay-event-id") ?? null;
        const event_id =
          headerEventId ||
          `${event}:${razorpay_payment_id ?? razorpay_order_id ?? payload?.created_at ?? ""}`;

        if (!event) return err(400, "Missing event");

        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

        // 2) Idempotently record the event. Unique(event_id) blocks retries.
        const { error: recErr } = await supabaseAdmin
          .from("razorpay_webhook_events")
          .insert({
            event_id,
            event_type: event,
            razorpay_order_id: razorpay_order_id ?? null,
            razorpay_payment_id: razorpay_payment_id ?? null,
            payload,
          } as any);
        if (recErr) {
          const msg = String((recErr as any).message || "").toLowerCase();
          if ((recErr as any).code === "23505" || msg.includes("duplicate")) {
            // A previous delivery may have failed during processing. Only
            // acknowledge duplicates that were fully processed so Razorpay can retry.
            const { data: prior, error: priorErr } = await supabaseAdmin
              .from("razorpay_webhook_events")
              .select("processed_at")
              .eq("event_id", event_id)
              .maybeSingle();
            if (priorErr) {
              console.error("Could not read duplicate webhook event:", priorErr);
              return err(500, "Could not verify event state");
            }
            if (prior?.processed_at) return ok();
          } else {
            console.error("razorpay_webhook_events insert failed:", recErr);
            return err(500, "Could not record event");
          }
        }

        try {
          if (
            event === "payment_link.paid" ||
            event === "payment_link.cancelled" ||
            event === "payment_link.expired"
          ) {
            if (!paymentLinkEntity || !razorpay_link_id) {
              return err(400, "Missing payment link fields");
            }
            const status =
              event === "payment_link.paid" ? "Paid" :
              event === "payment_link.cancelled" ? "Cancelled" : "Expired";
            const patch: { status: string; paid_at?: string; razorpay_payment_id?: string | null } = { status };
            if (status === "Paid") {
              const paidAt = paymentEntity?.created_at ?? paymentLinkEntity?.updated_at ?? payload?.created_at;
              patch.paid_at = typeof paidAt === "number"
                ? new Date(paidAt * 1000).toISOString()
                : new Date().toISOString();
              patch.razorpay_payment_id =
                (paymentEntity?.id as string | undefined) ??
                (paymentLinkEntity?.payments?.[0]?.payment_id as string | undefined) ??
                null;
            }
            let update = supabaseAdmin
              .from("payment_links")
              .update(patch)
              .eq("razorpay_link_id", razorpay_link_id);
            // A late cancellation/expiry must not overwrite a confirmed payment.
            if (status !== "Paid") update = update.neq("status", "Paid");
            const { error: linkUpdateError } = await update;
            if (linkUpdateError) {
              throw new Error(`Could not sync payment link status: ${linkUpdateError.message}`);
            }
          } else if (event === "payment.captured") {
            if (!paymentEntity || !razorpay_payment_id || !razorpay_order_id) {
              return err(400, "Missing payment fields");
            }
            const amountPaise = Number(paymentEntity.amount) || 0;
            const amountInr = amountPaise / 100;
            const method = paymentEntity.method as string | undefined;
            const notes = paymentEntity.notes || {};
            const notesBookingId = notes.booking_id as string | undefined;
            const token = notes.token as string | undefined;

            const { data: orderRow } = await supabaseAdmin
              .from("razorpay_orders")
              .select("booking_id")
              .eq("order_id", razorpay_order_id)
              .maybeSingle();
            if (orderRow && notesBookingId && (orderRow as any).booking_id !== notesBookingId) {
              console.error("Webhook order/booking mismatch", {
                razorpay_order_id,
                orderBookingId: (orderRow as any).booking_id,
                notesBookingId,
              });
              return err(400, "Order/booking mismatch");
            }

            const booking_id = (orderRow as any)?.booking_id ?? notesBookingId;
            if (!booking_id || amountInr <= 0) {
              console.error("Webhook missing booking_id or amount", { booking_id, amountInr });
              return err(400, "Missing booking_id");
            }

            const { data: booking } = await supabaseAdmin
              .from("bookings")
              .select("user_id, customer_id, status, amount, advance_paid, booking_reference")
              .eq("id", booking_id)
              .maybeSingle();
            if (!booking) return err(404, "Booking not found");

            // UAT — Financial Consistency: identical shared workflow as the
            // portal fast-path, for FULL and PARTIAL payments alike.
            const { completeRazorpayCapture } = await import("@/lib/razorpay-completion.server");
            try {
              await completeRazorpayCapture({
                supabaseAdmin,
                bookingId: booking_id,
                amountInr,
                razorpayOrderId: razorpay_order_id,
                razorpayPaymentId: razorpay_payment_id,
                method: method ?? null,
                noteSuffix: token ? ` · token ${String(token).slice(0, 8)}…` : "",
              });
            } catch (payErr: any) {
              console.error("Failed to record payment from webhook:", payErr);
              await supabaseAdmin
                .from("razorpay_webhook_events")
                .update({ processing_error: String(payErr?.message || payErr) } as any)
                .eq("event_id", event_id);
              return err(500, "DB error");
            }

          } else if (event === "payment.failed") {
            if (razorpay_order_id) {
              await supabaseAdmin
                .from("razorpay_orders")
                .update({ status: "failed" } as any)
                .eq("order_id", razorpay_order_id);
            }
          } else if (event === "order.paid") {
            if (razorpay_order_id) {
              await handleOrderPaidEvent({
                supabaseAdmin,
                razorpayOrderId: razorpay_order_id,
              });
            }
          }

          const { error: processedError } = await supabaseAdmin
            .from("razorpay_webhook_events")
            .update({ processed_at: new Date().toISOString(), processing_error: null } as any)
            .eq("event_id", event_id);
          if (processedError) throw processedError;

          return ok();
        } catch (e: any) {
          console.error("Razorpay webhook processing error:", e);
          await supabaseAdmin
            .from("razorpay_webhook_events")
            .update({ processing_error: String(e?.message || e) } as any)
            .eq("event_id", event_id);
          return err(500, "Processing error");
        }
      },
      OPTIONS: async () => new Response(null, { status: 204, headers: CORS_HEADERS }),
    },
  },
});
