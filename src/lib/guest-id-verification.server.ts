export interface GuestIdOcrResult {
  readable: boolean;
  is_id_document: boolean;
  extracted_name: string | null;
  doc_type_detected: string | null;
  confidence: "high" | "medium" | "low";
  reason: string | null;
}

export function normalizeGuestIdOcrResponse(rawContent: string): GuestIdOcrResult {
  const cleaned = String(rawContent ?? "")
    .trim()
    .replace(/^```(?:json)?/i, "")
    .replace(/```$/, "")
    .trim();

  try {
    const parsed = JSON.parse(cleaned) as Partial<GuestIdOcrResult>;
    const confidence =
      parsed.confidence === "high" || parsed.confidence === "medium" ? parsed.confidence : "low";
    const extractedName =
      typeof parsed.extracted_name === "string" && parsed.extracted_name.trim()
        ? parsed.extracted_name.trim().slice(0, 120)
        : null;
    return {
      readable: Boolean(parsed.readable) && Boolean(extractedName),
      is_id_document: parsed.is_id_document !== false,
      extracted_name: extractedName,
      doc_type_detected:
        typeof parsed.doc_type_detected === "string" && parsed.doc_type_detected.trim()
          ? parsed.doc_type_detected.trim().slice(0, 60)
          : null,
      confidence,
      reason:
        typeof parsed.reason === "string" && parsed.reason.trim()
          ? parsed.reason.trim().slice(0, 200)
          : null,
    };
  } catch {
    return {
      readable: false,
      is_id_document: false,
      extracted_name: null,
      doc_type_detected: null,
      confidence: "low",
      reason: "Could not parse ID OCR response.",
    };
  }
}

/**
 * Server-only Gemini 2.5 Flash vision OCR for extracting the guest's full name
 * from the front of an Indian/international government ID card.
 * Never returns or logs raw ID numbers or image bytes.
 */
export async function verifyGuestIdImageWithAI(imageDataUrl: string): Promise<GuestIdOcrResult> {
  const gatewayKey = process.env.LOVABLE_API_KEY;
  if (!gatewayKey) throw new Error("LOVABLE_API_KEY not configured");

  const systemPrompt = `You are a strict Guest ID card verification OCR engine for an Indian hotel PMS.
Inspect the image and determine:
1. Whether it is a genuine government-issued photo ID card (Aadhaar, PAN, Passport, Driving License, Voter ID, or foreign passport/ID).
2. Whether the cardholder's printed full name is clearly readable.

Return ONLY a JSON object with these exact keys (no markdown fences):
{
  "readable": boolean,
  "is_id_document": boolean,
  "extracted_name": string | null,
  "doc_type_detected": string | null,
  "confidence": "high" | "medium" | "low",
  "reason": string | null
}

Rules:
- Do NOT return Aadhaar numbers, PAN numbers, passport numbers, or any ID number anywhere in the JSON.
- If the image is blurry, cropped, dark, glare-obscured, or the cardholder's name is unreadable, set "readable": false, "extracted_name": null, and explain briefly in "reason".
- If the image is not an ID document (e.g. blank page, selfie without ID, payment screenshot, random photo), set "is_id_document": false, "readable": false, "extracted_name": null.
- Never guess or invent a name that is not clearly printed on the ID.`;

  const res = await fetch("https://ai.gateway.lovable.dev/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${gatewayKey}` },
    body: JSON.stringify({
      model: "google/gemini-2.5-flash",
      messages: [
        { role: "system", content: systemPrompt },
        {
          role: "user",
          content: [
            {
              type: "text",
              text: "Read the cardholder's name from the front of this ID document. Return JSON only.",
            },
            { type: "image_url", image_url: { url: imageDataUrl } },
          ],
        },
      ],
      temperature: 0,
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`ID verification failed (${res.status}): ${errText.slice(0, 160)}`);
  }

  const json: any = await res.json();
  const text: string = json?.choices?.[0]?.message?.content ?? "";
  return normalizeGuestIdOcrResponse(text);
}
