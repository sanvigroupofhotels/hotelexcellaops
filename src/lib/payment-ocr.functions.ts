import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  assertValidPaymentOcrResult,
  normalizePaymentOcrResponse,
} from "@/lib/payment-ocr-validation";

/**
 * Extract and verify payment details from a UPI / payment-app screenshot or bank receipt
 * using Lovable AI Gateway (Gemini 2.5 Flash, vision).
 *
 * Input: either `imagePath` (bucket path in `payment-screenshots`) or `imageData`
 * (compressed base64 data URL from Copilot chat).
 * Validation: strictly verifies the image is a completed payment receipt (PhonePe, GPay,
 *             Paytm, BHIM, Bank debit advice, POS card slip, IMPS/NEFT). If invalid,
 *             removes any uploaded bucket file and throws a descriptive rejection error.
 *
 * The handler NEVER auto-saves payment records.
 */
const UUID_SEGMENT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function assertPaymentOcrAuthorized(
  callerSupabase: any,
  imagePath?: string,
): Promise<string | undefined> {
  if (!callerSupabase) {
    throw new Error("Unauthorized");
  }
  const { data: canAccess, error } = await callerSupabase.rpc("can_access_frontdesk_data");
  if (error) throw error;
  if (!canAccess) {
    throw new Error("Forbidden: front-desk authorization required for payment OCR.");
  }

  if (imagePath) {
    const normalized = imagePath.trim().replace(/^\/+/, "");
    if (!normalized || normalized.includes("..") || normalized.includes("\\")) {
      throw new Error("Forbidden: invalid payment screenshot path.");
    }
    const prefix = normalized.split("/")[0] ?? "";
    if (UUID_SEGMENT_RE.test(prefix)) {
      const { data: visibleBooking, error: visErr } = await callerSupabase
        .from("bookings")
        .select("id")
        .eq("id", prefix)
        .maybeSingle();
      if (visErr) throw visErr;
      if (!visibleBooking?.id) {
        throw new Error("Forbidden: not authorized to access this booking's payment screenshot.");
      }
    } else if (prefix === "_orphan") {
      // Enforce caller-scoped Storage RLS (migration 0102: owner = auth.uid() OR is_admin() OR linked booking).
      const { data: signed, error: signErr } = await callerSupabase.storage
        .from("payment-screenshots")
        .createSignedUrl(normalized, 60);
      if (signErr || !signed?.signedUrl) {
        throw new Error("Forbidden: not authorized to access this orphan payment screenshot.");
      }
    } else {
      throw new Error("Forbidden: invalid payment screenshot path scope.");
    }
    return normalized;
  }
  return undefined;
}

export const extractPaymentDetails = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: { imagePath?: string; imageData?: string }) => {
    const hasPath = typeof data?.imagePath === "string" && data.imagePath.trim().length > 0;
    const hasDataUrl = typeof data?.imageData === "string" && data.imageData.trim().startsWith("data:image/");
    if (!hasPath && !hasDataUrl) {
      throw new Error("imagePath or imageData is required");
    }
    return data;
  })
  .handler(async ({ data, context }) => {
    const normalizedPath = await assertPaymentOcrAuthorized(context.supabase, data.imagePath);
    const gatewayKey = process.env.LOVABLE_API_KEY;
    if (!gatewayKey) throw new Error("LOVABLE_API_KEY not configured");

    let dataUrl: string;
    if (normalizedPath) {
      // Download via caller-scoped client so Storage RLS (including _orphan owner check) is enforced.
      const dl = await context.supabase.storage.from("payment-screenshots").download(normalizedPath);
      if (dl.error || !dl.data) {
        throw new Error(`Could not read screenshot: ${dl.error?.message ?? "not found"}`);
      }
      const buf = Buffer.from(await dl.data.arrayBuffer());
      const mime = dl.data.type || "image/jpeg";
      dataUrl = `data:${mime};base64,${buf.toString("base64")}`;
    } else {
      dataUrl = data.imageData!.trim();
    }

    const systemPrompt = `You are a strict financial receipt verification & OCR engine for an Indian hotel PMS.
Inspect the image and classify whether it is a genuine, COMPLETED Indian payment confirmation screenshot or receipt:
- Valid examples: PhonePe, Google Pay (GPay), Paytm, BHIM, Amazon Pay, BharatPe, WhatsApp Pay, bank transfer/IMPS/NEFT/RTGS debit advice, or POS card slip clearly showing a successful/completed payment.
- Invalid examples (MUST set "is_valid_payment": false): random photos, selfies, ID cards, hotel invoices/quotations/bills, pending/processing/failed/declined transactions, QR code screens without completed payment, or e-commerce carts.

Return ONLY a JSON object with these keys (no markdown fences):
{
  "is_valid_payment": boolean,
  "rejection_reason": string,       // required when is_valid_payment is false
  "amount": number,                 // rupees paid, numeric only, no symbol or commas
  "amount_confidence": "high" | "low" | "unreadable",
  "txn_id": string,                 // UTR / transaction reference number
  "date": string,                   // YYYY-MM-DD
  "time": string,                   // HH:MM in 24h
  "app": string,                    // PhonePe | GPay | Paytm | BHIM | Bank Transfer | Card Slip | BharatPe | UPI
  "payer_name": string,
  "merchant_name": string,          // Paid To / destination VPA or merchant
  "raw_text": string                // relevant readable text
}
Rules:
- Set "amount_confidence": "high" ONLY when the paid Rupee amount is crystal clear and unambiguous.
- Set "amount_confidence": "low" or "unreadable" if cropped, blurry, ambiguous, or unreadable.
- Do not invent or guess missing values.`;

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
                text: "Verify whether this is a completed payment confirmation screenshot/receipt and extract payment details. Return JSON only.",
              },
              { type: "image_url", image_url: { url: dataUrl } },
            ],
          },
        ],
        temperature: 0,
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`AI extract failed (${res.status}): ${errText.slice(0, 200)}`);
    }
    const json: any = await res.json();
    const text: string = json?.choices?.[0]?.message?.content ?? "";

    const extracted = normalizePaymentOcrResponse(text);
    if (!extracted.is_valid_payment) {
      if (normalizedPath) {
        await context.supabase.storage.from("payment-screenshots").remove([normalizedPath]).catch(() => {});
      }
      assertValidPaymentOcrResult(extracted);
    }

    return {
      extracted,
      raw_text: text,
      image_path: normalizedPath ?? null,
    };
  });
