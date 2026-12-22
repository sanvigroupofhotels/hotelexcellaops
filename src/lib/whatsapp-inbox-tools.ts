import { emptyLine, type LineItem } from "@/components/line-items-editor";
import { allocateGuestsToLines } from "@/lib/guest-allocation";
import { describeEarlySlot, describeLateSlot } from "@/lib/expected-times";
import { resolveAverageRate } from "@/lib/rates";
import type { RateOverrideRow, RoomRateRow } from "@/lib/rates-api";
import { normalizeRoomTypeKey } from "@/lib/room-type-availability-core";
import {
  EXTRA_ADULT_RATE,
  getRoomRate,
  roomTypes,
  type EarlyCheckInSlot,
  type LateCheckOutSlot,
} from "@/lib/mock-data";
import {
  DEFAULT_PROPERTY_ID,
  DEFAULT_RECEPTION_PHONE,
  getPropertyDisplayName,
} from "@/lib/property-domain";
import { RECEPTION_WA, waLink } from "@/lib/whatsapp-pitch";

export const LEAD_STAGES = ["Price Quoted", "Followed Up", "Negotiating", "Call Back Later"] as const;

export function filterLeadsByQuery<
  T extends { guest_name?: string | null; phone?: string | null; room_type_name?: string | null },
>(leads: T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return leads;
  return leads.filter((l) => {
    const hay = `${l.guest_name ?? ""} ${l.phone ?? ""} ${l.room_type_name ?? ""}`.toLowerCase();
    return hay.includes(q);
  });
}

export function leadRoomLines(lead: {
  room_type_name: string | null; rooms: number | null; adults: number | null;
  children: number | null; check_in: string | null; check_out: string | null;
  offer_price?: number | null;
}): LineItem[] {
  const parts = (lead.room_type_name ?? "").split(/\s*[,;+]\s*/).filter(Boolean);
  const explicitOffer =
    lead.offer_price != null && Number.isFinite(Number(lead.offer_price)) && Number(lead.offer_price) > 0
      ? Number(lead.offer_price)
      : null;
  const lines = (parts.length ? parts : [""]).map((part) => {
    const match = part.match(/^(.*?)\s*[×x]\s*(\d+)$/i);
    const line = emptyLine();
    if (match?.[1]) line.room_type = match[1].trim();
    else if (part) line.room_type = part.trim();
    const key = line.room_type.toLowerCase().replace(/\s*room$/, "").replace("maple", "mapple");
    const canonical = roomTypes.find((r) => r.name.toLowerCase().replace(/\s*room$/, "") === key);
    if (canonical) line.room_type = canonical.name;
    // Leave rate unset (null) unless an explicit offer exists so the booking form
    // resolves live rates dynamically from the active property's room_rates table.
    line.rate = (explicitOffer ?? null) as any;
    line.rooms = Math.max(1, Number(match?.[2] ?? (parts.length <= 1 ? lead.rooms : 1)) || 1);
    if (lead.check_in) line.check_in = lead.check_in;
    if (lead.check_out) line.check_out = lead.check_out;
    return line;
  });
  return allocateGuestsToLines(lines, { adults: lead.adults ?? 2, children: lead.children ?? 0 });
}

/** Parse 12h ("4:30 AM", "7:00 PM") or 24h ("04:30", "19:00") clock string into "HH:MM". */
export function parseTimeToHHMM(raw: string | null | undefined): string {
  const s = (raw ?? "").trim();
  if (!s) return "";
  const m12 = s.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (m12) {
    let h = Number(m12[1]);
    const mm = Number(m12[2]);
    const mer = m12[3].toUpperCase();
    if (h >= 1 && h <= 12 && mm >= 0 && mm <= 59) {
      if (mer === "AM") h = h === 12 ? 0 : h;
      else h = h === 12 ? 12 : h + 12;
      return `${String(h).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
    }
  }
  const m24 = s.match(/^(\d{1,2}):(\d{2})$/);
  if (m24) {
    const h = Number(m24[1]);
    const mm = Number(m24[2]);
    if (h >= 0 && h <= 23 && mm >= 0 && mm <= 59) {
      return `${String(h).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
    }
  }
  return "";
}

export interface ParsedLeadTiming {
  earlySlot: EarlyCheckInSlot | null;
  lateSlot: LateCheckOutSlot | null;
  expectedArrivalTime: string;
  expectedDepartureTime: string;
}

/** Extract early/late timing slots and bracketed exact times from lead notes. */
export function parseLeadTimingFromNotes(notes: string | null | undefined): ParsedLeadTiming {
  const text = notes ?? "";
  const earlyMatch = text.match(
    /Before 6:00 AM|6:00 AM\s*[–-]\s*8:00 AM|8:00 AM\s*[–-]\s*10:00 AM|10:00 AM\s*[–-]\s*1:00 PM/i,
  );
  const lateMatch = text.match(/Up to 2:00 PM|2:00 PM\s*[–-]\s*4:00 PM|After 4:00 PM/i);
  const exactArrivalMatch = text.match(/Before 6:00 AM\s*\(([^)]+)\)/i);
  const exactDepartureMatch = text.match(/After 4:00 PM\s*\(([^)]+)\)/i);

  let earlySlot: EarlyCheckInSlot | null = null;
  if (earlyMatch) {
    const m = earlyMatch[0].toLowerCase();
    if (m.includes("before 6")) earlySlot = "before-6";
    else if (m.includes("6:00") && m.includes("8:00")) earlySlot = "6-8";
    else if (m.includes("8:00") && m.includes("10:00")) earlySlot = "8-10";
    else if (m.includes("10:00")) earlySlot = "10-13";
  }

  let lateSlot: LateCheckOutSlot | null = null;
  if (lateMatch) {
    const m = lateMatch[0].toLowerCase();
    if (m.includes("after 4")) lateSlot = "after-4pm";
    else if (m.includes("2:00") && m.includes("4:00")) lateSlot = "2-4pm";
    else if (m.includes("up to 2")) lateSlot = "upto-2pm";
  }

  return {
    earlySlot,
    lateSlot,
    expectedArrivalTime: parseTimeToHHMM(exactArrivalMatch?.[1]),
    expectedDepartureTime: parseTimeToHHMM(exactDepartureMatch?.[1]),
  };
}

export function directOfferAmount(value: string): number | null {
  const amount = Number(value);
  return value.trim() && Number.isFinite(amount) && amount > 0 ? Math.round(amount * 100) / 100 : null;
}

export interface LeadTemplateLike {
  id?: string;
  guest_name?: string | null;
  phone?: string | null;
  email?: string | null;
  check_in?: string | null;
  check_out?: string | null;
  adults?: number | null;
  children?: number | null;
  rooms?: number | null;
  room_type_name?: string | null;
  estimated_total?: number | null;
  notes?: string | null;
  booking_id?: string | null;
  property_id?: string | null;
  offer_price?: number | null;
}

/** Extract extra adults, early/late check timings, and guest requests from a lead. */
export function extractLeadExtrasSummary(lead: LeadTemplateLike): string[] {
  const extras: string[] = [];
  const rawNotes = (lead.notes ?? "").trim();

  // Derive extra adults from room allocation or explicit notes token
  let extraAdults = 0;
  const noteExtraAdults = rawNotes.match(/extra\s*adults?\s*[:×x=]?\s*(\d+)/i);
  if (noteExtraAdults?.[1]) {
    extraAdults = Number(noteExtraAdults[1]) || 0;
  } else if ((lead.adults ?? 0) > 0 && lead.room_type_name) {
    try {
      const lines = leadRoomLines({
        room_type_name: lead.room_type_name,
        rooms: lead.rooms ?? 1,
        adults: lead.adults ?? 2,
        children: lead.children ?? 0,
        check_in: lead.check_in ?? null,
        check_out: lead.check_out ?? null,
      });
      extraAdults = lines.reduce((sum, line) => sum + (Number(line.extra_adults) || 0), 0);
    } catch {
      extraAdults = 0;
    }
  }
  if (extraAdults > 0) {
    extras.push(`Extra Adults: ${extraAdults}`);
  }

  const timing = parseLeadTimingFromNotes(rawNotes);
  if (timing.earlySlot) {
    const label = describeEarlySlot(timing.earlySlot).label;
    extras.push(
      timing.expectedArrivalTime
        ? `Early Check-In: ${label} (${timing.expectedArrivalTime})`
        : `Early Check-In: ${label}`,
    );
  } else if (/early\s*check[-\s]?in/i.test(rawNotes)) {
    extras.push("Early Check-In requested");
  }

  if (timing.lateSlot) {
    const label = describeLateSlot(timing.lateSlot).label;
    extras.push(
      timing.expectedDepartureTime
        ? `Late Check-Out: ${label} (${timing.expectedDepartureTime})`
        : `Late Check-Out: ${label}`,
    );
  } else if (/late\s*check[-\s]?out/i.test(rawNotes)) {
    extras.push("Late Check-Out requested");
  }

  const extraBedMatch = rawNotes.match(/extra\s*beds?\s*[:×x=]?\s*(\d+)/i);
  if (extraBedMatch?.[1] && Number(extraBedMatch[1]) > 0) {
    extras.push(`Extra Bed: ${Number(extraBedMatch[1])}`);
  } else if (/extra\s*bed/i.test(rawNotes)) {
    extras.push("Extra Bed requested");
  }

  // Include any remaining free-text guest requests outside standard quote boilerplate
  const cleanedRequests = rawNotes
    .replace(/\[[^\]]+\]\s*Unsubmitted WhatsApp quote request\.?/gi, "")
    .replace(/Before 6:00 AM(?:\s*\([^)]+\))?|6:00 AM\s*[–-]\s*8:00 AM|8:00 AM\s*[–-]\s*10:00 AM|10:00 AM\s*[–-]\s*1:00 PM/gi, "")
    .replace(/Up to 2:00 PM|2:00 PM\s*[–-]\s*4:00 PM|After 4:00 PM(?:\s*\([^)]+\))?/gi, "")
    .replace(/Standard\s*\(1:00 PM onwards\)|Standard\s*\(by 11:00 AM\)/gi, "")
    .replace(/extra\s*adults?\s*[:×x=]?\s*\d+/gi, "")
    .replace(/[\s;|·,.-]+$/g, "")
    .replace(/^[\s;|·,.-]+/g, "")
    .trim();
  if (cleanedRequests && !/^(early\s*check[-\s]?in|late\s*check[-\s]?out)$/i.test(cleanedRequests)) {
    extras.push(`Notes: ${cleanedRequests}`);
  }

  return extras;
}

/** Direct Reception WhatsApp dispatch link (+91 9985908131) for new or abandoned enquiries. */
export function buildLeadReceptionWhatsappUrl(
  lead: LeadTemplateLike,
  propertyName?: string | null,
): string {
  const pid = lead.property_id || DEFAULT_PROPERTY_ID;
  const hotel = propertyName?.trim() || getPropertyDisplayName(pid);
  const rooms = lead.room_type_name?.includes("×")
    ? lead.room_type_name
    : `${lead.room_type_name ?? "Room"} × ${lead.rooms ?? 1}`;
  const extras = extractLeadExtrasSummary(lead);
  const lines = [
    `New Guest Enquiry — ${hotel}`,
    `Guest: ${lead.guest_name || "Guest"} (${lead.phone || "N/A"})`,
    lead.check_in && lead.check_out ? `Stay: ${lead.check_in} to ${lead.check_out}` : null,
    `Room: ${rooms}`,
    `Guests: ${lead.adults ?? 1} adult(s)${lead.children ? `, ${lead.children} child(ren)` : ""}`,
    extras.length > 0 ? `Extras: ${extras.join(" · ")}` : null,
    lead.estimated_total != null
      ? `Estimate: ₹${Number(lead.estimated_total).toLocaleString("en-IN")}`
      : null,
  ].filter(Boolean);
  return waLink(RECEPTION_WA, lines.join("\n"));
}

export const DEFAULT_QUOTE_ADVANCE = 1000;

export function normalizeQuoteAdvance(
  raw: string | number | null | undefined,
  finalQuotedTotal: number | null,
): { value: number | null; error: string | null } {
  if (finalQuotedTotal == null || !Number.isFinite(finalQuotedTotal) || finalQuotedTotal <= 0) {
    return { value: null, error: null };
  }
  if (raw === null || raw === undefined) return { value: null, error: null };
  if (typeof raw === "string" && raw.trim() === "") return { value: null, error: null };
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) {
    return { value: null, error: "Enter a valid advance amount (0 or more)." };
  }
  const rounded = Math.round(num * 100) / 100;
  if (rounded > finalQuotedTotal) {
    return {
      value: null,
      error: `Advance cannot exceed total quote (₹${finalQuotedTotal.toLocaleString("en-IN")}).`,
    };
  }
  return { value: rounded, error: null };
}

function formatQuoteDate(ymd: string | null | undefined): string {
  const s = (ymd ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (Number.isNaN(dt.getTime())) return s;
  return dt.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

function calcNights(checkIn?: string | null, checkOut?: string | null): number {
  if (!checkIn || !checkOut) return 0;
  const a = new Date(`${checkIn}T00:00:00Z`).getTime();
  const b = new Date(`${checkOut}T00:00:00Z`).getTime();
  if (Number.isNaN(a) || Number.isNaN(b) || b <= a) return 0;
  return Math.round((b - a) / 86_400_000);
}

function formatInr(n: number): string {
  return `₹${Math.round(n).toLocaleString("en-IN")}`;
}

export interface WhatsAppTemplateContext {
  propertyId?: string;
  propertyName?: string;
  phone?: string | null;
  address?: string | null;
  advanceAmount?: string | number | null;
  upiId?: string | null;
  paymentLinkUrl?: string | null;
  razorpayLinkUrl?: string | null;
  roomRates?: RoomRateRow[];
  rateOverrides?: RateOverrideRow[];
}

function resolveNightlyTariff(
  roomType: string,
  checkIn?: string | null,
  checkOut?: string | null,
  ctx?: WhatsAppTemplateContext,
): number {
  const rates = ctx?.roomRates ?? [];
  const overrides = ctx?.rateOverrides ?? [];
  if (rates.length > 0) {
    if (checkIn && checkOut) {
      const avg = resolveAverageRate(roomType, checkIn, checkOut, rates, overrides);
      if (avg != null && avg > 0) return avg;
    }
    const key = normalizeRoomTypeKey(roomType);
    const cfg = rates.find((r) => normalizeRoomTypeKey(r.room_type) === key);
    if (cfg) {
      const fallback = Number(cfg.default_rate ?? cfg.weekday_rate ?? cfg.weekend_rate ?? 0);
      if (fallback > 0) return fallback;
    }
  }
  return getRoomRate(roomType, false);
}

/** Build WhatsApp Inbox quick-reply templates with scannable native WhatsApp formatting. */
export function buildWhatsAppInboxTemplates(
  l: LeadTemplateLike,
  offer: number | null = null,
  ctx?: WhatsAppTemplateContext,
) {
  const firstName = (l.guest_name ?? "").trim().split(/\s+/)[0] ?? "";
  const fullName = (l.guest_name ?? "").trim();
  const greetingName = fullName || firstName;
  const pid = ctx?.propertyId || l.property_id || DEFAULT_PROPERTY_ID;
  const hotelName = ctx?.propertyName || getPropertyDisplayName(pid);
  const phone = (ctx?.phone || (pid === DEFAULT_PROPERTY_ID ? DEFAULT_RECEPTION_PHONE : "")).trim();
  const address = (ctx?.address || "").trim();

  const nights = calcNights(l.check_in, l.check_out);
  const lines = leadRoomLines({
    room_type_name: l.room_type_name ?? null,
    rooms: l.rooms ?? 1,
    adults: l.adults ?? 2,
    children: l.children ?? 0,
    check_in: l.check_in ?? null,
    check_out: l.check_out ?? null,
  });
  const roomSummary = l.room_type_name?.includes("×")
    ? l.room_type_name
    : `${l.room_type_name ?? "Room"} × ${l.rooms ?? 1}`;
  const adults = Math.max(1, Number(l.adults ?? 1) || 1);
  const children = Math.max(0, Number(l.children ?? 0) || 0);
  const party = `${adults} Adult${adults === 1 ? "" : "s"}${
    children > 0 ? `, ${children} Child${children === 1 ? "" : "ren"}` : ""
  }`;

  const rawNotes = (l.notes ?? "").trim();
  const timing = parseLeadTimingFromNotes(rawNotes);

  // Determine extra adults from explicit notes token or canonical occupancy allocation
  let extraAdults = 0;
  const noteExtraAdults = rawNotes.match(/extra\s*adults?\s*[:×x=]?\s*(\d+)/i);
  if (noteExtraAdults?.[1]) {
    extraAdults = Number(noteExtraAdults[1]) || 0;
  } else if (adults > 0 && l.room_type_name) {
    try {
      extraAdults = lines.reduce((sum, line) => sum + (Number(line.extra_adults) || 0), 0);
    } catch {
      extraAdults = 0;
    }
  }

  const extraBedMatch = rawNotes.match(/extra\s*beds?\s*[:×x=]?\s*(\d+)/i);
  const extraBedCount = extraBedMatch?.[1] ? Math.max(0, Number(extraBedMatch[1]) || 0) : 0;
  const hasExtraBedKeyword = !extraBedCount && /extra\s*bed/i.test(rawNotes);

  const cleanedNotes = rawNotes
    .replace(/\[[^\]]+\]\s*Unsubmitted WhatsApp quote request\.?/gi, "")
    .replace(/Before 6:00 AM(?:\s*\([^)]+\))?|6:00 AM\s*[–-]\s*8:00 AM|8:00 AM\s*[–-]\s*10:00 AM|10:00 AM\s*[–-]\s*1:00 PM/gi, "")
    .replace(/Up to 2:00 PM|2:00 PM\s*[–-]\s*4:00 PM|After 4:00 PM(?:\s*\([^)]+\))?/gi, "")
    .replace(/Standard\s*\(1:00 PM onwards\)|Standard\s*\(by 11:00 AM\)/gi, "")
    .replace(/extra\s*adults?\s*[:×x=]?\s*\d+/gi, "")
    .replace(/extra\s*beds?\s*[:×x=]?\s*\d+/gi, "")
    .replace(/[\s;|·,.-]+$/g, "")
    .replace(/^[\s;|·,.-]+/g, "")
    .trim();
  const guestNote =
    cleanedNotes && !/^(early\s*check[-\s]?in|late\s*check[-\s]?out|extra\s*bed)$/i.test(cleanedNotes)
      ? cleanedNotes
      : "";

  const earlyLabel = timing.earlySlot ? describeEarlySlot(timing.earlySlot) : null;
  const lateLabel = timing.lateSlot ? describeLateSlot(timing.lateSlot) : null;

  // Build Booking Details block (only applicable lines, clean indentation)
  const bookingLines: string[] = ["*Booking Details*"];
  if (l.check_in) {
    bookingLines.push(`• Check-in: ${formatQuoteDate(l.check_in)}`);
    if (earlyLabel) {
      bookingLines.push(`  Early check-in: ${earlyLabel.label}${timing.expectedArrivalTime ? ` (${timing.expectedArrivalTime})` : ""}`);
    } else if (/early\s*check[-\s]?in/i.test(rawNotes)) {
      bookingLines.push("  Early check-in: Requested");
    }
  } else if (earlyLabel) {
    bookingLines.push(`• Early check-in: ${earlyLabel.label}`);
  }
  if (l.check_out) {
    bookingLines.push(`• Check-out: ${formatQuoteDate(l.check_out)}`);
    if (lateLabel) {
      bookingLines.push(`  Late checkout: ${lateLabel.label}${timing.expectedDepartureTime ? ` (${timing.expectedDepartureTime})` : ""}`);
    } else if (/late\s*check[-\s]?out/i.test(rawNotes)) {
      bookingLines.push("  Late checkout: Requested");
    }
  } else if (lateLabel) {
    bookingLines.push(`• Late checkout: ${lateLabel.label}`);
  }
  if (nights > 0) bookingLines.push(`• Nights: ${nights}`);
  bookingLines.push(`• Guests: ${party}`);
  bookingLines.push(`• Rooms: ${roomSummary}`);
  if (extraBedCount > 0) bookingLines.push(`• Extra bed: ${extraBedCount}`);
  else if (hasExtraBedKeyword) bookingLines.push("• Extra bed: Requested");
  if (guestNote) bookingLines.push(`• Notes: ${guestNote}`);

  // Build Smart Tariff Breakdown (omit zero-value, unselected, unknown items)
  const tariffLines: string[] = [];
  const totalRooms = Math.max(1, lines.reduce((s, ln) => s + (Number(ln.rooms) || 1), 0));
  let baseRoomTotal = 0;
  let hasCanonicalRoomRates = nights > 0 && lines.some((ln) => Boolean(ln.room_type));
  if (hasCanonicalRoomRates) {
    for (const ln of lines) {
      const rate = resolveNightlyTariff(ln.room_type, ln.check_in || l.check_in, ln.check_out || l.check_out, ctx);
      if (rate > 0) baseRoomTotal += rate * (Number(ln.rooms) || 1) * nights;
      else hasCanonicalRoomRates = false;
    }
  }
  if (hasCanonicalRoomRates && baseRoomTotal > 0) {
    for (const ln of lines) {
      const rate = resolveNightlyTariff(ln.room_type, ln.check_in || l.check_in, ln.check_out || l.check_out, ctx);
      const lnRooms = Number(ln.rooms) || 1;
      const lineTotal = rate * lnRooms * nights;
      tariffLines.push(
        `${nights} night${nights === 1 ? "" : "s"} × ${lnRooms} ${ln.room_type} × ${Math.round(rate).toLocaleString("en-IN")}: ${formatInr(lineTotal)}`,
      );
    }
  }
  if (earlyLabel) {
    const unitRate = lines[0]?.room_type
      ? resolveNightlyTariff(lines[0].room_type, lines[0].check_in || l.check_in, lines[0].check_out || l.check_out, ctx)
      : 0;
    const fee = earlyLabel.fee != null ? earlyLabel.fee * totalRooms : (unitRate > 0 ? unitRate * totalRooms : 0);
    if (fee > 0) {
      tariffLines.push(`• Early check-in (${earlyLabel.label}): ${formatInr(fee)}`);
    } else {
      tariffLines.push(`• Early check-in: ${earlyLabel.label}`);
    }
  }
  if (lateLabel) {
    const unitRate = lines[0]?.room_type
      ? resolveNightlyTariff(lines[0].room_type, lines[0].check_in || l.check_in, lines[0].check_out || l.check_out, ctx)
      : 0;
    const fee = lateLabel.fee != null ? lateLabel.fee * totalRooms : (unitRate > 0 ? unitRate * totalRooms : 0);
    if (fee > 0) {
      tariffLines.push(`• Late checkout (${lateLabel.label}): ${formatInr(fee)}`);
    } else {
      tariffLines.push(`• Late checkout: ${lateLabel.label}`);
    }
  }
  if (extraAdults > 0) {
    const eaTotal = nights > 0 ? extraAdults * EXTRA_ADULT_RATE * nights : 0;
    if (eaTotal > 0) {
      tariffLines.push(`• Extra adult charge (${extraAdults}): ${formatInr(eaTotal)}`);
    } else {
      tariffLines.push(`• Extra adult: ${extraAdults}`);
    }
  }
  if (extraBedCount > 0) {
    tariffLines.push(`• Extra bed: ${extraBedCount}`);
  }

  // Price & Offer rules
  const rawOriginal = Number(l.estimated_total);
  const originalTotal =
    l.estimated_total != null && Number.isFinite(rawOriginal) && rawOriginal > 0
      ? Math.round(rawOriginal * 100) / 100
      : null;
  const rawOffer = offer != null ? Number(offer) : NaN;
  const validOffer =
    offer != null && Number.isFinite(rawOffer) && rawOffer > 0
      ? Math.round(rawOffer * 100) / 100
      : null;

  const priceLines: string[] = [];
  let finalQuotedTotal: number | null = null;
  if (validOffer != null && originalTotal != null && validOffer < originalTotal) {
    priceLines.push(`Total Price: ${formatInr(originalTotal)} incl. taxes`);
    priceLines.push("");
    priceLines.push(`*Discounted Total  : ${Math.round(validOffer).toLocaleString("en-IN")}*`);
    finalQuotedTotal = validOffer;
  } else if (validOffer != null) {
    priceLines.push(`Total Price: ${formatInr(validOffer)} incl. taxes`);
    finalQuotedTotal = validOffer;
  } else if (originalTotal != null) {
    priceLines.push(`Total Price: ${formatInr(originalTotal)} incl. taxes`);
    finalQuotedTotal = originalTotal;
  }

  // Advance & Balance (only when a valid quoted total exists and advance passes 0 <= adv <= total)
  const advResult = normalizeQuoteAdvance(ctx?.advanceAmount, finalQuotedTotal);
  const advanceLines: string[] = [];
  if (finalQuotedTotal != null && advResult.value != null) {
    const balance = Math.max(0, Math.round((finalQuotedTotal - advResult.value) * 100) / 100);
    advanceLines.push(`Advance to Confirm: ${formatInr(advResult.value)}`);
    advanceLines.push(`Balance at Hotel: ${formatInr(balance)}`);
  }

  // Payment guidance: NEVER show a portal URL for an open enquiry, NEVER invent a UPI ID
  const paymentLines: string[] = [];
  const safePortalUrl = (ctx?.paymentLinkUrl ?? "").trim();
  const safeRazorpayUrl = (ctx?.razorpayLinkUrl ?? "").trim();
  const safeUpi = (ctx?.upiId ?? "").trim();
  if (l.booking_id && safePortalUrl) {
    paymentLines.push(`Pay securely here: ${safePortalUrl}`);
  } else if (safeRazorpayUrl && safeUpi) {
    paymentLines.push(`📱 Pay via UPI (Zero extra fee): ${safeUpi}`);
    paymentLines.push(`💳 Pay via Credit/Debit Card or Net Banking: ${safeRazorpayUrl}`);
  } else if (safeRazorpayUrl) {
    paymentLines.push(`💳 Pay via Credit/Debit Card or Net Banking: ${safeRazorpayUrl}`);
  } else if (!l.booking_id && safeUpi) {
    paymentLines.push(`UPI for advance: ${safeUpi}`);
  }

  const footerLines: string[] = [
    l.booking_id
      ? "Your booking is recorded. Please reply CONFIRM to share your arrival details."
      : "Please reply CONFIRM to proceed.",
  ];
  if (phone) footerLines.push(`For assistance, call Reception: ${phone}`);

  const sections: string[] = [
    `Hello${greetingName ? ` ${greetingName}` : ""},`,
    `*Your Stay at ${hotelName}*`,
    bookingLines.join("\n"),
    ...(tariffLines.length > 0 ? [["*Tariff Breakdown*", ...tariffLines].join("\n")] : []),
    ...(priceLines.length > 0 ? [priceLines.join("\n")] : []),
    ...(advanceLines.length > 0 ? [advanceLines.join("\n")] : []),
    ...(paymentLines.length > 0 ? [paymentLines.join("\n")] : []),
    footerLines.join("\n"),
  ];

  const locationParts = [
    address ? `${hotelName}, ${address}.` : `${hotelName}, Visakhapatnam.`,
    pid === DEFAULT_PROPERTY_ID ? "Directions: https://maps.google.com/?q=Hotel+Excella+Visakhapatnam ." : null,
    phone ? `Call reception: ${phone}.` : null,
  ].filter(Boolean).join(" ");

  return [
    {
      key: "quote",
      label: "Rate Quote",
      text: sections.join("\n\n"),
    },
    { key: "location", label: "Location", text: `Hello ${firstName || "Guest"}, ${locationParts}` },
    { key: "custom", label: "Custom", text: `Hello ${firstName || "Guest"}, ` },
  ];
}