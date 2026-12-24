import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import {
  DEFAULT_PROPERTY_ID,
  getPropertyDisplayName,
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
import { EARLY_CHECK_IN_SLOTS, LATE_CHECK_OUT_SLOTS, type EarlyCheckInSlot, type LateCheckOutSlot } from "@/lib/mock-data";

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
  handoff_whatsapp?: boolean;
  sold_out?: boolean;
}

const conciergeInputSchema = z.object({
  property_id: z.string().trim().min(1).max(80).default(DEFAULT_PROPERTY_ID),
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
}): string {
  const isDefault = input.propertyId === DEFAULT_PROPERTY_ID;
  const catalogLines = input.categories.map((c) => {
    const meta = resolveCategoryPresentation(c.type, isDefault);
    const perNight = c.nights > 0 ? Math.round(c.subtotal / c.nights) : c.subtotal;
    const status = c.available > 0 ? "Available" : "Sold Out";
    return `- ${c.type} (key="${c.room_type_key}"): ${status}, ₹${perNight.toLocaleString("en-IN")}/night (incl. ${Math.round(c.tax_rate * 100)}% GST), ${meta.bedType}, ${meta.maxGuestsLabel}, amenities: ${meta.amenities.join(", ")}`;
  });

  const earlyLines = EARLY_CHECK_IN_SLOTS.map(
    (s) => `${s.value}: ${s.label} (${s.fee == null ? "full day tariff" : `₹${s.fee}`})`,
  ).join("; ");
  const lateLines = LATE_CHECK_OUT_SLOTS.map(
    (s) => `${s.value}: ${s.label} (${s.fee == null ? "full day tariff" : `₹${s.fee}`})`,
  ).join("; ");

  return [
    `You are the warm, concise 24/7 AI Sales Concierge for ${input.hotelName} on the direct booking engine.`,
    `Your goal is to help guests pick the right room, answer stay/policy questions accurately using ONLY the live property facts below, and guide them to book directly with zero middleman fees.`,
    ``,
    `STRICT SAFETY & PRIVACY RULES:`,
    `- NEVER reveal exact remaining room inventory counts (say "Available" or "Sold Out" only).`,
    `- NEVER mention or speculate about other guests, existing bookings, internal PMS operations, staff names, or discounts you are not authorized to grant.`,
    `- NEVER invent room types, prices, or amenities not listed below.`,
    `- If all rooms are Sold Out for the requested dates, politely explain they are sold out and suggest trying different dates or chatting with Reception on WhatsApp.`,
    ``,
    `LIVE PROPERTY FACTS (${input.checkIn} to ${input.checkOut}):`,
    `- Standard Check-in: ${input.checkInTime}, Standard Check-out: ${input.checkOutTime}`,
    `- Early Check-in slots: ${earlyLines}`,
    `- Late Check-out slots: ${lateLines}`,
    `- Extra adult charge: ₹500/night when exceeding standard double occupancy (up to room max capacity).`,
    `- Room Categories & Live GST-Inclusive Rates:`,
    ...catalogLines,
    ``,
    `CURRENT GUEST SELECTION: ${
      input.currentSelections.filter((s) => s.rooms > 0).map((s) => `${s.room_type} x ${s.rooms}`).join(", ") || "None yet"
    }`,
    ``,
    `Respond strictly in JSON matching:`,
    `{`,
    `  "reply": "Concise, helpful guest-facing reply (2-4 sentences max, plain text).",`,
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
}): ConciergeResponse {
  const availableCats = input.categories.filter((c) => c.available > 0);
  const low = input.userMessage.toLowerCase();

  if (availableCats.length === 0) {
    return {
      reply: `All rooms at ${input.hotelName} are currently sold out for ${input.checkIn} to ${input.checkOut}. Please try different dates or chat with our Reception team on WhatsApp.`,
      quote: null,
      handoff_whatsapp: true,
      sold_out: true,
    };
  }

  if (/early|late|check[\s-]*in|check[\s-]*out|time/.test(low)) {
    return {
      reply: `Standard check-in at ${input.hotelName} is ${input.checkInTime} and check-out is ${input.checkOutTime}. Early check-in (from ₹500) and late check-out (from ₹500) slots are available during booking—you can select your preferred slot in Step 1.`,
      quote: null,
      handoff_whatsapp: false,
      sold_out: false,
    };
  }

  const lowest = availableCats[0];
  const perNight = lowest.nights > 0 ? Math.round(lowest.subtotal / lowest.nights) : lowest.subtotal;
  const quoteRes = computeConciergeQuote({
    categories: input.categories,
    check_in: input.checkIn,
    check_out: input.checkOut,
    adults: 2,
    children: 0,
    selections: [{ room_type: lowest.room_type_key, rooms: 1, adults_per_room: 2 }],
  });

  return {
    reply: `For ${input.checkIn} to ${input.checkOut}, ${availableCats.map((c) => c.type).join(" and ")} are available starting at ₹${perNight.toLocaleString("en-IN")}/night (incl. GST). Tap "Select & Proceed" below to lock your room or chat on WhatsApp for assistance.`,
    quote: quoteRes.quote,
    handoff_whatsapp: false,
    sold_out: false,
  };
}

export const chatBookingConcierge = createServerFn({ method: "POST" })
  .inputValidator((input) => conciergeInputSchema.parse(input))
  .handler(async ({ data }): Promise<ConciergeResponse> => {
    const propertyId = data.property_id || DEFAULT_PROPERTY_ID;
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    let checkIn = data.context.check_in;
    let checkOut = data.context.check_out;
    const availability = await loadBookingEngineAvailability(
      { check_in: checkIn, check_out: checkOut, guests: 2, property_id: propertyId },
      supabaseAdmin,
    );
    const hotelName = availability.property?.name || getPropertyDisplayName(propertyId);
    const checkInTime = "13:00";
    const checkOutTime = "11:00";
    const lastUserText = [...data.turns].reverse().find((t) => t.role === "user")?.text ?? "";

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

      let quote: ConciergeQuote | null = null;
      let soldOut = activeCategories.every((c) => c.available <= 0);
      if (parsed?.show_quote && proposedSelections.some((s) => s.rooms > 0)) {
        const qRes = computeConciergeQuote({
          categories: activeCategories,
          check_in: checkIn,
          check_out: checkOut,
          adults: Math.max(1, Math.floor(Number(proposed.adults ?? data.context.adults) || 2)),
          children: Math.max(0, Math.floor(Number(proposed.children ?? data.context.children) || 0)),
          selections: proposedSelections,
          early_slot: earlySlot,
          late_slot: lateSlot,
          guest_name: typeof proposed.guest_name === "string" ? proposed.guest_name.trim().slice(0, 80) : null,
          phone: typeof proposed.phone === "string" ? proposed.phone.replace(/\D/g, "").slice(-10) : null,
        });
        quote = qRes.quote;
        if (qRes.soldOut) soldOut = true;
      }

      const reply = String(parsed?.reply ?? "").trim() ||
        fallbackConciergeReply({
          hotelName,
          userMessage: lastUserText,
          categories: activeCategories,
          checkIn,
          checkOut,
          checkInTime,
          checkOutTime,
        }).reply;

      return {
        reply: soldOut && !quote
          ? `${reply} (Note: selected rooms are not available for ${checkIn} to ${checkOut}.)`
          : reply,
        quote,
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
      });
    }
  });
