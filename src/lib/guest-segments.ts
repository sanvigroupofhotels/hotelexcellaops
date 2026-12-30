import type { CustomerRow } from "@/lib/customers-api";
import { normalizeCrmChannel } from "@/lib/crm-analytics";
import { formatConsentLabel, isManualOutreachAllowed } from "@/lib/marketing-consent";
import { normalizePropertyId } from "@/lib/property-domain";
import { toLocalYMD } from "@/lib/utils";

export type GuestSegmentId =
  | "vip"
  | "repeat_direct"
  | "lapsed_90d"
  | "ota_to_direct"
  | "advance_booker"
  | "last_minute_booker";

export const GUEST_SEGMENTS: ReadonlyArray<{
  id: GuestSegmentId;
  label: string;
  description: string;
}> = [
  { id: "vip", label: "High-Value VIP", description: "≥ ₹15,000 lifetime spend or ≥ 3 stays" },
  { id: "repeat_direct", label: "Repeat Direct", description: "≥ 2 direct / WhatsApp / website stays" },
  { id: "lapsed_90d", label: "Lapsed (90+d)", description: "Last stay ≥ 90 days ago, no upcoming booking" },
  { id: "ota_to_direct", label: "OTA → Direct Target", description: "Stayed via OTA with no direct repeat yet" },
  { id: "advance_booker", label: "Advance (7+d)", description: "Average booking lead time ≥ 7 days" },
  { id: "last_minute_booker", label: "Last-Minute (≤2d)", description: "Average booking lead time ≤ 2 days" },
];

const DIRECT_CHANNELS = new Set(["Direct", "Walk-In", "Dileep", "Shobhan"]);
const EXCLUDED_BOOKING_STATUSES = new Set(["Cancelled", "No-Show", "Draft"]);

export function isOtaLeadSource(rawLeadSource?: string | null): boolean {
  const { channel } = normalizeCrmChannel(rawLeadSource);
  if (DIRECT_CHANNELS.has(channel)) return false;
  return true;
}

function diffDaysYmd(earlierYmd: string, laterYmd: string): number | null {
  if (!earlierYmd || !laterYmd) return null;
  const a = Date.parse(`${earlierYmd.slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${laterYmd.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((b - a) / 86_400_000);
}

function phoneLast10(phone?: string | null): string {
  const digits = String(phone ?? "").replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : "";
}

export interface GuestSegmentProfile {
  customer: CustomerRow;
  staysCount: number;
  lifetimeSpend: number;
  directStaysCount: number;
  otaStaysCount: number;
  lastStayDate: string | null;
  daysSinceLastStay: number | null;
  hasUpcomingStay: boolean;
  avgLeadDays: number | null;
  segments: Set<GuestSegmentId>;
}

export interface GuestSegmentSummary {
  profiles: GuestSegmentProfile[];
  profileByCustomerId: Map<string, GuestSegmentProfile>;
  counts: Record<GuestSegmentId, number>;
}

export function computeGuestSegmentProfiles(input: {
  customers: CustomerRow[];
  bookings: any[];
  propertyId?: string | null;
  todayYmd?: string;
}): GuestSegmentSummary {
  const today = input.todayYmd ?? toLocalYMD();
  const propFilter =
    input.propertyId && input.propertyId !== "all"
      ? normalizePropertyId(input.propertyId)
      : null;

  const liveBookings = (input.bookings ?? []).filter((b) => {
    if (!b || b.deleted_at) return false;
    if (EXCLUDED_BOOKING_STATUSES.has(String(b.status ?? ""))) return false;
    if (propFilter && normalizePropertyId(b.property_id) !== propFilter) return false;
    return true;
  });

  const bookingsByCustomerId = new Map<string, any[]>();
  const bookingsByPhone = new Map<string, any[]>();

  for (const b of liveBookings) {
    if (b.customer_id) {
      const list = bookingsByCustomerId.get(b.customer_id) ?? [];
      list.push(b);
      bookingsByCustomerId.set(b.customer_id, list);
    } else {
      const p10 = phoneLast10(b.phone);
      if (p10) {
        const list = bookingsByPhone.get(p10) ?? [];
        list.push(b);
        bookingsByPhone.set(p10, list);
      }
    }
  }

  const counts: Record<GuestSegmentId, number> = {
    vip: 0,
    repeat_direct: 0,
    lapsed_90d: 0,
    ota_to_direct: 0,
    advance_booker: 0,
    last_minute_booker: 0,
  };

  const profileByCustomerId = new Map<string, GuestSegmentProfile>();
  const profiles: GuestSegmentProfile[] = [];

  for (const customer of input.customers ?? []) {
    const p10 = phoneLast10(customer.phone);
    const byId = bookingsByCustomerId.get(customer.id) ?? [];
    const byPhone = p10 ? bookingsByPhone.get(p10) ?? [] : [];
    const guestBookings = byId.length > 0 ? byId : byPhone;

    let lifetimeSpend = 0;
    let directStaysCount = 0;
    let otaStaysCount = 0;
    let lastStayDate: string | null = null;
    let hasUpcomingStay = false;
    const leadDaysSamples: number[] = [];

    for (const b of guestBookings) {
      lifetimeSpend += Math.max(0, Number(b.amount ?? 0) || 0);
      if (isOtaLeadSource(b.lead_source)) otaStaysCount += 1;
      else directStaysCount += 1;

      const ci = String(b.check_in ?? "").slice(0, 10);
      const co = String(b.check_out ?? ci).slice(0, 10);
      if (ci && ci >= today && !["Checked-Out", "Stay Completed"].includes(String(b.status ?? ""))) {
        hasUpcomingStay = true;
      }
      const refDate = co || ci;
      if (refDate && (!lastStayDate || refDate > lastStayDate)) {
        lastStayDate = refDate;
      }
      const createdYmd = String(b.created_at ?? "").slice(0, 10);
      if (createdYmd && ci) {
        const lead = diffDaysYmd(createdYmd, ci);
        if (lead !== null && lead >= 0) leadDaysSamples.push(lead);
      }
    }

    const staysCount = guestBookings.length;
    const daysSinceLastStay = lastStayDate ? diffDaysYmd(lastStayDate, today) : null;
    const avgLeadDays =
      leadDaysSamples.length > 0
        ? Math.round((leadDaysSamples.reduce((a, b) => a + b, 0) / leadDaysSamples.length) * 10) / 10
        : null;

    const segments = new Set<GuestSegmentId>();
    if (lifetimeSpend >= 15000 || staysCount >= 3) segments.add("vip");
    if (directStaysCount >= 2) segments.add("repeat_direct");
    if (staysCount >= 1 && !hasUpcomingStay && daysSinceLastStay !== null && daysSinceLastStay >= 90) {
      segments.add("lapsed_90d");
    }
    if (otaStaysCount >= 1 && directStaysCount === 0) segments.add("ota_to_direct");
    if (avgLeadDays !== null && avgLeadDays >= 7) segments.add("advance_booker");
    if (avgLeadDays !== null && avgLeadDays <= 2) segments.add("last_minute_booker");

    for (const seg of segments) counts[seg] += 1;

    const profile: GuestSegmentProfile = {
      customer,
      staysCount,
      lifetimeSpend,
      directStaysCount,
      otaStaysCount,
      lastStayDate,
      daysSinceLastStay,
      hasUpcomingStay,
      avgLeadDays,
      segments,
    };
    profileByCustomerId.set(customer.id, profile);
    profiles.push(profile);
  }

  return { profiles, profileByCustomerId, counts };
}

export function filterSegmentProfilesForManualExport(profiles: GuestSegmentProfile[]): {
  eligible: GuestSegmentProfile[];
  excludedOptedOutCount: number;
} {
  const eligible: GuestSegmentProfile[] = [];
  let excludedOptedOutCount = 0;
  for (const p of profiles) {
    if (!isManualOutreachAllowed(p.customer.whatsapp_marketing_opt_in)) {
      excludedOptedOutCount += 1;
      continue;
    }
    eligible.push(p);
  }
  return { eligible, excludedOptedOutCount };
}

export function buildGuestSegmentExportRows(profiles: GuestSegmentProfile[]) {
  const segmentLabels = new Map(GUEST_SEGMENTS.map((s) => [s.id, s.label]));
  const { eligible } = filterSegmentProfilesForManualExport(profiles);
  return eligible.map((p) => ({
    Reference: p.customer.customer_reference,
    Name: p.customer.guest_name,
    Phone: p.customer.phone ?? "",
    Email: p.customer.email ?? "",
    WhatsAppConsent: formatConsentLabel(p.customer.whatsapp_marketing_opt_in),
    EmailConsent: formatConsentLabel(p.customer.email_marketing_opt_in),
    PropertyStays: p.staysCount,
    PropertyRevenue: Math.round(p.lifetimeSpend),
    DirectStays: p.directStaysCount,
    OtaStays: p.otaStaysCount,
    LastStayDate: p.lastStayDate ?? "",
    AvgLeadDays: p.avgLeadDays ?? "",
    Segments: Array.from(p.segments).map((id) => segmentLabels.get(id) ?? id).join("; "),
  }));
}
