/**
 * Owner Dashboard — server functions.
 *
 * One aggregator that computes every KPI shown on the Owner Dashboard from
 * existing tables (bookings, booking_payments, booking_charges, customers,
 * rooms, cash_transactions). Range is [start, end] inclusive (YYYY-MM-DD).
 *
 * Uses `requireSupabaseAuth` because this is owner/admin-only data.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { hasAdministratorAccess } from "@/lib/access-policy";
import { ADR, RevPAR, OccupancyPct, nightsBetween } from "@/lib/kpi-defs";
import { readWindowPages } from "@/lib/operational-window";
import { computeBookingDue } from "@/lib/financial-reconciliation";
import { groupStayItems } from "@/lib/stay-segments";
import { sumCommittedRoomNights } from "@/lib/room-counts";
import { businessDateSettingKey } from "@/lib/night-audit-api";
import {
  GROUP_PROPERTY_IDS,
  buildDateSeries,
  computeGroupDashboardMetrics,
  shiftYmd,
} from "@/lib/group-dashboard";

const CANCELLED = new Set(["Cancelled"]);
const NO_SHOW = new Set(["No-Show"]);
const OTA_SOURCES = new Set(["Booking.com", "MakeMyTrip", "Goibibo", "Agoda", "Expedia", "Hotelzify", "OTA"]);


export async function executeOwnerDashboardKpis(
  supabase: any,
  userId: string,
  data: { range_start: string; range_end: string; property_id?: string },
) {
  const { data: roleRows, error: roleErr } = await supabase
    .from("user_roles")
    .select("role")
    .eq("user_id", userId);
  if (roleErr) throw roleErr;
  const roles = (roleRows ?? []).map((r: any) => String(r?.role ?? ""));
  if (!hasAdministratorAccess(roles)) {
    throw new Error("Forbidden: Owner or Admin access required");
  }

  const { range_start, range_end, property_id = "hotel-excella" } = data;
  const propertyId = property_id && property_id !== "all" ? property_id : null;
  const rangeEndNext = isoNext(range_end);
  const payStartIso = `${range_start}T00:00:00+05:30`;
  const payEndIso = `${range_end}T23:59:59.999+05:30`;

  // Asia/Kolkata calendar date for the Business-Date freshness chip
  const tzFmt = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" });
  const calendarDate = tzFmt.format(new Date());

  const bdPromise = propertyId
    ? (() => {
        const singleBdKey = propertyId === "hotel-excella" ? "business_date" : `business_date:${propertyId}`;
        return supabase
          .from("app_settings" as any)
          .select("value")
          .eq("key", singleBdKey)
          .maybeSingle()
          .then((res: any) => ({ data: res?.data?.value?.date ? String(res.data.value.date) : null, anyPending: false }));
      })()
    : (async () => {
        const { data: activeProps } = await supabase
          .from("properties" as any)
          .select("id")
          .eq("active", true);
        const propIds = ((activeProps ?? []) as any[]).map((p) => String(p.id)).filter(Boolean);
        if (propIds.length === 0) return { data: null, anyPending: false };
        const keys = propIds.map((id) => businessDateSettingKey(id));
        const { data: rows } = await supabase
          .from("app_settings" as any)
          .select("key,value")
          .in("key", keys);
        const dates = ((rows ?? []) as any[])
          .map((r) => r?.value?.date)
          .filter((d): d is string => typeof d === "string" && d.length > 0);
        // In all-properties mode, group businessDate stays today's IST calendarDate;
        // auditPending flags if any active property has an unclosed prior business date.
        return { data: calendarDate, anyPending: dates.some((d) => d < calendarDate) };
      })();

  const [
    { data: resolvedBd, anyPending: anyPropertyAuditPending },
    rooms,
    stays,
    items,
    payments,
    charges,
    cash,
  ] = await Promise.all([
    bdPromise,
    readWindowPages<any>((from, to) => {
      let q = supabase.from("rooms" as any).select("id,room_type,active").order("id").range(from, to);
      if (propertyId) q = q.eq("property_id", propertyId);
      return q;
    }),
    readWindowPages<any>((from, to) => {
      let q = supabase
        .from("bookings" as any)
        .select("id,customer_id,status,source_channel,room_details,check_in,check_out,amount,advance_paid,created_at")
        .is("deleted_at", null)
        .lt("check_in", rangeEndNext)
        .gt("check_out", range_start)
        .order("id")
        .range(from, to);
      if (propertyId) q = q.eq("property_id", propertyId);
      return q;
    }),
    readWindowPages<any>((from, to) => {
      let q = supabase
        .from("booking_items" as any)
        .select("booking_id,position,room_type,rooms,check_in,check_out,bookings!inner(check_in,check_out,property_id,deleted_at)")
        .is("bookings.deleted_at", null)
        .lt("bookings.check_in", rangeEndNext)
        .gt("bookings.check_out", range_start)
        .order("id")
        .range(from, to);
      if (propertyId) q = q.eq("property_id", propertyId).eq("bookings.property_id", propertyId);
      return q;
    }),
    readWindowPages<any>((from, to) => {
      let q = supabase
        .from("booking_payments" as any)
        .select("amount,payment_mode,is_refund,occurred_at,bookings!inner(property_id,deleted_at)")
        .is("bookings.deleted_at", null)
        .gte("occurred_at", payStartIso)
        .lte("occurred_at", payEndIso)
        .order("id")
        .range(from, to);
      if (propertyId) q = q.eq("bookings.property_id", propertyId);
      return q;
    }),
    readWindowPages<any>((from, to) => {
      let q = supabase
        .from("booking_charges" as any)
        .select("amount,occurred_at,bookings!inner(property_id,deleted_at,status)")
        .is("bookings.deleted_at", null)
        .not("bookings.status", "in", "(Cancelled,No-Show,Draft)")
        .gte("occurred_at", payStartIso)
        .lte("occurred_at", payEndIso)
        .order("id")
        .range(from, to);
      if (propertyId) q = q.eq("bookings.property_id", propertyId);
      return q;
    }),
    readWindowPages<any>((from, to) => {
      let q = supabase.from("cash_transactions" as any).select("kind,amount").eq("active", true).order("id").range(from, to);
      if (propertyId) q = q.eq("property_id", propertyId);
      return q;
    }),
  ]);


    const businessDate = resolvedBd ?? calendarDate;

    const activeRooms = (rooms ?? []).filter((r: any) => r.active !== false).length;
    const rangeNights = nightsBetween(range_start, isoNext(range_end));
    const availableRoomNights = activeRooms * rangeNights;

    // Single source of truth for committed room-nights (multi-room aware).
    const itemsByBooking = groupStayItems((items ?? []) as any[]);
    const { totalRoomNights: roomsSold, byBooking: nightsByBooking } =
      sumCommittedRoomNights((stays ?? []) as any[], itemsByBooking, range_start, range_end);


    // ---- Stay-derived KPIs (overlap with range) ----
    let roomRevenue = 0;
    let alosSum = 0;
    let alosCount = 0;
    let cancellations = 0;
    let noShows = 0;
    let directCount = 0;
    let otaCount = 0;
    let totalForChannelMix = 0;
    let bookingsInRange = 0;
    const repeatGuestBookings: string[] = [];
    const newGuestBookings: string[] = [];
    const revenueByCategory = new Map<string, number>();

    // Customer-id → previous bookings count snapshot (batched to avoid PostgREST URL limits)
    const customerIds = Array.from(new Set((stays ?? []).map((s: any) => s.customer_id).filter(Boolean)));
    const customerBookingCounts = new Map<string, number>();
    for (let i = 0; i < customerIds.length; i += 100) {
      const batch = customerIds.slice(i, i + 100);
      const { data: cust, error: custErr } = await supabase
        .from("customers" as any)
        .select("id,total_bookings")
        .in("id", batch);
      if (custErr) throw custErr;
      for (const c of (cust ?? []) as any[]) {
        customerBookingCounts.set(c.id, Number(c.total_bookings ?? 0));
      }
    }

    for (const s of (stays ?? []) as any[]) {
      const status = String(s.status ?? "");

      // Count cancellations / no-shows by arrival date within range
      const arriveInRange = s.check_in >= range_start && s.check_in <= range_end;
      if (arriveInRange) {
        bookingsInRange++;
        if (CANCELLED.has(status)) cancellations++;
        if (NO_SHOW.has(status)) noShows++;
        // Channel mix
        const src = String(s.source_channel ?? "Direct");
        if (!CANCELLED.has(status) && !NO_SHOW.has(status)) {
          totalForChannelMix++;
          if (OTA_SOURCES.has(src)) otaCount++; else directCount++;
        }
        // Repeat guest classification
        if (s.customer_id) {
          const prior = customerBookingCounts.get(s.customer_id) ?? 0;
          if (prior > 1) repeatGuestBookings.push(s.id); else newGuestBookings.push(s.id);
        }
        // ALOS
        const nights = nightsBetween(s.check_in, s.check_out);
        if (nights > 0 && !CANCELLED.has(status) && !NO_SHOW.has(status)) {
          alosSum += nights; alosCount++;
        }
      }

      // Revenue — prorate by the same room-night overlap fraction used by the
      // shared helper, so revenue and rooms-sold always agree.
      const breakdown = nightsByBooking.get(s.id);
      if (!breakdown || breakdown.inRange <= 0 || breakdown.total <= 0) continue;
      const prorated = Number(s.amount ?? 0) * (breakdown.inRange / breakdown.total);
      roomRevenue += prorated;
      const cat = String(s.room_details ?? "—");
      revenueByCategory.set(cat, (revenueByCategory.get(cat) ?? 0) + prorated);
    }


    // ---- Outstanding dues (current snapshot — not range-bound) ----
    const openBookings = await readWindowPages<any>((from, to) => {
      let openBookingsQ = supabase
        .from("bookings" as any)
        .select("id,amount,advance_paid,status")
        .is("deleted_at", null)
        .not("status", "in", "(Cancelled,No-Show,Draft,Checked-Out,Stay Completed)");
      if (propertyId) {
        openBookingsQ = openBookingsQ.eq("property_id", propertyId);
      }
      return openBookingsQ.order("id").range(from, to);
    });
    const openBookingIds = openBookings.map((b) => String(b.id)).filter(Boolean);
    const chargeTotalsByBooking = new Map<string, number>();
    for (let i = 0; i < openBookingIds.length; i += 100) {
      const batch = openBookingIds.slice(i, i + 100);
      const openCharges = await readWindowPages<any>((from, to) =>
        supabase
          .from("booking_charges" as any)
          .select("booking_id,amount")
          .in("booking_id", batch)
          .order("id")
          .range(from, to),
      );
      for (const c of openCharges) {
        const bid = String(c.booking_id);
        chargeTotalsByBooking.set(bid, (chargeTotalsByBooking.get(bid) ?? 0) + Number(c.amount ?? 0));
      }
    }
    let outstandingDues = 0;
    for (const b of openBookings) {
      outstandingDues += computeBookingDue(b, chargeTotalsByBooking.get(String(b.id)) ?? 0);
    }

    // ---- Payments / Collections ----
    let collections = 0;
    for (const p of (payments ?? []) as any[]) {
      const sign = p.is_refund ? -1 : 1;
      collections += sign * Number(p.amount ?? 0);
    }

    // ---- Charges (in-house extras) ----
    let chargeRevenue = 0;
    for (const c of (charges ?? []) as any[]) chargeRevenue += Number(c.amount ?? 0);
    const totalRevenue = roomRevenue + chargeRevenue;

    // ---- Cash Balance (current) ----
    let cashBalance = 0;
    for (const t of (cash ?? []) as any[]) {
      const sign = t.kind === "expense" ? -1 : 1;
      cashBalance += sign * Number(t.amount ?? 0);
    }

    const repeatPct =
      bookingsInRange > 0
        ? (repeatGuestBookings.length / Math.max(1, repeatGuestBookings.length + newGuestBookings.length)) * 100
        : 0;
    const cancellationPct = bookingsInRange > 0 ? (cancellations / bookingsInRange) * 100 : 0;
    const noShowPct = bookingsInRange > 0 ? (noShows / bookingsInRange) * 100 : 0;
    const directPct = totalForChannelMix > 0 ? (directCount / totalForChannelMix) * 100 : 0;
    const otaPct = totalForChannelMix > 0 ? (otaCount / totalForChannelMix) * 100 : 0;

    const topRooms = Array.from(revenueByCategory.entries())
      .map(([category, revenue]) => ({ category, revenue: Math.round(revenue) }))
      .sort((a, b) => b.revenue - a.revenue)
      .slice(0, 5);

    return {
      range: { start: range_start, end: range_end, nights: rangeNights },
      businessDate,
      calendarDate,
      auditPending: businessDate < calendarDate || Boolean(anyPropertyAuditPending),
      kpis: {
        occupancy_pct: OccupancyPct(roomsSold, availableRoomNights),
        adr: ADR(roomRevenue, roomsSold),
        revpar: RevPAR(roomRevenue, availableRoomNights),
        room_revenue: Math.round(roomRevenue),
        total_revenue: Math.round(totalRevenue),
        collections: Math.round(collections),
        outstanding_dues: Math.round(outstandingDues),
        rooms_sold: roomsSold,
        available_room_nights: availableRoomNights,
        active_rooms: activeRooms,
        repeat_pct: repeatPct,
        direct_pct: directPct,
        ota_pct: otaPct,
        cancellation_pct: cancellationPct,
        no_show_pct: noShowPct,
        alos: alosCount > 0 ? alosSum / alosCount : 0,
        cash_balance: Math.round(cashBalance),
      },
      topRooms,
    };
}

export const getOwnerDashboardKpis = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z.object({
      range_start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      range_end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      property_id: z.string().optional().default("hotel-excella"),
    }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context as { supabase: any; userId: string };
    return executeOwnerDashboardKpis(supabase, userId, data);
  });

function isoNext(ymd: string): string {
  return shiftYmd(ymd, 1);
}

/**
 * Caller-scoped (RLS-enforced) group-level KPI aggregator across Hotel Excella
 * and Hotel The Sunrise Inn for Owner / Administrator roles. Zero N+1 queries.
 */
export const getGroupDashboardMetrics = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z.object({
      business_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    }).optional().default({}).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { supabase } = context;
    const { data: userRes, error: authErr } = await supabase.auth.getUser();
    if (authErr || !userRes?.user) {
      throw new Error("Unauthorized");
    }

    const [{ data: roleRows, error: roleErr }, { data: permRows, error: permErr }] = await Promise.all([
      supabase.from("user_roles").select("role").eq("user_id", userRes.user.id),
      supabase.rpc("my_permissions"),
    ]);
    if (roleErr) throw roleErr;
    if (permErr) throw permErr;

    const roles = ((roleRows ?? []) as any[]).map((r) => String(r.role ?? ""));
    const perms = new Set(
      ((permRows as any[]) ?? [])
        .map((r) => (typeof r === "string" ? r : r?.my_permissions))
        .filter(Boolean),
    );
    if (!hasAdministratorAccess(roles) || !perms.has("reporting.analytics.view")) {
      throw new Error("Forbidden: Owner or Administrator permission required.");
    }

    const tzFmt = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    const calendarDate = tzFmt.format(new Date());

    const { data: properties, error: propErr } = await supabase
      .from("properties" as any)
      .select("id,name,code,booking_prefix,invoice_prefix")
      .eq("active", true)
      .order("name");
    if (propErr) throw propErr;

    const targetPropertyIds = ((properties ?? []) as any[])
      .map((p) => String(p.id))
      .filter(Boolean);
    const activeDate = data?.business_date ?? calendarDate;
    const trendDates = buildDateSeries(activeDate, 7);

    // Fail safely with an empty authorized scope rather than falling back to hardcoded properties.
    if (targetPropertyIds.length === 0) {
      return computeGroupDashboardMetrics({
        activeDate,
        businessDate: calendarDate,
        calendarDate,
        properties: [],
        rooms: [],
        bookings: [],
        items: [],
        assignments: [],
        charges: [],
        payments: [],
        cashTransactions: [],
        trendDates,
      });
    }

    const bdKeys = Array.from(new Set(targetPropertyIds.map((id) => businessDateSettingKey(id))));
    const { data: bdRows, error: bdErr } = await supabase
      .from("app_settings" as any)
      .select("key,value")
      .in("key", bdKeys);
    if (bdErr) throw bdErr;

    const bdByKey = new Map<string, string>();
    for (const r of (bdRows ?? []) as any[]) {
      const d = r?.value?.date;
      if (typeof d === "string" && d) bdByKey.set(String(r.key), d);
    }
    const businessDate = calendarDate;
    const windowStart = shiftYmd(trendDates[0], -7);
    const windowEnd = shiftYmd(activeDate, 7);
    const payStartIso = `${shiftYmd(trendDates[0], -1)}T00:00:00Z`;
    const payEndIso = `${shiftYmd(activeDate, 1)}T23:59:59Z`;

    const overlap = `and(check_in.lte.${windowEnd},check_out.gte.${windowStart})`;

    const [
      { data: rooms, error: roomErr },
      bookings,
      payments,
      cashTransactions,
    ] = await Promise.all([
      supabase
        .from("rooms")
        .select("id,property_id,room_type,room_number,active")
        .in("property_id", targetPropertyIds),
      readWindowPages<any>((from, to) =>
        supabase
          .from("bookings" as any)
          .select("id,property_id,booking_reference,guest_name,status,check_in,check_out,adults,children,guests,amount,advance_paid")
          .is("deleted_at", null)
          .in("property_id", targetPropertyIds)
          .or(`${overlap},status.in.(Checked-In,Pending,Confirmed,Advance Paid,Full Paid)`)
          .order("id")
          .range(from, to),
      ),
      readWindowPages<any>((from, to) =>
        supabase
          .from("booking_payments" as any)
          .select("id,booking_id,amount,payment_mode,is_refund,occurred_at,bookings!inner(property_id,deleted_at)")
          .is("bookings.deleted_at", null)
          .in("bookings.property_id", targetPropertyIds)
          .gte("occurred_at", payStartIso)
          .lte("occurred_at", payEndIso)
          .order("id")
          .range(from, to),
      ),
      readWindowPages<any>((from, to) =>
        supabase
          .from("cash_transactions" as any)
          .select("id,property_id,kind,amount,active")
          .in("property_id", targetPropertyIds)
          .eq("active", true)
          .order("id")
          .range(from, to),
      ),
    ]);
    if (roomErr) throw roomErr;

    const bookingIds = Array.from(new Set(bookings.map((b: any) => String(b.id))));
    const items: any[] = [];
    const assignments: any[] = [];
    const charges: any[] = [];

    for (let i = 0; i < bookingIds.length; i += 100) {
      const batch = bookingIds.slice(i, i + 100);
      const [itRes, asRes, chRes] = await Promise.all([
        readWindowPages<any>((from, to) =>
          supabase
            .from("booking_items" as any)
            .select("id,booking_id,property_id,position,room_type,rooms,assigned_room_id,item_status,checked_out_at,check_in,check_out")
            .in("booking_id", batch)
            .order("id")
            .range(from, to),
        ),
        readWindowPages<any>((from, to) =>
          supabase
            .from("booking_room_assignments" as any)
            .select("id,booking_id,item_id,room_id,start_date,end_date,ended_reason")
            .in("booking_id", batch)
            .order("id")
            .range(from, to),
        ),
        readWindowPages<any>((from, to) =>
          supabase
            .from("booking_charges" as any)
            .select("id,booking_id,amount")
            .in("booking_id", batch)
            .order("id")
            .range(from, to),
        ),
      ]);
      items.push(...itRes);
      assignments.push(...asRes);
      charges.push(...chRes);
    }

    return computeGroupDashboardMetrics({
      activeDate,
      businessDate,
      calendarDate,
      properties: (properties ?? []) as any[],
      rooms: (rooms ?? []) as any[],
      bookings,
      items,
      assignments,
      charges,
      payments,
      cashTransactions,
      trendDates,
    });
  });
