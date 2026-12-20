/**
 * Shared Checkout Validation Service
 * ----------------------------------
 * Single place where "can this guest check out?" is decided. Every checkout
 * path (booking-level, per-item, future bulk) MUST route through this module
 * so validation rules stay consistent across HEOS.
 *
 * Today it enforces one rule: **outstanding Balance Due blocks Checkout**.
 * Financial ownership stays at the booking level — the same balance check
 * applies whether Reception is checking out a single Booking Item, an entire
 * multi-room booking, or (future) a bulk departure list.
 *
 * The design is intentionally flexible for future expansion:
 *   • Housekeeping-not-complete gate
 *   • Guest-documents-missing gate
 *   • Corporate direct-billing / management override
 *
 * Additional validators plug in as new `Blocker` entries; callers with the
 * appropriate role (admin) can pass `allowOverride: true` to bypass.
 */
import type { Db } from "@/lib/db";
import { supabase } from "@/integrations/supabase/client";

export type ActiveFoodOrderBlockerItem = {
  id: string;
  order_reference: string;
  room_number: string | null;
  total: number;
  subtotal?: number;
  taxes?: number;
  tax_rate?: number;
  status: string;
  folio_charge_id: string | null;
};

export type CheckoutBlocker = {
  code: "balance_due" | "overpayment" | "ACTIVE_FOOD_ORDER_BLOCKER";
  message: string;
  amount?: number;
  foodOrder?: ActiveFoodOrderBlockerItem;
  foodOrders?: ActiveFoodOrderBlockerItem[];
};

const IN_FLIGHT_FOOD_STATUSES = new Set(["new", "sent_to_kitchen", "preparing", "ready"]);

/**
 * Evaluate active or unposted food orders attached to a booking.
 * Cancelled and walk-in `paid_direct` orders never block checkout.
 */
export function evaluateActiveFoodOrderBlockers(
  orders: ReadonlyArray<ActiveFoodOrderBlockerItem>,
  fallbackRoom?: string | null,
): CheckoutBlocker[] {
  const blocking = (orders ?? []).filter((o) => {
    const st = String(o.status || "").trim();
    if (st === "cancelled" || st === "paid_direct") return false;
    return !o.folio_charge_id || IN_FLIGHT_FOOD_STATUSES.has(st);
  });
  if (blocking.length === 0) return [];
  const first = blocking[0];
  const roomNo = (first.room_number || fallbackRoom || "—").trim();
  const totalText = Math.round(Number(first.total || 0)).toLocaleString("en-IN");
  const statusLabel = !first.folio_charge_id && !IN_FLIGHT_FOOD_STATUSES.has(first.status)
    ? "unposted to folio"
    : first.status;
  return [
    {
      code: "ACTIVE_FOOD_ORDER_BLOCKER",
      message: `Cannot check out Room ${roomNo}: Active/unposted food order ${first.order_reference} (₹${totalText}) is still ${statusLabel}. Please post to folio or cancel the order before completing checkout.`,
      amount: Number(first.total || 0),
      foodOrder: first,
      foodOrders: blocking,
    },
  ];
}

export type CheckoutValidation = {
  ok: boolean;
  balance: number;
  chargesTotal: number;
  payable: number;
  advance: number;
  blockers: CheckoutBlocker[];
};

/**
 * Load booking financial snapshot needed to evaluate checkout gates.
 * Kept private — callers use `assertCheckoutAllowed` or `validateCheckout`.
 */
async function loadBookingFinancials(bookingId: string, client: Db = supabase): Promise<CheckoutValidation> {
  const { data: booking, error: bErr } = await client
    .from("bookings")
    .select("id, amount, advance_paid, status, deleted_at, security_deposit_amount, security_deposit_status")
    .eq("id", bookingId)
    .maybeSingle();
  if (bErr) throw bErr;
  if (!booking) throw new Error("Booking not found");

  const { data: chargeRows, error: cErr } = await client
    .from("booking_charges" as any)
    .select("amount")
    .eq("booking_id", bookingId);
  if (cErr) throw cErr;

  const chargesTotal = (chargeRows ?? []).reduce(
    (s: number, r: any) => s + Number(r.amount || 0),
    0,
  );
  const status = (booking as any).status as string;
  const isClosedOrDeleted =
    status === "Cancelled" || status === "No-Show" || Boolean((booking as any).deleted_at);
  let blockingFoodOrders: CheckoutBlocker[] = [];
  if (!isClosedOrDeleted) {
    try {
      const foodTbl = (client as any)?.from?.("food_orders");
      if (foodTbl) {
        const { data: foodRows, error: fErr } = await foodTbl
          .select("id, order_reference, room_number, total, subtotal, taxes, tax_rate, status, folio_charge_id")
          .eq("booking_id", bookingId);
        if (!fErr && Array.isArray(foodRows)) {
          blockingFoodOrders = evaluateActiveFoodOrderBlockers(foodRows as ActiveFoodOrderBlockerItem[]);
        }
      }
    } catch {
      // Non-fatal fallback when minimal mock client omits food_orders
    }
  }

  const heldDeposit = (booking as any).security_deposit_status === "held"
    ? Math.max(0, Number((booking as any).security_deposit_amount || 0))
    : 0;
  const payable = Number((booking as any).amount || 0) + chargesTotal + heldDeposit;
  const advance = Number((booking as any).advance_paid || 0);
  const balance = isClosedOrDeleted ? 0 : payable - advance;

  const blockers: CheckoutBlocker[] = [...blockingFoodOrders];
  if (balance > 0) {
    blockers.push({
      code: "balance_due",
      message: `Balance due ₹${balance.toLocaleString("en-IN")} — collect payment before check-out.`,
      amount: balance,
    });
  }
  if (balance < 0) {
    blockers.push({
      code: "overpayment",
      message: `Overpayment ₹${Math.abs(balance).toLocaleString("en-IN")} — refund the excess before check-out.`,
      amount: Math.abs(balance),
    });
  }

  return {
    ok: blockers.length === 0,
    balance,
    chargesTotal,
    payable,
    advance,
    blockers,
  };
}

export async function validateCheckout(bookingId: string, client: Db = supabase): Promise<CheckoutValidation> {
  return loadBookingFinancials(bookingId, client);
}

/**
 * Throws a user-facing error when checkout must be blocked.
 *   • `allowOverride: true` bypasses only the `balance_due` blocker (admin path).
 *   • Overpayment always blocks — refund must be issued first.
 */
export async function assertCheckoutAllowed(
  bookingId: string,
  opts: { allowOverride?: boolean; overrideReason?: string } = {},
): Promise<CheckoutValidation> {
  const v = await validateCheckout(bookingId);
  if (v.ok) return v;
  // An override is only honoured with a written reason — no silent bypass.
  const filtered = opts.allowOverride && !!opts.overrideReason?.trim()
    ? v.blockers.filter((b) => b.code !== "balance_due")
    : v.blockers;
  if (filtered.length > 0) {
    // First blocker becomes the surfaced error message.
    const foodBlocker = filtered.find((b) => b.code === "ACTIVE_FOOD_ORDER_BLOCKER");
    const err: any = new Error(filtered[0].message);
    err.code = filtered[0].code;
    err.blockers = filtered;
    err.balance = v.balance;
    if (foodBlocker?.foodOrder) {
      err.foodOrder = foodBlocker.foodOrder;
      err.foodOrders = foodBlocker.foodOrders;
    }
    throw err;
  }
  return v;
}

/**
 * UI wrapper: runs a checkout; when blocked by balance due and the caller is
 * Owner/Admin, asks for a mandatory reason, retries with the override and
 * records an audited `check_out` activity. Staff simply see the block.
 */
export async function runCheckoutWithOverride(
  bookingId: string,
  canOverride: boolean,
  run: (opts: { allowOverride?: boolean; overrideReason?: string }) => Promise<unknown>,
): Promise<void> {
  try {
    await run({});
    return;
  } catch (e: any) {
    const blockers = (e?.blockers as CheckoutBlocker[] | undefined) ?? [];
    if (e?.code === "ACTIVE_FOOD_ORDER_BLOCKER" || blockers.some((b) => b.code === "ACTIVE_FOOD_ORDER_BLOCKER")) {
      throw e;
    }
    const due = blockers.find((b) => b.code === "balance_due");
    if (!due || !canOverride || typeof window === "undefined") throw e;
    const reason = window.prompt(
      `${due.message}\n\nOwner/Admin override: enter a mandatory reason (e.g. Corporate / Bill to Company) to check out anyway.`,
    )?.trim();
    if (!reason) throw new Error("Check-out cancelled — balance due remains.");
    await run({ allowOverride: true, overrideReason: reason });
    const { logBookingActivity } = await import("@/lib/booking-activities-api");
    await logBookingActivity({
      booking_id: bookingId,
      action: "check_out",
      notes: `Override with balance due ₹${due.amount?.toLocaleString("en-IN")}: ${reason}`,
      metadata: { override: true, balance_due: due.amount, reason },
    }).catch(() => undefined);
  }
}
