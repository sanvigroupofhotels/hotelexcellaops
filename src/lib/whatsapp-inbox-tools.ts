import { emptyLine, type LineItem } from "@/components/line-items-editor";
import { allocateGuestsToLines } from "@/lib/guest-allocation";
import { describeEarlySlot, describeLateSlot } from "@/lib/expected-times";
import {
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

/** Build WhatsApp Inbox quick-reply templates including occupancy & early/late/extra-adult details. */
export function buildWhatsAppInboxTemplates(
  l: LeadTemplateLike,
  offer: number | null = null,
  ctx?: { propertyId?: string; propertyName?: string; phone?: string | null; address?: string | null },
) {
  const name = l.guest_name?.split(" ")[0] ?? "";
  const stay = l.check_in ? ` for ${l.check_in} to ${l.check_out}` : "";
  const pid = ctx?.propertyId || l.property_id || DEFAULT_PROPERTY_ID;
  const hotelName = ctx?.propertyName || getPropertyDisplayName(pid);
  const phone = (ctx?.phone || (pid === DEFAULT_PROPERTY_ID ? DEFAULT_RECEPTION_PHONE : "")).trim();
  const address = (ctx?.address || "").trim();
  const roomSummary = l.room_type_name?.includes("×")
    ? l.room_type_name
    : `${l.room_type_name ?? "Room"} × ${l.rooms ?? 1}`;
  const party = `${l.adults ?? 1} adult${(l.adults ?? 1) === 1 ? "" : "s"}${
    l.children ? `, ${l.children} child${l.children === 1 ? "" : "ren"}` : ""
  }`;
  const extras = extractLeadExtrasSummary(l);
  const extrasSegment = extras.length > 0 ? ` (${extras.join(" · ")})` : "";
  const locationParts = [
    address ? `${hotelName}, ${address}.` : `${hotelName}, Visakhapatnam.`,
    pid === DEFAULT_PROPERTY_ID ? "Directions: https://maps.google.com/?q=Hotel+Excella+Visakhapatnam ." : null,
    phone ? `Call reception: ${phone}.` : null,
  ].filter(Boolean).join(" ");

  return [
    {
      key: "quote",
      label: "Rate Quote",
      text: `Hello ${name}, thank you for your enquiry at ${hotelName}${stay} for ${party}. ${roomSummary}${extrasSegment}${offer ? `: Special Direct Price ₹${offer.toLocaleString("en-IN")} incl. taxes` : l.estimated_total ? `: ₹${Number(l.estimated_total).toLocaleString("en-IN")} incl. taxes` : ""}. ${l.booking_id ? "Your reservation is recorded; please reply to confirm your arrival." : "Reply to confirm and we will hold your room."}`,
    },
    { key: "location", label: "Location", text: `Hello ${name}, ${locationParts}` },
    { key: "custom", label: "Custom", text: `Hello ${name}, ` },
  ];
}