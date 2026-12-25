import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  computeSlaDueAt,
  formatSlaCountdown,
  getGuestServiceItem,
  GUEST_SERVICE_CATALOG,
  parseRoomGuideNotes,
  type RoomGuideNotes,
} from "@/lib/guest-service-desk";

export type ConciergeIntent =
  | "service_request"
  | "room_guide_question"
  | "status_query"
  | "food_menu"
  | "human_handoff"
  | "unknown";

export interface ParsedConciergeResult {
  intent: ConciergeIntent;
  itemKey: string | null;
  quantity: number;
  note: string | null;
  detectedLang: "en-IN" | "te-IN" | "hi-IN";
  confidence: number;
  reply: string;
}

export function normalizeConciergeQuantity(raw: unknown): number {
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(10, n);
}

export function answerFromRoomGuide(
  question: string,
  guide: RoomGuideNotes,
  receptionPhone?: string | null,
): string {
  const q = question.toLowerCase();
  const parts: string[] = [];
  if (/wi-?fi|internet|password|network|వైఫై|వైఫై|पासवर्ड|वाईफाई/.test(q)) {
    if (guide.wifi_ssid || guide.wifi_password) {
      parts.push(
        `Wi-Fi Network: ${guide.wifi_ssid || "Hotel Wi-Fi"}${guide.wifi_password ? ` · Password: ${guide.wifi_password}` : ""}`,
      );
    }
  }
  if (/tv|hdmi|remote|channel|టీవీ|टीवी/.test(q)) {
    if (guide.tv_instructions) parts.push(`TV: ${guide.tv_instructions}`);
  }
  if (/ac|air\s*cond|cool|thermostat|ఏసీ|एसी/.test(q)) {
    if (guide.ac_notes) parts.push(`AC: ${guide.ac_notes}`);
  }
  if (/hot\s*water|geyser|heater|గీజర్|गीजर|गरम पानी/.test(q)) {
    if (guide.hot_water) parts.push(`Hot Water: ${guide.hot_water}`);
  }
  if (/check\s*-?out|checkout|timing|leave|చెక్.?అవుట్|चेकआउट/.test(q)) {
    if (guide.checkout_note) parts.push(`Check-out: ${guide.checkout_note}`);
  }
  if (parts.length > 0) return parts.join("\n");
  const phoneHint = receptionPhone ? ` (${receptionPhone})` : "";
  return `I don't have that detail in this room's guide yet. Please contact Reception${phoneHint} and our team will help right away.`;
}

function extractSpokenQuantity(text: string): number {
  const numMatch = text.match(/\b(\d{1,2})\b/);
  if (numMatch) return normalizeConciergeQuantity(numMatch[1]);
  const lower = text.toLowerCase();
  if (/\b(two|rendu|do|दो|రెండు)\b/.test(lower)) return 2;
  if (/\b(three|moodu|teen|तीन|మూడు)\b/.test(lower)) return 3;
  if (/\b(four|nalugu|char|चार|నాలుగు)\b/.test(lower)) return 4;
  if (/\b(five|aidu|paanch|पांच|ఐదు)\b/.test(lower)) return 5;
  return 1;
}

export function fallbackParseGuestIntent(
  rawText: string,
  guide: RoomGuideNotes,
  preferredLang: "en-IN" | "te-IN" | "hi-IN" = "en-IN",
  receptionPhone?: string | null,
): ParsedConciergeResult {
  const text = String(rawText || "").trim();
  const q = text.toLowerCase();
  const detectedLang: "en-IN" | "te-IN" | "hi-IN" = /[\u0C00-\u0C7F]|\b(kavali|rendu|neellu|ikkada|ekkada)\b/i.test(text)
    ? "te-IN"
    : /[\u0900-\u097F]|\b(chahiye|nahi|kahan|pani|garam|karo|bhejo)\b/i.test(text)
      ? "hi-IN"
      : preferredLang;

  if (!text || text.length < 2) {
    return {
      intent: "unknown",
      itemKey: null,
      quantity: 1,
      note: null,
      detectedLang,
      confidence: 0,
      reply: "Could you please share what you need for your room?",
    };
  }

  if (/\b(food|menu|eat|order food|breakfast|lunch|dinner|tea|coffee|snacks|biryani|tiffin|bhojanam|khana|chai|nashta)\b|కాఫీ|టీ|టిఫిన్|భోజనం|खाना|चाय|कॉफी|नाश्ता|मेन्यू/i.test(text)) {
    return {
      intent: "food_menu",
      itemKey: null,
      quantity: 1,
      note: null,
      detectedLang,
      confidence: 0.92,
      reply: "You can browse our live kitchen menu and order directly to your room using the menu button below.",
    };
  }

  if (/\b(reception|front desk|human|manager|call me|callback|talk to someone)\b|రిసెప్షన్|रिसेप्शन/.test(q)) {
    return {
      intent: "human_handoff",
      itemKey: null,
      quantity: 1,
      note: null,
      detectedLang,
      confidence: 0.92,
      reply: `Please tap Call Reception${receptionPhone ? ` (${receptionPhone})` : ""} or tap any quick service option below and our front desk will assist you right away.`,
    };
  }

  if (/\b(status|where is|where are|when will|eta|kahan|ekkada)\b|ఎక్కడ|कहाँ/.test(q)) {
    return {
      intent: "status_query",
      itemKey: null,
      quantity: 1,
      note: null,
      detectedLang,
      confidence: 0.88,
      reply: "Checking your active room requests…",
    };
  }

  if (
    (/\b(password|how to|instructions|timing|check\s*-?out|wifi password)\b|పాస్.?వర్డ్|पासवर्ड/.test(q) &&
      !/\b(late\s*check\s*-?out|ready\s*to\s*check\s*-?out|checking\s*out|vacating|extend\s*stay|extra\s*hours)\b/.test(q)) ||
    (/\b(wifi|wi-fi)\b/.test(q) && !/\b(not working|issue|slow|broken|problem|help|down)\b/.test(q))
  ) {
    return {
      intent: "room_guide_question",
      itemKey: null,
      quantity: 1,
      note: null,
      detectedLang,
      confidence: 0.9,
      reply: answerFromRoomGuide(text, guide, receptionPhone),
    };
  }

  const qty = extractSpokenQuantity(text);
  const rules: { pattern: RegExp; key: string }[] = [
    { pattern: /\b(water|bottle|bottles|neellu|pani)\b|నీళ్లు|నీళ్ళు|पानी/.test(q) ? /.*/ : /(?!)/, key: "water_bottles" },
    { pattern: /\b(towel|towels|tauliya|napkin)\b|టవల్|तौलिया/.test(q) ? /.*/ : /(?!)/, key: "extra_towels" },
    { pattern: /\b(dental|toothbrush|toothpaste|soap|shampoo|toiletries|kit)\b/.test(q) ? /.*/ : /(?!)/, key: "dental_kit" },
    { pattern: /\b(clean|cleaning|housekeeping|sweep|mop|safai)\b|सफाई|శుభ్రం/.test(q) ? /.*/ : /(?!)/, key: "room_cleaning" },
    { pattern: /\b(ac|a\/c|air\s*cond|cooling|thanda|cool)\b|ఏసీ|एसी/.test(q) ? /.*/ : /(?!)/, key: "ac_issue" },
    { pattern: /\b(tv|remote|hdmi|wifi|wi-fi|internet|network)\b|టీవీ|टीवी/.test(q) ? /.*/ : /(?!)/, key: "tv_wifi" },
    { pattern: /\b(geyser|hot water|plumbing|tap|leak|flush|bathroom|drain|garam pani)\b|గీజర్|गीजर/.test(q) ? /.*/ : /(?!)/, key: "plumbing_geyser" },
    { pattern: /\b(light|lights|switch|socket|power|fan|bulb|electric)\b/.test(q) ? /.*/ : /(?!)/, key: "electrical" },
  ];

  // Re-evaluate directly against clean regexes
  const directRules: [RegExp, string][] = [
    [/\b(water|bottle|bottles|neellu|pani)\b|నీళ్లు|నీళ్ళు|पानी/i, "water_bottles"],
    [/\b(towel|towels|tauliya|napkin)\b|టవల్|तौलिया/i, "extra_towels"],
    [/\b(dental|toothbrush|toothpaste|soap|shampoo|toiletries|kit)\b/i, "dental_kit"],
    [/\b(clean|cleaning|housekeeping|sweep|mop|safai)\b|सफाई|శుభ్రం/i, "room_cleaning"],
    [/\b(luggage|bag|bags|bellboy|porter|saman|saaman)\b|లగేజ్|సామాను|सामान/i, "bellboy_luggage"],
    [/\b(laundry|iron|ironing|press|wash|clothes|kapde)\b|బట్టలు|లాండ్రీ|कपड़े|इस्त्री/i, "laundry_collection"],
    [/\b(late\s*check\s*-?out|extend\s*stay|extra\s*hours|stay\s*longer)\b/i, "late_checkout_request"],
    [/\b(ready\s*to\s*check\s*-?out|checking\s*out|vacating)\b/i, "ready_to_checkout"],
    [/\b(ac|a\/c|air\s*cond|cooling|thanda)\b|ఏసీ|एसी/i, "ac_issue"],
    [/\b(tv|remote|hdmi|wifi|wi-fi|internet|network)\b|టీవీ|टीवी/i, "tv_wifi"],
    [/\b(geyser|hot water|plumbing|tap|leak|flush|drain|garam pani)\b|గీజర్|गीजर/i, "plumbing_geyser"],
    [/\b(light|lights|switch|socket|power|fan|bulb|electric)\b/i, "electrical"],
  ];
  void rules;

  for (const [re, key] of directRules) {
    if (re.test(text)) {
      const item = getGuestServiceItem(key)!;
      return {
        intent: "service_request",
        itemKey: item.key,
        quantity: qty,
        note: text.slice(0, 200),
        detectedLang,
        confidence: 0.85,
        reply: `Please confirm: send ${qty > 1 ? `${qty} × ` : ""}${item.label} (${item.department})?`,
      };
    }
  }

  return {
    intent: "unknown",
    itemKey: null,
    quantity: 1,
    note: null,
    detectedLang,
    confidence: 0.25,
    reply: "I didn't catch which service you need. Please tap an option below or rephrase (e.g. '2 water bottles', 'AC not cooling', or 'Wi-Fi password').",
  };
}

export function parseConciergeAiJson(
  rawJson: unknown,
  guide: RoomGuideNotes,
  receptionPhone?: string | null,
): ParsedConciergeResult {
  const obj = rawJson && typeof rawJson === "object" ? (rawJson as Record<string, any>) : {};
  const intentRaw = String(obj.intent ?? "unknown");
  const validIntents: ConciergeIntent[] = [
    "service_request",
    "room_guide_question",
    "status_query",
    "food_menu",
    "human_handoff",
    "unknown",
  ];
  const intent: ConciergeIntent = validIntents.includes(intentRaw as ConciergeIntent)
    ? (intentRaw as ConciergeIntent)
    : "unknown";
  const confidence = Math.max(0, Math.min(1, Number(obj.confidence ?? 0) || 0));
  const detectedLang: "en-IN" | "te-IN" | "hi-IN" =
    obj.detectedLang === "te-IN" || obj.detectedLang === "hi-IN" ? obj.detectedLang : "en-IN";
  const quantity = normalizeConciergeQuantity(obj.quantity);
  const note = typeof obj.note === "string" && obj.note.trim() ? obj.note.trim().slice(0, 240) : null;
  const reply = typeof obj.reply === "string" && obj.reply.trim() ? obj.reply.trim() : "";

  if (confidence < 0.55 || intent === "unknown") {
    return {
      intent: "unknown",
      itemKey: null,
      quantity: 1,
      note: null,
      detectedLang,
      confidence,
      reply: reply || "Could you please clarify your request, or tap one of the quick options below?",
    };
  }

  if (intent === "service_request") {
    const item = typeof obj.itemKey === "string" ? getGuestServiceItem(obj.itemKey) : null;
    if (!item) {
      return {
        intent: "unknown",
        itemKey: null,
        quantity: 1,
        note: null,
        detectedLang,
        confidence: 0.3,
        reply: "That item isn't in our quick-service catalog. Please tap an option below or ask for Reception.",
      };
    }
    return {
      intent: "service_request",
      itemKey: item.key,
      quantity,
      note,
      detectedLang,
      confidence,
      reply: reply || `Send ${quantity > 1 ? `${quantity} × ` : ""}${item.label}?`,
    };
  }

  if (intent === "room_guide_question") {
    return {
      intent: "room_guide_question",
      itemKey: null,
      quantity: 1,
      note: null,
      detectedLang,
      confidence,
      reply: reply || answerFromRoomGuide(note ?? "", guide, receptionPhone),
    };
  }

  return {
    intent,
    itemKey: null,
    quantity: 1,
    note,
    detectedLang,
    confidence,
    reply: reply || "How can I assist you?",
  };
}

export const guestConciergeTurn = createServerFn({ method: "POST" })
  .inputValidator((input) =>
    z.object({
      roomToken: z.string().uuid("Invalid room QR code."),
      message: z.string().trim().min(1).max(600),
      lang: z.enum(["en-IN", "te-IN", "hi-IN"]).optional().default("en-IN"),
    }).parse(input),
  )
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: roomRow, error } = await supabaseAdmin
      .from("rooms" as any)
      .select("id, property_id, room_number, room_type, active, guide_notes")
      .eq("service_qr_token", data.roomToken)
      .maybeSingle();
    if (error) throw error;
    if (!roomRow || (roomRow as any).active === false) {
      throw new Error("This room QR code is no longer valid. Please ask Reception for the current room QR.");
    }

    const roomId = String((roomRow as any).id);
    const propertyId = String((roomRow as any).property_id);
    const roomNumber = String((roomRow as any).room_number);
    const guide = parseRoomGuideNotes((roomRow as any).guide_notes);

    let parsed: ParsedConciergeResult | null = null;
    const key = process.env.LOVABLE_API_KEY;
    if (key) {
      try {
        const catalogDesc = GUEST_SERVICE_CATALOG.map((c) => `${c.key}: ${c.label}`).join("; ");
        const sysPrompt = [
          `You are the polite Hotel Excella in-room concierge for Room ${roomNumber}.`,
          `Understand English, Telugu, Hindi, Hinglish, and Tenglish.`,
          `Allowed intents: service_request | room_guide_question | status_query | food_menu | human_handoff | unknown.`,
          `Valid itemKey values ONLY: ${catalogDesc}.`,
          `Room guide JSON (ONLY source of truth for room info; never invent details): ${JSON.stringify(guide)}.`,
          `Use food_menu when the guest asks for food, menu, drinks, tea, coffee, breakfast, lunch, or dinner. Never promise booking changes, folio charges, or payments.`,
          `Return ONLY JSON: {"intent": string, "itemKey": string|null, "quantity": number, "note": string|null, "detectedLang": "en-IN"|"te-IN"|"hi-IN", "confidence": number, "reply": string}.`,
        ].join("\n");

        const res = await fetch("https://ai.gateway.lovable.dev/v1/chat/completions", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
          body: JSON.stringify({
            model: "google/gemini-3.8-flash",
            temperature: 0,
            response_format: { type: "json_object" },
            messages: [
              { role: "system", content: sysPrompt },
              { role: "user", content: data.message },
            ],
          }),
        });
        if (res.ok) {
          const json: any = await res.json();
          const content = String(json?.choices?.[0]?.message?.content ?? "").trim();
          const cleaned = content.replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
          parsed = parseConciergeAiJson(JSON.parse(cleaned), guide);
        }
      } catch {
        parsed = null;
      }
    }

    if (!parsed) {
      parsed = fallbackParseGuestIntent(data.message, guide, data.lang);
    }

    if (parsed.intent === "status_query") {
      // Strictly scope to current active Checked-In stay covering the property's business date (never show previous/future stays)
      const { listActiveRoomAssignmentsForBusinessDate } = await import("@/lib/guest-service-desk-server");
      const { assignments } = await listActiveRoomAssignmentsForBusinessDate(supabaseAdmin, {
        roomId,
        propertyId,
        select: "booking_id, start_date, end_date, ended_reason, bookings!inner(id, status, check_in)",
        limit: 10,
      });
      const activeStay = assignments.find((a) => a.bookings?.status === "Checked-In")?.bookings;

      if (!activeStay) {
        return {
          ...parsed,
          reply: "There are no active requests for this room right now.",
          statuses: [],
          pendingConfirmation: null,
        };
      }

      const sinceIso = activeStay.check_in
        ? `${activeStay.check_in}T00:00:00+05:30`
        : new Date(Date.now() - 86_400_000).toISOString();

      const [restockRes, hkRes, compRes] = await Promise.all([
        supabaseAdmin
          .from("hk_restock_requests" as any)
          .select("id, item_name, quantity, status, sla_due_at, created_at, updated_at")
          .eq("room_id", roomId)
          .eq("property_id", propertyId)
          .gte("created_at", sinceIso)
          .order("created_at", { ascending: false })
          .limit(10),
        supabaseAdmin
          .from("housekeeping_tasks" as any)
          .select("id, type, state, sla_due_at, created_at, updated_at")
          .eq("room_id", roomId)
          .eq("booking_id", activeStay.id)
          .order("created_at", { ascending: false })
          .limit(10),
        supabaseAdmin
          .from("complaints" as any)
          .select("id, category, status, sla_due_at, created_at, updated_at")
          .eq("booking_id", activeStay.id)
          .eq("property_id", propertyId)
          .order("created_at", { ascending: false })
          .limit(10),
      ]);

      const statuses: { label: string; status: string; slaLabel: string | null }[] = [];
      for (const r of (restockRes.data ?? []) as any[]) {
        const sla = formatSlaCountdown(r.sla_due_at);
        statuses.push({
          label: `${r.quantity > 1 ? `${r.quantity} × ` : ""}${r.item_name}`,
          status: String(r.status),
          slaLabel: r.status === "pending" && sla ? sla.label : null,
        });
      }
      for (const t of (hkRes.data ?? []) as any[]) {
        const sla = formatSlaCountdown(t.sla_due_at);
        statuses.push({
          label: "Room Cleaning",
          status: String(t.state),
          slaLabel: t.state !== "done" && t.state !== "skipped" && sla ? sla.label : null,
        });
      }
      for (const c of (compRes.data ?? []) as any[]) {
        const sla = formatSlaCountdown(c.sla_due_at);
        statuses.push({
          label: String(c.category || "Maintenance"),
          status: String(c.status),
          slaLabel: c.status !== "Resolved" && c.status !== "Closed" && sla ? sla.label : null,
        });
      }

      return {
        ...parsed,
        reply:
          statuses.length > 0
            ? `Here are your active requests for Room ${roomNumber}:`
            : `No service requests have been placed during your current stay in Room ${roomNumber}.`,
        statuses,
        pendingConfirmation: null,
      };
    }

    if (parsed.intent === "service_request" && parsed.itemKey) {
      const item = getGuestServiceItem(parsed.itemKey);
      if (item) {
        return {
          ...parsed,
          reply: `Send ${parsed.quantity > 1 ? `${parsed.quantity} × ` : ""}${item.label} to Room ${roomNumber}?`,
          statuses: [],
          pendingConfirmation: {
            itemKey: item.key,
            label: item.label,
            quantity: parsed.quantity,
            department: item.department,
            slaMinutes: item.slaMinutes,
            note: parsed.note,
          },
        };
      }
    }

    if (parsed.intent === "food_menu") {
      return {
        ...parsed,
        reply:
          parsed.reply ||
          `You can browse our live kitchen menu and order directly to Room ${roomNumber} using the menu button below.`,
        statuses: [],
        pendingConfirmation: null,
        foodMenuUrl: `https://foodmenu.hotelexcella.in?property=${encodeURIComponent(propertyId)}&room=${encodeURIComponent(roomNumber)}&source=room_qr`,
      };
    }

    return { ...parsed, statuses: [], pendingConfirmation: null, foodMenuUrl: null };
  });

// ---------------------------------------------------------------------------
// Staff Voice-to-Ticket Intake (Multi-Intent Parser + Authorized Submit)
// ---------------------------------------------------------------------------

export interface StaffVoicePreviewItem {
  roomId: string;
  roomNumber: string;
  itemKey: string;
  label: string;
  quantity: number;
  department: "Housekeeping" | "Maintenance" | "Front Desk";
  target: "hk_restock" | "hk_cleaning" | "complaint";
  slaMinutes: number;
  notes: string;
}

export function splitStaffVoiceClauses(transcript: string): string[] {
  return String(transcript || "")
    .split(/\b(?:and|also|plus|aur|mariyu)\b|[,;]+/i)
    .map((s) => s.trim())
    .filter((s) => s.length >= 3);
}

export function extractRoomNumbersFromText(text: string): string[] {
  const matches = [...String(text || "").matchAll(/\broom\s*#?\s*([a-z0-9-]{1,10})\b/gi)];
  return matches.map((m) => m[1]);
}

const ALLOWED_VOICE_TICKET_ROLES = new Set(["admin", "owner", "fo_staff", "reception", "housekeeping"]);

async function verifyStaffVoiceCaller(supabaseAdmin: any, userId: string, propertyId: string) {
  if (!userId) throw new Error("Unauthorized: Verified session required.");
  const [{ data: roleRows, error: roleErr }, { data: profile }] = await Promise.all([
    supabaseAdmin.from("user_roles").select("role").eq("user_id", userId),
    supabaseAdmin.from("profiles").select("display_name, email, property_id").eq("id", userId).maybeSingle(),
  ]);
  if (roleErr) throw roleErr;
  const roles = ((roleRows ?? []) as any[]).map((r) => String(r.role).toLowerCase());
  const allowed = roles.some((r) => ALLOWED_VOICE_TICKET_ROLES.has(r));
  if (!allowed || (roles.includes("kitchen") && roles.length === 1)) {
    throw new Error("You are not authorized to submit staff voice tickets.");
  }
  const isGlobalRole = roles.includes("admin") || roles.includes("owner");
  const assignedProperty = (profile as any)?.property_id ? String((profile as any).property_id).trim() : "";
  if (!isGlobalRole && assignedProperty && assignedProperty !== propertyId) {
    throw new Error("Unauthorized: You do not have access to this property.");
  }
  const actorName = String((profile as any)?.display_name || (profile as any)?.email || "Staff (Voice)").trim();
  return { userId, actorName, roles };
}

export const parseStaffVoiceIntake = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z.object({
      propertyId: z.string().trim().min(1).max(120),
      transcript: z.string().trim().min(2).max(800),
    }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    await verifyStaffVoiceCaller(supabaseAdmin, context.userId, data.propertyId);
    const { data: rooms = [], error: rErr } = await supabaseAdmin
      .from("rooms" as any)
      .select("id, room_number, property_id, active")
      .eq("property_id", data.propertyId)
      .eq("active", true);
    if (rErr) throw rErr;

    const roomMap = new Map<string, { id: string; room_number: string }>();
    for (const r of rooms as any[]) {
      roomMap.set(String(r.room_number).trim().toLowerCase(), {
        id: String(r.id),
        room_number: String(r.room_number),
      });
    }

    const globalRooms = extractRoomNumbersFromText(data.transcript);
    const clauses = splitStaffVoiceClauses(data.transcript);
    const previewItems: StaffVoicePreviewItem[] = [];
    const warnings: string[] = [];

    for (const clause of clauses) {
      const clauseRooms = extractRoomNumbersFromText(clause);
      const roomToken = (clauseRooms[0] ?? globalRooms[0] ?? "").trim().toLowerCase();
      if (!roomToken) {
        warnings.push(`No room number found in "${clause}".`);
        continue;
      }
      const matchedRoom = roomMap.get(roomToken);
      if (!matchedRoom) {
        warnings.push(`Room "${roomToken}" was not found in this property.`);
        continue;
      }
      const parsed = fallbackParseGuestIntent(clause, parseRoomGuideNotes(null));
      if (parsed.intent === "service_request" && parsed.itemKey) {
        const item = getGuestServiceItem(parsed.itemKey);
        if (item) {
          previewItems.push({
            roomId: matchedRoom.id,
            roomNumber: matchedRoom.room_number,
            itemKey: item.key,
            label: item.label,
            quantity: parsed.quantity,
            department: item.department,
            target: item.target,
            slaMinutes: item.slaMinutes,
            notes: clause,
          });
        }
      } else {
        warnings.push(`Could not map "${clause}" to a service category.`);
      }
    }

    return { previewItems, warnings };
  });

export const submitStaffVoiceTickets = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z.object({
      propertyId: z.string().trim().min(1).max(120),
      items: z
        .array(
          z.object({
            roomId: z.string().uuid(),
            itemKey: z.string().trim().min(1).max(64),
            quantity: z.number().int().min(1).max(10).default(1),
            notes: z.string().trim().max(500).optional(),
          }),
        )
        .min(1)
        .max(10),
    }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const caller = await verifyStaffVoiceCaller(supabaseAdmin, context.userId, data.propertyId);
    const actorName = caller.actorName;
    const callerUserId = caller.userId;
    const todayYmd = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());

    const created: { id: string | null; roomNumber: string; label: string }[] = [];
    for (const entry of data.items) {
      const item = getGuestServiceItem(entry.itemKey);
      if (!item) throw new Error(`Unknown item key: ${entry.itemKey}`);

      const { data: roomRow, error: rErr } = await supabaseAdmin
        .from("rooms" as any)
        .select("id, room_number, property_id")
        .eq("id", entry.roomId)
        .eq("property_id", data.propertyId)
        .maybeSingle();
      if (rErr) throw rErr;
      if (!roomRow) throw new Error("Room does not belong to the active property.");

      const roomNo = String((roomRow as any).room_number);
      const slaDueAt = computeSlaDueAt(item.slaMinutes);
      const noteText = entry.notes?.trim() ? ` — ${entry.notes.trim()}` : "";
      let insertedId: string | null = null;

      let serviceTable: "hk_restock_requests" | "housekeeping_tasks" | "complaints" = "hk_restock_requests";
      if (item.target === "hk_restock") {
        serviceTable = "hk_restock_requests";
        const baseRow: Record<string, any> = {
          property_id: data.propertyId,
          room_id: entry.roomId,
          item_name: item.label,
          quantity: entry.quantity,
          priority: "normal",
          status: "pending",
          requested_by_user_id: callerUserId,
          requested_by_name: actorName,
          notes: `[Staff Voice · ${item.slaMinutes}m SLA] ${entry.quantity > 1 ? `${entry.quantity} × ` : ""}${item.label}${noteText}`,
        };
        const res = await supabaseAdmin
          .from("hk_restock_requests" as any)
          .insert({ ...baseRow, sla_minutes: item.slaMinutes, sla_due_at: slaDueAt, request_source: "staff_voice" } as any)
          .select("id")
          .single();
        if (res.error && (res.error as any).code === "42703") {
          const retry = await supabaseAdmin.from("hk_restock_requests" as any).insert(baseRow as any).select("id").single();
          if (retry.error) throw retry.error;
          insertedId = (retry.data as any)?.id ?? null;
        } else {
          if (res.error) throw res.error;
          insertedId = (res.data as any)?.id ?? null;
        }
      } else if (item.target === "hk_cleaning") {
        serviceTable = "housekeeping_tasks";
        const baseRow: Record<string, any> = {
          room_id: entry.roomId,
          booking_id: null,
          business_date: todayYmd,
          type: "continue_service",
          state: "open",
          remarks: `[Staff Voice · ${item.slaMinutes}m SLA] ${item.label}${noteText}`,
        };
        const res = await supabaseAdmin
          .from("housekeeping_tasks" as any)
          .insert({ ...baseRow, sla_minutes: item.slaMinutes, sla_due_at: slaDueAt, request_source: "staff_voice" } as any)
          .select("id")
          .single();
        if (res.error && (res.error as any).code === "42703") {
          const retry = await supabaseAdmin.from("housekeeping_tasks" as any).insert(baseRow as any).select("id").single();
          if (retry.error) throw retry.error;
          insertedId = (retry.data as any)?.id ?? null;
        } else {
          if (res.error) throw res.error;
          insertedId = (res.data as any)?.id ?? null;
        }
      } else {
        serviceTable = "complaints";
        const ownerId = callerUserId;

        const baseRow: Record<string, any> = {
          user_id: ownerId,
          property_id: data.propertyId,
          complaint_type: "General",
          category: item.category,
          priority: "Medium",
          status: "Open",
          entered_by_name: actorName,
          description: `[Room ${roomNo} · Staff Voice · ${item.slaMinutes}m SLA] ${item.label}${noteText}`,
          issue_type: "Maintenance",
          guest_impacted: true,
        };
        const res = await supabaseAdmin
          .from("complaints" as any)
          .insert({ ...baseRow, sla_minutes: item.slaMinutes, sla_due_at: slaDueAt, request_source: "staff_voice" } as any)
          .select("id")
          .single();
        if (res.error && (res.error as any).code === "42703") {
          const retry = await supabaseAdmin.from("complaints" as any).insert(baseRow as any).select("id").single();
          if (retry.error) throw retry.error;
          insertedId = (retry.data as any)?.id ?? null;
        } else {
          if (res.error) throw res.error;
          insertedId = (res.data as any)?.id ?? null;
        }
      }

      try {
        const { buildServiceRequestNotificationPayload } = await import("@/lib/notification-engine");
        const evt = buildServiceRequestNotificationPayload({
          id: insertedId,
          roomNumber: roomNo,
          label: item.label,
          quantity: entry.quantity,
          department: item.department,
          slaMinutes: item.slaMinutes,
          slaDueAt,
          requestSource: "staff_voice",
          serviceTable,
          propertyId: data.propertyId,
        });
        await supabaseAdmin.from("notifications" as any).insert({
          type: evt.type,
          title: evt.title,
          body: evt.body,
          entity_type: evt.entity_type,
          entity_id: evt.entity_id,
          entity_reference: evt.entity_reference,
          priority: evt.priority,
          audience_role: evt.audience_role,
          user_id: null,
          property_id: data.propertyId,
          status: "unread",
          metadata: evt.metadata,
        });
      } catch { /* non-blocking notification */ }

      created.push({ id: insertedId, roomNumber: roomNo, label: item.label });
    }

    return { ok: true, created };
  });
