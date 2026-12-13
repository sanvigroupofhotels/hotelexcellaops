import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  dedupeExtractedMenuItems,
  normalizeMenuPhotoResponse,
  type ExtractedMenuItem,
  type MenuExtractFileInput,
} from "@/lib/menu-photo-ocr";

const GATEWAY_URL = "https://ai.gateway.lovable.dev/v1/chat/completions";
const GATEWAY_TIMEOUT_MS = 35_000;

const SYSTEM_PROMPT = `Extract every readable restaurant menu dish with its INR price.
Return ONLY JSON (no markdown fences):
{"items":[{"name":"Chicken Biryani","category":"Biryani","dietary_type":"non_veg","price":240,"description":""}]}
Rules:
- dietary_type: "veg", "non_veg", or "egg" (default "veg").
- price: plain number in INR (no symbol/commas). Skip items without a price.
- Keep menu section headings as category. Do not invent dishes.`;

function parseAiJson(rawContent: string): unknown {
  const cleaned = rawContent
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (match) {
      try {
        return JSON.parse(match[0]);
      } catch {
        // Fall through to truncated array recovery
      }
    }
    // Recover complete objects even if the gateway truncated a very large menu
    const objMatches = cleaned.match(/\{[^{}]*"name"\s*:\s*"[^"]+"[^{}]*"price"\s*:\s*[^,}\s]+[^{}]*\}/g);
    if (objMatches && objMatches.length > 0) {
      const recovered: unknown[] = [];
      for (const m of objMatches) {
        try {
          recovered.push(JSON.parse(m));
        } catch {
          // skip malformed entry
        }
      }
      if (recovered.length > 0) return { items: recovered };
    }
    throw new Error("Could not parse menu items from this file. Please try a clearer image or smaller PDF.");
  }
}

function decodeBase64ToBytes(dataUrl: string): Uint8Array {
  const base64 = dataUrl.includes(",") ? dataUrl.split(",")[1] : dataUrl;
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/**
 * Edge-safe plain-text fallback for binary .doc/.docx sent directly to the server
 * (the browser already extracts full .docx XML via DecompressionStream when possible).
 */
function extractAsciiTextFallback(dataUrl: string): string {
  const bytes = decodeBase64ToBytes(dataUrl);
  const decoder = new TextDecoder("latin1");
  const raw = decoder.decode(bytes);
  const chunks = raw.match(/[A-Za-z0-9₹.,:&()/\-\s]{4,}/g) ?? [];
  return chunks.join("\n").replace(/\s{2,}/g, " ").trim().slice(0, 40_000);
}

async function fetchGateway(gatewayKey: string, userContent: any): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GATEWAY_TIMEOUT_MS);
  try {
    return await fetch(GATEWAY_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${gatewayKey}`,
      },
      body: JSON.stringify({
        model: "google/gemini-2.5-flash",
        max_tokens: 4096,
        temperature: 0,
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: userContent },
        ],
      }),
      signal: controller.signal,
    });
  } catch (err: any) {
    if (err?.name === "AbortError") {
      throw new Error("Extraction timed out. Please upload a smaller photo/PDF or fewer pages at once.");
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function callGatewayForFile(gatewayKey: string, file: MenuExtractFileInput): Promise<ExtractedMenuItem[]> {
  let res: Response;

  if (file.kind === "image") {
    if (!file.dataUrl) throw new Error(`Missing image data for ${file.name}`);
    res = await fetchGateway(gatewayKey, [
      { type: "text", text: `Extract all menu items and INR prices from "${file.name}". Return JSON only.` },
      { type: "image_url", image_url: { url: file.dataUrl } },
    ]);
  } else if (file.kind === "pdf") {
    if (!file.dataUrl) throw new Error(`Missing PDF data for ${file.name}`);
    // Try OpenAI-compatible file attachment first; fall back to image_url if rejected (400/422)
    res = await fetchGateway(gatewayKey, [
      { type: "text", text: `Extract all menu items and INR prices from PDF "${file.name}". Return JSON only.` },
      { type: "file", file: { filename: file.name, file_data: file.dataUrl } },
    ]);
    if (res.status === 400 || res.status === 422) {
      res = await fetchGateway(gatewayKey, [
        { type: "text", text: `Extract all menu items and INR prices from PDF "${file.name}". Return JSON only.` },
        { type: "image_url", image_url: { url: file.dataUrl } },
      ]);
    }
  } else if (file.kind === "text") {
    const text = (file.textContent ?? "").trim().slice(0, 50_000);
    if (!text) return [];
    res = await fetchGateway(
      gatewayKey,
      `Extract all menu items and INR prices from "${file.name}". Return JSON only.\n\n---\n${text}`,
    );
  } else {
    const text = (file.textContent ?? "").trim() || (file.dataUrl ? extractAsciiTextFallback(file.dataUrl) : "");
    if (!text) {
      throw new Error(`Could not read text from "${file.name}". Try saving it as PDF or taking a clear photo.`);
    }
    res = await fetchGateway(
      gatewayKey,
      `Extract all menu items and INR prices from "${file.name}". Return JSON only.\n\n---\n${text.slice(0, 50_000)}`,
    );
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`AI extraction failed (${res.status}): ${errText.slice(0, 140) || "Gateway error"}`);
  }

  const json: any = await res.json();
  const rawContent: string = json?.choices?.[0]?.message?.content ?? "";
  if (!rawContent.trim()) {
    throw new Error(`Empty response for "${file.name}". Please try a clearer image or PDF.`);
  }
  return normalizeMenuPhotoResponse(parseAiJson(rawContent));
}

export type ExtractMenuFilesResult = {
  ok: boolean;
  items: ExtractedMenuItem[];
  fileErrors: string[];
  processedCount: number;
};

/**
 * Extracts and deduplicates menu items from uploaded photo(s), PDF(s), doc(s), or text/CSV.
 * Edge/Cloudflare Worker safe (no Node built-ins) and ALWAYS returns a structured response
 * instead of throwing an opaque 500 Internal Server Error.
 */
export const extractMenuItemsFromFilesFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: { files: MenuExtractFileInput[] }) => {
    const files = Array.isArray(data?.files) ? data.files : [];
    if (files.length === 0) throw new Error("Please select at least one photo, PDF, or document.");
    if (files.length > 20) throw new Error("Please upload up to 20 files at a time.");
    return { files };
  })
  .handler(async ({ data }): Promise<ExtractMenuFilesResult> => {
    try {
      const gatewayKey = process.env.LOVABLE_API_KEY;
      if (!gatewayKey) {
        return {
          ok: false,
          items: [],
          fileErrors: ["AI extraction is not configured (missing LOVABLE_API_KEY)."],
          processedCount: 0,
        };
      }

      const allItems: ExtractedMenuItem[] = [];
      const fileErrors: string[] = [];
      let processedCount = 0;

      for (const file of data.files) {
        try {
          const extracted = await callGatewayForFile(gatewayKey, file);
          allItems.push(...extracted);
          processedCount++;
        } catch (err: any) {
          fileErrors.push(`${file.name}: ${err?.message || "Extraction failed"}`);
        }
      }

      return {
        ok: processedCount > 0 || fileErrors.length === 0,
        items: dedupeExtractedMenuItems(allItems),
        fileErrors,
        processedCount,
      };
    } catch (err: any) {
      return {
        ok: false,
        items: [],
        fileErrors: [err?.message || "Menu extraction failed unexpectedly."],
        processedCount: 0,
      };
    }
  });

/** Kept for backward compatibility with single-photo callers. */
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
    const items = await callGatewayForFile(gatewayKey, {
      name: "menu-photo.jpg",
      kind: "image",
      dataUrl: data.imageData,
    });
    return { items };
  });
