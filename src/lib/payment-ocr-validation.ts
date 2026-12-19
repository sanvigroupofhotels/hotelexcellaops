export const INVALID_PAYMENT_ATTACHMENT_ERROR =
  "Invalid attachment: Please upload a valid payment success screenshot (PhonePe, GPay, Paytm, UPI, or Bank receipt).";

export const SCREENSHOT_AMOUNT_MISMATCH_ERROR =
  "The amount, the booking amount, and the screenshots are not matching.";

export type PaymentAmountConfidence = "high" | "low" | "unreadable";

export interface ValidatedPaymentOcrResult {
  is_valid_payment: boolean;
  rejection_reason?: string;
  amount?: number;
  amount_confidence: PaymentAmountConfidence;
  txn_id?: string;
  date?: string;
  time?: string;
  app?: string;
  payer_name?: string;
  merchant_name?: string;
  raw_text?: string;
  payee_match: boolean;
  ocr_payee_unverified?: boolean;
}

export function isSuperAdminPaymentEmail(email?: string | null, role?: string | null): boolean {
  if ((role ?? "").trim().toLowerCase() === "admin") return true;
  const normalized = (email ?? "").trim().toLowerCase();
  if (!normalized) return false;
  return normalized === "shobhan.india@gmail.com";
}

const PROPERTY_PAYEE_KEYWORDS = [
  "hotel excella",
  "excella",
  "sanvi group",
  "sanvi",
  "sunrise inn",
  "sunrise",
] as const;

export interface VerifyPaymentPayeeOptions {
  propertyId?: string | null;
  upiId?: string | null;
  merchantKeywords?: string[];
}

/**
 * Advisory check verifying whether the extracted merchant / Paid-To name matches
 * known hotel/group business names or the configured property UPI VPA.
 * Never rejects a payment — callers mark `ocr_payee_unverified` for Super Admin review.
 */
export function verifyPaymentPayee(
  extractedMerchant?: string | null,
  propertyOrOpts?: string | null | VerifyPaymentPayeeOptions,
): { isMatch: boolean; normalizedMerchant: string } {
  const normalizedMerchant = String(extractedMerchant ?? "")
    .trim()
    .replace(/\s+/g, " ");
  if (!normalizedMerchant) {
    return { isMatch: false, normalizedMerchant: "" };
  }

  const lower = normalizedMerchant.toLowerCase();
  const opts: VerifyPaymentPayeeOptions =
    typeof propertyOrOpts === "string" || propertyOrOpts == null
      ? { propertyId: propertyOrOpts ?? null }
      : propertyOrOpts;

  const candidates: string[] = [...PROPERTY_PAYEE_KEYWORDS];
  if (opts.propertyId) {
    const cleanProp = opts.propertyId
      .toLowerCase()
      .replace(/^hotel-/, "")
      .replace(/-/g, " ")
      .trim();
    if (cleanProp) candidates.push(cleanProp);
  }
  if (opts.upiId) {
    const cleanUpi = opts.upiId.trim().toLowerCase();
    if (cleanUpi) {
      candidates.push(cleanUpi);
      const handle = cleanUpi.split("@")[0]?.trim();
      if (handle && handle.length >= 4) candidates.push(handle);
    }
  }
  if (Array.isArray(opts.merchantKeywords)) {
    for (const kw of opts.merchantKeywords) {
      const cleanKw = String(kw ?? "").trim().toLowerCase();
      if (cleanKw) candidates.push(cleanKw);
    }
  }

  const isMatch = candidates.some((kw) => lower.includes(kw));
  return { isMatch, normalizedMerchant };
}

export function isPaymentAuditFlagged(row: {
  ocr_amount_unverified?: boolean | null;
  ocr_payee_unverified?: boolean | null;
  ocr_flag_cleared_at?: string | null;
}): boolean {
  if (row.ocr_flag_cleared_at) return false;
  return Boolean(row.ocr_amount_unverified || row.ocr_payee_unverified);
}

function parseNumericAmount(value: unknown): number | undefined {
  if (typeof value === "number") {
    return Number.isFinite(value) && value > 0 ? value : undefined;
  }
  if (typeof value === "string") {
    const cleaned = value.replace(/[₹,\s]/g, "");
    if (!cleaned) return undefined;
    const n = Number(cleaned);
    return Number.isFinite(n) && n > 0 ? n : undefined;
  }
  return undefined;
}

function normalizeConfidence(
  raw: unknown,
  hasValidAmount: boolean,
): PaymentAmountConfidence {
  if (!hasValidAmount) return "unreadable";
  const s = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (s === "high") return "high";
  if (s === "low") return "low";
  if (s === "unreadable") return "unreadable";
  return "low";
}

/**
 * Parses raw LLM text output into a strongly typed payment verification result.
 * Never defaults missing/malformed responses to valid.
 */
export function normalizePaymentOcrResponse(rawText: string): ValidatedPaymentOcrResult {
  let parsed: Record<string, any> = {};
  try {
    const stripped = rawText.trim().replace(/^```(?:json)?/i, "").replace(/```$/i, "").trim();
    parsed = JSON.parse(stripped);
  } catch {
    return {
      is_valid_payment: false,
      rejection_reason: "Unparseable OCR response",
      amount_confidence: "unreadable",
      raw_text: rawText,
      payee_match: false,
    };
  }

  const isValid = parsed?.is_valid_payment === true;
  const amount = parseNumericAmount(parsed?.amount);
  const amountConfidence = normalizeConfidence(parsed?.amount_confidence, amount !== undefined);

  const strOrUndef = (v: unknown) =>
    typeof v === "string" && v.trim() ? v.trim() : undefined;

  const merchantName = strOrUndef(parsed?.merchant_name);
  const payeeCheck = verifyPaymentPayee(merchantName);

  return {
    is_valid_payment: isValid,
    rejection_reason: strOrUndef(parsed?.rejection_reason),
    amount,
    amount_confidence: amountConfidence,
    txn_id: strOrUndef(parsed?.txn_id),
    date: strOrUndef(parsed?.date),
    time: strOrUndef(parsed?.time),
    app: strOrUndef(parsed?.app),
    payer_name: strOrUndef(parsed?.payer_name),
    merchant_name: merchantName,
    raw_text: strOrUndef(parsed?.raw_text) ?? rawText,
    payee_match: isValid ? payeeCheck.isMatch : false,
    ocr_payee_unverified: isValid ? !payeeCheck.isMatch : false,
  };
}

/**
 * Throws INVALID_PAYMENT_ATTACHMENT_ERROR unless the OCR classification explicitly confirmed
 * a completed payment receipt (`is_valid_payment === true`).
 */
export function assertValidPaymentOcrResult(
  extracted: Partial<ValidatedPaymentOcrResult> | null | undefined,
): asserts extracted is ValidatedPaymentOcrResult {
  if (!extracted || extracted.is_valid_payment !== true) {
    throw new Error(INVALID_PAYMENT_ATTACHMENT_ERROR);
  }
}

/**
 * Validates that the submitted payment amount has not been tampered with relative to
 * high-confidence AI OCR extraction. Exempts refunds and Super Admin.
 */
export function assertSubmittedAmountMatchesVerifiedOcr(opts: {
  amount: number;
  email?: string | null;
  role?: string | null;
  isRefund?: boolean;
  ocrData?: Partial<ValidatedPaymentOcrResult> | null;
}): void {
  if (opts.isRefund) return;
  if (isSuperAdminPaymentEmail(opts.email, opts.role)) return;
  if (!opts.ocrData) return;

  if (opts.ocrData.is_valid_payment === false) {
    throw new Error(INVALID_PAYMENT_ATTACHMENT_ERROR);
  }

  if (
    opts.ocrData.amount_confidence === "high" &&
    typeof opts.ocrData.amount === "number" &&
    Number.isFinite(opts.ocrData.amount) &&
    opts.ocrData.amount > 0
  ) {
    if (Math.abs(Number(opts.amount) - Number(opts.ocrData.amount)) > 0.001) {
      throw new Error(
        `Submitted amount (₹${opts.amount}) does not match verified screenshot amount (₹${opts.ocrData.amount}).`,
      );
    }
  }
}
