import { emptyLine, type LineItem } from "@/components/line-items-editor";
import { allocateGuestsToLines } from "@/lib/guest-allocation";
import {
  roomTypes,
  type EarlyCheckInSlot,
  type LateCheckOutSlot,
} from "@/lib/mock-data";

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