import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { canAccessFrontdeskData } from "@/lib/access-policy";
import type { ReconcileOrderResult } from "@/lib/razorpay-reconcile.server";

export async function reconcileBookingRazorpayForStaff(opts: {
  callerSupabase: any;
  callerUserId: string;
  supabaseAdmin: any;
  bookingId: string;
  reconcileOrderImpl?: (args: { supabaseAdmin: any; orderId: string }) => Promise<ReconcileOrderResult>;
}): Promise<ReconcileOrderResult> {
  const { callerSupabase, callerUserId, supabaseAdmin, bookingId } = opts;

  const { data: roleRows, error: roleErr } = await callerSupabase
    .from("user_roles")
    .select("role")
    .eq("user_id", callerUserId);
  if (roleErr) throw roleErr;

  const roles = ((roleRows ?? []) as Array<{ role?: string | null }>)
    .map((r) => String(r.role ?? ""))
    .filter(Boolean);
  if (!canAccessFrontdeskData(roles)) {
    throw new Error("Forbidden: front-desk or administrator access required");
  }

  // Caller-scoped read enforces RLS / property access on the target booking
  const { data: visibleBooking, error: bErr } = await callerSupabase
    .from("bookings")
    .select("id, property_id")
    .eq("id", bookingId)
    .maybeSingle();
  if (bErr) throw bErr;
  if (!visibleBooking) {
    throw new Error("Forbidden: booking not found or no property access");
  }

  const { data: orders, error: ordErr } = await supabaseAdmin
    .from("razorpay_orders")
    .select("order_id, status, created_at")
    .eq("booking_id", bookingId)
    .order("created_at", { ascending: false })
    .limit(5);
  if (ordErr) throw ordErr;

  const orderList = (orders ?? []) as Array<{ order_id: string; status: string }>;
  const openOrders = orderList.filter((o) => o.status !== "paid");
  const candidates = openOrders.length > 0 ? openOrders : orderList.slice(0, 1);

  if (candidates.length === 0) {
    return {
      status: "not_captured",
      orderId: "",
      message: "No Razorpay orders found for this booking",
    };
  }

  const reconcileFn =
    opts.reconcileOrderImpl ??
    (await import("@/lib/razorpay-reconcile.server")).reconcileRazorpayOrder;

  let lastResult: ReconcileOrderResult = { status: "not_captured", orderId: candidates[0].order_id };
  for (const ord of candidates) {
    const res = await reconcileFn({ supabaseAdmin, orderId: ord.order_id });
    if (res.status === "recorded") return res;
    if (res.status === "already_recorded") lastResult = res;
    else if (res.status === "error" && lastResult.status === "not_captured") lastResult = res;
  }

  return lastResult;
}

export const checkBookingRazorpayOrders = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => z.object({ bookingId: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { data: { user } } = await context.supabase.auth.getUser();
    if (!user?.id) {
      throw new Error("Unauthorized: authentication required");
    }
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    return reconcileBookingRazorpayForStaff({
      callerSupabase: context.supabase,
      callerUserId: user.id,
      supabaseAdmin,
      bookingId: data.bookingId,
    });
  });
