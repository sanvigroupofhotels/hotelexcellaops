/**
 * Treebo-style "Perform Night Audit" — one-click advance.
 *
 * - Refuses if Pending Check-ins or Pending Check-outs exist.
 * - Outstanding dues do NOT block the audit (informational only).
 * - Opens (or resumes) a session for the current business date, then
 *   immediately closes it with a snapshot of totals. Business Date advances
 *   by +1 atomically inside `closeSession()`.
 *
 * This is the ONLY caller-facing way to advance Business Date.
 */
import { supabase } from "@/integrations/supabase/client";
import { getPendingForAudit } from "@/lib/night-audit-api";
import { openOrResumeSession, closeSession } from "@/lib/night-audit-sessions-api";
import { countOccupiedRoomsOnDate } from "@/lib/room-counts";
import { groupStayItems, groupStayAssignments } from "@/lib/stay-segments";


export interface PerformResult {
  ok: boolean;
  previousBusinessDate?: string;
  newBusinessDate?: string;
  pendingCheckIns?: number;
  pendingCheckOuts?: number;
  reason?: "pending";
}

export async function performNightAuditNow(opts: { notes?: string; propertyId?: string } = {}): Promise<PerformResult> {
  const concretePropertyId = opts.propertyId && opts.propertyId !== "all" ? opts.propertyId : "hotel-excella";
  const pending = await getPendingForAudit(undefined, undefined, concretePropertyId);
  if (pending.pendingCheckIns.length > 0 || pending.pendingCheckOuts.length > 0) {
    return {
      ok: false,
      reason: "pending",
      pendingCheckIns: pending.pendingCheckIns.length,
      pendingCheckOuts: pending.pendingCheckOuts.length,
    };
  }
  const bd = pending.businessDate;
  const totals = await snapshotEodTotals(bd, concretePropertyId);
  // Optional operational notes (generator down, room under maintenance, etc.)
  // Persisted into session.totals so they surface in Audit History + EOD Report.
  const notes = (opts.notes ?? "").trim();
  if (notes) (totals as any).notes = notes;
  (totals as any).property_id = concretePropertyId;
  const session = await openOrResumeSession(undefined, concretePropertyId);
  const { newBusinessDate } = await closeSession({
    sessionId: session.id,
    totals,
    propertyId: concretePropertyId,
  });
  return { ok: true, previousBusinessDate: bd, newBusinessDate };
}

/** Lightweight snapshot persisted into night_audit_sessions.totals for the EOD report. */
async function snapshotEodTotals(businessDate: string, propertyId?: string): Promise<Record<string, any>> {
  // Stays active on the business date: check_in <= bd < check_out, status not cancelled/no-show
  const dayStart = `${businessDate}T00:00:00`;
  const dayEnd = `${businessDate}T23:59:59`;

  let staysQ = supabase
    .from("bookings" as any)
    .select("id,amount,advance_paid,status,room_id,check_in,check_out")
    .lte("check_in", businessDate)
    .gt("check_out", businessDate)
    .not("status", "in", "(Cancelled,No-Show,Draft)");
  let roomsQ = supabase.from("rooms" as any).select("id,room_type,active");
  let itemsQ = supabase.from("booking_items" as any).select("booking_id,position,room_type,rooms,check_in,check_out");
  let assignmentsQ = propertyId
    ? supabase
        .from("booking_room_assignments" as any)
        .select("booking_id,room_id,created_at,bookings!inner(property_id)")
        .eq("bookings.property_id", propertyId)
    : supabase.from("booking_room_assignments" as any).select("booking_id,room_id,created_at");
  let paymentsQ = propertyId
    ? supabase
        .from("booking_payments" as any)
        .select("amount,payment_mode,is_refund,occurred_at,bookings!inner(property_id)")
        .eq("bookings.property_id", propertyId)
        .gte("occurred_at", dayStart)
        .lte("occurred_at", dayEnd)
    : supabase
        .from("booking_payments" as any)
        .select("amount,payment_mode,is_refund,occurred_at")
        .gte("occurred_at", dayStart)
        .lte("occurred_at", dayEnd);

  if (propertyId) {
    staysQ = staysQ.eq("property_id", propertyId);
    roomsQ = roomsQ.eq("property_id", propertyId);
    itemsQ = itemsQ.eq("property_id", propertyId);
  }

  const [{ data: stays }, { data: rooms }, { data: items }, { data: assignments }, { data: payments }] = await Promise.all([
    staysQ,
    roomsQ,
    itemsQ,
    assignmentsQ,
    paymentsQ,
  ]);

  const activeRooms = (rooms ?? []).filter((r: any) => r.active !== false).length;

  // Shared room-count helper — counts every physical room occupied on the
  // business date across multi-room and unassigned-then-assigned stays.
  const itemsByBooking = groupStayItems((items ?? []) as any[]);
  const assignmentsByBooking = groupStayAssignments((assignments ?? []) as any[]);
  const { occupied } = countOccupiedRoomsOnDate(
    (stays ?? []) as any[],
    itemsByBooking,
    assignmentsByBooking,
    (rooms ?? []) as any[],
    businessDate,
  );

  let roomRevenue = 0;
  let pendingDues = 0;
  for (const s of (stays ?? []) as any[]) {
    const amt = Number(s.amount ?? 0);
    const paid = Number(s.advance_paid ?? 0);
    roomRevenue += amt;
    pendingDues += Math.max(0, amt - paid);
  }


  let cashCollected = 0;
  let cardCollected = 0;
  let onlineCollected = 0;
  for (const p of (payments ?? []) as any[]) {
    const sign = p.is_refund ? -1 : 1;
    const amt = sign * Number(p.amount ?? 0);
    const mode = String(p.payment_mode ?? "").toLowerCase();
    if (mode === "cash") cashCollected += amt;
    else if (mode === "card") cardCollected += amt;
    else onlineCollected += amt;
  }
  const totalCollected = cashCollected + cardCollected + onlineCollected;
  const totalRooms = activeRooms || 0;
  const roomsSold = occupied.size;

  return {
    business_date: businessDate,
    rooms_total: totalRooms,
    rooms_sold: roomsSold,
    rooms_vacant: Math.max(0, totalRooms - roomsSold),
    occupancy_pct: totalRooms > 0 ? Math.round((roomsSold / totalRooms) * 10000) / 100 : 0,
    revenue_room: roomRevenue,
    revenue_total: roomRevenue,
    cash_collected: cashCollected,
    card_collected: cardCollected,
    online_collected: onlineCollected,
    total_collected: totalCollected,
    pending_dues: pendingDues,
    pending_check_ins: 0,
    pending_check_outs: 0,
  };
}
