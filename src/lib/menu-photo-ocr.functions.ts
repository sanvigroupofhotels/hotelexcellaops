import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { normalizeMenuPhotoResponse, type ExtractedMenuItem } from "@/lib/menu-photo-ocr";

/**
 * Extracts dish names, categories, dietary tags, and prices from a restaurant menu photo
 * using Lovable AI Gateway (Gemini 2.5 Flash vision).
 * NEVER writes to the database — caller shows an editable review table first.
 */
export const extractMenuItemsFromPhotoFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: { imageData: string }) => {
    const img = typeof data?.imageData === "string" ? data.imageData.trim() : "";
    if (!img.startsWith("data:image/")) {
      throw new Error("A valid menu photo image is required.");
    }
    return { imageData: img };
  })
  .handler(async ({ data }): Promise<{ items: ExtractedMenuItem[] }> => {
    const gatewayKey = process.env.LOVABLE_API_KEY;
    if (!gatewayKey) throw new Error("LOVABLE_API_KEY not configured");

    const systemPrompt = `You are a high-accuracy restaurant menu OCR engine for an Indian hotel PMS.
Read the menu photo and extract EVERY readable dish with its price.
Return ONLY valid JSON (no markdown fences) matching:
{
  "items": [
    {
      "name": "Chicken Biryani",
      "category": "Biryani",
      "dietary_type": "non_veg",
      "price": 240,
      "description": ""
    }
  ]
}
Rules:
- "dietary_type" must be one of: "veg", "non_veg", "egg". Default to "veg" if uncertain.
- "price" must be a plain number in INR (no ₹ symbol or commas). Skip items with no readable price.
- Preserve clear menu section headings as "category" (e.g., Starters, Biryani, South Indian, Beverages, Curries, Breads).
- Do not invent dishes not visible in the photo.`;

    const res = await fetch("https://ai.gateway.lovable.dev/v1/chat/completions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${gatewayKey}`,
      },
      body: JSON.stringify({
        model: "google/gemini-2.5-flash",
        messages: [
          { role: "system", content: systemPrompt },
          {
            role: "user",
            content: [
              { type: "text", text: "Extract all menu items, categories, dietary types, and INR prices from this photo. Return JSON only." },
              { type: "image_url", image_url: { url: data.imageData } },
            ],
          },
        ],
        temperature: 0,
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`Menu extraction failed (${res.status}): ${errText.slice(0, 160)}`);
    }

    const json: any = await res.json();
    const rawContent: string = json?.choices?.[0]?.message?.content ?? "";
    const cleaned = rawContent
      .trim()
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/i, "")
      .trim();

    let parsed: unknown = [];
    try {
      parsed = JSON.parse(cleaned);
    } catch {
      const match = cleaned.match(/\{[\s\S]*\}/);
      if (match) parsed = JSON.parse(match[0]);
      else throw new Error("Could not parse menu items from this photo. Please try a clearer image.");
    }

    return { items: normalizeMenuPhotoResponse(parsed) };
  });
