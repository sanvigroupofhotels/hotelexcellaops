import { toLocalYMD } from "@/lib/utils";

export type CrmDatePreset = "today" | "7d" | "month" | "30d" | "all";

export const CRM_DATE_PRESETS: ReadonlyArray<{ key: CrmDatePreset; label: string }> = [
  { key: "today", label: "Today" },
  { key: "7d", label: "Last 7 Days" },
  { key: "month", label: "This Month" },
  { key: "30d", label: "Last 30 Days" },
  { key: "all", label: "All Time" },
];

export function resolveCrmDateRange(
  preset: CrmDatePreset,
  todayYmd: string = toLocalYMD(),
): { from: string | null; to: string | null } {
  if (preset === "all") return { from: null, to: null };
  if (preset === "today") return { from: todayYmd, to: todayYmd };
  const base = new Date(`${todayYmd}T00:00:00`);
  if (preset === "month") {
    return { from: `${todayYmd.slice(0, 7)}-01`, to: todayYmd };
  }
  const daysBack = preset === "7d" ? 6 : 29;
  const start = new Date(base);
  start.setDate(start.getDate() - daysBack);
  return { from: toLocalYMD(start), to: todayYmd };
}

function toYmdSlice(isoOrYmd?: string | null): string {
  if (!isoOrYmd) return "";
  return String(isoOrYmd).slice(0, 10);
}

function inRange(ymd: string, range: { from: string | null; to: string | null }): boolean {
  if (!range.from && !range.to) return true;
  if (!ymd) return false;
  if (range.from && ymd < range.from) return false;
  if (range.to && ymd > range.to) return false;
  return true;
}

function nightsBetween(ci?: string | null, co?: string | null): number {
  if (!ci || !co) return 1;
  const a = Date.parse(`${String(ci).slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${String(co).slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 1;
  return Math.max(1, Math.round((b - a) / 86_400_000));
}

export function normalizeCrmChannel(rawLeadSource?: string | null): {
  channel: string;
  badge: "FH" | "H" | "D" | "S" | "W" | null;
} {
  const s = String(rawLeadSource ?? "").trim();
  const lc = s.toLowerCase();
  if (!s || lc === "direct") return { channel: "Direct", badge: null };
  if (lc.includes("fabhotel") || lc.includes("fab hotel") || lc.includes("ota:fab") || /\bfab\b/.test(lc)) {
    return { channel: "FabHotels", badge: "FH" };
  }
  if (lc.includes("hotelzify")) return { channel: "Hotelzify", badge: "H" };
  if (/\b(dileep|dilip)\b/.test(lc)) return { channel: "Dileep", badge: "D" };
  if (/\bshobhan\b/.test(lc)) return { channel: "Shobhan", badge: "S" };
  if (lc === "walk-in" || lc === "walk in") return { channel: "Walk-In", badge: "W" };
  return { channel: s, badge: null };
}

export interface FunnelStageMetric {
  key: "captured" | "followup" | "converted" | "lost";
  label: string;
  count: number;
  pctOfTotal: number;
  leads: any[];
}

export interface ChannelMetric {
  channel: string;
  badge: "FH" | "H" | "D" | "S" | "W" | null;
  bookingsCount: number;
  roomNights: number;
  revenue: number;
  abv: number;
  sharePct: number;
  bookings: any[];
}

export interface ReturningGuestMetric {
  guestKey: string;
  guestName: string;
  phone: string | null;
  totalStays: number;
  totalSpend: number;
  lastStayDate: string;
  bookings: any[];
}

export interface RetentionAnalyticsMetric {
  totalDistinctGuests: number;
  allTimeRepeatGuestsCount: number;
  repeatBookingRatePct: number;
  avgDaysBetweenStays: number | null;
  medianDaysBetweenStays: number | null;
  abandonedEnquiriesCount: number;
  abandonedRecoveredCount: number;
  abandonedRecoveryRatePct: number;
  otaFirstGuestsCount: number;
  otaToDirectRepeatCount: number;
  otaToDirectRepeatPct: number;
}

export interface CrmAnalyticsSummary {
  totalInquiries: number;
  activeFollowUps: number;
  convertedLeads: number;
  lostOrAbandoned: number;
  conversionRatePct: number;
  totalBookings: number;
  totalRevenue: number;
  avgBookingValue: number;
  repeatGuestCount: number;
  firstTimeGuestCount: number;
  repeatGuestSharePct: number;
  retention: RetentionAnalyticsMetric;
  funnel: FunnelStageMetric[];
  lostReasons: Array<{ reason: string; count: number }>;
  channels: ChannelMetric[];
  returningGuests: ReturningGuestMetric[];
  allFilteredBookings: any[];
  allFilteredLeads: any[];
}

const ACTIVE_FOLLOWUP_STAGES = new Set([
  "Price Quoted",
  "Followed Up",
  "Negotiating",
  "Call Back Later",
]);

export function computeCrmAnalytics(input: {
  leads: any[];
  bookings: any[];
  preset: CrmDatePreset;
  todayYmd?: string;
}): CrmAnalyticsSummary {
  const range = resolveCrmDateRange(input.preset, input.todayYmd);

  // Filter leads by created_at (or last_activity_at fallback) within range
  const filteredLeads = (input.leads ?? []).filter((l) =>
    inRange(toYmdSlice(l.created_at ?? l.last_activity_at), range),
  );

  const isLeadConverted = (l: any) =>
    String(l.status ?? "") === "Converted" || Boolean(l.booking_id);
  const isLeadLost = (l: any) =>
    ["Lost", "Abandoned"].includes(String(l.status ?? "")) && !isLeadConverted(l);
  const isLeadFollowUp = (l: any) =>
    !isLeadConverted(l) &&
    !isLeadLost(l) &&
    (String(l.status ?? "") === "Interested" || ACTIVE_FOLLOWUP_STAGES.has(String(l.inbox_stage ?? "")));

  const convertedList = filteredLeads.filter(isLeadConverted);
  const lostList = filteredLeads.filter(isLeadLost);
  const followUpList = filteredLeads.filter(isLeadFollowUp);

  const totalInquiries = filteredLeads.length;
  const conversionRatePct = totalInquiries > 0
    ? Math.round((convertedList.length / totalInquiries) * 1000) / 10
    : 0;

  const funnel: FunnelStageMetric[] = [
    {
      key: "captured",
      label: "Captured Inquiries",
      count: totalInquiries,
      pctOfTotal: totalInquiries > 0 ? 100 : 0,
      leads: filteredLeads,
    },
    {
      key: "followup",
      label: "Active Follow-Up",
      count: followUpList.length,
      pctOfTotal: totalInquiries > 0 ? Math.round((followUpList.length / totalInquiries) * 100) : 0,
      leads: followUpList,
    },
    {
      key: "converted",
      label: "Converted / Booked",
      count: convertedList.length,
      pctOfTotal: totalInquiries > 0 ? Math.round((convertedList.length / totalInquiries) * 100) : 0,
      leads: convertedList,
    },
    {
      key: "lost",
      label: "Lost / Abandoned",
      count: lostList.length,
      pctOfTotal: totalInquiries > 0 ? Math.round((lostList.length / totalInquiries) * 100) : 0,
      leads: lostList,
    },
  ];

  const reasonMap = new Map<string, number>();
  for (const l of lostList) {
    const r = String(l.lost_reason ?? "").trim() || (l.status === "Abandoned" ? "Abandoned in Booking Engine" : "No reason recorded");
    reasonMap.set(r, (reasonMap.get(r) ?? 0) + 1);
  }
  const lostReasons = Array.from(reasonMap.entries())
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count);

  // Live non-deleted, non-cancelled, non-no-show bookings
  const liveBookingsAll = (input.bookings ?? []).filter(
    (b) =>
      !b.deleted_at &&
      !["Cancelled", "No-Show", "Draft"].includes(String(b.status ?? "")),
  );
  const filteredBookings = liveBookingsAll.filter((b) =>
    inRange(toYmdSlice(b.created_at ?? b.check_in), range),
  );

  // Channel performance
  const channelMap = new Map<string, ChannelMetric>();
  let totalRevenue = 0;
  for (const b of filteredBookings) {
    const { channel, badge } = normalizeCrmChannel(b.lead_source);
    const amt = Math.max(0, Number(b.amount ?? 0) || 0);
    const nights = nightsBetween(b.check_in, b.check_out);
    totalRevenue += amt;
    const prev = channelMap.get(channel) ?? {
      channel,
      badge,
      bookingsCount: 0,
      roomNights: 0,
      revenue: 0,
      abv: 0,
      sharePct: 0,
      bookings: [],
    };
    prev.bookingsCount += 1;
    prev.roomNights += nights;
    prev.revenue += amt;
    prev.bookings.push(b);
    channelMap.set(channel, prev);
  }
  const channels = Array.from(channelMap.values())
    .map((c) => ({
      ...c,
      abv: c.bookingsCount > 0 ? Math.round(c.revenue / c.bookingsCount) : 0,
      sharePct: totalRevenue > 0 ? Math.round((c.revenue / totalRevenue) * 100) : 0,
    }))
    .sort((a, b) => b.revenue - a.revenue || b.bookingsCount - a.bookingsCount);

  const avgBookingValue = filteredBookings.length > 0
    ? Math.round(totalRevenue / filteredBookings.length)
    : 0;

  // Guest Cohort & Repeat Guest LTV computed strictly from live bookings
  const guestHistory = new Map<string, ReturningGuestMetric>();
  for (const b of liveBookingsAll) {
    const phoneDigits = String(b.phone ?? "").replace(/\D/g, "").slice(-10);
    const key = b.customer_id
      ? `cust:${b.customer_id}`
      : phoneDigits.length >= 10
        ? `ph:${phoneDigits}`
        : `name:${String(b.guest_name ?? "Guest").trim().toLowerCase()}`;
    const stayDate = toYmdSlice(b.check_in ?? b.created_at);
    const amt = Math.max(0, Number(b.amount ?? 0) || 0);
    const cur: ReturningGuestMetric = guestHistory.get(key) ?? {
      guestKey: key,
      guestName: String(b.guest_name ?? "Guest"),
      phone: b.phone ?? null,
      totalStays: 0,
      totalSpend: 0,
      lastStayDate: stayDate,
      bookings: [],
    };
    cur.totalStays += 1;
    cur.totalSpend += amt;
    if (stayDate > cur.lastStayDate) cur.lastStayDate = stayDate;
    if (!cur.phone && b.phone) cur.phone = b.phone;
    cur.bookings.push(b);
    guestHistory.set(key, cur);
  }

  // Cohort counts within the filtered bookings window (using full history to identify who is returning)
  const activeGuestKeysInWindow = new Set<string>();
  for (const b of filteredBookings) {
    const phoneDigits = String(b.phone ?? "").replace(/\D/g, "").slice(-10);
    const key = b.customer_id
      ? `cust:${b.customer_id}`
      : phoneDigits.length >= 10
        ? `ph:${phoneDigits}`
        : `name:${String(b.guest_name ?? "Guest").trim().toLowerCase()}`;
    activeGuestKeysInWindow.add(key);
  }
  let repeatGuestCount = 0;
  let firstTimeGuestCount = 0;
  for (const key of activeGuestKeysInWindow) {
    const hist = guestHistory.get(key);
    if (hist && hist.totalStays >= 2) repeatGuestCount += 1;
    else firstTimeGuestCount += 1;
  }
  const totalWindowGuests = repeatGuestCount + firstTimeGuestCount;
  const repeatGuestSharePct = totalWindowGuests > 0
    ? Math.round((repeatGuestCount / totalWindowGuests) * 100)
    : 0;

  const returningGuests = Array.from(guestHistory.values())
    .filter((g) => g.totalStays >= 2 && (input.preset === "all" || activeGuestKeysInWindow.has(g.guestKey)))
    .sort((a, b) => b.totalSpend - a.totalSpend || b.totalStays - a.totalStays);

  // Retention & Recovery Intelligence
  const totalDistinctGuests = guestHistory.size;
  const allTimeRepeatGuests = Array.from(guestHistory.values()).filter((g) => g.totalStays >= 2);
  const repeatBookingRatePct =
    totalDistinctGuests > 0
      ? Math.round((allTimeRepeatGuests.length / totalDistinctGuests) * 1000) / 10
      : 0;

  const stayGaps: number[] = [];
  const DIRECT_SET = new Set(["Direct", "Walk-In", "Dileep", "Shobhan"]);
  let otaFirstGuestsCount = 0;
  let otaToDirectRepeatCount = 0;

  for (const guest of guestHistory.values()) {
    const sorted = [...guest.bookings].sort((a, b) =>
      toYmdSlice(a.check_in ?? a.created_at).localeCompare(toYmdSlice(b.check_in ?? b.created_at)),
    );
    if (sorted.length > 0) {
      const firstChannel = normalizeCrmChannel(sorted[0].lead_source).channel;
      if (!DIRECT_SET.has(firstChannel)) {
        otaFirstGuestsCount += 1;
        const hasLaterDirect = sorted.slice(1).some((b) => DIRECT_SET.has(normalizeCrmChannel(b.lead_source).channel));
        if (hasLaterDirect) otaToDirectRepeatCount += 1;
      }
    }
    for (let i = 1; i < sorted.length; i += 1) {
      const prevDate = toYmdSlice(sorted[i - 1].check_in ?? sorted[i - 1].created_at);
      const currDate = toYmdSlice(sorted[i].check_in ?? sorted[i].created_at);
      if (prevDate && currDate) {
        const diff = Math.round(
          (Date.parse(`${currDate}T00:00:00Z`) - Date.parse(`${prevDate}T00:00:00Z`)) / 86_400_000,
        );
        if (Number.isFinite(diff) && diff >= 0) stayGaps.push(diff);
      }
    }
  }

  stayGaps.sort((a, b) => a - b);
  const avgDaysBetweenStays =
    stayGaps.length > 0
      ? Math.round((stayGaps.reduce((s, d) => s + d, 0) / stayGaps.length) * 10) / 10
      : null;
  const medianDaysBetweenStays =
    stayGaps.length > 0
      ? stayGaps.length % 2 === 1
        ? stayGaps[(stayGaps.length - 1) / 2]
        : Math.round(((stayGaps[stayGaps.length / 2 - 1] + stayGaps[stayGaps.length / 2]) / 2) * 10) / 10
      : null;

  const otaToDirectRepeatPct =
    otaFirstGuestsCount > 0
      ? Math.round((otaToDirectRepeatCount / otaFirstGuestsCount) * 1000) / 10
      : 0;

  // Abandoned enquiry recovery: abandoned leads that have booking_id / Converted or matched a booking on/after lead date
  const bookingsByPhone = new Map<string, string[]>();
  for (const b of liveBookingsAll) {
    const p10 = String(b.phone ?? "").replace(/\D/g, "").slice(-10);
    if (p10.length === 10) {
      const arr = bookingsByPhone.get(p10) ?? [];
      arr.push(toYmdSlice(b.created_at ?? b.check_in));
      bookingsByPhone.set(p10, arr);
    }
  }
  const abandonedLeads = filteredLeads.filter(
    (l) =>
      String(l.status ?? "") === "Abandoned" ||
      /abandoned/i.test(String(l.lost_reason ?? "")) ||
      /abandoned/i.test(String(l.source ?? "")) ||
      Boolean(l.abandoned_at),
  );
  const abandonedRecoveredCount = abandonedLeads.filter((l) => {
    if (isLeadConverted(l)) return true;
    const leadDate = toYmdSlice(l.created_at ?? l.last_activity_at);
    const p10 = String(l.phone ?? "").replace(/\D/g, "").slice(-10);
    if (p10.length < 10 || !leadDate) return false;
    return (bookingsByPhone.get(p10) ?? []).some((bDate) => bDate >= leadDate);
  }).length;
  const abandonedRecoveryRatePct =
    abandonedLeads.length > 0
      ? Math.round((abandonedRecoveredCount / abandonedLeads.length) * 1000) / 10
      : 0;

  return {
    totalInquiries,
    activeFollowUps: followUpList.length,
    convertedLeads: convertedList.length,
    lostOrAbandoned: lostList.length,
    conversionRatePct,
    totalBookings: filteredBookings.length,
    totalRevenue,
    avgBookingValue,
    repeatGuestCount,
    firstTimeGuestCount,
    repeatGuestSharePct,
    retention: {
      totalDistinctGuests,
      allTimeRepeatGuestsCount: allTimeRepeatGuests.length,
      repeatBookingRatePct,
      avgDaysBetweenStays,
      medianDaysBetweenStays,
      abandonedEnquiriesCount: abandonedLeads.length,
      abandonedRecoveredCount,
      abandonedRecoveryRatePct,
      otaFirstGuestsCount,
      otaToDirectRepeatCount,
      otaToDirectRepeatPct,
    },
    funnel,
    lostReasons,
    channels,
    returningGuests,
    allFilteredBookings: filteredBookings,
    allFilteredLeads: filteredLeads,
  };
}

export function buildCrmCsv(headers: string[], rows: Array<Array<string | number | null | undefined>>): string {
  const esc = (v: string | number | null | undefined) => {
    const s = String(v ?? "");
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [headers.map(esc).join(","), ...rows.map((r) => r.map(esc).join(","))].join("\n");
}
