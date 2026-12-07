/**
 * Copilot booking preview + creation. Reuses the canonical engines only:
 * rates (resolveAverageRate), inventory (getRoomTypeAvailability), guest
 * allocation, pricing (computePricing) and creation (submitNewBooking).
 */
import { normalizeCopilotRoomType, type CopilotDraft, type CopilotDraftLeg } from "@/lib/copilot.functions";
import { listRoomRates, listRateOverrides } from "@/lib/rates-api";
import { resolveAverageRate } from "@/lib/rates";
import { getRoomTypeAvailability, maxSelectableRooms } from "@/lib/room-inventory";
import { allocateGuestsToLines, applyPerRoomGuests, getOccupancyConfig } from "@/lib/guest-allocation";
import { computeBookingDatesFromItems, computePricing, DEFAULT_TAX_RATE } from "@/lib/pricing";
import { summarizeActiveBookingRoomDetails } from "@/lib/booking-pricing-sync";
import { submitNewBooking } from "@/lib/booking-create";
import { getPaymentSettings, DEFAULT_PAYMENT_SETTINGS, getPropertyTaxRate } from "@/lib/app-settings-api";
import { getActivePropertyIdSnapshot } from "@/context/property-context";
import type { LineItem } from "@/components/line-items-editor";
import { checkBookingDuplicates, type DuplicateBookingMatch } from "@/lib/booking-duplicates-api";
import { billableStayDays, DAY_USE_DEPARTURE_TIME, isDayUse, stayTimeISO } from "@/lib/day-use";

export type CopilotLegCheck = {
  check_in: string;
  check_out: string;
  room_type: string;
  rooms: number;
  adults_per_room: number;
  available: number;
  ok: boolean;
};

type CopilotResolvedDraftKeys =
  | "guest_name"
  | "phone"
  | "check_in"
  | "check_out"
  | "adults"
  | "children"
  | "room_type"
  | "rooms"
  | "agreed_rate"
  | "gst_included"
  | "expected_arrival_time"
  | "expected_departure_time";

export type CopilotPreview = {
  draft: Omit<CopilotDraft, CopilotResolvedDraftKeys> & {
    [K in CopilotResolvedDraftKeys]-?: NonNullable<CopilotDraft[K]>;
  };
  rate: number;
  nights: number;
  available: number;
  total: number;
  subtotal: number;
  taxes: number;
  taxRate: number;
  discount: number;
  items: LineItem[];
  /** Staff-agreed total (all rooms × nights); null = rack rate. */
  totalOverride: number | null;
  taxesIncluded: boolean;
  /** Active bookings for the same phone on overlapping nights (advisory). */
  duplicates: DuplicateBookingMatch[];
  securityDeposit: number;
  grandTotal: number;
  advancePaid: number;
  advanceMode: string | null;
  balanceDue: number;
  legChecks: CopilotLegCheck[];
  shortage: boolean;
  roomSummary: string;
};

const MONTHS: Record<string, number> = {
  jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3,
  may: 4, jun: 5, june: 5, jul: 6, july: 6, aug: 7, august: 7,
  sep: 8, sept: 8, september: 8, oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11,
};

function parseAmountToken(raw: string): number {
  const clean = raw.replace(/[₹,\s]/g, "").toLowerCase();
  if (clean.endsWith("k")) {
    const n = Number(clean.slice(0, -1));
    return Number.isFinite(n) ? Math.round(n * 1000) : 0;
  }
  const n = Number(clean);
  return Number.isFinite(n) ? Math.round(n) : 0;
}

function toIsoDate(year: number, monthIdx: number, day: number): string {
  const d = new Date(Date.UTC(year, monthIdx, day));
  return d.toISOString().slice(0, 10);
}

/**
 * Deterministic parser for multi-leg / group booking prompts, e.g.:
 * "Rama 9876543210 Dec 13-14 8 Deluxe for 3 people, Dec 14-15 6 Deluxe and 4 Executive for 3 people, 10k deposit, 33k advance PhonePe"
 */
export function parseBookingText(text: string, opts: { today?: string; roomCategories?: string[] } = {}): CopilotDraft {
  const todayStr = opts.today || new Date().toISOString().slice(0, 10);
  const baseYear = Number(todayStr.slice(0, 4)) || new Date().getFullYear();

  const phoneMatch = text.match(/(?:\+91[\s-]*)?([6-9]\d{9})\b/);
  const phone = phoneMatch ? phoneMatch[1] : null;

  let security_deposit = 0;
  const depMatch = text.match(/(?:(\d[\d,.]*\s*k?)\s*(?:security\s*)?deposit|(?:security\s*)?deposit\s*(?:of\s*)?(?:₹|rs\.?\s*)?(\d[\d,.]*\s*k?))/i);
  if (depMatch) security_deposit = parseAmountToken(depMatch[1] || depMatch[2] || "0");

  let advance_paid = 0;
  const advMatch = text.match(/(?:(\d[\d,.]*\s*k?)\s*advance|advance\s*(?:of\s*|paid\s*)?(?:₹|rs\.?\s*)?(\d[\d,.]*\s*k?))/i);
  if (advMatch) advance_paid = parseAmountToken(advMatch[1] || advMatch[2] || "0");

  let advance_mode: string | null = null;
  if (/phonepe|gpay|paytm|upi/i.test(text)) advance_mode = "UPI";
  else if (/\bcard\b/i.test(text)) advance_mode = "Card";
  else if (/\bbank|neft|rtgs|imps\b/i.test(text)) advance_mode = "Bank Transfer";
  else if (/\bcash\b/i.test(text)) advance_mode = "Cash";

  // Extract date-anchored segments like "Dec 13-14 ..." or "Dec 13 to 14 ..."
  const dateRegex = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})\s*(?:-|to|–|—)\s*(?:(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+)?(\d{1,2})\b/gi;
  const matches = [...text.matchAll(dateRegex)];
  const legs: CopilotDraftLeg[] = [];

  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    const startMonth = MONTHS[m[1].toLowerCase()];
    const startDay = Number(m[2]);
    const endMonth = m[3] ? MONTHS[m[3].toLowerCase()] : startMonth;
    const endDay = Number(m[4]);
    const check_in = toIsoDate(baseYear, startMonth, startDay);
    let endYear = baseYear;
    if (endMonth < startMonth || (endMonth === startMonth && endDay < startDay)) endYear += 1;
    const check_out = toIsoDate(endYear, endMonth, endDay);

    const sliceStart = (m.index ?? 0) + m[0].length;
    const sliceEnd = i + 1 < matches.length ? (matches[i + 1].index ?? text.length) : text.length;
    const segmentText = text.slice(sliceStart, sliceEnd);

    const roomRegex = /(\d+)\s+(deluxe\s+single|deluxe\s+double|oak(?:\s+room)?|mapple(?:\s+room)?|deluxe|executive)(?:\s+(?:rooms?))?(?:\s*(?:for|with)\s+(\d+)\s*(?:people|persons|guests|pax))?/gi;
    const roomMatches = [...segmentText.matchAll(roomRegex)];
    const trailingPartyMatch = segmentText.match(/(?:for|with)\s+(\d+)\s*(?:people|persons|guests|pax)/i);
    const fallbackParty = trailingPartyMatch ? Number(trailingPartyMatch[1]) : 2;

    for (const rm of roomMatches) {
      const rooms = Math.max(1, Number(rm[1]) || 1);
      const room_type = normalizeCopilotRoomType(rm[2], opts.roomCategories);
      const adults_per_room = Math.max(1, rm[3] ? Number(rm[3]) : fallbackParty);
      legs.push({
        check_in,
        check_out,
        room_type,
        rooms,
        adults_per_room,
        extra_adults_per_room: Math.max(0, adults_per_room - 2),
        children: 0,
      });
    }
  }

  let guest_name: string | null = null;
  if (matches.length > 0) {
    const prefix = text.slice(0, matches[0].index ?? 0)
      .replace(/(?:\+91[\s-]*)?[6-9]\d{9}\b/g, "")
      .replace(/\b(?:book(?:ing)?|for|reserve|group)\b/gi, "")
      .replace(/[,:-]+/g, " ")
      .trim();
    if (prefix.length >= 2) guest_name = prefix;
  }

  const check_in = legs.length ? legs.reduce((min, l) => (l.check_in < min ? l.check_in : min), legs[0].check_in) : null;
  const check_out = legs.length ? legs.reduce((max, l) => (l.check_out > max ? l.check_out : max), legs[0].check_out) : null;
  const rooms = legs.reduce((s, l) => s + l.rooms, 0) || 1;
  const adults = legs.reduce((s, l) => s + l.rooms * (l.adults_per_room ?? 2), 0) || 2;

  return {
    guest_name,
    phone,
    check_in,
    check_out,
    adults,
    children: 0,
    room_type: legs[0]?.room_type ?? opts.roomCategories?.[0] ?? "Oak Room",
    rooms,
    agreed_rate: 0,
    gst_included: true,
    legs: legs.length > 0 ? legs : null,
    security_deposit,
    advance_paid,
    advance_mode,
  };
}

export async function buildCopilotPreview(d: CopilotDraft, opts?: { propertyId?: string; roomCategories?: string[] }): Promise<CopilotPreview> {
  const hasLegs = Array.isArray(d.legs) && d.legs.length > 0;
  const baseCheckIn = d.check_in || (hasLegs ? computeBookingDatesFromItems(d.legs!).check_in : "");
  const baseCheckOut = d.check_out || (hasLegs ? computeBookingDatesFromItems(d.legs!).check_out : "");
  if (!d.guest_name || !d.phone || !baseCheckIn || !baseCheckOut || baseCheckOut < baseCheckIn) {
    throw new Error("Guest contact and valid stay dates are required.");
  }

  const propertyId = opts?.propertyId ?? getActivePropertyIdSnapshot();
  const cats = opts?.roomCategories;

  const legs: CopilotDraftLeg[] = hasLegs
    ? d.legs!.map((l) => {
        const roomType = normalizeCopilotRoomType(l.room_type, cats);
        return {
          ...l,
          room_type: roomType,
          rooms: Math.max(1, l.rooms || 1),
          adults_per_room: l.adults_per_room ?? (getOccupancyConfig(roomType).standardAdults + Math.max(0, l.extra_adults_per_room ?? 0)),
        };
      })
    : [{
        check_in: baseCheckIn,
        check_out: baseCheckOut,
        room_type: normalizeCopilotRoomType(d.room_type ?? cats?.[0] ?? "Oak Room", cats),
        rooms: Math.max(1, d.rooms ?? 1),
        adults_per_room: null,
        extra_adults_per_room: null,
        children: Math.max(0, d.children ?? 0),
        agreed_rate: d.agreed_rate ?? 0,
        gst_included: d.gst_included ?? true,
      }];

  const masterDates = computeBookingDatesFromItems(legs, { check_in: baseCheckIn, check_out: baseCheckOut });
  const totalRooms = legs.reduce((s, l) => s + Math.max(1, l.rooms || 1), 0);
  const draft = {
    ...d,
    guest_name: d.guest_name,
    phone: d.phone,
    check_in: masterDates.check_in,
    check_out: masterDates.check_out,
    adults: hasLegs
      ? legs.reduce((s, l) => s + l.rooms * (l.adults_per_room ?? 2), 0)
      : Math.max(1, d.adults ?? 2),
    children: hasLegs
      ? legs.reduce((s, l) => s + Math.max(0, l.children ?? 0), 0)
      : Math.max(0, d.children ?? 0),
    room_type: legs[0].room_type,
    rooms: totalRooms,
    agreed_rate: d.agreed_rate ?? 0,
    gst_included: d.gst_included ?? true,
    expected_arrival_time: d.expected_arrival_time ?? "",
    expected_departure_time: d.expected_departure_time ?? (isDayUse(masterDates.check_in, masterDates.check_out) ? DAY_USE_DEPARTURE_TIME : ""),
  } as CopilotPreview["draft"];

  if (isDayUse(draft.check_in, draft.check_out) && draft.expected_arrival_time && draft.expected_departure_time <= draft.expected_arrival_time) {
    throw new Error("Day-use departure must be after arrival.");
  }

  const uniqueWindows = Array.from(new Set(legs.map((l) => `${l.check_in}|${l.check_out}`)));

  const [rates, overrides, duplicates, taxInfo, ...avails] = await Promise.all([
    listRoomRates(propertyId),
    listRateOverrides({ from: masterDates.check_in, to: masterDates.check_out, propertyId }),
    checkBookingDuplicates({ phone: draft.phone, checkIn: masterDates.check_in, checkOut: masterDates.check_out }).catch(() => []),
    getPropertyTaxRate(propertyId).catch(() => ({ percent: DEFAULT_TAX_RATE * 100, rate: DEFAULT_TAX_RATE })),
    ...uniqueWindows.map((key) => {
      const [ci, co] = key.split("|");
      return getRoomTypeAvailability({ check_in: ci, check_out: co, property_id: propertyId });
    }),
  ]);

  const availByWindow = new Map<string, any>();
  uniqueWindows.forEach((key, idx) => availByWindow.set(key, avails[idx]));

  const items: LineItem[] = [];
  const legChecks: CopilotLegCheck[] = [];
  let explicitAgreedTotal = 0;
  let allLegsHaveAgreedRate = true;

  for (const leg of legs) {
    const legRate = resolveAverageRate(leg.room_type, leg.check_in, leg.check_out, rates, overrides) ?? 0;
    if (!legRate) throw new Error(`No inventory rate configured for ${leg.room_type}`);
    const legNights = billableStayDays(leg.check_in, leg.check_out);
    const inv = maxSelectableRooms(availByWindow.get(`${leg.check_in}|${leg.check_out}`), leg.room_type, 0);
    const perRoomAdults = leg.adults_per_room ?? 2;

    legChecks.push({
      check_in: leg.check_in,
      check_out: leg.check_out,
      room_type: leg.room_type,
      rooms: leg.rooms,
      adults_per_room: perRoomAdults,
      available: inv.available,
      ok: inv.available >= leg.rooms,
    });

    const baseLine: LineItem = {
      room_type: leg.room_type,
      rooms: leg.rooms,
      adults: hasLegs ? leg.rooms * perRoomAdults : 0,
      children: Math.max(0, leg.children ?? 0),
      check_in: leg.check_in,
      check_out: leg.check_out,
      breakfast_included: false,
      extra_bed: 0,
      rate: legRate,
      early_check_in: false,
      early_check_in_slot: null,
      late_check_out: false,
      late_check_out_slot: null,
      pet_size: "none",
      extra_adults: 0,
      drivers: 0,
    };

    if (hasLegs && (leg.adults_per_room != null || leg.extra_adults_per_room != null)) {
      items.push(applyPerRoomGuests(baseLine, {
        rooms: leg.rooms,
        adultsPerRoom: leg.adults_per_room ?? undefined,
        extraAdultsPerRoom: leg.extra_adults_per_room ?? undefined,
      }));
    } else {
      const [allocated] = allocateGuestsToLines([baseLine], { adults: draft.adults, children: draft.children });
      items.push(allocated);
    }

    const legAgreed = leg.agreed_rate ?? d.agreed_rate ?? 0;
    if (legAgreed > 0) {
      explicitAgreedTotal += legAgreed * legNights * leg.rooms;
    } else {
      allLegsHaveAgreedRate = false;
    }
  }

  const securityDeposit = Math.max(0, Math.round(Number(d.security_deposit ?? 0) || 0));
  const advancePaid = Math.max(0, Math.round(Number(d.advance_paid ?? 0) || 0));
  const advanceMode = d.advance_mode ?? (advancePaid > 0 ? "UPI" : null);

  const taxesIncluded = true;
  const totalOverride = allLegsHaveAgreedRate && explicitAgreedTotal > 0
    ? explicitAgreedTotal
    : (hasLegs ? computePricing(items, 0, taxInfo.rate).itemsTotal : null);

  const p = computePricing(items, 0, taxInfo.rate, {
    totalOverride,
    taxesIncluded,
    securityDeposit,
  });

  const primaryRate = items[0]?.rate ?? 0;
  const minAvailable = legChecks.reduce((min, c) => Math.min(min, c.available), Number.POSITIVE_INFINITY);
  const shortage = legChecks.some((c) => !c.ok);
  const roomSummary = summarizeActiveBookingRoomDetails(items as any[]) ?? `${draft.room_type.replace(" Room", "")} × ${draft.rooms}`;

  return {
    duplicates,
    totalOverride,
    taxesIncluded,
    draft,
    rate: primaryRate,
    nights: masterDates.nights,
    available: Number.isFinite(minAvailable) ? minAvailable : 0,
    total: p.total,
    subtotal: p.subtotal,
    taxes: p.taxes,
    taxRate: p.taxRate,
    discount: p.discount ?? 0,
    items,
    securityDeposit: p.securityDeposit,
    grandTotal: p.grandTotal,
    advancePaid,
    advanceMode,
    balanceDue: Math.max(0, p.grandTotal - advancePaid),
    legChecks,
    shortage,
    roomSummary,
  };
}

export async function createCopilotBooking(pv: CopilotPreview) {
  if (pv.shortage) {
    const firstShort = pv.legChecks.find((c) => !c.ok);
    if (firstShort) {
      throw new Error(`Only ${firstShort.available} ${firstShort.room_type} available for ${firstShort.check_in} → ${firstShort.check_out}`);
    }
  }
  const propertyId = getActivePropertyIdSnapshot();
  const s = await getPaymentSettings(propertyId).catch(() => DEFAULT_PAYMENT_SETTINGS);
  const d = pv.draft;
  const { booking } = await submitNewBooking({
    linkedCustomerId: null,
    forceNew: false,
    booking: {
      source_quote_id: null,
      guest_name: d.guest_name.trim(),
      phone: `+91${d.phone}`,
      email: null,
      check_in: d.check_in,
      check_out: d.check_out,
      adults: d.adults,
      children: d.children,
      expected_arrival_at: d.expected_arrival_time ? stayTimeISO(d.check_in, d.expected_arrival_time) : null,
      expected_departure_at: d.expected_departure_time ? stayTimeISO(d.check_out, d.expected_departure_time) : null,
      guests: d.adults + d.children,
      room_details: pv.roomSummary,
      room_id: null,
      amount: pv.total,
      subtotal: pv.subtotal,
      taxes: pv.taxes,
      tax_rate: pv.taxRate,
      discount: pv.discount,
      security_deposit_amount: pv.securityDeposit,
      security_deposit_status: pv.securityDeposit > 0 ? "held" : "none",
      notes: null,
      internal_notes: "Created via HEOS Copilot",
      payment_status: "None",
      lead_source: "Direct",
      total_override: pv.totalOverride ?? null,
      taxes_included: pv.taxesIncluded ?? false,
      allow_full_payment: s.allow_full_payment,
      allow_part_payment: s.allow_part_payment,
      allow_pay_at_hotel: s.allow_pay_at_hotel,
      part_payment_type: "percent",
      part_payment_value: s.default_part_percent,
    },
    items: pv.items,
    advance: pv.advancePaid > 0 ? { amount: pv.advancePaid, payment_mode: pv.advanceMode || "UPI" } : undefined,
  });
  return booking;
}
