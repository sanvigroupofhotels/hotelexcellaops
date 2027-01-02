import {
  countOccupiedRoomsOnDate,
  type StayLike,
} from "@/lib/room-counts";
import {
  DEFAULT_PROPERTY_ID,
  SUNRISE_INN_PROPERTY_ID,
  getPropertyDisplayName,
} from "@/lib/property-domain";
import {
  groupStayAssignments,
  groupStayItems,
  type StayAssignmentLike,
  type StayItemLike,
  type StayRoomLike,
} from "@/lib/stay-segments";

export const GROUP_PROPERTY_IDS = [
  DEFAULT_PROPERTY_ID,
  SUNRISE_INN_PROPERTY_ID,
] as const;

export type GroupPropertyId = (typeof GROUP_PROPERTY_IDS)[number];

export type CollectionModeBucket = "cash" | "upi" | "gatewayCard" | "other";

export interface GroupPropertyInfo {
  id: string;
  name?: string | null;
  code?: string | null;
  booking_prefix?: string | null;
  invoice_prefix?: string | null;
}

export interface GroupRoomRow extends StayRoomLike {
  property_id?: string | null;
  room_number?: string | null;
  room_type?: string | null;
  active?: boolean | null;
}

export interface GroupBookingRow extends StayLike {
  id: string;
  property_id?: string | null;
  booking_reference?: string | null;
  guest_name?: string | null;
  status?: string | null;
  check_in: string;
  check_out: string;
  adults?: number | null;
  children?: number | null;
  guests?: number | null;
  amount?: number | null;
  advance_paid?: number | null;
}

export interface GroupBookingChargeRow {
  booking_id: string;
  amount?: number | null;
}

export interface GroupBookingPaymentRow {
  booking_id?: string | null;
  amount?: number | null;
  payment_mode?: string | null;
  is_refund?: boolean | null;
  occurred_at: string;
  bookings?: { property_id?: string | null } | null;
}

export interface GroupCashTxRow {
  property_id?: string | null;
  kind?: string | null;
  amount?: number | null;
  active?: boolean | null;
}

export interface CollectionBreakdown {
  total: number;
  cash: number;
  upi: number;
  gatewayCard: number;
  other: number;
}

export interface PendingFolioSummary {
  bookingId: string;
  bookingReference: string;
  guestName: string;
  propertyId: string;
  propertyName: string;
  bookingPrefix: string;
  status: string;
  checkIn: string;
  checkOut: string;
  totalBill: number;
  paid: number;
  balance: number;
}

export interface PropertyGroupMetrics {
  propertyId: string;
  name: string;
  code: string;
  bookingPrefix: string;
  totalRooms: number;
  occupiedRooms: number;
  occupancyPct: number;
  arrivalsToday: number;
  departuresToday: number;
  inHouseGuests: number;
  inHouseStays: number;
  collections: CollectionBreakdown;
  cashDrawerBalance: number;
  outstandingDues: number;
  pendingFolioCount: number;
}

export interface GroupDailyTrendPoint {
  date: string;
  totalRooms: number;
  occupiedRooms: number;
  occupancyPct: number;
  collections: number;
  excellaOccupied: number;
  excellaRooms: number;
  sunriseOccupied: number;
  sunriseRooms: number;
  excellaCollections: number;
  sunriseCollections: number;
}

export interface GroupDashboardMetrics {
  activeDate: string;
  businessDate: string;
  calendarDate: string;
  auditPending: boolean;
  occupancy: {
    totalRooms: number;
    occupiedRooms: number;
    occupancyPct: number;
  };
  collections: CollectionBreakdown & {
    cashDrawerBalance: number;
  };
  movements: {
    arrivalsToday: number;
    departuresToday: number;
    inHouseGuests: number;
    inHouseStays: number;
  };
  outstandingDues: number;
  pendingFolioCount: number;
  topPendingFolios: PendingFolioSummary[];
  properties: PropertyGroupMetrics[];
  trend7d: GroupDailyTrendPoint[];
}

const EXCLUDED_STAY_STATUSES = new Set(["Cancelled", "No-Show", "Draft"]);
const CLOSED_DUE_STATUSES = new Set(["Cancelled", "No-Show", "Draft", "Checked-Out", "Stay Completed"]);

const IST_DATE_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Kolkata",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Format an ISO timestamp or YYYY-MM-DD date into Asia/Kolkata YYYY-MM-DD. */
export function toIstYmd(value: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value.slice(0, 10);
  return IST_DATE_FMT.format(parsed);
}

/** Shift a YYYY-MM-DD string by N calendar days using UTC date arithmetic. */
export function shiftYmd(ymd: string, days: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Build an inclusive array of YYYY-MM-DD dates from start to end (capped defensively). */
export function buildDateSeries(endYmd: string, days = 7): string[] {
  const count = Math.max(1, Math.min(31, days));
  const out: string[] = [];
  for (let i = count - 1; i >= 0; i--) {
    out.push(shiftYmd(endYmd, -i));
  }
  return out;
}

/** Map raw booking_payments.payment_mode strings into consolidated group buckets. */
export function classifyCollectionMode(paymentMode?: string | null): CollectionModeBucket {
  const norm = (paymentMode ?? "").trim().toLowerCase();
  if (!norm) return "other";
  if (norm === "cash" || /\bcash\b/.test(norm)) return "cash";
  if (norm.includes("upi") || norm.includes("gpay") || norm.includes("phonepe") || norm.includes("paytm")) {
    return "upi";
  }
  if (
    norm.includes("card") ||
    norm.includes("razorpay") ||
    norm.includes("gateway") ||
    norm.includes("bank transfer") ||
    norm.includes("neft") ||
    norm.includes("rtgs") ||
    norm.includes("imps") ||
    norm.includes("online")
  ) {
    return "gatewayCard";
  }
  return "other";
}

function emptyBreakdown(): CollectionBreakdown {
  return { total: 0, cash: 0, upi: 0, gatewayCard: 0, other: 0 };
}

function defaultMetaForProperty(propertyId: string): { name: string; code: string; bookingPrefix: string } {
  if (propertyId === SUNRISE_INN_PROPERTY_ID) {
    return { name: getPropertyDisplayName(propertyId), code: "TSI", bookingPrefix: "TSIB-" };
  }
  return { name: getPropertyDisplayName(DEFAULT_PROPERTY_ID), code: "HEX", bookingPrefix: "HEXB-" };
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/** Pure aggregator for Owner/Admin Group Consolidated Dashboard metrics across Excella & Sunrise Inn. */
export function computeGroupDashboardMetrics(input: {
  activeDate: string;
  businessDate: string;
  calendarDate: string;
  properties: GroupPropertyInfo[];
  rooms: GroupRoomRow[];
  bookings: GroupBookingRow[];
  items: (StayItemLike & { property_id?: string | null })[];
  assignments: StayAssignmentLike[];
  charges: GroupBookingChargeRow[];
  payments: GroupBookingPaymentRow[];
  cashTransactions: GroupCashTxRow[];
  trendDates?: string[];
}): GroupDashboardMetrics {
  const {
    activeDate,
    businessDate,
    calendarDate,
    properties,
    rooms,
    bookings,
    items,
    assignments,
    charges,
    payments,
    cashTransactions,
  } = input;
  const trendDates = input.trendDates?.length ? input.trendDates : buildDateSeries(activeDate, 7);

  const propMetaMap = new Map<string, GroupPropertyInfo>();
  for (const p of properties) propMetaMap.set(p.id, p);

  const itemsByBooking = groupStayItems(items);
  const assignmentsByBooking = groupStayAssignments(assignments);

  const chargeTotalsByBooking = new Map<string, number>();
  for (const c of charges) {
    chargeTotalsByBooking.set(c.booking_id, (chargeTotalsByBooking.get(c.booking_id) ?? 0) + Number(c.amount ?? 0));
  }

  // Explicit empty authorized scope stays empty (never fall back to hardcoded properties).
  const activePropertyIds = Array.from(
    new Set(properties.map((p) => String(p.id)).filter(Boolean)),
  );
  const activePropertyIdSet = new Set(activePropertyIds);

  const bookingPropertyById = new Map<string, string>();
  const bookingsByProp = new Map<string, GroupBookingRow[]>();
  for (const pid of activePropertyIds) bookingsByProp.set(pid, []);
  for (const b of bookings) {
    const pid = (b.property_id ?? "").trim();
    if (!pid || !activePropertyIdSet.has(pid)) continue;
    bookingPropertyById.set(b.id, pid);
    bookingsByProp.get(pid)?.push(b);
  }

  const roomsByProp = new Map<string, GroupRoomRow[]>();
  for (const pid of activePropertyIds) roomsByProp.set(pid, []);
  for (const r of rooms) {
    if (r.active === false) continue;
    const pid = (r.property_id ?? "").trim();
    if (!pid || !activePropertyIdSet.has(pid)) continue;
    roomsByProp.get(pid)?.push(r);
  }

  // Bucket payments by propertyId -> istDay -> breakdown
  const payByPropAndDay = new Map<string, Map<string, CollectionBreakdown>>();
  for (const pid of activePropertyIds) payByPropAndDay.set(pid, new Map());
  for (const p of payments) {
    const pid = (
      p.bookings?.property_id ??
      (p.booking_id ? bookingPropertyById.get(p.booking_id) : undefined) ??
      ""
    ).trim();
    if (!pid || !activePropertyIdSet.has(pid)) continue;
    const propDays = payByPropAndDay.get(pid);
    if (!propDays) continue;

    const day = toIstYmd(p.occurred_at);
    const bucket = propDays.get(day) ?? emptyBreakdown();
    const signed = Number(p.amount ?? 0) * (p.is_refund ? -1 : 1);
    const mode = classifyCollectionMode(p.payment_mode);
    bucket[mode] += signed;
    bucket.total += signed;
    propDays.set(day, bucket);
  }

  const drawerBalanceByProp = new Map<string, number>();
  for (const pid of activePropertyIds) drawerBalanceByProp.set(pid, 0);
  for (const t of cashTransactions) {
    if (t.active === false) continue;
    const pid = (t.property_id ?? "").trim();
    if (!pid || !activePropertyIdSet.has(pid)) continue;
    const sign = t.kind === "expense" ? -1 : 1;
    drawerBalanceByProp.set(pid, (drawerBalanceByProp.get(pid) ?? 0) + sign * Number(t.amount ?? 0));
  }

  const allPendingFolios: PendingFolioSummary[] = [];
  const propertySummaries: PropertyGroupMetrics[] = [];

  for (const pid of activePropertyIds) {
    const rowMeta = propMetaMap.get(pid);
    const fallbackMeta = defaultMetaForProperty(pid);
    const name = (rowMeta?.name ?? "").trim() || fallbackMeta.name;
    const code = (rowMeta?.code ?? "").trim() || fallbackMeta.code;
    const bookingPrefix = (rowMeta?.booking_prefix ?? "").trim() || fallbackMeta.bookingPrefix;

    const propRooms = roomsByProp.get(pid) ?? [];
    const totalRooms = propRooms.length;
    const propBookings = bookingsByProp.get(pid) ?? [];
    const activeBookings = propBookings.filter((b) => !EXCLUDED_STAY_STATUSES.has(String(b.status ?? "")));

    const { occupied } = countOccupiedRoomsOnDate(
      activeBookings,
      itemsByBooking,
      assignmentsByBooking,
      propRooms,
      activeDate,
    );
    const occupiedRooms = occupied.size;
    const occupancyPct = totalRooms > 0 ? round1((occupiedRooms / totalRooms) * 100) : 0;

    let arrivalsToday = 0;
    let departuresToday = 0;
    let inHouseGuests = 0;
    let inHouseStays = 0;
    let outstandingDues = 0;
    let pendingFolioCount = 0;

    for (const b of activeBookings) {
      const status = String(b.status ?? "");
      if (b.check_in === activeDate) arrivalsToday++;
      if (b.check_out === activeDate) departuresToday++;
      if (status === "Checked-In") {
        inHouseStays++;
        const pax = Number(b.adults ?? 0) + Number(b.children ?? 0);
        inHouseGuests += pax > 0 ? pax : Math.max(1, Number(b.guests ?? 1));
      }

      if (!CLOSED_DUE_STATUSES.has(status)) {
        const extraCharges = chargeTotalsByBooking.get(b.id) ?? 0;
        const totalBill = Number(b.amount ?? 0) + extraCharges;
        const paid = Number(b.advance_paid ?? 0);
        const balance = Math.max(0, totalBill - paid);
        if (balance > 0) {
          outstandingDues += balance;
          pendingFolioCount++;
          allPendingFolios.push({
            bookingId: b.id,
            bookingReference: (b.booking_reference ?? "").trim() || `${bookingPrefix}${b.id.slice(0, 6).toUpperCase()}`,
            guestName: (b.guest_name ?? "").trim() || "Guest",
            propertyId: pid,
            propertyName: name,
            bookingPrefix,
            status,
            checkIn: b.check_in,
            checkOut: b.check_out,
            totalBill: Math.round(totalBill),
            paid: Math.round(paid),
            balance: Math.round(balance),
          });
        }
      }
    }

    const dayCollections = payByPropAndDay.get(pid)?.get(activeDate) ?? emptyBreakdown();
    const cashDrawerBalance = Math.round(drawerBalanceByProp.get(pid) ?? 0);

    propertySummaries.push({
      propertyId: pid,
      name,
      code,
      bookingPrefix,
      totalRooms,
      occupiedRooms,
      occupancyPct,
      arrivalsToday,
      departuresToday,
      inHouseGuests,
      inHouseStays,
      collections: {
        total: Math.round(dayCollections.total),
        cash: Math.round(dayCollections.cash),
        upi: Math.round(dayCollections.upi),
        gatewayCard: Math.round(dayCollections.gatewayCard),
        other: Math.round(dayCollections.other),
      },
      cashDrawerBalance,
      outstandingDues: Math.round(outstandingDues),
      pendingFolioCount,
    });
  }

  const groupTotalRooms = propertySummaries.reduce((s, p) => s + p.totalRooms, 0);
  const groupOccupiedRooms = propertySummaries.reduce((s, p) => s + p.occupiedRooms, 0);

  const groupCollections = propertySummaries.reduce<CollectionBreakdown>(
    (acc, p) => ({
      total: acc.total + p.collections.total,
      cash: acc.cash + p.collections.cash,
      upi: acc.upi + p.collections.upi,
      gatewayCard: acc.gatewayCard + p.collections.gatewayCard,
      other: acc.other + p.collections.other,
    }),
    emptyBreakdown(),
  );

  const excellaRooms = roomsByProp.get(DEFAULT_PROPERTY_ID) ?? [];
  const sunriseRooms = roomsByProp.get(SUNRISE_INN_PROPERTY_ID) ?? [];
  const excellaActive = (bookingsByProp.get(DEFAULT_PROPERTY_ID) ?? []).filter(
    (b) => !EXCLUDED_STAY_STATUSES.has(String(b.status ?? "")),
  );
  const sunriseActive = (bookingsByProp.get(SUNRISE_INN_PROPERTY_ID) ?? []).filter(
    (b) => !EXCLUDED_STAY_STATUSES.has(String(b.status ?? "")),
  );

  const trend7d: GroupDailyTrendPoint[] = trendDates.map((date) => {
    let totalRooms = 0;
    let occupiedRooms = 0;
    for (const pid of activePropertyIds) {
      const pRooms = roomsByProp.get(pid) ?? [];
      const pActive = (bookingsByProp.get(pid) ?? []).filter(
        (b) => !EXCLUDED_STAY_STATUSES.has(String(b.status ?? "")),
      );
      totalRooms += pRooms.length;
      occupiedRooms += countOccupiedRoomsOnDate(
        pActive,
        itemsByBooking,
        assignmentsByBooking,
        pRooms,
        date,
      ).occupied.size;
    }
    const excellaOcc = countOccupiedRoomsOnDate(
      excellaActive,
      itemsByBooking,
      assignmentsByBooking,
      excellaRooms,
      date,
    ).occupied.size;
    const sunriseOcc = countOccupiedRoomsOnDate(
      sunriseActive,
      itemsByBooking,
      assignmentsByBooking,
      sunriseRooms,
      date,
    ).occupied.size;
    let allCollections = 0;
    for (const pid of activePropertyIds) {
      allCollections += Math.round(payByPropAndDay.get(pid)?.get(date)?.total ?? 0);
    }
    const excellaCollections = Math.round(payByPropAndDay.get(DEFAULT_PROPERTY_ID)?.get(date)?.total ?? 0);
    const sunriseCollections = Math.round(payByPropAndDay.get(SUNRISE_INN_PROPERTY_ID)?.get(date)?.total ?? 0);

    return {
      date,
      totalRooms,
      occupiedRooms,
      occupancyPct: totalRooms > 0 ? round1((occupiedRooms / totalRooms) * 100) : 0,
      collections: allCollections,
      excellaOccupied: excellaOcc,
      excellaRooms: excellaRooms.length,
      sunriseOccupied: sunriseOcc,
      sunriseRooms: sunriseRooms.length,
      excellaCollections,
      sunriseCollections,
    };
  });

  const topPendingFolios = allPendingFolios
    .sort((a, b) => b.balance - a.balance)
    .slice(0, 12);

  return {
    activeDate,
    businessDate,
    calendarDate,
    auditPending: businessDate < calendarDate,
    occupancy: {
      totalRooms: groupTotalRooms,
      occupiedRooms: groupOccupiedRooms,
      occupancyPct: groupTotalRooms > 0 ? round1((groupOccupiedRooms / groupTotalRooms) * 100) : 0,
    },
    collections: {
      ...groupCollections,
      cashDrawerBalance: propertySummaries.reduce((s, p) => s + p.cashDrawerBalance, 0),
    },
    movements: {
      arrivalsToday: propertySummaries.reduce((s, p) => s + p.arrivalsToday, 0),
      departuresToday: propertySummaries.reduce((s, p) => s + p.departuresToday, 0),
      inHouseGuests: propertySummaries.reduce((s, p) => s + p.inHouseGuests, 0),
      inHouseStays: propertySummaries.reduce((s, p) => s + p.inHouseStays, 0),
    },
    outstandingDues: propertySummaries.reduce((s, p) => s + p.outstandingDues, 0),
    pendingFolioCount: propertySummaries.reduce((s, p) => s + p.pendingFolioCount, 0),
    topPendingFolios,
    properties: propertySummaries,
    trend7d,
  };
}
