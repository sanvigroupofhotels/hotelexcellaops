import { completeRazorpayCapture } from "@/lib/razorpay-completion.server";

export type ReconcileOrderStatus =
  | "recorded"
  | "already_recorded"
  | "not_captured"
  | "error";

export interface ReconcileOrderResult {
  status: ReconcileOrderStatus;
  orderId: string;
  paymentId?: string;
  amountInr?: number;
  primaryAmount?: number;
  feeAmount?: number;
  message?: string;
}

interface RazorpayPaymentItem {
  id: string;
  amount: number;
  status: string;
  method?: string | null;
  order_id?: string | null;
  notes?: Record<string, any> | null;
}

/**
 * Queries Razorpay `GET /v1/orders/{orderId}/payments` and records any
 * captured (or authorized) payment idempotently via `completeRazorpayCapture`.
 * Never throws on unpaid/pending/failed orders.
 */
export async function reconcileRazorpayOrder(opts: {
  supabaseAdmin: any;
  orderId: string;
  fetchImpl?: typeof fetch;
  keyId?: string;
  keySecret?: string;
}): Promise<ReconcileOrderResult> {
  const orderId = (opts.orderId ?? "").trim();
  if (!orderId) {
    return { status: "error", orderId, message: "Missing Razorpay order ID" };
  }

  const keyId = opts.keyId ?? process.env.RAZORPAY_KEY_ID;
  const keySecret = opts.keySecret ?? process.env.RAZORPAY_KEY_SECRET;
  if (!keyId || !keySecret) {
    return { status: "error", orderId, message: "Razorpay is not configured" };
  }

  const fetchFn = opts.fetchImpl ?? fetch;

  try {
    const { data: orderRow } = await opts.supabaseAdmin
      .from("razorpay_orders")
      .select("booking_id, status")
      .eq("order_id", orderId)
      .maybeSingle();

    const authHeader = "Basic " + Buffer.from(`${keyId}:${keySecret}`).toString("base64");
    const res = await fetchFn(
      `https://api.razorpay.com/v1/orders/${encodeURIComponent(orderId)}/payments`,
      { headers: { Authorization: authHeader } },
    );
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      return {
        status: "error",
        orderId,
        message: `Razorpay API error (${res.status})${txt ? `: ${txt.slice(0, 120)}` : ""}`,
      };
    }

    const body = (await res.json()) as { items?: RazorpayPaymentItem[] };
    const items = Array.isArray(body?.items) ? body.items : [];
    const payment =
      items.find((p) => p?.status === "captured") ??
      items.find((p) => p?.status === "authorized");

    if (!payment || !payment.id) {
      return { status: "not_captured", orderId };
    }

    const amountInr = Number(payment.amount) / 100;
    if (!Number.isFinite(amountInr) || amountInr <= 0) {
      return { status: "error", orderId, paymentId: payment.id, message: "Invalid payment amount" };
    }

    // Fast-path idempotency check
    const { data: existing } = await opts.supabaseAdmin
      .from("booking_payments")
      .select("id")
      .eq("razorpay_payment_id", payment.id)
      .limit(1)
      .maybeSingle();

    if (existing) {
      if (orderRow && orderRow.status !== "paid") {
        await opts.supabaseAdmin
          .from("razorpay_orders")
          .update({ status: "paid", captured_at: new Date().toISOString() } as any)
          .eq("order_id", orderId);
      }
      return {
        status: "already_recorded",
        orderId,
        paymentId: payment.id,
        amountInr,
      };
    }

    const bookingId =
      (orderRow?.booking_id as string | undefined) ??
      (payment.notes?.booking_id as string | undefined);
    if (!bookingId) {
      return {
        status: "error",
        orderId,
        paymentId: payment.id,
        message: "Could not resolve booking for Razorpay order",
      };
    }

    const captureRes = await completeRazorpayCapture({
      supabaseAdmin: opts.supabaseAdmin,
      bookingId,
      amountInr,
      razorpayOrderId: orderId,
      razorpayPaymentId: payment.id,
      method: payment.method ?? null,
      noteSuffix: " · reconciled",
    });

    return {
      status: captureRes.alreadyRecorded ? "already_recorded" : "recorded",
      orderId,
      paymentId: payment.id,
      amountInr,
      primaryAmount: captureRes.primaryAmount,
      feeAmount: captureRes.feeAmount,
    };
  } catch (err: any) {
    return {
      status: "error",
      orderId,
      message: err?.message || String(err),
    };
  }
}
