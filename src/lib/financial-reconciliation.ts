import { toIstYmd } from "@/lib/cash-report";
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
 * Count distinct physical rooms checked out on `todayIst` that need cleaning.
 * Handles multi-room bookings (`booking_items` + `booking_room_assignments`)
 * instead of counting `bookings.id`.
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

        const matchingAssignments = assignments.filter((a) =>
          a.item_id ? a.item_id === item.id : a.end_date === todayIst,
        );
        const assignedRoomId =
          matchingAssignments.find((a) => a.room_id)?.room_id ?? item.assigned_room_id;
        roomKeys.add(assignedRoomId ? `room:${assignedRoomId}` : `item:${item.id}`);
      }
    } else if (b.status === "Checked-Out" && b.check_out === todayIst) {
      const assignedRoomIds = assignments
        .map((a) => a.room_id)
        .filter((id): id is string => Boolean(id));
      if (assignedRoomIds.length > 0) {
        for (const id of assignedRoomIds) roomKeys.add(`room:${id}`);
      } else {
        roomKeys.add(b.room_id ? `room:${b.room_id}` : `booking:${b.id}`);
      }
    }
  }

  return roomKeys.size;
}
