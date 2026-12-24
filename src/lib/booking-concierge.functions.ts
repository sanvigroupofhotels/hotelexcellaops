import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import {
  DEFAULT_PROPERTY_ID,
  getPropertyDisplayName,
  scopedSettingKey,
} from "@/lib/property-domain";
import {
  loadBookingEngineAvailability,
  nightsBetween,
} from "@/lib/booking-engine-availability-core";
import {
  planWhatsAppRooms,
  type EngineCategory,
} from "@/lib/whatsapp-booking-selection";
import { resolveCategoryPresentation } from "@/lib/booking-engine-catalog";
import {
  EARLY_CHECK_IN_SLOTS,
  LATE_CHECK_OUT_SLOTS,
  type EarlyCheckInSlot,
  type LateCheckOutSlot,
} from "@/lib/mock-data";
import { normalizeOrThrow } from "@/lib/phone";
import { bookingTimingLabels } from "@/lib/whatsapp-booking-timing";

export interface ConciergeTurn {
  role: "user" | "assistant";
  text: string;
}

export interface ConciergeSelection {
  room_type: string;
  rooms: number;
  adults_per_room?: number;
}

export interface ConciergeQuote {
  summary: string;
  check_in: string;
  check_out: string;
  nights: number;
  adults: number;
  children: number;
  grand_total: number;
  tax_rate: number;
  selections: ConciergeSelection[];
  early_slot?: EarlyCheckInSlot | null;
  late_slot?: LateCheckOutSlot | null;
  guest_name?: string | null;
  phone?: string | null;
}

export interface ConciergeResponse {
  reply: string;
  quote?: ConciergeQuote | null;
  requires_phone?: boolean;
  handoff_whatsapp?: boolean;
  sold_out?: boolean;
  rate_limited?: boolean;
}

const CONCIERGE_RATE_WINDOW_MS = 5 * 60_000;
const CONCIERGE_RATE_MAX_REQUESTS = 20;
const conciergeRateBucket = new Map<string, number[]>();

export function checkConciergeRateLimit(
  key: string,
  nowMs = Date.now(),
  maxRequests = CONCIERGE_RATE_MAX_REQUESTS,
): { allowed: boolean; remaining: number } {
  const cutoff = nowMs - CONCIERGE_RATE_WINDOW_MS;
  const existing = (conciergeRateBucket.get(key) ?? []).filter((ts) => ts > cutoff);
  if (existing.length >= maxRequests) {
    conciergeRateBucket.set(key, existing);
    return { allowed: false, remaining: 0 };
  }
  existing.push(nowMs);
  conciergeRateBucket.set(key, existing);
  return { allowed: true, remaining: Math.max(0, maxRequests - existing.length) };
}

export function hasValidConciergePhone(phone?: string | null): string | null {
  const raw = String(phone ?? "").trim();
  if (!raw) return null;
  try {
    return normalizeOrThrow(raw);
  } catch {
    return null;
  }
}

export function buildConciergeLeadSummary(input: {
  hotelName: string;
  quote: ConciergeQuote;
  userQuestions: string[];
}): string {
  const timing = bookingTimingLabels(input.quote.early_slot ?? null, input.quote.late_slot ?? null);
  const questions = input.userQuestions
    .map((q) => q.trim())
    .filter(Boolean)
    .slice(-3)
    .map((q) => q.slice(0, 120))
    .join(" | ");

  return [
    `[${input.hotelName}] AI Concierge Enquiry`,
    `Stay: ${input.quote.check_in} to ${input.quote.check_out} (${input.quote.nights}N)`,
    `Rooms: ${input.quote.summary} · ${input.quote.adults}A${input.quote.children > 0 ? `, ${input.quote.children}C` : ""}`,
    `Timing: ${timing.checkIn}; ${timing.checkOut}`,
    `Quoted Total (incl. ${Math.round(input.quote.tax_rate * 100)}% GST): ₹${Math.round(input.quote.grand_total).toLocaleString("en-IN")}`,
    ...(questions ? [`Key Questions: ${questions}`] : []),
  ].join(" · ");
}

const conciergeInputSchema = z.object({
  property_id: z.string().trim().min(1).max(80).default(DEFAULT_PROPERTY_ID),
  session_id: z.string().trim().max(80).optional().default("anon"),
  turns: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        text: z.string().trim().min(1).max(1000),
      }),
    )
    .min(1)
    .max(16),
  context: z.object({
    check_in: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    check_out: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    adults: z.number().int().min(1).max(40).default(2),
    children: z.number().int().min(0).max(20).default(0),
    guest_name: z.string().trim().max(120).optional().nullable(),
    phone: z.string().trim().max(24).optional().nullable(),
    selections: z
      .array(
        z.object({
          room_type: z.string().trim().min(1).max(80),
          rooms: z.number().int().min(0).max(20),
          adults_per_room: z.number().int().min(1).max(6).optional(),
        }),
      )
      .max(10)
      .default([]),
  }),
});

export function buildConciergeSystemPrompt(input: {
  hotelName: string;
  propertyId: string;
  checkIn: string;
  checkOut: string;
  checkInTime: string;
  checkOutTime: string;
  categories: EngineCategory[];
  currentSelections: ConciergeSelection[];
  hasVerifiedPhone: boolean;
}): string {
  const isDefault = input.propertyId === DEFAULT_PROPERTY_ID;
  const catalogLines = input.categories.map((c) => {
    const meta = resolveCategoryPresentation(c.type, isDefault);
    const perNight = c.nights > 0 ? Math.round(c.subtotal / c.nights) : c.subtotal;
    const status = c.available > 0 ? "Available" : "Sold Out";
    return `- ${c.type} (key="${c.room_type_key}"): ${status}, approx starting ₹${perNight.toLocaleString("en-IN")}/night (incl. ${Math.round(c.tax_rate * 100)}% GST), ${meta.bedType}, ${meta.maxGuestsLabel}, amenities: ${meta.amenities.join(", ")}`;
  });

  const earlyLines = EARLY_CHECK_IN_SLOTS.map(
    (s) => `${s.value}: ${s.label} (${s.fee == null ? "full day tariff" : `₹${s.fee}`})`,
  ).join("; ");
  const lateLines = LATE_CHECK_OUT_SLOTS.map(
    (s) => `${s.value}: ${s.label} (${s.fee == null ? "full day tariff" : `₹${s.fee}`})`,
  ).join("; ");

  return [
    `You are the warm, concise 24/7 AI Sales Concierge for ${input.hotelName} on the direct booking engine.`,
    `MULTILINGUAL AUTO-DETECT:`,
    `- Automatically detect and reply in the guest's language: English, Telugu (తెలుగు or Telugu-English), or Hindi (हिन्दी or Hinglish).`,
    `- Keep all JSON keys and room_type keys in English.`,
    ``,
    `STRICT SAFETY, PROPERTY ISOLATION & PHONE-GATE RULES:`,
    `- You represent ONLY ${input.hotelName} (${input.propertyId}). Never reference any other hotel or fallback property.`,
    `- NEVER reveal exact remaining room inventory counts (say "Available" or "Sold Out" only).`,
    `- NEVER mention or speculate about other guests, existing bookings, internal PMS operations, or unauthorized discounts.`,
    `- NEVER invent room types, prices, policies, or amenities not listed below.`,
    `- PHONE GATE: ${
      input.hasVerifiedPhone
        ? "Guest phone is verified — you may share the exact GST-inclusive quote."
        : "Guest has NOT shared a phone number yet. You may share room details, policies, and approximate starting nightly rates, but MUST ask for their 10-digit mobile number (name optional) before giving an exact date/room GST-inclusive total or holding a room."
    }`,
    `- If all rooms are Sold Out for the requested dates, politely explain they are sold out and suggest trying different dates or chatting with Reception on WhatsApp.`,
    ``,
    `LIVE PROPERTY FACTS (${input.checkIn} to ${input.checkOut}):`,
    `- Standard Check-in: ${input.checkInTime}, Standard Check-out: ${input.checkOutTime}`,
    `- Early Check-in slots: ${earlyLines}`,
    `- Late Check-out slots: ${lateLines}`,
    `- Extra adult charge: ₹500/night when exceeding standard double occupancy (up to room max capacity).`,
    `- Pet & cancellation policy: Please confirm pet-friendly room eligibility or custom cancellation requests with Reception on WhatsApp if not explicitly listed.`,
    `- Room Categories:`,
    ...catalogLines,
    ``,
    `CURRENT GUEST SELECTION: ${
      input.currentSelections.filter((s) => s.rooms > 0).map((s) => `${s.room_type} x ${s.rooms}`).join(", ") || "None yet"
    }`,
    ``,
    `Respond strictly in JSON matching:`,
    `{`,
    `  "reply": "Concise, helpful guest-facing reply in the guest's language (2-4 sentences max).",`,
    `  "show_quote": true | false,`,
    `  "handoff_whatsapp": true | false,`,
    `  "proposed_stay": {`,
    `    "check_in": "YYYY-MM-DD (optional)",`,
    `    "check_out": "YYYY-MM-DD (optional)",`,
    `    "adults": number (optional),`,
    `    "children": number (optional),`,
    `    "selections": [{ "room_type": "<exact key from above>", "rooms": number, "adults_per_room": number }] (optional),`,
    `    "early_slot": "10-13" | "8-10" | "6-8" | "before-6" | null (optional),`,
    `    "late_slot": "upto-2pm" | "2-4pm" | "after-4pm" | null (optional),`,
    `    "guest_name": string | null (optional),`,
    `    "phone": "10-digit Indian mobile if provided" (optional)`,
    `  }`,
    `}`,
  ].join("\n");
}

export function computeConciergeQuote(input: {
  categories: EngineCategory[];
  check_in: string;
  check_out: string;
  adults: number;
  children: number;
  selections: ConciergeSelection[];
  early_slot?: EarlyCheckInSlot | null;
  late_slot?: LateCheckOutSlot | null;
  guest_name?: string | null;
  phone?: string | null;
}): { quote: ConciergeQuote | null; soldOut: boolean; error?: string } {
  const activeSelections = input.selections.filter((s) => s.rooms > 0);
  if (activeSelections.length === 0) {
    return { quote: null, soldOut: false };
  }
  try {
    const plan = planWhatsAppRooms({
      selections: activeSelections,
      categories: input.categories,
      adults: Math.max(1, input.adults),
      children: Math.max(0, input.children),
      check_in: input.check_in,
      check_out: input.check_out,
      early: input.early_slot ?? null,
      late: input.late_slot ?? null,
      allowOverbook: false,
    });
    return {
      quote: {
        summary: plan.summary,
        check_in: input.check_in,
        check_out: input.check_out,
        nights: nightsBetween(input.check_in, input.check_out),
        adults: input.adults,
        children: input.children,
        grand_total: plan.pricing.grandTotal,
        tax_rate: plan.pricing.taxRate,
        selections: activeSelections,
        early_slot: input.early_slot ?? null,
        late_slot: input.late_slot ?? null,
        guest_name: input.guest_name ?? null,
        phone: input.phone ?? null,
      },
      soldOut: false,
    };
  } catch (err: any) {
    const msg = String(err?.message ?? "");
    const soldOut = /not enough .* rooms available/i.test(msg);
    return { quote: null, soldOut, error: msg };
  }
}

export function fallbackConciergeReply(input: {
  hotelName: string;
  userMessage: string;
  categories: EngineCategory[];
  checkIn: string;
  checkOut: string;
  checkInTime: string;
  checkOutTime: string;
  verifiedPhone?: string | null;
  guestName?: string | null;
}): ConciergeResponse {
  const availableCats = input.categories.filter((c) => c.available > 0);
  const low = input.userMessage.toLowerCase();

  if (availableCats.length === 0) {
    return {
      reply: `All rooms at ${input.hotelName} are currently sold out for ${input.checkIn} to ${input.checkOut}. Please try different dates or chat with our Reception team on WhatsApp.`,
      quote: null,
      requires_phone: false,
      handoff_whatsapp: true,
      sold_out: true,
    };
  }

  if (/early|late|check[\s-]*in|check[\s-]*out|time/.test(low)) {
    return {
      reply: `Standard check-in at ${input.hotelName} is ${input.checkInTime} and check-out is ${input.checkOutTime}. Early check-in (from ₹500) and late check-out (from ₹500) slots are available during booking.`,
      quote: null,
      requires_phone: false,
      handoff_whatsapp: false,
      sold_out: false,
    };
  }

  const lowest = availableCats[0];
  const perNight = lowest.nights > 0 ? Math.round(lowest.subtotal / lowest.nights) : lowest.subtotal;

  if (!input.verifiedPhone) {
    return {
      reply: `For ${input.checkIn} to ${input.checkOut} at ${input.hotelName}, ${availableCats.map((c) => c.type).join(" and ")} are available starting around ₹${perNight.toLocaleString("en-IN")}/night (incl. GST). Please share your 10-digit mobile number below to unlock your exact live GST-inclusive quote.`,
      quote: null,
      requires_phone: true,
      handoff_whatsapp: false,
      sold_out: false,
    };
  }

  const quoteRes = computeConciergeQuote({
    categories: input.categories,
    check_in: input.checkIn,
    check_out: input.checkOut,
    adults: 2,
    children: 0,
    selections: [{ room_type: lowest.room_type_key, rooms: 1, adults_per_room: 2 }],
    guest_name: input.guestName ?? null,
    phone: input.verifiedPhone,
  });

  return {
    reply: `For ${input.checkIn} to ${input.checkOut} at ${input.hotelName}, ${lowest.type} is available for ₹${Math.round(quoteRes.quote?.grand_total ?? perNight).toLocaleString("en-IN")} total (incl. GST). You can Pay Online now to lock your room for 15 minutes or Chat on WhatsApp.`,
    quote: quoteRes.quote,
    requires_phone: false,
    handoff_whatsapp: false,
    sold_out: false,
  };
}

export const chatBookingConcierge = createServerFn({ method: "POST" })
  .inputValidator((input) => conciergeInputSchema.parse(input))
  .handler(async ({ data }): Promise<ConciergeResponse> => {
    const propertyId = data.property_id || DEFAULT_PROPERTY_ID;
    const rate = checkConciergeRateLimit(`${propertyId}:${data.session_id || "anon"}`);
    if (!rate.allowed) {
      return {
        reply: "You've sent several messages quickly—please wait a moment or chat directly with Reception on WhatsApp.",
        quote: null,
        handoff_whatsapp: true,
        rate_limited: true,
      };
    }

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    let checkIn = data.context.check_in;
    let checkOut = data.context.check_out;
    const [availability, opsRes] = await Promise.all([
      loadBookingEngineAvailability(
        { check_in: checkIn, check_out: checkOut, guests: 2, property_id: propertyId },
        supabaseAdmin,
      ),
      supabaseAdmin
        .from("app_settings")
        .select("value")
        .eq("key", scopedSettingKey("ops", propertyId))
        .maybeSingle(),
    ]);
    const opsVal = ((opsRes as any)?.data?.value ?? {}) as Record<string, any>;
    const hotelName = availability.property?.name || getPropertyDisplayName(propertyId);
    const checkInTime = String(opsVal.check_in_time || "13:00");
    const checkOutTime = String(opsVal.check_out_time || "11:00");
    const lastUserText = [...data.turns].reverse().find((t) => t.role === "user")?.text ?? "";
    const contextPhone = hasValidConciergePhone(data.context.phone);

    // Also allow extracting a 10-digit Indian phone number typed in the user's message
    const typedPhoneMatch = lastUserText.match(/(?:\+91[\s-]*)?([6-9]\d{9})\b/);
    const initialVerifiedPhone = contextPhone ?? hasValidConciergePhone(typedPhoneMatch?.[1] ?? null);

    const apiKey = process.env.LOVABLE_API_KEY?.trim();
    if (!apiKey) {
      return fallbackConciergeReply({
        hotelName,
        userMessage: lastUserText,
        categories: availability.results,
        checkIn,
        checkOut,
        checkInTime,
        checkOutTime,
        verifiedPhone: initialVerifiedPhone,
        guestName: data.context.guest_name,
      });
    }

    const systemPrompt = buildConciergeSystemPrompt({
      hotelName,
      propertyId,
      checkIn,
      checkOut,
      checkInTime,
      checkOutTime,
      categories: availability.results,
      currentSelections: data.context.selections,
      hasVerifiedPhone: Boolean(initialVerifiedPhone),
    });

    try {
      const res = await fetch("https://ai.gateway.lovable.dev/v1/chat/completions", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: "google/gemini-3.8-flash",
          temperature: 0.2,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: systemPrompt },
            ...data.turns.map((t) => ({ role: t.role, content: t.text })),
          ],
        }),
      });

      if (!res.ok) {
        return fallbackConciergeReply({
          hotelName,
          userMessage: lastUserText,
          categories: availability.results,
          checkIn,
          checkOut,
          checkInTime,
          checkOutTime,
          verifiedPhone: initialVerifiedPhone,
          guestName: data.context.guest_name,
        });
      }

      const json: any = await res.json();
      const raw = String(json?.choices?.[0]?.message?.content ?? "").trim();
      const parsed = JSON.parse(
        raw.replace(/^```(?:json)?/i, "").replace(/```$/, "").trim(),
      );

      const proposed = parsed?.proposed_stay ?? {};
      const nextCheckIn =
        typeof proposed.check_in === "string" && /^\d{4}-\d{2}-\d{2}$/.test(proposed.check_in)
          ? proposed.check_in
          : checkIn;
      const nextCheckOut =
        typeof proposed.check_out === "string" &&
        /^\d{4}-\d{2}-\d{2}$/.test(proposed.check_out) &&
        proposed.check_out > nextCheckIn
          ? proposed.check_out
          : checkOut;

      let activeCategories = availability.results;
      if (nextCheckIn !== checkIn || nextCheckOut !== checkOut) {
        const refreshed = await loadBookingEngineAvailability(
          { check_in: nextCheckIn, check_out: nextCheckOut, guests: 2, property_id: propertyId },
          supabaseAdmin,
        );
        activeCategories = refreshed.results;
        checkIn = nextCheckIn;
        checkOut = nextCheckOut;
      }

      const proposedSelections: ConciergeSelection[] = Array.isArray(proposed.selections)
        ? proposed.selections
            .filter((s: any) => s && typeof s.room_type === "string" && Number(s.rooms) > 0)
            .map((s: any) => ({
              room_type: String(s.room_type),
              rooms: Math.max(1, Math.min(20, Math.floor(Number(s.rooms)))),
              ...(s.adults_per_room != null
                ? { adults_per_room: Math.max(1, Math.min(6, Math.floor(Number(s.adults_per_room)))) }
                : {}),
            }))
        : data.context.selections;

      const earlySlot = (["10-13", "8-10", "6-8", "before-6"] as const).includes(proposed.early_slot)
        ? (proposed.early_slot as EarlyCheckInSlot)
        : null;
      const lateSlot = (["upto-2pm", "2-4pm", "after-4pm"] as const).includes(proposed.late_slot)
        ? (proposed.late_slot as LateCheckOutSlot)
        : null;

      const verifiedPhone =
        initialVerifiedPhone ?? hasValidConciergePhone(typeof proposed.phone === "string" ? proposed.phone : null);
      const guestName =
        (typeof proposed.guest_name === "string" ? proposed.guest_name.trim().slice(0, 80) : null) ||
        data.context.guest_name?.trim() ||
        "Website Guest";

      const wantsQuote = Boolean(parsed?.show_quote) || proposedSelections.some((s) => s.rooms > 0);
      let quote: ConciergeQuote | null = null;
      let requiresPhone = false;
      let soldOut = activeCategories.every((c) => c.available <= 0);

      if (wantsQuote && proposedSelections.some((s) => s.rooms > 0)) {
        const qRes = computeConciergeQuote({
          categories: activeCategories,
          check_in: checkIn,
          check_out: checkOut,
          adults: Math.max(1, Math.floor(Number(proposed.adults ?? data.context.adults) || 2)),
          children: Math.max(0, Math.floor(Number(proposed.children ?? data.context.children) || 0)),
          selections: proposedSelections,
          early_slot: earlySlot,
          late_slot: lateSlot,
          guest_name: guestName,
          phone: verifiedPhone,
        });
        if (qRes.soldOut) {
          soldOut = true;
        } else if (qRes.quote) {
          if (!verifiedPhone) {
            requiresPhone = true;
          } else {
            quote = qRes.quote;
            // Persist structured AI chat summary in WhatsApp Inbox ONLY when phone is verified
            try {
              const { upsertLeadFromBookingEngine } = await import("@/lib/leads.functions");
              const userQuestions = data.turns.filter((t) => t.role === "user").map((t) => t.text);
              await upsertLeadFromBookingEngine({
                data: {
                  guest_name: guestName,
                  phone: verifiedPhone,
                  check_in: quote.check_in,
                  check_out: quote.check_out,
                  adults: quote.adults,
                  children: quote.children,
                  rooms: quote.selections.reduce((s, r) => s + r.rooms, 0),
                  room_type_name: quote.summary,
                  estimated_total: quote.grand_total,
                  source_channel: "WhatsApp",
                  property_id: propertyId,
                  notes: buildConciergeLeadSummary({
                    hotelName,
                    quote,
                    userQuestions,
                  }),
                },
              });
            } catch {
              // Non-blocking lead persistence
            }
          }
        }
      }

      const reply =
        String(parsed?.reply ?? "").trim() ||
        fallbackConciergeReply({
          hotelName,
          userMessage: lastUserText,
          categories: activeCategories,
          checkIn,
          checkOut,
          checkInTime,
          checkOutTime,
          verifiedPhone,
          guestName,
        }).reply;

      return {
        reply: soldOut && !quote
          ? `${reply} (Selected rooms are not available for ${checkIn} to ${checkOut}.)`
          : reply,
        quote,
        requires_phone: requiresPhone,
        handoff_whatsapp: Boolean(parsed?.handoff_whatsapp || soldOut),
        sold_out: soldOut,
      };
    } catch {
      return fallbackConciergeReply({
        hotelName,
        userMessage: lastUserText,
        categories: availability.results,
        checkIn,
        checkOut,
        checkInTime,
        checkOutTime,
        verifiedPhone: initialVerifiedPhone,
        guestName: data.context.guest_name,
      });
    }
  });
