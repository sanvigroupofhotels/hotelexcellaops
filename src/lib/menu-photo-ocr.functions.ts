import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  dedupeExtractedMenuItems,
  normalizeMenuPhotoResponse,
  type ExtractedMenuItem,
  type MenuExtractFileInput,
} from "@/lib/menu-photo-ocr";

const SYSTEM_PROMPT = `You are a high-accuracy restaurant menu extraction engine for an Indian hotel PMS.
Read the attached menu photo, PDF, or document text and extract EVERY readable dish with its price.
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
- Do not invent dishes not present in the uploaded file.`;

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
    if (match) return JSON.parse(match[0]);
    throw new Error("Could not parse menu items from this file. Please try a clearer file.");
  }
}

/**
 * Lightweight zero-dependency DOCX XML text extractor (reads word/document.xml
 * from the ZIP central entries using Node's built-in zlib). Falls back to
 * readable plain-text extraction for legacy binary .doc files.
 */
async function extractDocTextFromDataUrl(dataUrl: string, kind: "docx" | "doc"): Promise<string> {
  const base64 = dataUrl.includes(",") ? dataUrl.split(",")[1] : dataUrl;
  const buf = Buffer.from(base64, "base64");

  if (kind === "docx") {
    try {
      const zlib = await import("node:zlib");
      // Walk ZIP local file headers to locate word/document.xml
      let offset = 0;
      while (offset + 30 < buf.length) {
        if (buf.readUInt32LE(offset) !== 0x04034b50) break;
        const compression = buf.readUInt16LE(offset + 8);
        const compSize = buf.readUInt32LE(offset + 18);
        const nameLen = buf.readUInt16LE(offset + 26);
        const extraLen = buf.readUInt16LE(offset + 28);
        const nameStart = offset + 30;
        const fileName = buf.subarray(nameStart, nameStart + nameLen).toString("utf8");
        const dataStart = nameStart + nameLen + extraLen;
        const dataEnd = compSize > 0 ? dataStart + compSize : buf.length;
        if (fileName === "word/document.xml" && compSize > 0) {
          const compressed = buf.subarray(dataStart, dataEnd);
          const xml =
            compression === 8
              ? zlib.inflateRawSync(compressed).toString("utf8")
              : compressed.toString("utf8");
          const text = xml
            .replace(/<\/w:p>/g, "\n")
            .replace(/<\/w:tr>/g, "\n")
            .replace(/<\/w:tc>/g, " | ")
            .replace(/<[^>]+>/g, "")
            .replace(/&amp;/g, "&")
            .replace(/&lt;/g, "<")
            .replace(/&gt;/g, ">")
            .replace(/[ \t]+/g, " ")
            .replace(/\n{3,}/g, "\n\n")
            .trim();
          if (text) return text.slice(0, 60_000);
        }
        offset = dataEnd;
      }
    } catch {
      // Fallback below
    }
  }

  // Fallback for legacy binary .doc or non-standard docx
  const rawAscii = buf.toString("latin1");
  const chunks = rawAscii.match(/[A-Za-z0-9₹.,:&()/\-\s]{4,}/g) ?? [];
  return chunks.join("\n").replace(/\s{2,}/g, " ").trim().slice(0, 40_000);
}

async function callGatewayForFile(gatewayKey: string, file: MenuExtractFileInput): Promise<ExtractedMenuItem[]> {
  let userContent: any;
  if (file.kind === "image" || file.kind === "pdf") {
    if (!file.dataUrl) throw new Error(`Missing file data for ${file.name}`);
    userContent = [
      {
        type: "text",
        text: `Extract all menu items, categories, dietary types, and INR prices from "${file.name}". Return JSON only.`,
      },
      { type: "image_url", image_url: { url: file.dataUrl } },
    ];
  } else if (file.kind === "text") {
    const text = (file.textContent ?? "").trim().slice(0, 60_000);
    if (!text) return [];
    userContent = `Extract all menu items, categories, dietary types, and INR prices from "${file.name}". Return JSON only.\n\n---\n${text}`;
  } else {
    if (!file.dataUrl) throw new Error(`Missing document data for ${file.name}`);
    const extractedText = await extractDocTextFromDataUrl(file.dataUrl, file.kind);
    if (!extractedText) {
      throw new Error(`Could not read text from "${file.name}". Try exporting it as PDF or photo.`);
    }
    userContent = `Extract all menu items, categories, dietary types, and INR prices from "${file.name}". Return JSON only.\n\n---\n${extractedText}`;
  }

  const res = await fetch("https://ai.gateway.lovable.dev/v1/chat/completions", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${gatewayKey}`,
    },
    body: JSON.stringify({
      model: "google/gemini-2.5-flash",
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: userContent },
      ],
      temperature: 0,
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Extraction failed for "${file.name}" (${res.status}): ${errText.slice(0, 140)}`);
  }

  const json: any = await res.json();
  const rawContent: string = json?.choices?.[0]?.message?.content ?? "";
  return normalizeMenuPhotoResponse(parseAiJson(rawContent));
}

/**
 * Extracts and deduplicates menu items across any single or mixed batch of
 * photos, PDFs, Word docs (.doc/.docx), or text/CSV files.
 * NEVER writes to the database — caller presents an editable review table first.
 */
export const extractMenuItemsFromFilesFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: { files: MenuExtractFileInput[] }) => {
    const files = Array.isArray(data?.files) ? data.files : [];
    if (files.length === 0) throw new Error("Please select at least one photo, PDF, or document.");
    if (files.length > 20) throw new Error("Please upload up to 20 files at a time.");
    return { files };
  })
  .handler(async ({ data }): Promise<{ items: ExtractedMenuItem[]; fileErrors: string[]; processedCount: number }> => {
    const gatewayKey = process.env.LOVABLE_API_KEY;
    if (!gatewayKey) throw new Error("LOVABLE_API_KEY not configured");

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
      items: dedupeExtractedMenuItems(allItems),
      fileErrors,
      processedCount,
    };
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
