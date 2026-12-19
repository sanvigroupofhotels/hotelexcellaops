import {
  SCREENSHOT_AMOUNT_MISMATCH_ERROR,
  assertValidPaymentOcrResult,
  isSuperAdminPaymentEmail,
  verifyPaymentPayee,
  type ValidatedPaymentOcrResult,
} from "@/lib/payment-ocr-validation";

export const COPILOT_MISSING_SCREENSHOT_PROMPT =
  "Please attach the payment screenshot to record the advance. If you do not have the screenshot right now, Copilot can create the booking with ₹0 advance and full balance due.";

export const COPILOT_ONLY_UPI_MESSAGE =
  "Only UPI can be selected. Please switch to UPI and attach the payment screenshot to record this payment.";

/**
 * Human-friendly message explaining which collection payment modes can be
 * selected when an unpermitted mode is attempted in Copilot.
 */
export function formatCopilotDisallowedModeMessage(
  requestedMode: string,
  permittedModes: ReadonlyArray<string>,
): string {
  const onlyUpi =
    permittedModes.length === 1 &&
    permittedModes[0].trim().toLowerCase() === "upi";
  if (onlyUpi) return COPILOT_ONLY_UPI_MESSAGE;
  if (permittedModes.length === 0) {
    return `Payment mode "${requestedMode}" cannot be selected.`;
  }
  return `Payment mode "${requestedMode}" cannot be selected. Allowed modes: ${permittedModes.join(", ")}.`;
}

export interface CopilotPaymentVerificationResult {
  verified: boolean;
  needsScreenshot?: boolean;
  exempt?: boolean;
  promptMessage?: string;
  ocrData?: ValidatedPaymentOcrResult | null;
  ocrRawText?: string | null;
  ocrAmountUnverified: boolean;
  ocrPayeeUnverified: boolean;
  ocrExtractedPayee: string | null;
  advisoryWarning?: string | null;
}

function isCashMode(mode?: string | null): boolean {
  return (mode ?? "").trim().toLowerCase() === "cash";
}

/**
 * Verifies an attached payment screenshot (or checks whether a screenshot is required)
 * for Copilot bookings and stay payments.
 *
 * Rules:
 * - Cash mode and Super Admin (`shobhan.india@gmail.com`) are exempt from mandatory screenshots.
 * - Non-payment / failed receipts throw `INVALID_PAYMENT_ATTACHMENT_ERROR`.
 * - Extracted amount mismatch against `expectedAmount` throws exact mismatch error.
 * - Unmatched Payee / Paid-To name does NOT block saving, instead returning
 *   `ocrPayeeUnverified: true` + `advisoryWarning` for audit logging and Super Admin push alert.
 */
export async function verifyCopilotPaymentScreenshot(opts: {
  imageData?: string | null;
  paymentMode?: string | null;
  expectedAmount: number;
  propertyId?: string | null;
  userEmail?: string | null;
  userRole?: string | null;
  upiId?: string | null;
  /** Super Admin only: explicitly confirm proceeding without a screenshot. */
  superAdminConfirmNoScreenshot?: boolean;
  extractOcr?: (input: { imageData: string }) => Promise<{
    extracted: Partial<ValidatedPaymentOcrResult>;
    raw_text?: string;
  }>;
}): Promise<CopilotPaymentVerificationResult> {
  const expectedAmount = Math.round(Number(opts.expectedAmount || 0));
  if (!(expectedAmount > 0)) {
    return {
      verified: true,
      exempt: true,
      ocrAmountUnverified: false,
      ocrPayeeUnverified: false,
      ocrExtractedPayee: null,
    };
  }

  const cash = isCashMode(opts.paymentMode);
  const superAdmin = isSuperAdminPaymentEmail(opts.userEmail, opts.userRole);
  const img = typeof opts.imageData === "string" && opts.imageData.trim().startsWith("data:image/")
    ? opts.imageData.trim()
    : null;

  if (!img) {
    if (cash || (superAdmin && opts.superAdminConfirmNoScreenshot)) {
      return {
        verified: true,
        exempt: true,
        ocrAmountUnverified: false,
        ocrPayeeUnverified: false,
        ocrExtractedPayee: null,
      };
    }
    return {
      verified: false,
      needsScreenshot: true,
      exempt: superAdmin,
      promptMessage: superAdmin
        ? "Payment screenshot is requested. If it is not with you right now, you may choose to proceed without it."
        : COPILOT_MISSING_SCREENSHOT_PROMPT,
      ocrAmountUnverified: false,
      ocrPayeeUnverified: false,
      ocrExtractedPayee: null,
    };
  }

  let extractor = opts.extractOcr;
  if (!extractor) {
    const { extractPaymentDetails } = await import("@/lib/payment-ocr.functions");
    extractor = async ({ imageData }) =>
      (await extractPaymentDetails({ data: { imageData } })) as {
        extracted: Partial<ValidatedPaymentOcrResult>;
        raw_text?: string;
      };
  }

  const res = await extractor({ imageData: img });
  assertValidPaymentOcrResult(res?.extracted);
  const extracted = res.extracted;

  if (
    !superAdmin &&
    typeof extracted.amount === "number" &&
    Number.isFinite(extracted.amount) &&
    extracted.amount > 0 &&
    Math.abs(extracted.amount - expectedAmount) > 0.001
  ) {
    throw new Error(SCREENSHOT_AMOUNT_MISMATCH_ERROR);
  }

  const ocrAmountUnverified = extracted.amount_confidence !== "high";
  const payeeCheck = verifyPaymentPayee(extracted.merchant_name, {
    propertyId: opts.propertyId ?? null,
    upiId: opts.upiId ?? null,
  });
  const ocrPayeeUnverified = !payeeCheck.isMatch;
  const ocrExtractedPayee = payeeCheck.normalizedMerchant || null;
  const advisoryWarning = ocrPayeeUnverified
    ? `Advisory: Payment payee '${ocrExtractedPayee || "Unknown"}' does not match hotel account.`
    : null;

  return {
    verified: true,
    ocrData: {
      ...(extracted as ValidatedPaymentOcrResult),
      payee_match: payeeCheck.isMatch,
      ocr_payee_unverified: ocrPayeeUnverified,
    },
    ocrRawText: res.raw_text ?? null,
    ocrAmountUnverified,
    ocrPayeeUnverified,
    ocrExtractedPayee,
    advisoryWarning,
  };
}
