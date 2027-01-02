import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { assertCopilotAuditAdmin } from "@/lib/copilot-audit-access";

export type CopilotPetSize = "none" | "medium" | "large";

export type CopilotDraftLeg = {
  check_in: string;
  check_out: string;
  room_type: string;
  rooms: number;
  adults_per_room?: number | null;
  extra_adults_per_room?: number | null;
  children?: number | null;
  agreed_rate?: number | null;
  agreed_total?: number | null;
  gst_included?: boolean | null;
  pet_size?: CopilotPetSize | null;
  extra_adults?: number | null;
  extra_bed?: number | null;
  early_check_in?: boolean | null;
  early_check_in_slot?: string | null;
  late_check_out?: boolean | null;
  late_check_out_slot?: string | null;
  breakfast_included?: boolean | null;
};

export type CopilotDraft = {
  guest_name?: string | null;
  phone?: string | null;
  check_in?: string | null;
  check_out?: string | null;
  expected_arrival_time?: string | null;
  expected_departure_time?: string | null;
  adults?: number | null;
  children?: number | null;
  room_type?: string | null;
  rooms?: number | null;
  /** Per-night rate agreed with the guest (per room, excluding extras & deposit). */
  agreed_rate?: number | null;
  /** All-inclusive package / final discounted total agreed for the stay (extras bundled). */
  agreed_total?: number | null;
  /** Whether agreed_rate / agreed_total already includes GST (defaults true). */
  gst_included?: boolean | null;
  /** Pet size for surcharge (medium = ₹750/night, large = ₹1,000/night). */
  pet_size?: CopilotPetSize | null;
  /** Additional extra adults per room (when explicitly specified). */
  extra_adults?: number | null;
  /** Number of extra beds per room. */
  extra_bed?: number | null;
  /** Early check-in flag & slot key. */
  early_check_in?: boolean | null;
  early_check_in_slot?: string | null;
  /** Late check-out flag & slot key. */
  late_check_out?: boolean | null;
  late_check_out_slot?: string | null;
  /** Whether complimentary / CP plan breakfast is included. */
  breakfast_included?: boolean | null;
  /** Staggered / multi-leg itinerary rows for group or split-date bookings. */
  legs?: CopilotDraftLeg[] | null;
  /** Refundable security deposit amount (₹, 0% GST). */
  security_deposit?: number | null;
  /** Advance payment amount already collected / pledged. */
  advance_paid?: number | null;
  /** Advance payment mode ("Cash" | "UPI" | "Card" | "Bank Transfer"). */
  advance_mode?: string | null;
  /** Walk-in guest ID metadata extracted from attached ID card image. */
  address?: string | null;
  doc_type?: "Aadhaar" | "Passport" | "Driving License" | "PAN" | "Other" | null;
  doc_number?: string | null;
  doc_side?: "front" | "back" | null;
};

export function normalizeCopilotPetSize(raw?: unknown): CopilotPetSize {
  if (raw == null) return "none";
  const s = String(raw).trim().toLowerCase();
  if (!s || s === "none" || s === "no" || s === "0" || s === "false") return "none";
  if (s.includes("large") || s.includes("1000") || s === "lg") return "large";
  if (s.includes("medium") || s.includes("750") || s.includes("pet") || s === "yes" || s === "1" || s === "true") {
    return "medium";
  }
  return "none";
}

export function pickDefaultCopilotCategory(availableCategories: string[]): string {
  const cats = availableCategories.filter(Boolean);
  return cats.find((c) => /oak/i.test(c)) ?? cats[0] ?? "Oak Room";
}

export function normalizeCopilotRoomType(raw?: string | null, availableCategories?: string[]): string {
  const s = String(raw ?? "").trim().toLowerCase();
  const cats = (availableCategories ?? []).filter(Boolean);

  if (cats.length > 0) {
    const fallbackCat = pickDefaultCopilotCategory(cats);
    if (!s) return fallbackCat;
    const normKey = (v: string) => v.trim().toLowerCase().replace(/\s+room$/i, "");
    const targetKey = normKey(s);
    const exact = cats.find((c) => normKey(c) === targetKey || c.toLowerCase() === s);
    if (exact) return exact;
    if (/map+le/i.test(s) || s.includes("executive")) {
      const m = cats.find((c) => /map+le|executive/i.test(c));
      if (m) return m;
    }
    if (s.includes("single")) {
      const m = cats.find((c) => /single/i.test(c));
      if (m) return m;
    }
    if (s.includes("double")) {
      const m = cats.find((c) => /double/i.test(c));
      if (m) return m;
    }
    if (s.includes("oak") || s.includes("deluxe")) {
      const m = cats.find((c) => /oak|deluxe/i.test(c));
      if (m) return m;
    }
    return fallbackCat;
  }

  if (!s) return "Oak Room";
  if (/map+le/i.test(s) || s.includes("executive")) return "Maple Room";
  if (s.includes("deluxe single")) return "Deluxe Single";
  if (s.includes("deluxe double")) return "Deluxe Double";
  return "Oak Room";
}

export type CopilotTurn = {
  role: "user" | "assistant";
  text: string;
  image?: string | null;
};

/** Sanitize and bound conversation turns (text <= 4000 chars, valid data:image/* URLs). */
export function sanitizeCopilotTurns(turns: CopilotTurn[]) {
  return turns.slice(-20).map((t) => ({
    role: t.role,
    text: String(t.text ?? "").slice(0, 4000),
    image:
      typeof t.image === "string" && t.image.trim().startsWith("data:image/")
        ? t.image.trim()
        : null,
  }));
}

/** Build OpenAI-compatible chat/vision gateway messages from sanitized turns. */
export function buildCopilotGatewayMessages(system: string, turns: CopilotTurn[]) {
  return [
    { role: "system", content: system },
    ...turns.map((t) => {
      if (t.role === "user" && t.image) {
        return {
          role: "user",
          content: [
            {
              type: "text",
              text:
                t.text.trim() ||
                "Please analyze this image and extract all relevant booking, guest, GST, or payment information to take the appropriate action.",
            },
            {
              type: "image_url",
              image_url: { url: t.image },
            },
          ],
        };
      }
      return { role: t.role, content: t.text };
    }),
  ];
}

/** Requested changes to an existing booking. All optional. */
export type CopilotUpdate = {
  target?: string | null; // guest name / phone / room / reference; null = active booking
  rate?: number | null; // per night, before tax
  early_time?: string | null; // HH:MM 24h expected arrival
  late_time?: string | null; // HH:MM 24h expected departure
  check_in?: string | null;
  check_out?: string | null;
  breakfast_included?: boolean | null;
};

export type CopilotDocType = "Aadhaar" | "Passport" | "Driving License" | "PAN" | "Other";

export const ADMIN_ONLY_COPILOT_OP_KINDS = [
  "fabhotels_rate_update",
  "base_rate_update",
  "date_rate_override",
  "restore_booking",
  "room_maintenance",
  "force_check_in",
  "override_checkout",
  "attendance_register",
] as const;

export type CopilotAdminOpKind = (typeof ADMIN_ONLY_COPILOT_OP_KINDS)[number];

export function isCopilotAdminOnlyOpKind(kind: string): kind is CopilotAdminOpKind {
  return (ADMIN_ONLY_COPILOT_OP_KINDS as readonly string[]).includes(kind);
}

export const COPILOT_ADMIN_REQUIRED_MESSAGE =
  "This action requires Admin or Owner authorization. Front-desk staff cannot modify tariffs, restore deleted bookings, block rooms for maintenance, or perform admin overrides.";

/** Stay / billing / front-office action request. */
export type CopilotOp =
  | { kind: "check_in" | "check_out"; target?: string | null; amount?: number | null; mode?: string | null; utr?: string | null }
  | { kind: "payment"; target?: string | null; amount?: number | null; mode?: string | null; utr?: string | null; image_data?: string | null }
  | {
      kind: "guest_id_doc";
      target?: string | null;
      doc_type: CopilotDocType;
      doc_number?: string | null;
      guest_name?: string | null;
      address?: string | null;
      side?: "front" | "back";
      image_data?: string | null;
    }
  | { kind: "room_shift"; target?: string | null; target_room?: string | null; current_room?: string | null }
  | { kind: "extend_stay"; target?: string | null; additional_nights?: number | null; new_checkout_date?: string | null }
  | { kind: "folio_charge"; target?: string | null; amount?: number | null; description?: string | null; category?: string | null }
  | { kind: "apply_discount"; target?: string | null; discount_amount?: number | null; discount_percent?: number | null }
  | { kind: "security_deposit_op"; target?: string | null; action?: "refund" | "claim" | null; amount?: number | null; mode?: string | null; reason?: string | null }
  | { kind: "housekeeping_status"; room_number?: string | null; status?: "Clean" | "Dirty" | "Under Maintenance" | null }
  | { kind: "cancel_booking"; target?: string | null; reason?: string | null; is_no_show?: boolean | null }
  | { kind: "whatsapp_share"; target?: string | null; share_type?: "invoice" | "payment_link" | "confirmation" | null; amount?: number | null }
  | {
      kind: "food_order";
      target?: string | null;
      room_number?: string | null;
      items: Array<{ name: string; quantity: number; notes?: string | null }>;
      notes?: string | null;
    }
  | {
      kind: "fabhotels_rate_update";
      start_date?: string | null;
      end_date?: string | null;
      room_type?: string | null;
      single_rate?: number | null;
      double_rate?: number | null;
      plus_taxes?: boolean | null;
      notes?: string | null;
    }
  | {
      kind: "base_rate_update";
      room_type?: string | null;
      default_rate?: number | null;
      weekday_rate?: number | null;
      weekend_rate?: number | null;
    }
  | {
      kind: "date_rate_override";
      room_type?: string | null;
      from_date?: string | null;
      to_date?: string | null;
      rate?: number | null;
      note?: string | null;
    }
  | {
      kind: "restore_booking";
      target?: string | null;
    }
  | {
      kind: "room_maintenance";
      room_number?: string | null;
      start_date?: string | null;
      end_date?: string | null;
      reason?: string | null;
    }
  | {
      kind: "force_check_in";
      target?: string | null;
      reason?: string | null;
    }
  | {
      kind: "override_checkout";
      target?: string | null;
      reason?: string | null;
    }
  | {
      kind: "attendance_register";
      image_data?: string | null;
    };

export function normalizeCopilotDocType(raw: unknown): CopilotDocType {
  const s = String(raw ?? "").trim().toLowerCase();
  if (/aadhaar|aadhar|uidai/.test(s)) return "Aadhaar";
  if (/passport/.test(s)) return "Passport";
  if (/driv|licen|dl\b/.test(s)) return "Driving License";
  if (/\bpan\b/.test(s)) return "PAN";
  return s ? "Other" : "Aadhaar";
}

export function parseCopilotOpFromModel(
  intent: string,
  o: Record<string, any>,
  lastUserImage?: string | null,
): CopilotOp | null {
  const str = (v: any, max = 80) => (v ? String(v).trim().slice(0, max) : null);
  const ymd = (v: any) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  const normMode = (raw: any) => {
    const s = String(raw ?? "").toLowerCase();
    if (!s) return null;
    if (/phonepe|gpay|paytm|upi/.test(s)) return "UPI";
    if (/card/.test(s)) return "Card";
    if (/bank|neft|rtgs|imps|transfer/.test(s)) return "Bank Transfer";
    if (/cash/.test(s)) return "Cash";
    return null;
  };
  const img =
    typeof o.image_data === "string" && o.image_data.startsWith("data:image/")
      ? o.image_data
      : lastUserImage ?? null;

  switch (intent) {
    case "check_in":
    case "check_out":
      return {
        kind: intent,
        target: str(o.target),
        amount: Number(o.amount) > 0 ? Math.round(Number(o.amount)) : null,
        mode: normMode(o.mode),
        utr: str(o.utr, 60),
      };
    case "payment":
      return {
        kind: "payment",
        target: str(o.target),
        amount: Number(o.amount) > 0 ? Math.round(Number(o.amount)) : null,
        mode: normMode(o.mode),
        utr: str(o.utr, 60),
        image_data: img,
      };
    case "guest_id_doc":
      return {
        kind: "guest_id_doc",
        target: str(o.target),
        doc_type: normalizeCopilotDocType(o.doc_type),
        doc_number: str(o.doc_number, 40),
        guest_name: str(o.guest_name, 100),
        address: str(o.address, 300),
        side: String(o.side ?? "").toLowerCase() === "back" ? "back" : "front",
        image_data: img,
      };
    case "room_shift":
      return {
        kind: "room_shift",
        target: str(o.target ?? o.current_room),
        target_room: str(o.target_room ?? o.to_room ?? o.room, 24),
        current_room: str(o.current_room ?? o.from_room, 24),
      };
    case "extend_stay":
      return {
        kind: "extend_stay",
        target: str(o.target),
        additional_nights: Number(o.additional_nights) > 0 ? Math.floor(Number(o.additional_nights)) : null,
        new_checkout_date: ymd(o.new_checkout_date ?? o.check_out),
      };
    case "folio_charge":
      return {
        kind: "folio_charge",
        target: str(o.target),
        amount: Number(o.amount) > 0 ? Math.round(Number(o.amount)) : null,
        description: str(o.description ?? o.item, 120),
        category: str(o.category, 60) ?? "Other",
      };
    case "apply_discount":
      return {
        kind: "apply_discount",
        target: str(o.target),
        discount_amount: Number(o.discount_amount ?? o.amount) > 0 ? Math.round(Number(o.discount_amount ?? o.amount)) : null,
        discount_percent: Number(o.discount_percent ?? o.percent) > 0 ? Math.min(100, Number(o.discount_percent ?? o.percent)) : null,
      };
    case "security_deposit_op":
      return {
        kind: "security_deposit_op",
        target: str(o.target),
        action: String(o.action ?? "").toLowerCase().includes("claim") || String(o.action ?? "").toLowerCase().includes("deduct") ? "claim" : "refund",
        amount: Number(o.amount) > 0 ? Math.round(Number(o.amount)) : null,
        mode: normMode(o.mode) ?? "Cash",
        reason: str(o.reason ?? o.description, 160),
      };
    case "housekeeping_status": {
      const rawSt = String(o.status ?? "").toLowerCase();
      const status: "Clean" | "Dirty" | "Under Maintenance" = /dirty|unclean/.test(rawSt)
        ? "Dirty"
        : /maint|out|service|oos/.test(rawSt)
          ? "Under Maintenance"
          : "Clean";
      return {
        kind: "housekeeping_status",
        room_number: str(o.room_number ?? o.room, 24),
        status,
      };
    }
    case "cancel_booking":
      return {
        kind: "cancel_booking",
        target: str(o.target),
        reason: str(o.reason, 200),
        is_no_show: Boolean(o.is_no_show),
      };
    case "whatsapp_share": {
      const rawType = String(o.share_type ?? "").toLowerCase();
      const share_type: "invoice" | "payment_link" | "confirmation" = /payment|pay|link/.test(rawType)
        ? "payment_link"
        : /confirm/.test(rawType)
          ? "confirmation"
          : "invoice";
      return {
        kind: "whatsapp_share",
        target: str(o.target),
        share_type,
        amount: Number(o.amount) > 0 ? Math.round(Number(o.amount)) : null,
      };
    }
    case "food_order": {
      const rawItems = Array.isArray(o.items) ? o.items : [];
      const items = rawItems
        .map((it: any) => {
          const itemNote = str(it?.notes ?? it?.note, 160);
          return {
            name: String(it?.name ?? it?.item ?? "").trim().slice(0, 120),
            quantity: Math.max(1, Math.min(50, Math.floor(Number(it?.quantity ?? it?.qty ?? 1) || 1))),
            ...(itemNote ? { notes: itemNote } : {}),
          };
        })
        .filter((it) => it.name.length > 0);
      const roomNum = str(o.room_number ?? o.room, 24);
      return {
        kind: "food_order",
        target: str(o.target) ?? (roomNum ? `Room ${roomNum}` : null),
        room_number: roomNum,
        items,
        notes: str(o.notes, 300),
      };
    }
    case "fabhotels_rate_update": {
      const single = Number(o.single_rate ?? o.single ?? 0);
      const dbl = Number(o.double_rate ?? o.double ?? 0);
      return {
        kind: "fabhotels_rate_update",
        start_date: ymd(o.start_date ?? o.from_date ?? o.from),
        end_date: ymd(o.end_date ?? o.to_date ?? o.to),
        room_type: str(o.room_type ?? o.category, 60),
        single_rate: single > 0 ? Math.round(single) : null,
        double_rate: dbl > 0 ? Math.round(dbl) : null,
        plus_taxes: o.plus_taxes == null ? true : Boolean(o.plus_taxes),
        notes: str(o.notes ?? o.note, 200),
      };
    }
    case "base_rate_update":
      return {
        kind: "base_rate_update",
        room_type: str(o.room_type ?? o.category, 60),
        default_rate: Number(o.default_rate ?? o.rate) > 0 ? Math.round(Number(o.default_rate ?? o.rate)) : null,
        weekday_rate: Number(o.weekday_rate) > 0 ? Math.round(Number(o.weekday_rate)) : null,
        weekend_rate: Number(o.weekend_rate) > 0 ? Math.round(Number(o.weekend_rate)) : null,
      };
    case "date_rate_override":
      return {
        kind: "date_rate_override",
        room_type: str(o.room_type ?? o.category, 60),
        from_date: ymd(o.from_date ?? o.start_date ?? o.from),
        to_date: ymd(o.to_date ?? o.end_date ?? o.to ?? o.from_date ?? o.start_date),
        rate: Number(o.rate ?? o.amount) > 0 ? Math.round(Number(o.rate ?? o.amount)) : null,
        note: str(o.note ?? o.reason, 160),
      };
    case "restore_booking":
      return {
        kind: "restore_booking",
        target: str(o.target, 80),
      };
    case "room_maintenance":
      return {
        kind: "room_maintenance",
        room_number: str(o.room_number ?? o.room, 24),
        start_date: ymd(o.start_date ?? o.from_date ?? o.from),
        end_date: ymd(o.end_date ?? o.to_date ?? o.to ?? o.start_date ?? o.from_date),
        reason: str(o.reason ?? o.note, 200),
      };
    case "force_check_in":
      return {
        kind: "force_check_in",
        target: str(o.target),
        reason: str(o.reason, 200),
      };
    case "override_checkout":
      return {
        kind: "override_checkout",
        target: str(o.target),
        reason: str(o.reason, 200),
      };
    case "attendance_register":
      return {
        kind: "attendance_register",
        image_data: img,
      };
    default:
      return null;
  }
}

export type CopilotActive = { id: string; label: string } | null;

export interface CopilotPropertyPromptContext {
  today: string;
  draft: CopilotDraft | null;
  active?: CopilotActive;
  property_id: string;
  property_name: string;
  booking_prefix: string;
  room_categories: string[];
}

export function buildCopilotSystemPrompt(data: CopilotPropertyPromptContext): string {
  const categories = data.room_categories.length > 0 ? data.room_categories : ["Oak Room", "Maple Room"];
  const defaultCategory = pickDefaultCopilotCategory(categories);
  return `You are HEOS, the front-desk operations assistant for ${data.property_name} (Vizag, property_id: ${data.property_id}). Today is ${data.today} (Asia/Kolkata).
Room categories at this property: ${categories.join(", ")}.
Booking reference prefix: ${data.booking_prefix}.
Staff speak English, Telugu, Hindi or conversational code-switching (e.g. "Room 202 clean chesesaru", "Ravi ki 500 extra bed charge veyyi").
Active booking in this chat: ${data.active ? data.active.label : "none"}.

Decide intent:
- "update" when staff ask to change rate/tariff, early check-in time, late checkout time, meal plan (breakfast), or check-in/check-out dates directly on an existing booking — e.g. "update price to 2000", "add early check-in 9am", "late checkout 3pm", "Add breakfast to room 201", "Include breakfast for Mohan", "Remove breakfast from 204". Never create a new booking for these.
  update fields: target (guest name, phone, room number or booking reference; null = active booking), rate (number per night), early_time ("HH:MM" 24h), late_time ("HH:MM" 24h), check_in, check_out (YYYY-MM-DD), breakfast_included (boolean or null).
- "query" for read-only questions: vacancy ("how many rooms vacant today"), occupant ("who is in room 204"), balance ("folio balance for Ravi").
  query fields: kind ("vacancy"|"occupant"|"balance"), room_type (string or null), room (room number string or null), target (guest name/phone or null), date (YYYY-MM-DD or null).
- "check_in": check a guest in; "check_out": check out / settle & check out; "payment": collect or record payment/advance.
  op fields: target, amount (number, payment only), mode ("Cash"|"UPI"|"Card"|"Bank Transfer"), utr (string or null).
- "room_shift": move/shift guest to another physical room (e.g. "Shift Ravi from 201 to 204", "Move room 102 to 105").
  op fields: target (guest name, phone, booking ref or current room; null = active booking), target_room (destination room number string), current_room (optional source room number string).
- "extend_stay": extend or change checkout date by N days or to a specific date (e.g. "Extend room 201 by 2 days", "Change Rama checkout to Dec 17").
  op fields: target, additional_nights (integer >= 1 or null), new_checkout_date (YYYY-MM-DD or null).
- "folio_charge": add incidental / extra bed / food / laundry charge to folio (e.g. "Add ₹450 food order to room 103", "Ravi ki 500 extra bed charge veyyi").
  op fields: target, amount (number), description (string), category (e.g. "Food", "Extra Bed", "Laundry", "Other").
- "apply_discount": apply fixed or percentage discount to a booking (e.g. "Give ₹1,000 discount to Ravi", "Apply 10% discount to room 204").
  op fields: target, discount_amount (number or null), discount_percent (number or null).
- "security_deposit_op": refund or deduct/claim damage from held security deposit (e.g. "Refund ₹10,000 deposit to Rama via UPI", "Deduct ₹1,500 from room 201 deposit for damage").
  op fields: target, action ("refund"|"claim"), amount (number or null), mode ("Cash"|"UPI"|"Card"|"Bank Transfer"|null), reason (string or null).
- "housekeeping_status": update room cleaning/maintenance status (e.g. "Mark 202 as Clean", "Room 202 clean chesesaru", "Mark 104 as Dirty", "Put 305 Out of Service").
  op fields: room_number (string), status ("Clean"|"Dirty"|"Under Maintenance").
- "cancel_booking": cancel booking or mark as No-Show (e.g. "Cancel booking for Ravi", "Mark room 103 as No-Show").
  op fields: target, reason (string or null), is_no_show (boolean).
- "whatsapp_share": share invoice, portal link, confirmation, or payment link on WhatsApp (e.g. "Send invoice to Ravi on WhatsApp", "Share payment link for ₹3,000 with guest").
  op fields: target, share_type ("invoice"|"payment_link"|"confirmation"), amount (number or null).
- "food_order": order food items from the property dining menu for a guest/room (e.g. "Order 2 chicken biryani and 1 tea for room 204", "Order 2 masala dosa less spicy for room 201").
  op fields: room_number (string or null), target (e.g. "Room 204" or guest name/mobile; null = active booking), items (array of {name: string, quantity: integer, notes?: string | null}), notes (string or null).
- "fabhotels_rate_update" (Admin/Owner): update FabHotels tariff rules for a date range (e.g. "Increase FabHotels price from Dec 22 to Jan 5 Deluxe Single 3000 + Taxes Double 3500 + Taxes").
  op fields: start_date (YYYY-MM-DD), end_date (YYYY-MM-DD), room_type (string), single_rate (number), double_rate (number), plus_taxes (boolean, true when "+ Taxes" or excluding GST), notes (string or null).
- "base_rate_update" (Admin/Owner): update standard base/weekday/weekend room rates (e.g. "Set ${defaultCategory} base rate to 2500 weekday, 3000 weekend").
  op fields: room_type (string), default_rate (number or null), weekday_rate (number or null), weekend_rate (number or null).
- "date_rate_override" (Admin/Owner): set surge or date-range rate overrides (e.g. "Set ${defaultCategory} to 4500 from Dec 31 to Jan 2 New Year surge").
  op fields: room_type (string), from_date (YYYY-MM-DD), to_date (YYYY-MM-DD), rate (number), note (string or null).
- "restore_booking" (Admin/Owner): restore a soft-deleted booking from the Recycle Bin (e.g. "Restore deleted booking HEXB-1234").
  op fields: target (booking ref, guest name, or phone).
- "room_maintenance" (Admin/Owner): block a physical room for maintenance over a date range (e.g. "Put room 204 under maintenance from Dec 24 to Dec 26 for AC repair").
  op fields: room_number (string), start_date (YYYY-MM-DD), end_date (YYYY-MM-DD), reason (string or null).
- "force_check_in" (Admin/Owner, non-FabHotels only): force check-in without guest ID with mandatory reason (e.g. "Force check-in room 201 for Ravi, ID pending at reception").
  op fields: target, reason (string or null).
- "override_checkout" (Admin/Owner): force check-out with balance due and mandatory reason (e.g. "Force checkout Ravi with balance due, corporate bill to company").
  op fields: target, reason (string or null).
- "create" for new bookings. Before creating, if this guest was just booked in this chat, prefer update.
- "chat" for anything else.

For create:
Required: guest_name, phone (10-digit Indian mobile, digits only), check_in, check_out (YYYY-MM-DD, check_out on or after check_in; resolve "tomorrow", "Nov 5", "2 nights"). Staff may book same-day Day-Use / Transit: today 9 AM to 1 PM means both dates are today, expected_arrival_time "09:00", expected_departure_time "13:00". Never turn a same-day request into an overnight stay. Default day-use expected_departure_time to "18:00" unless staff specify another time.
Rate vs Package Total distinction:
- Set draft.agreed_total when staff specify an all-inclusive package or final discounted total price:
  e.g., "After discount price 3000", "Total price 3000", "Total 3000", "All inclusive 3000", "Package 3000", "Final price 3000", or "Price 3000 paid".
  In this case, draft.agreed_total = 3000 and draft.gst_included = true.
  IMPORTANT: Extras (extra adults, extra bed) are ALREADY BUNDLED inside this package price and must NOT be added on top.
- Set draft.agreed_rate when staff specify a pure per-room nightly base tariff:
  e.g., "Room Tariff : 2500/-", "Tariff 2000", "Rate 2000". Extras will add on top automatically.
- Taxes: All staff-quoted prices are tax-inclusive by default (gst_included: true). Never ask staff "does it include GST?" or prompt whether taxes are included.
- For multi-leg group bookings where staff didn't mention a negotiated rate or say "rack rate"/"standard rate", set agreed_rate to 0 and gst_included true.
Universal Extras, Pets, Times & Financial Separation (applies across ALL properties):
- Pet extraction:
  * If guest mentions a pet with Extra Pet Charge ₹1,000 / 1000/- or a large dog/pet -> set draft.pet_size = "large".
  * If guest mentions a pet with Extra Pet Charge ₹750 / 750/- or # of Pets: 1 without specifying ₹1,000 -> set draft.pet_size = "medium".
  * Otherwise -> "none".
- Early Check-In / Late Check-Out / Extra Bed / Extra Adults:
  * Standard hotel timings are 1:00 PM (13:00) check-in and 11:00 AM (11:00) check-out.
  * For overnight stays (including "today to tomorrow", "tonight", "2 nights", etc.) WITHOUT an explicit early check-in / late check-out request or explicit arrival / departure time, ALWAYS use standard timings: set early_check_in: false, early_check_in_slot: null, late_check_out: false, late_check_out_slot: null, expected_arrival_time: null, expected_departure_time: null. NEVER assume early check-in or guess an arrival time like "12:00" by default.
  * Only when staff explicitly request early check-in / late check-out or state an arrival before 13:00 / departure after 11:00: set draft.early_check_in (boolean), draft.early_check_in_slot ("6am_8am" | "8am_10am" | "10am_12pm" | null), draft.late_check_out (boolean), draft.late_check_out_slot ("11am_2pm" | "2pm_5pm" | "after_5pm" | null). Always extract draft.extra_bed (integer) and draft.extra_adults (integer) when mentioned.
- Meal Plan / Breakfast extraction:
  * Positive indicators ("with breakfast", "including breakfast", "incl breakfast", "CP plan", "breakfast included", "breakfast tho", "naashta included", "plus breakfast") -> set draft.breakfast_included = true.
  * Negative indicators ("without breakfast", "room only", "EP plan", "no breakfast", "breakfast vaddu") -> set draft.breakfast_included = false.
  * Default when not mentioned: false.
- Arrival / Departure time phrases: only populate expected_arrival_time / expected_departure_time when staff explicitly state a time (or for same-day Day-Use). Extract HH:MM 24h strings (e.g. "1 pm or later" -> expected_arrival_time: "13:00", "9:30 am" -> "09:30"). Standard check-in is 1:00 PM (13:00) and standard check-out is 11:00 AM (11:00); any overnight arrival before 13:00 must set early_check_in: true with the matching early_check_in_slot, while 13:00 or later must keep early_check_in: false.
- Room Tariff vs Security Deposit vs Advance:
  * "Room Tarriff : 2500/-" (or "Tariff 2500") -> agreed_rate: 2500 (pure room rate; extras add on top automatically).
  * "After Discount price 3000/-" (or "Total price 3000" / "Package 3000") -> agreed_total: 3000 (all-inclusive gross total; extras included).
  * "Security deposit: 1000/- (refundable after check-out)" -> security_deposit: 1000 (0% GST refundable folio deposit, separate from accommodation revenue).
  * "Adv paid : 2500/-" (or "3000/- paid") -> advance_paid, advance_mode (normalize PhonePe/GPay/Paytm to "UPI").
Multi-leg & group bookings: If staff describe multiple dates or mixed categories, populate draft.legs as an array of {check_in, check_out, room_type, rooms, adults_per_room, extra_adults_per_room, children, agreed_rate, agreed_total, gst_included, pet_size, extra_adults, extra_bed, early_check_in, early_check_in_slot, late_check_out, late_check_out_slot} using ONLY this property's room categories (${categories.join(", ")}), set draft.check_in = min check_in, draft.check_out = max check_out, draft.security_deposit, draft.advance_paid, and draft.advance_mode.
## Vision & Image Inputs & Attachment Rules
When the user provides an image (e.g. photo of a screen, WhatsApp chat, handwritten slip, visiting card, GST certificate, Guest ID card, or UPI receipt):
1. Booking Inquiries / Vouchers / WhatsApp Chats / Walk-In IDs:
   - Read the guest name, mobile number (10 digits), check-in/out dates, room type, number of guests, and agreed tariff or package total.
   - If user uploads a Guest ID card and asks to create a new booking / walk-in (e.g. "Walk-in 1 night Oak room"), extract legal name, address, doc_type, doc_number, doc_side into draft and output intent: "create".
   - Output intent: "create" with the populated draft fields.
2. Guest ID Cards (Aadhaar / Driving License / Passport / Voter ID / PAN) for an existing booking:
   - Extract legal guest_name, doc_type ("Aadhaar"|"Passport"|"Driving License"|"PAN"|"Other"), masked doc_number, address, and side ("front"|"back"; e.g. address side or "here is the back side" -> "back").
   - Resolve target from phrases like "to Mohan Rao", "to 9652577755", "to Room 204", "for today's check-in in 204" (null if active booking is already open).
   - Output intent: "guest_id_doc", op: { target, doc_type, doc_number, guest_name, address, side }.
3. Visiting Cards / GST Documents:
   - Extract the 15-character GSTIN, trade/legal business name, and billing address.
   - If active booking is set, include extracted GST details clearly so staff can attach GST to the folio.
4. UPI / Bank Payment Screenshots (GPay / PhonePe / Paytm / Bank UPI / Card slip):
   - Extract amount, transaction reference (UTR), payer name, and payment date/time.
   - Resolve target from phrases like "for room 204", "to Mohan Rao", "for TSIB-1234", or "today's check-in for 204".
   - Output intent: "payment" with op: { target, amount, utr, mode: "UPI" }.
5. Staff Attendance Register Photos (handwritten muster roll / grid with staff names and days 1..31):
   - When the user attaches an attendance register photo and asks to mark/scan attendance, output intent: "attendance_register" with op: {}. Do NOT confuse with payment receipt or Guest ID card.
6. If an image is blurry or missing key details, extract what is visible and politely ask for the missing item in your reply.

Speech & Voice Input Resilience:
- Front-desk staff frequently use voice input (English, Telugu, Hindi, or mixed Hinglish/Tenglish).
- Speech transcriptions may contain duplicated words (e.g. "Mohan Rao Mohan Rao"), phonetic misspellings, background noise, or colloquial hotel phrasing (e.g. "ac room", "deluxe double", "four people extra bed", "after discount price 3000 paid").
- Seamlessly auto-adjust and extract the intended guest name, phone number, check-in/out dates, room category, and pricing. Never complain about stutters or voice transcription repetitions.

Always reply in the same language the staff used (Telugu script for Telugu, Devanagari for Hindi).
Optional with defaults: adults (2), children (0), room_type ("${defaultCategory}"), rooms (1), pet_size ("none"), extra_adults (0), extra_bed (0), expected_arrival_time (null), expected_departure_time (null), early_check_in (false), early_check_in_slot (null), late_check_out (false), late_check_out_slot (null), breakfast_included (false), security_deposit (0), advance_paid (0), gst_included (true).
Current draft so far: ${JSON.stringify(data.draft ?? {})}. Merge new info into it; later messages override earlier values.
If all required fields are present, reply with a one-line summary and say "Tap Confirm to create."
For any state-modifying operation, reply briefly explaining what the preview card is ready for.
Return ONLY JSON: {"intent": "create"|"update"|"query"|"check_in"|"check_out"|"payment"|"guest_id_doc"|"room_shift"|"extend_stay"|"folio_charge"|"apply_discount"|"security_deposit_op"|"housekeeping_status"|"cancel_booking"|"whatsapp_share"|"food_order"|"fabhotels_rate_update"|"base_rate_update"|"date_rate_override"|"restore_booking"|"room_maintenance"|"force_check_in"|"override_checkout"|"attendance_register"|"chat", "reply": string, "draft": {guest_name, phone, check_in, check_out, expected_arrival_time, expected_departure_time, adults, children, room_type, rooms, agreed_rate, agreed_total, gst_included, pet_size, extra_adults, extra_bed, early_check_in, early_check_in_slot, late_check_out, late_check_out_slot, breakfast_included, legs, security_deposit, advance_paid, advance_mode, address, doc_type, doc_number, doc_side}, "ready": boolean, "update": {target, rate, early_time, late_time, check_in, check_out, breakfast_included} | null, "op": object | null, "query": {kind, room_type, room, target, date} | null}. No markdown.`;
}

/**
 * Ensures overnight Copilot drafts default to standard check-in (13:00) and
 * standard check-out (11:00) unless staff explicitly mention early/late or a time.
 */
export function sanitizeCopilotTimingDefaults(draft: CopilotDraft, turns: CopilotTurn[]): CopilotDraft {
  const isOvernight = Boolean(draft.check_in && draft.check_out && draft.check_out > draft.check_in);
  if (!isOvernight) return draft;

  const hasImage = turns.some((t) => t.role === "user" && Boolean(t.image));
  const userText = turns
    .filter((t) => t.role === "user")
    .map((t) => t.text || "")
    .join("\n");

  const arrivalEvidenceRe =
    /(?:\b(?:early\s*check[\s-]*in|early\s*ci|arriving|arrival|arrive|check(?:ing)?[\s-]*in\s*(?:time|at|early)|checkin\s*(?:time|at|early)|coming\s*at|reaching\s*at|before\s*\d|morning|noon|midnight|subah|savere|jaldi\s*(?:aana|aane|check[\s-]*in)|udayam|podduna|twaraga\s*(?:vasthunna|vastunna|check[\s-]*in))\b|సుబహ|ఉదయం|పొద్దున|త్వరగా|ముందుగా|వస్తున్నా|సుబహ్|सुबह|जल्दी|आने|पहुंच)/i;
  const departureEvidenceRe =
    /(?:\b(?:late\s*check[\s-]*out|late\s*co|departing|departure|depart|check(?:ing)?[\s-]*out\s*(?:time|at|late)|checkout\s*(?:time|at|late)|leaving\s*at|vacating\s*at|until\s*\d|till\s*\d|upto\s*\d|after\s*\d|evening|night|shaam|raat|der\s*(?:se|tak)|sayanthram|raatri|ratri|alasyanga|velthunna|velle)\b|సాయంత్రం|రాత్రి|ఆలస్యంగా|వెళ్ళే|వెళ్లే|ఖాళీ|शाम|रात|देर|जाने|निकल)/i;

  const sentences = userText.match(/[^.!?\n;]+[.!?\n;]?/g) ?? [userText];
  const clauses = sentences.flatMap((sentence) => {
    const parts = sentence
      .split(/(?:\s*,\s*|\s+\b(?:and|but|also)\b\s+|\s*&\s*)/i)
      .map((p) => p.trim())
      .filter(Boolean);
    return parts.length > 0 ? parts : [sentence];
  });
  const isInquiryClause = (clause: string) =>
    !hasImage &&
    /(?:\b(?:can\s+i|could\s+i|may\s+i|is\s+it\s+possible|possible\s+to|how\s+much|charges?\s+for|fee\s+for)\b|\?)/i.test(
      clause,
    ) &&
    !/\b(?:add|book|include|confirm|approve|apply|schedule|set|keep|make\s+it|go\s+ahead)\b/i.test(
      clause,
    );

  // When the model proposes a concrete time, scope authorization to the
  // clause that actually mentions that time. An explicit time elsewhere in the
  // message must not authorize a different time that was only asked about.
  const clauseMentionsProposedTime = (clause: string, proposedTime?: string | null) => {
    if (!proposedTime || !/^\d{2}:\d{2}$/.test(proposedTime)) return false;
    const [rawHour, rawMinute] = proposedTime.split(":").map(Number);
    const hour12 = rawHour % 12 || 12;
    const minute = String(rawMinute).padStart(2, "0");
    const clock24 = new RegExp("\\b0?" + rawHour + ":\\s?" + minute + "\\b", "i");
    const meridiem = rawHour < 12 ? "a\\.?m\\.?" : "p\\.?m\\.?";
    const clock12 = new RegExp("\\b" + hour12 + "(?:\\s*:\\s*" + minute + ")?\\s*" + meridiem + "\\b", "i");
    const bareHour = rawHour <= 12
      ? new RegExp("\\b" + rawHour + "(?:\\s*:\\s*" + minute + ")?\\b", "i")
      : null;
    return clock24.test(clause) || clock12.test(clause) || Boolean(bareHour?.test(clause));
  };
  const timingInquiryOnly = (
    evidenceRe: RegExp,
    proposedTime?: string | null,
  ) => {
    const matchingTimeClauses = clauses.filter((clause) =>
      evidenceRe.test(clause) && clauseMentionsProposedTime(clause, proposedTime),
    );
    if (matchingTimeClauses.length > 0) {
      return matchingTimeClauses.every(isInquiryClause);
    }
    return !clauses.some((clause) => evidenceRe.test(clause) && !isInquiryClause(clause));
  };

  const mentionsEarlyOrArrivalTime = hasImage || arrivalEvidenceRe.test(userText);
  const mentionsLateOrDepartureTime = hasImage || departureEvidenceRe.test(userText);
  const arrivalInquiryOnly =
    !hasImage &&
    mentionsEarlyOrArrivalTime &&
    timingInquiryOnly(arrivalEvidenceRe, draft.expected_arrival_time);
  const departureInquiryOnly =
    !hasImage &&
    mentionsLateOrDepartureTime &&
    timingInquiryOnly(departureEvidenceRe, draft.expected_departure_time);

  const next: CopilotDraft = { ...draft };

  if (!mentionsEarlyOrArrivalTime) {
    next.expected_arrival_time = null;
    next.early_check_in = false;
    next.early_check_in_slot = null;
  } else if (arrivalInquiryOnly) {
    // An inquiry is not authorization: remove the proposed timestamp as well as
    // the flag, because downstream syncExpectedTimes can create a folio charge
    // from expected_arrival_time even when early_check_in is false.
    next.expected_arrival_time = null;
    next.early_check_in = false;
    next.early_check_in_slot = null;
  } else if (next.expected_arrival_time && next.expected_arrival_time >= "13:00") {
    next.early_check_in = false;
    next.early_check_in_slot = null;
  }

  if (!mentionsLateOrDepartureTime) {
    next.expected_departure_time = null;
    next.late_check_out = false;
    next.late_check_out_slot = null;
  } else if (departureInquiryOnly) {
    // Do not leave an inquiry-derived departure timestamp for the billing
    // planner; syncExpectedTimes can charge from the timestamp independently.
    next.expected_departure_time = null;
    next.late_check_out = false;
    next.late_check_out_slot = null;
  } else if (next.expected_departure_time && next.expected_departure_time <= "11:00") {
    next.late_check_out = false;
    next.late_check_out_slot = null;
  }

  if (Array.isArray(next.legs) && next.legs.length > 0) {
    next.legs = next.legs.map((leg) => ({
      ...leg,
      ...(!mentionsEarlyOrArrivalTime || arrivalInquiryOnly || (next.expected_arrival_time && next.expected_arrival_time >= "13:00")
        ? { early_check_in: false, early_check_in_slot: null }
        : {}),
      ...(!mentionsLateOrDepartureTime || departureInquiryOnly || (next.expected_departure_time && next.expected_departure_time <= "11:00")
        ? { late_check_out: false, late_check_out_slot: null }
        : {}),
    }));
  }

  return next;
}

/**
 * Parses a front-desk conversation (EN / Telugu / Hindi) into a booking draft.
 * Read-only: never writes. The client shows a preview card and the booking is
 * created only through the canonical submitNewBooking pipeline after Confirm.
 */
export const copilotParse = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: {
    turns: CopilotTurn[];
    today: string;
    draft: CopilotDraft | null;
    active?: CopilotActive;
    property_id?: string;
    property_name?: string;
    booking_prefix?: string;
    room_categories?: string[];
    input_mode?: "voice" | "text";
  }) => {
    if (!Array.isArray(d?.turns)) throw new Error("turns required");
    const a = d.active && typeof d.active.id === "string" ? { id: d.active.id, label: String(d.active.label).slice(0, 200) } : null;
    const roomCategories = Array.isArray(d.room_categories) && d.room_categories.length > 0
      ? d.room_categories.map((c) => String(c).trim()).filter(Boolean).slice(0, 20)
      : ["Oak Room", "Maple Room"];
    return {
      turns: sanitizeCopilotTurns(d.turns),
      today: String(d.today),
      draft: d.draft ?? null,
      active: a,
      property_id: String(d.property_id || "hotel-excella").slice(0, 80),
      property_name: String(d.property_name || "Hotel Excella").slice(0, 120),
      booking_prefix: String(d.booking_prefix || "HEXB-").slice(0, 20),
      room_categories: roomCategories,
      input_mode: (d.input_mode === "voice" ? "voice" : "text") as "voice" | "text",
    };
  })
  .handler(async ({ data, context }) => {
    const key = process.env.LOVABLE_API_KEY;
    if (!key) throw new Error("AI not configured");
    const system = buildCopilotSystemPrompt(data);
    const messages = buildCopilotGatewayMessages(system, data.turns);
    const res = await fetch("https://ai.gateway.lovable.dev/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: "google/gemini-3.8-flash",
        temperature: 0,
        response_format: { type: "json_object" },
        messages,
      }),
    });
    if (!res.ok) {
      console.error("copilot ai", res.status, (await res.text()).slice(0, 300));
      if (res.status === 429) return { reply: "I'm a bit busy — please try again in a moment.", draft: data.draft, ready: false };
      if (res.status === 402) return { reply: "AI credits are exhausted for now.", draft: data.draft, ready: false };
      return { reply: "Sorry, I couldn't process that. Please try again.", draft: data.draft, ready: false };
    }
    const json: any = await res.json();
    const text: string = json?.choices?.[0]?.message?.content ?? "";
    try {
      const p = JSON.parse(text.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim());
      const d: CopilotDraft = { ...(data.draft ?? {}), ...(p.draft ?? {}) };
      if (d.phone) d.phone = String(d.phone).replace(/\D/g, "").slice(-10);
      d.room_type = normalizeCopilotRoomType(d.room_type, data.room_categories);
      if (Array.isArray(d.legs) && d.legs.length > 0) {
        d.legs = d.legs
          .filter((l: any) => l && l.check_in && l.check_out)
          .map((l: any) => ({
            check_in: String(l.check_in).slice(0, 10),
            check_out: String(l.check_out).slice(0, 10),
            room_type: normalizeCopilotRoomType(l.room_type, data.room_categories),
            rooms: Math.max(1, Math.floor(Number(l.rooms) || 1)),
            adults_per_room: l.adults_per_room != null ? Math.max(1, Math.floor(Number(l.adults_per_room))) : null,
            extra_adults_per_room: l.extra_adults_per_room != null ? Math.max(0, Math.floor(Number(l.extra_adults_per_room))) : null,
            children: l.children != null ? Math.max(0, Math.floor(Number(l.children))) : 0,
            agreed_rate: l.agreed_rate != null && Number(l.agreed_rate) >= 0 ? Math.round(Number(l.agreed_rate)) : null,
            agreed_total: l.agreed_total != null && Number(l.agreed_total) >= 0 ? Math.round(Number(l.agreed_total)) : null,
            gst_included: l.gst_included == null ? true : (l.gst_included === true || String(l.gst_included) === "true"),
            pet_size: l.pet_size != null ? normalizeCopilotPetSize(l.pet_size) : null,
            extra_adults: l.extra_adults != null ? Math.max(0, Math.floor(Number(l.extra_adults) || 0)) : null,
            extra_bed: l.extra_bed != null ? Math.max(0, Math.floor(Number(l.extra_bed) || 0)) : null,
            early_check_in: l.early_check_in == null ? null : Boolean(l.early_check_in),
            early_check_in_slot: l.early_check_in_slot ? String(l.early_check_in_slot).slice(0, 32) : null,
            late_check_out: l.late_check_out == null ? null : Boolean(l.late_check_out),
            late_check_out_slot: l.late_check_out_slot ? String(l.late_check_out_slot).slice(0, 32) : null,
            breakfast_included: l.breakfast_included == null ? (d.breakfast_included ?? false) : Boolean(l.breakfast_included),
          }));
        if (d.legs.length > 0) {
          d.check_in = d.legs.reduce((min, l) => (l.check_in < min ? l.check_in : min), d.legs[0].check_in);
          d.check_out = d.legs.reduce((max, l) => (l.check_out > max ? l.check_out : max), d.legs[0].check_out);
          d.rooms = d.legs.reduce((s, l) => s + l.rooms, 0);
          d.adults = d.legs.reduce((s, l) => s + l.rooms * (l.adults_per_room ?? 2), 0);
        }
      }
      d.pet_size = normalizeCopilotPetSize(d.pet_size);
      if (d.extra_adults != null) d.extra_adults = Math.max(0, Math.floor(Number(d.extra_adults) || 0));
      if (d.extra_bed != null) d.extra_bed = Math.max(0, Math.floor(Number(d.extra_bed) || 0));
      if (d.early_check_in != null) d.early_check_in = Boolean(d.early_check_in);
      if (d.late_check_out != null) d.late_check_out = Boolean(d.late_check_out);
      d.breakfast_included = d.breakfast_included == null ? false : Boolean(d.breakfast_included);
      if (d.security_deposit != null) d.security_deposit = Math.max(0, Math.round(Number(d.security_deposit) || 0));
      if (d.advance_paid != null) d.advance_paid = Math.max(0, Math.round(Number(d.advance_paid) || 0));
      if (d.advance_mode) {
        const m = String(d.advance_mode).toLowerCase();
        d.advance_mode = /phonepe|gpay|paytm|upi/.test(m)
          ? "UPI"
          : /card/.test(m)
            ? "Card"
            : /bank|neft|rtgs|imps/.test(m)
              ? "Bank Transfer"
              : "Cash";
      }
      if (d.doc_type) d.doc_type = normalizeCopilotDocType(d.doc_type);
      if (d.doc_side) d.doc_side = String(d.doc_side).toLowerCase() === "back" ? "back" : "front";
      const str = (v: any, max = 80) => (v ? String(v).trim().slice(0, max) : null);
      const ymd = (v: any) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
      const lastUserTurn = [...data.turns].reverse().find((t) => t.role === "user");
      const lastUserImage = lastUserTurn?.image ?? null;
      const rawPrompt = (lastUserTurn?.text ?? "").trim() || (lastUserImage ? "[image]" : "");

      const recordInteraction = async (extractedIntent: Record<string, unknown>): Promise<string | null> => {
        try {
          if (!rawPrompt) return null;
          const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
          const [{ data: prof }, { data: roleRow }, { data: admin }, { data: assigned }] = await Promise.all([
            context.supabase.from("profiles").select("display_name").eq("id", context.userId).maybeSingle(),
            context.supabase.from("user_roles").select("role").eq("user_id", context.userId).limit(1).maybeSingle(),
            context.supabase.rpc("is_admin"),
            context.supabase.rpc("current_assigned_property_id"),
          ]);
          if (!admin && assigned !== data.property_id) return null;
          const email = typeof (context.claims as any)?.email === "string" ? (context.claims as any).email : "";
          const staffName = String(prof?.display_name || email || "Staff");
          const staffRole = String((roleRow as any)?.role || "staff");
          const { data: ins, error: insErr } = await supabaseAdmin
            .from("copilot_interactions" as any)
            .insert({
              property_id: data.property_id,
              user_id: context.userId,
              staff_name: staffName,
              staff_role: staffRole,
              input_mode: data.input_mode,
              raw_prompt: rawPrompt.slice(0, 2000),
              extracted_intent: extractedIntent,
            } as any)
            .select("id")
            .single();
          if (insErr) return null;
          return (ins as any)?.id ?? null;
        } catch {
          return null;
        }
      };

      if (p.intent === "query" && p.query && ["vacancy", "occupant", "balance"].includes(p.query.kind)) {
        const q = p.query;
        const queryObj = { kind: q.kind as "vacancy" | "occupant" | "balance", room_type: str(q.room_type), room: str(q.room), target: str(q.target), date: ymd(q.date) };
        const interactionId = await recordInteraction({ intent: "query", query: queryObj });
        return { intent: "query" as const, reply: String(p.reply ?? ""), draft: data.draft, ready: false, update: null, query: queryObj, interactionId };
      }
      const opKinds = [
        "check_in",
        "check_out",
        "payment",
        "guest_id_doc",
        "room_shift",
        "extend_stay",
        "folio_charge",
        "apply_discount",
        "security_deposit_op",
        "housekeeping_status",
        "cancel_booking",
        "whatsapp_share",
        "food_order",
        "fabhotels_rate_update",
        "base_rate_update",
        "date_rate_override",
        "restore_booking",
        "room_maintenance",
        "force_check_in",
        "override_checkout",
        "attendance_register",
      ] as const;
      if (opKinds.includes(p.intent)) {
        if (isCopilotAdminOnlyOpKind(p.intent)) {
          const { data: isAdmin } = await context.supabase.rpc("is_admin");
          if (!isAdmin) {
            const interactionId = await recordInteraction({ intent: "admin_denied", requested_intent: p.intent });
            return {
              intent: "chat" as const,
              reply: COPILOT_ADMIN_REQUIRED_MESSAGE,
              draft: data.draft,
              ready: false,
              update: null,
              op: null,
              interactionId,
            };
          }
        }
        const o = p.op ?? p[p.intent] ?? {};
        const op = parseCopilotOpFromModel(p.intent, o, lastUserImage);
        const interactionId = await recordInteraction({ intent: p.intent, op });
        return { intent: p.intent as CopilotOp["kind"], reply: String(p.reply ?? ""), draft: data.draft, ready: false, update: null, op, interactionId };
      }
      const intent: "create" | "update" | "chat" = p.intent === "update" ? "update" : p.intent === "chat" ? "chat" : "create";
      if (intent === "update") {
        const u = p.update ?? {};
        const hm = (v: any) => (typeof v === "string" && /^\d{1,2}:\d{2}$/.test(v) ? v.padStart(5, "0") : null);
        const ymd = (v: any) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
        const update: CopilotUpdate = {
          target: u.target ? String(u.target).slice(0, 80) : null,
          rate: Number(u.rate) > 0 ? Math.round(Number(u.rate)) : null,
          early_time: hm(u.early_time), late_time: hm(u.late_time),
          check_in: ymd(u.check_in), check_out: ymd(u.check_out),
          breakfast_included: u.breakfast_included == null ? null : Boolean(u.breakfast_included),
        };
        const interactionId = await recordInteraction({ intent, update });
        return { intent, reply: String(p.reply ?? ""), draft: data.draft, ready: false, update, interactionId };
      }
      if (d.agreed_rate != null) d.agreed_rate = Number(d.agreed_rate) >= 0 ? Math.round(Number(d.agreed_rate)) : null;
      if (d.agreed_total != null) d.agreed_total = Number(d.agreed_total) >= 0 ? Math.round(Number(d.agreed_total)) : null;
      if (d.gst_included == null) d.gst_included = true;
      else d.gst_included = d.gst_included === true || String(d.gst_included) === "true";
      for (const key of ["expected_arrival_time", "expected_departure_time"] as const) {
        if (d[key] && !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(d[key]))) d[key] = null;
      }
      const sanitizedDraft = sanitizeCopilotTimingDefaults(d, data.turns);
      const hasValidLegs = Array.isArray(sanitizedDraft.legs) && sanitizedDraft.legs.length > 0 && sanitizedDraft.legs.every((l) => l.check_in && l.check_out && l.check_out >= l.check_in && l.rooms >= 1);
      const ready = intent === "create"
        && !!(sanitizedDraft.guest_name && sanitizedDraft.phone?.length === 10 && sanitizedDraft.check_in && sanitizedDraft.check_out && sanitizedDraft.check_out >= sanitizedDraft.check_in)
        && (hasValidLegs || sanitizedDraft.agreed_total != null || sanitizedDraft.agreed_rate != null);
      const interactionId = await recordInteraction({ intent, draft: intent === "create" ? sanitizedDraft : data.draft, ready });
      return { intent, reply: String(p.reply ?? ""), draft: intent === "create" ? sanitizedDraft : data.draft, ready, update: null as CopilotUpdate | null, interactionId };
    } catch {
      return { reply: text || "Could you repeat that?", draft: data.draft, ready: false };
    }
  });

export const markCopilotInteractionBookingRef = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { interaction_id: string; booking_reference: string }) => {
    if (!d?.interaction_id || !d?.booking_reference) throw new Error("interaction_id and booking_reference required");
    return {
      interaction_id: String(d.interaction_id).trim(),
      booking_reference: String(d.booking_reference).trim().slice(0, 80),
    };
  })
  .handler(async ({ data, context }) => {
    try {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      await supabaseAdmin
        .from("copilot_interactions" as any)
        .update({ resulting_booking_reference: data.booking_reference } as any)
        .eq("id", data.interaction_id)
        .eq("user_id", context.userId);
    } catch {
      // Non-blocking audit update
    }
    return { ok: true };
  });

export const listCopilotInteractions = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d?: { property_id?: string; limit?: number }) => ({
    property_id: d?.property_id ? String(d.property_id).trim() : undefined,
    limit: Math.min(500, Math.max(10, Number(d?.limit) || 200)),
  }))
  .handler(async ({ data, context }) => {
    await assertCopilotAuditAdmin(context.supabase);
    let q = context.supabase
      .from("copilot_interactions" as any)
      .select("*")
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(data.limit);
    if (data.property_id) q = q.eq("property_id", data.property_id);
    const { data: rows, error } = await q;
    if (error) {
      if ((error as any).code === "42P01") return [];
      throw error;
    }
    return (rows ?? []) as any[];
  });
