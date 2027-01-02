import { supabase } from "@/integrations/supabase/client";
import { toIstYmd } from "@/lib/cash-report";
import { readWindowPages } from "@/lib/operational-window";
import type { StayAssignmentLike, StayBookingLike, StayItemLike } from "@/lib/stay-segments";

export const NON_OPERATIONAL_BOOKING_STATUSES = new Set([
  "Cancelled",
  "No-Show",
  "Draft",
]);

export const NON_ACTIVE_DUE_STATUSES = new Set([
  "Cancelled",
  "No-Show",
  "Draft",
  "Checked-Out",
  "Stay Completed",
]);

const istDateTimeFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Kolkata",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

/**
 * Format an ISO timestamp or Date in `Asia/Kolkata` (`YYYY-MM-DD HH:mm:ss IST`)
 * so CSV exports and displays never drift to UTC or browser-local timezone.
 */
export function formatIstDateTime(occurredAt: string | Date): string {
  const d = occurredAt instanceof Date ? occurredAt : new Date(occurredAt);
  if (Number.isNaN(d.getTime())) return String(occurredAt ?? "");
  const parts = Object.fromEntries(
    istDateTimeFormatter.formatToParts(d).map((p) => [p.type, p.value]),
  );
  const hour = parts.hour === "24" ? "00" : parts.hour;
  return `${parts.year}-${parts.month}-${parts.day} ${hour}:${parts.minute}:${parts.second} IST`;
}

/** Shift a `YYYY-MM-DD` date string by `deltaDays` without browser TZ drift. */
export function shiftIstYmd(baseYmd: string, deltaDays: number): string {
  const d = new Date(`${baseYmd}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return baseYmd;
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

/** First day (`YYYY-MM-01`) of the current `Asia/Kolkata` month. */
export function getIstMonthStartYmd(now: Date = new Date()): string {
  const ymd = toIstYmd(now.toISOString());
  return ymd ? `${ymd.slice(0, 7)}-01` : new Date().toISOString().slice(0, 7) + "-01";
}

export function isOperationalBookingStatus(status?: string | null): boolean {
  return !NON_OPERATIONAL_BOOKING_STATUSES.has(String(status ?? ""));
}

export function isActiveDueBookingStatus(status?: string | null): boolean {
  return !NON_ACTIVE_DUE_STATUSES.has(String(status ?? ""));
}

/**
 * Authoritative remaining due for a booking:
 * `max(0, room_amount + booking_charges - advance_paid)`.
 */
export function computeBookingDue(
  booking: { amount?: number | null; advance_paid?: number | null },
  chargeTotal = 0,
): number {
  const roomAmount = Number(booking?.amount ?? 0);
  const charges = Number(chargeTotal || 0);
  const paid = Number(booking?.advance_paid ?? 0);
  return Math.max(0, roomAmount + charges - paid);
}

export interface PaymentSummary {
  total: number;
  byMode: Record<string, number>;
  refunds: number;
  otaTotal: number;
  razorpayTotal: number;
  bankTransferTotal: number;
  otherTotal: number;
}

const KNOWN_CARD_MODES = new Set([
  "Cash",
  "UPI",
  "Card",
  "OTA",
  "Hotelzify",
  "Razorpay",
  "Bank Transfer",
]);

/**
 * Aggregate signed payments by mode and refunds so every mode card reconciles
 * exactly to `total`.
 */
export function summarizePaymentsByMode(
  payments: Array<{
    amount?: number | null;
    payment_mode?: string | null;
    is_refund?: boolean | null;
  }>,
): PaymentSummary {
  let total = 0;
  let refunds = 0;
  const byMode: Record<string, number> = {};

  for (const p of payments) {
    const rawAmt = Number(p.amount || 0);
    const signed = p.is_refund ? -rawAmt : rawAmt;
    const mode = String(p.payment_mode || "Other");
    total += signed;
    byMode[mode] = (byMode[mode] || 0) + signed;
    if (p.is_refund) refunds += rawAmt;
  }

  const otaTotal = (byMode["OTA"] || 0) + (byMode["Hotelzify"] || 0);
  const razorpayTotal = byMode["Razorpay"] || 0;
  const bankTransferTotal = byMode["Bank Transfer"] || 0;
  let otherTotal = 0;
  for (const [mode, val] of Object.entries(byMode)) {
    if (!KNOWN_CARD_MODES.has(mode)) otherTotal += val;
  }

  return {
    total,
    byMode,
    refunds,
    otaTotal,
    razorpayTotal,
    bankTransferTotal,
    otherTotal,
  };
}

/**
 * Fetch the total outstanding due across ALL active, non-deleted bookings for
 * a property (not limited to the short operational date window), including
 * `booking_charges`. Excludes Draft, Cancelled, No-Show, Checked-Out, and
 * Stay Completed bookings.
 */
export async function fetchActiveDueCollectionTotal(
  propertyId?: string,
  client: any = supabase,
): Promise<number> {
  const scopedProp = propertyId && propertyId !== "all" ? propertyId : undefined;
  const openBookings = await readWindowPages<any>((from, to) => {
    let q = client
      .from("bookings" as any)
      .select("id,amount,advance_paid,status,property_id,deleted_at")
      .is("deleted_at", null)
      .not("status", "in", "(Cancelled,No-Show,Draft,Checked-Out,Stay Completed)")
      .order("id");
    if (scopedProp) q = q.eq("property_id", scopedProp);
    return q.range(from, to);
  });

  const activeBookings = openBookings.filter(
    (b) => !b.deleted_at && isActiveDueBookingStatus(b.status),
  );
  if (activeBookings.length === 0) return 0;

  const chargeTotals = new Map<string, number>();
  const bookingIds = activeBookings.map((b) => String(b.id)).filter(Boolean);
  for (let i = 0; i < bookingIds.length; i += 100) {
    const batch = bookingIds.slice(i, i + 100);
    const charges = await readWindowPages<any>((from, to) =>
      client
        .from("booking_charges" as any)
        .select("booking_id,amount")
        .in("booking_id", batch)
        .order("id")
        .range(from, to),
    );
    for (const c of charges) {
      const bid = String(c.booking_id ?? "");
      if (!bid) continue;
      chargeTotals.set(bid, (chargeTotals.get(bid) ?? 0) + Number(c.amount ?? 0));
    }
  }

  return activeBookings.reduce(
    (sum, b) => sum + computeBookingDue(b, chargeTotals.get(String(b.id)) ?? 0),
    0,
  );
}

function pickCheckoutAssignmentRoomId(
  assignments: StayAssignmentLike[],
  todayIst: string,
  fallbackRoomId?: string | null,
): string | null {
  const withRoom = assignments.filter((a) => Boolean(a.room_id));
  if (withRoom.length === 0) return fallbackRoomId ?? null;

  const byEndDesc = [...withRoom].sort((a, b) => {
    const endCmp = String(b.end_date ?? "").localeCompare(String(a.end_date ?? ""));
    if (endCmp !== 0) return endCmp;
    return String(b.start_date ?? "").localeCompare(String(a.start_date ?? ""));
  });

  const endingToday = byEndDesc.find((a) => a.end_date === todayIst);
  return (endingToday ?? byEndDesc[0])?.room_id ?? fallbackRoomId ?? null;
}

/**
 * Count distinct physical rooms checked out on `todayIst` that need cleaning.
 * Handles multi-room bookings and mid-stay room swaps by selecting the
 * assignment ending on `todayIst` instead of the first historical assignment.
 */
export function countRoomsToCleanToday(
  bookings: Array<StayBookingLike & { status?: string | null; room_id?: string | null }>,
  itemsByBooking: Map<string, StayItemLike[]>,
  assignmentsByBooking: Map<string, StayAssignmentLike[]>,
  todayIst: string,
): number {
  const roomKeys = new Set<string>();

  for (const b of bookings) {
    if (!isOperationalBookingStatus(b.status)) continue;
    const items = itemsByBooking.get(b.id) ?? [];
    const assignments = assignmentsByBooking.get(b.id) ?? [];

    if (items.length > 0) {
      for (const item of items) {
        const itemStatus = item.item_status ?? b.status;
        const itemCheckOut = item.check_out ?? b.check_out;
        if (itemStatus !== "Checked-Out" || itemCheckOut !== todayIst) continue;

        const exactItemAssignments = assignments.filter((a) => a.item_id === item.id);
        const candidateAssignments =
          exactItemAssignments.length > 0
            ? exactItemAssignments
            : assignments.filter((a) => !a.item_id && a.end_date === todayIst);
        const assignedRoomId = pickCheckoutAssignmentRoomId(
          candidateAssignments,
          todayIst,
          item.assigned_room_id,
        );
        roomKeys.add(assignedRoomId ? `room:${assignedRoomId}` : `item:${item.id}`);
      }
    } else if (b.status === "Checked-Out" && b.check_out === todayIst) {
      const assignedRoomId = pickCheckoutAssignmentRoomId(assignments, todayIst, b.room_id);
      roomKeys.add(assignedRoomId ? `room:${assignedRoomId}` : `booking:${b.id}`);
    }
  }

  return roomKeys.size;
}
