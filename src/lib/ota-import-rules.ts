import { z } from "zod";
import { applyTaxes } from "@/lib/pricing";
import { expandLineToRooms } from "@/lib/guest-allocation";
import { normalizePhoneNumber } from "@/lib/phone";

export const OTA_ROOM_LABELS = ["Number of Rooms", "Rooms", "No of Rooms", "Total Rooms", "Room Count"];
export const OTA_PAYMENT_LABELS = ["Payment Mode", "Payment Type", "Mode of Payment", "Payment Method"];
export const DEFAULT_OTA_CATEGORY_MAP: Record<string, string> = {
  "Deluxe Room": "Oak Room",
  Deluxe: "Oak Room",
  "Standard Room": "Oak Room",
  Standard: "Oak Room",
  "Classic Room": "Oak Room",
  Classic: "Oak Room",
  "Oak Room": "Oak Room",
  Oak: "Oak Room",
  "Executive Room": "Mapple Room",
  Executive: "Mapple Room",
  Suite: "Mapple Room",
  "King Room": "Mapple Room",
  King: "Mapple Room",
  "Premium Room": "Mapple Room",
  Premium: "Mapple Room",
  "Mapple Room": "Mapple Room",
  "Maple Room": "Mapple Room",
};
export const DEFAULT_SUNRISE_CATEGORY_MAP: Record<string, string> = {
  "Deluxe Room": "Deluxe Room",
  Deluxe: "Deluxe Room",
  "Standard Room": "Deluxe Room",
  Standard: "Deluxe Room",
  "Classic Room": "Deluxe Room",
  Classic: "Deluxe Room",
  "Oak Room": "Deluxe Room",
  Oak: "Deluxe Room",
  "Executive Room": "Executive Room",
  Executive: "Executive Room",
  Suite: "Executive Room",
  "King Room": "Executive Room",
  King: "Executive Room",
  "Premium Room": "Executive Room",
  Premium: "Executive Room",
  "Mapple Room": "Executive Room",
  "Maple Room": "Executive Room",
};
export function defaultRoomCategoryMapForProperty(propertyId?: string | null): Record<string, string> {
  return String(propertyId ?? "").trim() === "the-sunrise-inn"
    ? DEFAULT_SUNRISE_CATEGORY_MAP
    : DEFAULT_OTA_CATEGORY_MAP;
}
export const otaCategoryMapSchema = z.record(z.string().trim().min(1).max(120), z.string().trim().min(1).max(120));

/**
 * Normalize an OTA room label by lowercasing, collapsing spaces, and stripping
 * trailing/standalone descriptors like Room, Rooms, Double, Single, King, Bed.
 */
export function normalizeOtaRoomCategory(s: string): string {
  return s
    .trim()
    .toLowerCase()
    .replace(/\b(?:rooms?|double|single|king|beds?)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const GUEST_COUNT_OR_NUMERIC_ROOM_RE =
  /^(?:(?:adults?|children|child|guests?|pax)\s*[:\-]?\s*\d+.*|\d+\s*(?:adults?|children|child|guests?|pax)\b.*|\d+)$/i;

export function isRejectedOtaRoomLabel(val: string): boolean {
  const clean = val.trim();
  return Boolean(clean) && GUEST_COUNT_OR_NUMERIC_ROOM_RE.test(clean);
}

export function resolveOtaRooms(
  details: string,
  explicit: string | number | null,
  mappings: Record<string, string> = DEFAULT_OTA_CATEGORY_MAP,
  guests = 1,
  fallbackMappings: Record<string, string> = DEFAULT_OTA_CATEGORY_MAP,
) {
  const rawDetails = details.trim();
  const rejectedRaw = isRejectedOtaRoomLabel(rawDetails);
  const prefix = rejectedRaw ? null : rawDetails.match(/^(\d+)\s*(?:[x×]\s*)?(.+)$/i);
  const hasExplicit = explicit != null && explicit !== "";
  let count: number;
  if (hasExplicit) {
    count = Number(String(explicit).match(/^\s*(\d+)\b/)?.[1]);
    if (!Number.isInteger(count) || count < 1 || count > 20) {
      throw new Error("Number of rooms must be between 1 and 20");
    }
  } else if (prefix?.[1]) {
    count = Number(prefix[1]);
    if (!Number.isInteger(count) || count < 1 || count > 20) {
      throw new Error("Number of rooms must be between 1 and 20");
    }
  } else {
    const safeGuests = Number.isFinite(guests) && guests > 0 ? guests : 1;
    count = Math.min(20, Math.max(1, Math.ceil(safeGuests / 2)));
  }
  const name = rejectedRaw ? "" : (prefix?.[2] ?? rawDetails).trim();
  if (rejectedRaw || isRejectedOtaRoomLabel(name)) {
    return { rooms: count, room_type: "Unassigned" };
  }
  const exactNorm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
  const strippedNorm = normalizeOtaRoomCategory(name);

  const findMatch = (dict: Record<string, string>) => {
    const exactKey = Object.keys(dict).find((label) => exactNorm(label) === exactNorm(name));
    if (exactKey) return dict[exactKey];
    if (strippedNorm) {
      const fuzzyKey = Object.keys(dict).find((label) => normalizeOtaRoomCategory(label) === strippedNorm);
      if (fuzzyKey) return dict[fuzzyKey];
    }
    return null;
  };

  const mapped = findMatch(mappings) ?? (mappings !== fallbackMappings ? findMatch(fallbackMappings) : null);
  const defaultFallbackName = fallbackMappings === DEFAULT_SUNRISE_CATEGORY_MAP ? "Deluxe Room" : "Oak Room";
  const fallbackName = !name || /^(?:imported\s+room|room)$/i.test(name) ? defaultFallbackName : name;
  return { rooms: count, room_type: mapped ?? fallbackName };
}

export function otaPaymentAmount(
  mode: string | null,
  total: number,
  amountPaid?: number | null,
  balanceDue?: number | null,
) {
  const safeTotal = Math.max(0, Number.isFinite(total) ? total : 0);
  if (amountPaid != null && Number.isFinite(amountPaid) && amountPaid > 0) {
    return Math.min(safeTotal, amountPaid);
  }
  const normalizedMode = (mode ?? "").trim();
  if (!normalizedMode || /\bnot\s+pre[\s-]?paid\b/i.test(normalizedMode)) {
    return 0;
  }
  if (/^(?:pre[\s-]?paid|online|card|upi|full[\s-]?pay)$/i.test(normalizedMode)) {
    if (balanceDue != null && Number.isFinite(balanceDue) && balanceDue > 0 && balanceDue < safeTotal) {
      return Math.max(0, safeTotal - balanceDue);
    }
    return safeTotal;
  }
  return 0;
}

export function normalizeSenderEmails(
  senderEmails?: string[] | string | null,
  singleSender?: string | null,
): string[] {
  const list: string[] = [];
  if (Array.isArray(senderEmails)) {
    for (const item of senderEmails) {
      if (typeof item === "string") list.push(...item.split(/[\s,;]+/));
    }
  } else if (typeof senderEmails === "string") {
    list.push(...senderEmails.split(/[\s,;]+/));
  }
  if (typeof singleSender === "string" && singleSender.trim()) {
    list.push(...singleSender.split(/[\s,;]+/));
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of list) {
    const email = raw.trim().toLowerCase();
    if (!email || seen.has(email)) continue;
    seen.add(email);
    out.push(email);
  }
  return out;
}

export function buildOtaGmailQuery(opts: {
  sender?: string | null;
  senders?: string[];
  days?: number;
  customQuery?: string | null;
  targetBookingId?: string | null;
}): string {
  const target = (opts.targetBookingId ?? "").trim();
  const senders = normalizeSenderEmails(opts.senders, opts.sender);
  const fromClause =
    senders.length > 1
      ? `from:(${senders.join(" OR ")})`
      : senders.length === 1
        ? `from:${senders[0]}`
        : "";
  if (target) {
    return fromClause ? `${fromClause} "${target}"` : `"${target}"`;
  }
  if (opts.customQuery && opts.customQuery.trim()) {
    return opts.customQuery.trim();
  }
  const lookback = opts.days ?? 14;
  return fromClause ? `${fromClause} newer_than:${lookback}d` : "";
}

export function applyManualOtaPhoneOverride<T extends { phone?: string | null }>(
  parsed: T,
  overridePhone?: string | null,
  isReceptionPhoneFn?: (phone: string) => boolean,
): T {
  const raw = (overridePhone ?? "").trim();
  if (!raw) return parsed;
  const current = (parsed.phone ?? "").trim();
  if (!current || (isReceptionPhoneFn && isReceptionPhoneFn(current))) {
    const normalized = normalizePhoneNumber(raw) || raw;
    return { ...parsed, phone: normalized };
  }
  return parsed;
}

export function sanitizeOtaItemForDb<T extends Record<string, any>>(
  item: T,
): Omit<T, "adults_per_room" | "extra_adults_per_room"> {
  const { adults_per_room: _apr, extra_adults_per_room: _eapr, ...persisted } = item;
  return persisted;
}

export function buildOtaImport(input: {
  room_details: string; rooms?: string | number | null; guests: number;
  check_in: string; check_out: string; total_amount: number; payment_mode: string | null;
  amount_paid?: number | null; balance_due?: number | null;
}, taxRate: number, mappings?: Record<string, string>, propertyId?: string | null) {
  if (!Number.isFinite(input.total_amount) || input.total_amount <= 0) throw new Error("Missing or invalid total booking amount");
  const nights = (Date.parse(input.check_out) - Date.parse(input.check_in)) / 86400000;
  if (!Number.isInteger(nights) || nights < 1 || nights > 365) throw new Error("Invalid OTA stay dates");
  const defaultMap = defaultRoomCategoryMapForProperty(propertyId);
  const room = resolveOtaRooms(input.room_details, input.rooms ?? null, mappings ?? defaultMap, input.guests, defaultMap);
  const pricing = applyTaxes(input.total_amount, taxRate, true);
  const rate = pricing.subtotal / (nights * room.rooms);
  const items = expandLineToRooms({
    ...room, adults: Math.max(1, input.guests), children: 0, check_in: input.check_in, check_out: input.check_out,
    breakfast_included: false, extra_bed: 0, rate, early_check_in: false, early_check_in_slot: null,
    late_check_out: false, late_check_out_slot: null, pet_size: "none", extra_adults: 0, drivers: 0,
    notes: "OTA imported room",
  }).map((item, position) => ({ ...item, position, subtotal: rate * nights }));
  return {
    pricing,
    room,
    items,
    advance: otaPaymentAmount(input.payment_mode, pricing.total, input.amount_paid, input.balance_due),
  };
}