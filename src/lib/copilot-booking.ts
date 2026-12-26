/**
 * Copilot booking preview + creation. Reuses the canonical engines only:
 * rates (resolveAverageRate), inventory (getRoomTypeAvailability), guest
 * allocation, pricing (computePricing) and creation (submitNewBooking).
 */
import {
  normalizeCopilotPetSize,
  normalizeCopilotRoomType,
  pickDefaultCopilotCategory,
  type CopilotDraft,
  type CopilotDraftLeg,
} from "@/lib/copilot.functions";
import { listRoomRates, listRateOverrides } from "@/lib/rates-api";
import { resolveAverageRate } from "@/lib/rates";
import { getRoomTypeAvailability, maxSelectableRooms } from "@/lib/room-inventory";
import { allocateGuestsToLines, applyPerRoomGuests, getOccupancyConfig } from "@/lib/guest-allocation";
import { computeBookingDatesFromItems, computePricing, DEFAULT_TAX_RATE } from "@/lib/pricing";
import { summarizeActiveBookingRoomDetails } from "@/lib/booking-pricing-sync";
import { assertZeroBookingAllowed } from "@/lib/bookings-api";
import { resolveBookingLeadSource, submitNewBooking } from "@/lib/booking-create";
import { getPaymentSettings, DEFAULT_PAYMENT_SETTINGS, getPropertyTaxRate } from "@/lib/app-settings-api";
import { getActivePropertyIdSnapshot, resolveConcretePropertyId } from "@/context/property-context";
import type { LineItem } from "@/components/line-items-editor";
import { checkBookingDuplicates, type DuplicateBookingMatch } from "@/lib/booking-duplicates-api";
import { billableStayDays, DAY_USE_DEPARTURE_TIME, isDayUse, stayTimeISO } from "@/lib/day-use";
import { supabase } from "@/integrations/supabase/client";
import {
  COPILOT_MISSING_SCREENSHOT_PROMPT,
  formatCopilotDisallowedModeMessage,
  verifyCopilotPaymentScreenshot,
  type CopilotPaymentVerificationResult,
} from "@/lib/copilot-payment-verification";
import { isSuperAdminPaymentEmail, type ValidatedPaymentOcrResult } from "@/lib/payment-ocr-validation";
import { compressUploadImage } from "@/lib/compress-upload-image";
import { resolveEarlyCheckInWindow } from "@/lib/expected-times";
import { syncExpectedTimes } from "@/lib/expected-time-charges";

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
  itemsTotal: number;
  additionalStayCharges: number;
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
  needsPaymentScreenshot?: boolean;
  attachedPaymentImage?: string | null;
  advanceVerification?: CopilotPaymentVerificationResult | null;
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
 * Extract time as "HH:MM" from phrases like "1 pm or later", "13:30", "9:30 am".
 */
function parseTimePhrase(raw: string): string | null {
  const m24 = raw.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
  const m12 = raw.match(/\b(\d{1,2})(?::([0-5]\d))?\s*(am|pm)\b/i);
  if (m12) {
    let h = Number(m12[1]);
    const min = Number(m12[2] ?? "0");
    const mer = m12[3].toLowerCase();
    if (mer === "pm" && h < 12) h += 12;
    if (mer === "am" && h === 12) h = 0;
    return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
  }
  if (m24) {
    return `${String(Number(m24[1])).padStart(2, "0")}:${m24[2]}`;
  }
  return null;
}

/**
 * Extract structured pet charge size, extra beds, early/late times, room tariff,
 * refundable security deposit, and advance payment from both free-text and
 * multi-line staff summary formats (e.g. TSIB-BC05D9).
 */
export function parseBookingText(text: string, opts: { today?: string; roomCategories?: string[] } = {}): CopilotDraft {
  const todayStr = opts.today || new Date().toISOString().slice(0, 10);
  const baseYear = Number(todayStr.slice(0, 4)) || new Date().getFullYear();

  const phoneMatch = text.match(/(?:\+91[\s-]*)?([6-9]\d{9})\b/);
  const phone = phoneMatch ? phoneMatch[1] : null;

  let security_deposit = 0;
  const depMatch = text.match(/(?:(\d[\d,.]*\s*k?)\s*(?:security\s*)?deposit|(?:security\s*)?deposit\s*[:=-]?\s*(?:of\s*)?(?:₹|rs\.?\s*)?(\d[\d,.]*\s*k?))/i);
  if (depMatch) security_deposit = parseAmountToken(depMatch[1] || depMatch[2] || "0");

  let advance_paid = 0;
  const advMatch = text.match(/(?:(\d[\d,.]*\s*k?)\s*(?:advance|adv\b)|(?:advance|adv)(?:\s*paid)?\s*[:=-]?\s*(?:of\s*|paid\s*)?(?:₹|rs\.?\s*)?(\d[\d,.]*\s*k?))/i);
  if (advMatch) {
    advance_paid = parseAmountToken(advMatch[1] || advMatch[2] || "0");
  } else {
    const paidMatch = text.match(/(\d[\d,.]*\s*k?)\s*(?:\/-)?\s*\bpaid\b/i);
    if (paidMatch) advance_paid = parseAmountToken(paidMatch[1] || "0");
  }

  let agreed_total: number | null = null;
  const totalMatch =
    text.match(/(?:after\s+discount(?:\s+(?:price|amount|total))?|total\s+(?:price|amount)|all[\s-]+inclusive|package(?:\s+price)?|final\s+(?:price|amount)|net\s+(?:price|amount)|total)\s*[:=-]?\s*(?:₹|rs\.?\s*)?(\d[\d,.]*\s*k?)/i)
    || text.match(/(?:price|amount)\s*[:=-]?\s*(?:₹|rs\.?\s*)?(\d[\d,.]*\s*k?)\s*(?:\/-)?\s*(?:paid|all[\s-]+inclusive|net)\b/i);
  if (totalMatch) agreed_total = parseAmountToken(totalMatch[1] || "0");

  let agreed_rate: number | null = null;
  const tariffMatch = text.match(/(?:(?:room\s*)?tarr?iff|room\s*rate)\s*[:=-]?\s*(?:₹|rs\.?\s*)?(\d[\d,.]*\s*k?)/i);
  if (tariffMatch) agreed_rate = parseAmountToken(tariffMatch[1] || "0");

  // Pet extraction: detect explicit extra pet charge (₹1,000 => large, ₹750 => medium) or pet count/keywords
  let pet_size: "none" | "medium" | "large" = "none";
  const petChargeMatch = text.match(/(?:extra\s*)?pet(?:\s*(?:charge|fee|stay))?\s*[:=-]?\s*(?:₹|rs\.?\s*)?(\d[\d,.]*\s*k?)/i);
  const hasPetCount = /(?:#\s*of\s*pets?|pets?)\s*[:=-]?\s*([1-9]\d*)/i.test(text);
  const hasLargePetKeyword = /\blarge\s+pet\b|\bbig\s+dog\b|\blarge\s+dog\b/i.test(text);
  const hasAnyPetKeyword = /\bmedium\s+pet\b|\bsmall\s+pet\b|\bwith\s+pet\b|\bpet\s+(?:stay|allowed|friendly)\b|\b1\s+pet\b|\bdog\b/i.test(text);
  if (petChargeMatch) {
    const amt = parseAmountToken(petChargeMatch[1]);
    if (amt >= 1000) pet_size = "large";
    else if (amt > 0) pet_size = "medium";
  } else if (hasLargePetKeyword) {
    pet_size = "large";
  } else if (hasPetCount || hasAnyPetKeyword) {
    pet_size = "medium";
  }

  let extra_bed = 0;
  const bedMatch = text.match(/(?:extra\s*beds?\s*[:=-]?\s*(\d+)|(\d+)\s*extra\s*beds?)/i);
  if (bedMatch) extra_bed = Math.max(0, Number(bedMatch[1] || bedMatch[2] || 0));
  else if (/\bextra\s*beds?\b/i.test(text)) extra_bed = 1;

  let extra_adults = 0;
  const extraAdultMatch = text.match(/(?:extra\s*adults?\s*[:=-]?\s*(\d+)|(\d+)\s*extra\s*adults?)/i);
  if (extraAdultMatch) extra_adults = Math.max(0, Number(extraAdultMatch[1] || extraAdultMatch[2] || 0));

  const early_check_in = /\bearly\s*check[\s-]*in\b/i.test(text);
  const late_check_out = /\blate\s*check[\s-]*out\b/i.test(text);

  let expected_arrival_time: string | null = null;
  const arrivalLine = text.match(/(?:arrival(?:\s*time)?|check[\s-]*in\s*time|arriving)\s*[:=-]?\s*([^\n,;]+)/i);
  if (arrivalLine) expected_arrival_time = parseTimePhrase(arrivalLine[1]);
  else {
    const orLaterMatch = text.match(/\b(\d{1,2}(?::[0-5]\d)?\s*(?:am|pm))\s*(?:or\s*later|onwards)?/i);
    if (orLaterMatch) expected_arrival_time = parseTimePhrase(orLaterMatch[1]);
  }

  let expected_departure_time: string | null = null;
  const depLine = text.match(/(?:departure(?:\s*time)?|check[\s-]*out\s*time|departing)\s*[:=-]?\s*([^\n,;]+)/i);
  if (depLine) expected_departure_time = parseTimePhrase(depLine[1]);

  let advance_mode: string | null = null;
  if (/phonepe|gpay|paytm|upi/i.test(text)) advance_mode = "UPI";
  else if (/\bcard\b/i.test(text)) advance_mode = "Card";
  else if (/\bbank|neft|rtgs|imps\b/i.test(text)) advance_mode = "Bank Transfer";
  else if (/\bcash\b/i.test(text)) advance_mode = "Cash";

  // Extract date-anchored segments like "Dec 13-14 ..." or "Dec 13 th 1 PM To Dec 14 th 11 AM"
  const dateRegex = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})(?:\s*(?:st|nd|rd|th))?(?:\s+\d{1,2}(?::[0-5]\d)?\s*(?:am|pm))?\s*(?:-|to|–|—)\s*(?:(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+)?(\d{1,2})(?:\s*(?:st|nd|rd|th))?(?:\s+\d{1,2}(?::[0-5]\d)?\s*(?:am|pm))?\b/gi;
  const matches = [...text.matchAll(dateRegex)];
  const legs: CopilotDraftLeg[] = [];
  let rangeCheckIn: string | null = null;
  let rangeCheckOut: string | null = null;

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
    if (!rangeCheckIn) rangeCheckIn = check_in;
    rangeCheckOut = check_out;

    if (!expected_departure_time) {
      const endSplit = m[0].split(/\s*(?:-|to|–|—)\s*/i);
      if (endSplit[1]) expected_departure_time = parseTimePhrase(endSplit[1]);
    }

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

  // Fallback for ISO / key-value Check-in & Check-out lines when range syntax wasn't matched
  let isoCheckIn: string | null = null;
  let isoCheckOut: string | null = null;
  if (!rangeCheckIn) {
    const ciIsoMatch = text.match(/check[\s-]*in\s*[:=-]\s*(\d{4}-\d{2}-\d{2})/i);
    const coIsoMatch = text.match(/check[\s-]*out\s*[:=-]\s*(\d{4}-\d{2}-\d{2})/i);
    if (ciIsoMatch) isoCheckIn = ciIsoMatch[1];
    if (coIsoMatch) isoCheckOut = coIsoMatch[1];
  }

  let guest_name: string | null = null;
  const kvNameMatch = text.match(/(?:guest\s*name|name)\s*[:=-]\s*([^\n]+)/i);
  if (kvNameMatch) {
    guest_name = kvNameMatch[1].trim();
  } else if (matches.length > 0) {
    const prefix = text.slice(0, matches[0].index ?? 0)
      .replace(/(?:\+91[\s-]*)?[6-9]\d{9}\b/g, "")
      .replace(/\b(?:book(?:ing)?|for|reserve|group)\b/gi, "")
      .replace(/[,:-]+/g, " ")
      .trim();
    if (prefix.length >= 2) guest_name = prefix;
  }
  if (!guest_name) {
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (
        line.length >= 2 &&
        line.length <= 60 &&
        /^[a-z][a-z\s.'-]+$/i.test(line) &&
        !/\b(?:oak|mapple|maple|deluxe|single|double|executive|room|bed|people|guests|pax|price|discount|total|tariff|tarriff|paid|deposit|advance|early|late|check|pet|upi|cash|card)\b/i.test(line)
      ) {
        guest_name = line;
        break;
      }
    }
  }

  const kvRoomMatch = text.match(/room\s*(?:type|category)?\s*[:=-]\s*([^\n]+)/i);
  const inlineRoomMatch = text.match(/\b(?:ac\s+)?(deluxe\s+single|deluxe\s+double|oak(?:\s+room)?|mapple(?:\s+room)?|deluxe|executive)(?:\s+rooms?)?\b/i);
  const defaultCategory = opts.roomCategories?.length ? pickDefaultCopilotCategory(opts.roomCategories) : "Oak Room";
  const room_type = legs[0]?.room_type
    ?? (kvRoomMatch
      ? normalizeCopilotRoomType(kvRoomMatch[1], opts.roomCategories)
      : inlineRoomMatch
        ? normalizeCopilotRoomType(inlineRoomMatch[1], opts.roomCategories)
        : defaultCategory);

  let children = 0;
  const childrenMatch = text.match(/(?:(?:#\s*of\s*)?(?:children|child|kids?)\s*[:=-]?\s*(\d+)|(\d+)\s*(?:children|child|kids?)\b)/i);
  if (childrenMatch) children = Math.max(0, Number(childrenMatch[1] || childrenMatch[2]) || 0);

  const explicitAdultsLine = text.match(/(?:(?:#\s*of\s*)?adults?\s*[:=-]?\s*(\d+)|(\d+)\s*adults?\b)/i);
  const genericPartyLine = text.match(/(?:(?:#\s*of\s*)?(?:guests?|pax)\s*[:=-]\s*(\d+)|\b(?:for|with)\s+(\d+)\s*(?:people|persons|guests|pax)\b)/i);
  const check_in = legs.length
    ? legs.reduce((min, l) => (l.check_in < min ? l.check_in : min), legs[0].check_in)
    : (rangeCheckIn ?? isoCheckIn);
  const check_out = legs.length
    ? legs.reduce((max, l) => (l.check_out > max ? l.check_out : max), legs[0].check_out)
    : (rangeCheckOut ?? isoCheckOut);
  const rooms = legs.length ? legs.reduce((s, l) => s + l.rooms, 0) : 1;
  const adults = legs.length
    ? legs.reduce((s, l) => s + l.rooms * (l.adults_per_room ?? 2), 0)
    : explicitAdultsLine
      ? Math.max(1, Number(explicitAdultsLine[1] || explicitAdultsLine[2]) || 2)
      : genericPartyLine
        ? Math.max(1, Number(genericPartyLine[1] || genericPartyLine[2]) || 2)
        : 2;
  if (extra_adults === 0 && legs.length === 0 && adults > rooms * 2) {
    extra_adults = adults - rooms * 2;
  }

  return {
    guest_name,
    phone,
    check_in,
    check_out,
    expected_arrival_time,
    expected_departure_time,
    adults,
    children,
    room_type,
    rooms,
    agreed_rate: agreed_rate ?? 0,
    agreed_total,
    gst_included: true,
    pet_size,
    extra_adults,
    extra_bed,
    early_check_in,
    early_check_in_slot: early_check_in ? "10am_12pm" : null,
    late_check_out,
    late_check_out_slot: late_check_out ? "2pm_5pm" : null,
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

  const propertyId = resolveConcretePropertyId(opts?.propertyId ?? getActivePropertyIdSnapshot());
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
        room_type: normalizeCopilotRoomType(d.room_type, cats),
        rooms: Math.max(1, d.rooms ?? 1),
        adults_per_room: null,
        extra_adults_per_room: d.extra_adults ?? null,
        children: Math.max(0, d.children ?? 0),
        agreed_rate: d.agreed_rate ?? 0,
        gst_included: d.gst_included ?? true,
        pet_size: d.pet_size ?? "none",
        extra_adults: d.extra_adults ?? 0,
        extra_bed: d.extra_bed ?? 0,
        early_check_in: d.early_check_in ?? null,
        early_check_in_slot: d.early_check_in_slot ?? null,
        late_check_out: d.late_check_out ?? null,
        late_check_out_slot: d.late_check_out_slot ?? null,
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
    checkBookingDuplicates({ phone: draft.phone, checkIn: masterDates.check_in, checkOut: masterDates.check_out, propertyId }).catch(() => []),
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

    const legPetSize = normalizeCopilotPetSize(leg.pet_size ?? (leg === legs[0] ? d.pet_size : "none"));
    const legExtraBed = Math.max(0, Math.floor(Number(leg.extra_bed ?? (leg === legs[0] ? d.extra_bed : 0)) || 0));
    const isDayUseLeg = isDayUse(leg.check_in, leg.check_out);
    const earlyWinFromTime = !isDayUseLeg && d.expected_arrival_time ? resolveEarlyCheckInWindow(d.expected_arrival_time) : null;
    const explicitStandardArrival = !isDayUseLeg && Boolean(d.expected_arrival_time) && !earlyWinFromTime;
    const legEarlyCi = explicitStandardArrival
      ? false
      : Boolean(leg.early_check_in ?? (leg === legs[0] ? (d.early_check_in || Boolean(earlyWinFromTime)) : false));
    const rawEarlySlot = (leg.early_check_in_slot ?? (leg === legs[0] ? d.early_check_in_slot : null) ?? "").trim();
    const legEarlySlot: LineItem["early_check_in_slot"] =
      rawEarlySlot === "before-6" || rawEarlySlot === "6-8" || rawEarlySlot === "8-10" || rawEarlySlot === "10-13"
        ? rawEarlySlot
        : rawEarlySlot === "6am_8am"
          ? "6-8"
          : rawEarlySlot === "8am_10am"
            ? "8-10"
            : rawEarlySlot === "10am_12pm"
              ? "10-13"
              : earlyWinFromTime
                ? earlyWinFromTime.slot
                : legEarlyCi
                  ? "10-13"
                  : null;
    const legLateCo = Boolean(leg.late_check_out ?? (leg === legs[0] ? d.late_check_out : false));
    const rawLateSlot = (leg.late_check_out_slot ?? (leg === legs[0] ? d.late_check_out_slot : null) ?? "").trim();
    const legLateSlot: LineItem["late_check_out_slot"] =
      rawLateSlot === "upto-2pm" || rawLateSlot === "2-4pm" || rawLateSlot === "after-4pm"
        ? rawLateSlot
        : rawLateSlot === "11am_2pm"
          ? "upto-2pm"
          : rawLateSlot === "2pm_5pm"
            ? "2-4pm"
            : rawLateSlot === "after_5pm"
              ? "after-4pm"
              : legLateCo
                ? "upto-2pm"
                : null;
    const legExtraAdults = Math.max(0, Math.floor(Number(leg.extra_adults ?? leg.extra_adults_per_room ?? (leg === legs[0] ? d.extra_adults : 0)) || 0));

    const baseLine: LineItem = {
      room_type: leg.room_type,
      rooms: leg.rooms,
      adults: hasLegs ? leg.rooms * perRoomAdults : 0,
      children: Math.max(0, leg.children ?? 0),
      check_in: leg.check_in,
      check_out: leg.check_out,
      breakfast_included: Boolean((leg as any).breakfast_included ?? d.breakfast_included ?? false),
      extra_bed: legExtraBed,
      rate: legRate,
      early_check_in: legEarlyCi,
      early_check_in_slot: legEarlySlot,
      late_check_out: legLateCo,
      late_check_out_slot: legLateSlot,
      pet_size: legPetSize,
      extra_adults: legExtraAdults,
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
      items.push({
        ...allocated,
        extra_adults: Math.max(allocated.extra_adults || 0, legExtraAdults),
      });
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

  const rawPricing = computePricing(items, 0, taxInfo.rate);
  const taxesIncluded = d.gst_included ?? true;
  const legLevelAgreedTotal =
    legs.length > 0 && legs.every((l) => l.agreed_total != null && Number(l.agreed_total) > 0)
      ? legs.reduce((s, l) => s + Math.round(Number(l.agreed_total)), 0)
      : null;
  const resolvedAgreedTotal =
    d.agreed_total != null && Number(d.agreed_total) > 0
      ? Math.round(Number(d.agreed_total))
      : legLevelAgreedTotal;
  // When an all-inclusive total package price is provided and there are no extra
  // stay charges, distribute the package across room line items so unit_price
  // reconciles 1:1 with bookings.amount without needing a conflicting total_override.
  const hasAgreedTotal = resolvedAgreedTotal != null && resolvedAgreedTotal > 0;
  let totalOverride: number | null = null;
  if (hasAgreedTotal && resolvedAgreedTotal != null) {
    const totalRoomNights = items.reduce(
      (s, it) => s + Math.max(1, it.rooms || 1) * billableStayDays(it.check_in, it.check_out),
      0,
    );
    if (rawPricing.additionalStayCharges === 0 && totalRoomNights > 0) {
      const exactNightly = resolvedAgreedTotal / totalRoomNights;
      const cleanNightly = Number.isInteger(exactNightly)
        ? exactNightly
        : Math.round(exactNightly * 100) / 100;
      const distributedItems = items.map((it) => ({ ...it, rate: cleanNightly }));
      const checkDistributed = computePricing(distributedItems, 0, taxInfo.rate, {
        totalOverride: null,
        taxesIncluded,
        securityDeposit,
      });
      if (checkDistributed.total === resolvedAgreedTotal) {
        items.splice(0, items.length, ...distributedItems);
        totalOverride = null;
      } else {
        totalOverride = resolvedAgreedTotal;
      }
    } else {
      totalOverride = resolvedAgreedTotal;
    }
  } else if (allLegsHaveAgreedRate && explicitAgreedTotal > 0) {
    totalOverride = explicitAgreedTotal + rawPricing.additionalStayCharges;
  } else if (hasLegs) {
    totalOverride = rawPricing.itemsTotal;
  }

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
    itemsTotal: p.itemsTotal,
    additionalStayCharges: p.additionalStayCharges,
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

export async function createCopilotBooking(
  pv: CopilotPreview,
  opts?: {
    allowZeroAdvanceFallback?: boolean;
    superAdminConfirmNoScreenshot?: boolean;
    userEmail?: string | null;
    userRole?: string | null;
    creatorUsername?: string | null;
    permittedModes?: ReadonlyArray<string>;
    extractOcr?: (input: { imageData: string }) => Promise<{
      extracted: Partial<ValidatedPaymentOcrResult>;
      raw_text?: string;
    }>;
  },
) {
  if (pv.shortage) {
    const firstShort = pv.legChecks.find((c) => !c.ok);
    if (firstShort) {
      throw new Error(`Only ${firstShort.available} ${firstShort.room_type} available for ${firstShort.check_in} → ${firstShort.check_out}`);
    }
  }
  assertZeroBookingAllowed(pv.total, pv.discount, pv.itemsTotal, opts?.userEmail, opts?.userRole);
  const propertyId = getActivePropertyIdSnapshot();
  const s = await getPaymentSettings(propertyId).catch(() => DEFAULT_PAYMENT_SETTINGS);
  const d = pv.draft;

  let effectiveAdvance = pv.advancePaid;
  let effectiveMode = pv.advanceMode || "UPI";
  let ocrImagePath: string | null = null;
  let verification: CopilotPaymentVerificationResult | null = pv.advanceVerification ?? null;

  if (effectiveAdvance > 0) {
    const isSuperAdmin = isSuperAdminPaymentEmail(opts?.userEmail, opts?.userRole);
    if (!isSuperAdmin && opts?.permittedModes) {
      const allowed = opts.permittedModes.some(
        (m) => m.trim().toLowerCase() === effectiveMode.trim().toLowerCase(),
      );
      if (!allowed) {
        if (opts?.allowZeroAdvanceFallback) {
          effectiveAdvance = 0;
        } else {
          throw new Error(formatCopilotDisallowedModeMessage(effectiveMode, opts.permittedModes));
        }
      }
    }
    const isCash = effectiveMode.trim().toLowerCase() === "cash";
    const hasAttachedImg = Boolean(pv.attachedPaymentImage?.startsWith("data:image/"));

    if (effectiveAdvance > 0 && !verification && (!isCash && !(isSuperAdmin && opts?.superAdminConfirmNoScreenshot) || hasAttachedImg)) {
      verification = await verifyCopilotPaymentScreenshot({
        imageData: pv.attachedPaymentImage ?? null,
        paymentMode: effectiveMode,
        expectedAmount: effectiveAdvance,
        propertyId,
        userEmail: opts?.userEmail,
        userRole: opts?.userRole,
        upiId: (s as any).upi_id ?? null,
        superAdminConfirmNoScreenshot: opts?.superAdminConfirmNoScreenshot,
        extractOcr: opts?.extractOcr,
      });
    }

    if (verification?.needsScreenshot) {
      if (opts?.allowZeroAdvanceFallback) {
        effectiveAdvance = 0;
      } else {
        throw new Error(verification.promptMessage || COPILOT_MISSING_SCREENSHOT_PROMPT);
      }
    }

    if (effectiveAdvance > 0 && hasAttachedImg && (supabase as any)?.storage?.from) {
      try {
        const res = await fetch(pv.attachedPaymentImage!);
        const blob = await res.blob();
        const rawFile = new File([blob], "copilot-advance-receipt.jpg", { type: blob.type || "image/jpeg" });
        const compressed = await compressUploadImage(rawFile);
        const path = `_copilot/${crypto.randomUUID()}.jpg`;
        const up = await supabase.storage
          .from("payment-screenshots")
          .upload(path, compressed, { cacheControl: "3600", upsert: false, contentType: compressed.type || "image/jpeg" });
        if (!up.error) ocrImagePath = path;
      } catch {
        // Storage upload best-effort when running under mocked environments without storage
      }
    }
  }

  const copilotLeadSource = /\bfab\s*hotels?\b/i.test(`${d.guest_name ?? ""} ${pv.roomSummary ?? ""}`)
    ? "FabHotels"
    : resolveBookingLeadSource(
        { source_channel: "Copilot", notes: pv.roomSummary ?? null },
        { email: opts?.userEmail ?? null, username: opts?.creatorUsername ?? null },
      );

  const { booking } = await submitNewBooking({
    linkedCustomerId: null,
    forceNew: false,
    creator: { email: opts?.userEmail ?? null, username: opts?.creatorUsername ?? null },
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
      source_channel: "Copilot",
      lead_source: copilotLeadSource,
      total_override: pv.totalOverride ?? null,
      taxes_included: pv.taxesIncluded ?? true,
      allow_full_payment: s.allow_full_payment,
      allow_part_payment: s.allow_part_payment,
      allow_pay_at_hotel: s.allow_pay_at_hotel,
      part_payment_type: "percent",
      part_payment_value: s.default_part_percent,
    },
    items: pv.items,
    advance: effectiveAdvance > 0
      ? {
          amount: effectiveAdvance,
          payment_mode: effectiveMode,
          ...(verification?.ocrData?.txn_id ? { utr: verification.ocrData.txn_id } : {}),
          ...(verification?.ocrData?.merchant_name ? { paid_to: verification.ocrData.merchant_name } : {}),
          ...(ocrImagePath ? { ocr_image_path: ocrImagePath } : {}),
          ...(verification?.ocrRawText ? { ocr_extracted_text: verification.ocrRawText } : {}),
          ...(verification?.ocrData ? { ocr_data: verification.ocrData } : {}),
          ...(verification ? {
            ocr_amount_unverified: verification.ocrAmountUnverified,
            ocr_payee_unverified: verification.ocrPayeeUnverified,
            ocr_extracted_payee: verification.ocrExtractedPayee,
          } : {}),
        }
      : undefined,
  });

  if (!isDayUse(d.check_in, d.check_out) && (d.expected_arrival_time || d.expected_departure_time)) {
    try {
      await syncExpectedTimes(booking.id, {
        expectedArrivalAt: d.expected_arrival_time ? stayTimeISO(d.check_in, d.expected_arrival_time) : undefined,
        expectedDepartureAt: d.expected_departure_time ? stayTimeISO(d.check_out, d.expected_departure_time) : undefined,
        syncEarly: Boolean(d.expected_arrival_time),
        syncLate: Boolean(d.expected_departure_time),
      });
    } catch { /* never block booking creation on expected-time sync */ }
  }

  return booking;
}
