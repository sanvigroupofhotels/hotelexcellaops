import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import {
  DEFAULT_PROPERTY_ID,
  getPropertyDisplayName,
  normalizePropertyId,
  scopedSettingKey,
} from "@/lib/property-domain";
import {
  buildFallbackReviewDraft,
  REVIEW_HIGHLIGHT_OPTIONS,
  resolvePropertyGoogleReviewUrl,
  type ReviewLanguage,
} from "@/lib/review-assistant-core";

const RATE_WINDOW_MS = 10 * 60 * 1000; // 10 minutes
const MAX_AI_DRAFTS_PER_WINDOW = 12;
const MAX_FEEDBACK_PER_WINDOW = 6;

const aiDraftRateBuckets = new Map<string, number[]>();
const feedbackRateBuckets = new Map<string, number[]>();

function takeRateSlot(
  buckets: Map<string, number[]>,
  key: string,
  maxPerWindow: number,
  nowMs = Date.now(),
): boolean {
  const cutoff = nowMs - RATE_WINDOW_MS;
  const kept = (buckets.get(key) ?? []).filter((t) => t > cutoff);
  if (kept.length >= maxPerWindow) {
    buckets.set(key, kept);
    return false;
  }
  kept.push(nowMs);
  buckets.set(key, kept);
  return true;
}

export interface PublicReviewContext {
  propertyId: string;
  propertyName: string;
  shortName: string;
  phone: string | null;
  googleReviewUrl: string | null;
}

export const getPublicReviewContextFn = createServerFn({ method: "POST" })
  .inputValidator((input) =>
    z
      .object({
        property: z.string().max(120).optional().nullable(),
      })
      .parse(input ?? {}),
  )
  .handler(async ({ data }): Promise<PublicReviewContext> => {
    const propertyId = normalizePropertyId(data.property ?? DEFAULT_PROPERTY_ID);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const [propRes, settingRes] = await Promise.all([
      supabaseAdmin
        .from("properties" as any)
        .select("id,name,phone")
        .eq("id", propertyId)
        .maybeSingle(),
      supabaseAdmin
        .from("app_settings")
        .select("value")
        .eq("key", scopedSettingKey("external_review_url", propertyId))
        .maybeSingle(),
    ]);

    const propRow = (propRes as any)?.data as { id?: string; name?: string; phone?: string | null } | null;
    const propertyName = propRow?.name?.trim() || getPropertyDisplayName(propertyId);
    const shortName =
      propertyId === DEFAULT_PROPERTY_ID
        ? propertyName
        : propertyName.replace(/^hotel\s+(the\s+)?/i, "").trim() || propertyName;
    const googleReviewUrl = resolvePropertyGoogleReviewUrl(propertyId, (settingRes as any)?.data?.value);

    return {
      propertyId,
      propertyName,
      shortName,
      phone: propRow?.phone?.trim() || null,
      googleReviewUrl,
    };
  });

export const generateReviewDraftFn = createServerFn({ method: "POST" })
  .inputValidator((input) =>
    z
      .object({
        propertyId: z.string().max(120).optional().nullable(),
        stars: z.number().int().min(1).max(5),
        highlights: z.array(z.string().max(40)).max(6).default([]),
        language: z.enum(["en", "hi", "te"]).default("en"),
        staffShoutout: z.string().max(80).optional().nullable(),
        existingText: z.string().max(1500).optional().nullable(),
        clientKey: z.string().max(80).optional().nullable(),
        variationSeed: z.number().int().min(0).max(1000).optional().default(0),
      })
      .parse(input),
  )
  .handler(
    async ({
      data,
    }): Promise<{
      draft: string;
      source: "ai" | "template" | "user";
      rateLimited?: boolean;
      preservedUserText?: boolean;
    }> => {
      const propertyId = normalizePropertyId(data.propertyId ?? DEFAULT_PROPERTY_ID);
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

      let propertyName = getPropertyDisplayName(propertyId);
      try {
        const { data: propRow } = await supabaseAdmin
          .from("properties" as any)
          .select("name")
          .eq("id", propertyId)
          .maybeSingle();
        if ((propRow as any)?.name) propertyName = String((propRow as any).name).trim();
      } catch {
        /* fallback to canonical display name */
      }

      const trimmedExisting = data.existingText?.trim() || "";
      const fallbackOrPreserve = (rateLimited?: boolean) => {
        if (trimmedExisting) {
          return {
            draft: trimmedExisting,
            source: "user" as const,
            rateLimited,
            preservedUserText: true,
          };
        }
        return {
          draft: buildFallbackReviewDraft({
            propertyName,
            stars: data.stars,
            highlights: data.highlights,
            language: data.language,
            staffShoutout: data.staffShoutout,
            variationSeed: data.variationSeed,
          }),
          source: "template" as const,
          rateLimited,
        };
      };

      const rateKey = `${propertyId}:${(data.clientKey ?? "anon").slice(0, 48)}`;
      const allowed = takeRateSlot(aiDraftRateBuckets, rateKey, MAX_AI_DRAFTS_PER_WINDOW);
      if (!allowed) {
        return fallbackOrPreserve(true);
      }

      const apiKey = process.env.LOVABLE_API_KEY?.trim();
      if (!apiKey) {
        return fallbackOrPreserve(false);
      }

      const highlightLabels = REVIEW_HIGHLIGHT_OPTIONS.filter((h) => data.highlights.includes(h.id)).map(
        (h) => h.label,
      );
      const langLabel: Record<ReviewLanguage, string> = {
        en: "natural English",
        hi: "natural Hindi (Devanagari script)",
        te: "natural Telugu (Telugu script)",
      };

      const systemPrompt = trimmedExisting
        ? [
            `You polish a hotel guest's own review for ${propertyName} in ${langLabel[data.language]}.`,
            "Improve grammar, clarity, and natural flow while preserving all of the guest's points, tone, and similar detail/length. Never shorten or summarize a multi-sentence review into one short phrase.",
            "Only weave in the selected highlights or staff shoutout if provided. Never invent amenities, room numbers, prices, or claims not mentioned.",
            "Output ONLY the complete polished review text with no quotes or markdown.",
          ].join(" ")
        : [
            `You help a hotel guest draft an authentic, complete 2-4 sentence Google review for ${propertyName}.`,
            `Write in ${langLabel[data.language]}.`,
            "Use ONLY the highlights and optional staff shoutout provided by the guest. Never invent amenities, room numbers, prices, or claims not mentioned.",
            "Keep the tone warm, natural, and human (avoid clichés or marketing buzzwords). Output ONLY the review text with no quotes or markdown.",
          ].join(" ");

      const userPrompt = [
        `Rating: ${data.stars}/5 stars`,
        trimmedExisting ? `Guest's draft to polish:\n${trimmedExisting}` : null,
        highlightLabels.length > 0
          ? `Highlights: ${highlightLabels.join(", ")}`
          : trimmedExisting
            ? null
            : "Highlights: Overall pleasant stay",
        data.staffShoutout?.trim() ? `Staff shoutout: ${data.staffShoutout.trim()}` : null,
        data.variationSeed > 0 ? `Variation #${data.variationSeed}` : null,
      ]
        .filter(Boolean)
        .join("\n");

      try {
        const res = await fetch("https://ai.gateway.lovable.dev/v1/chat/completions", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model: "google/gemini-3.8-flash",
            temperature: trimmedExisting ? 0.4 : 0.7,
            max_tokens: 1024,
            messages: [
              { role: "system", content: systemPrompt },
              { role: "user", content: userPrompt },
            ],
          }),
        });

        if (!res.ok) {
          throw new Error(`AI gateway ${res.status}`);
        }
        const json = (await res.json()) as any;
        const text = String(json?.choices?.[0]?.message?.content ?? "").trim();
        if (!text) {
          throw new Error("Empty AI draft");
        }
        // Guard against truncated model responses shrinking a guest's written review into a tiny fragment.
        if (
          trimmedExisting.length >= 40 &&
          text.length < Math.max(35, Math.floor(trimmedExisting.length * 0.45))
        ) {
          return fallbackOrPreserve(false);
        }
        return { draft: text, source: "ai" };
      } catch {
        return fallbackOrPreserve(false);
      }
    },
  );

export const submitPublicReviewFeedbackFn = createServerFn({ method: "POST" })
  .inputValidator((input) =>
    z
      .object({
        propertyId: z.string().max(120).optional().nullable(),
        rating: z.number().int().min(1).max(5),
        feedbackText: z.string().trim().min(2).max(2000),
        roomNumber: z.string().trim().max(24).optional().nullable(),
        guestName: z.string().trim().max(80).optional().nullable(),
        phone: z.string().trim().max(24).optional().nullable(),
        orderReference: z.string().trim().max(48).optional().nullable(),
        highlights: z.array(z.string().max(40)).max(6).optional().default([]),
        source: z.enum(["nfc", "qr", "link", "dining"]).optional().default("qr"),
        clientKey: z.string().max(80).optional().nullable(),
      })
      .parse(input),
  )
  .handler(async ({ data }): Promise<{ ok: boolean; rateLimited?: boolean }> => {
    const propertyId = normalizePropertyId(data.propertyId ?? DEFAULT_PROPERTY_ID);
    const rateKey = `${propertyId}:${(data.clientKey ?? "anon").slice(0, 48)}`;
    if (!takeRateSlot(feedbackRateBuckets, rateKey, MAX_FEEDBACK_PER_WINDOW)) {
      return { ok: false, rateLimited: true };
    }

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const stars = "★".repeat(Math.max(1, Math.min(5, data.rating)));
    const room = data.roomNumber?.trim() || null;
    const guest = data.guestName?.trim() || null;
    const phone = data.phone?.trim() || null;
    const orderRef = data.orderReference?.trim() || null;
    const sourceLabel =
      data.source === "nfc"
        ? "NFC Tag"
        : data.source === "dining"
          ? "In-Room Dining"
          : data.source === "qr"
            ? "QR Standee"
            : "Direct Link";

    const titleParts = [
      data.rating <= 3
        ? orderRef
          ? `Urgent Dining Feedback (${stars})`
          : `Urgent Guest Feedback (${stars})`
        : `Guest Feedback (${stars})`,
      orderRef ? `#${orderRef}` : null,
      room ? `Room ${room}` : null,
    ].filter(Boolean);

    const bodyLines = [
      orderRef ? `Order: #${orderRef}` : null,
      room ? `Room: ${room}` : "Room: Not specified (Walk-in / Counter)",
      guest ? `Guest: ${guest}` : null,
      phone ? `Phone: ${phone}` : null,
      `Source: ${sourceLabel}`,
      `Feedback: ${data.feedbackText.slice(0, 400)}`,
    ].filter(Boolean);

    const { error } = await supabaseAdmin.from("notifications" as any).insert({
      type: data.rating <= 3 ? "review_recovery_urgent" : "review_received",
      title: titleParts.join(" · "),
      body: bodyLines.join("\n"),
      entity_type: "review",
      entity_id: null,
      entity_reference: orderRef ? `#${orderRef}` : room ? `Room ${room}` : `${data.rating}/5`,
      priority: data.rating <= 3 ? "high" : "normal",
      audience_role: "operations",
      user_id: null,
      property_id: propertyId,
      status: "unread",
      metadata: {
        property_id: propertyId,
        rating: data.rating,
        room_number: room,
        order_reference: orderRef,
        guest_name: guest,
        phone,
        highlights: data.highlights,
        source: data.source,
      },
    });
    if (error) throw error;

    return { ok: true };
  });
