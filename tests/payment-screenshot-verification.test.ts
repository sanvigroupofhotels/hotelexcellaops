import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  INVALID_PAYMENT_ATTACHMENT_ERROR,
  assertSubmittedAmountMatchesVerifiedOcr,
  assertValidPaymentOcrResult,
  normalizePaymentOcrResponse,
} from "@/lib/payment-ocr-validation";

// ---------------------------------------------------------------------------
// 1. OCR Extraction & Validation Unit Tests
// ---------------------------------------------------------------------------

describe("AI Payment OCR normalization & strict validation", () => {
  it("rejects non-payment / selfie / invoice / pending images with descriptive error", () => {
    const selfieJson = JSON.stringify({
      is_valid_payment: false,
      rejection_reason: "Selfie / non-payment photo",
      amount_confidence: "unreadable",
    });
    const parsed = normalizePaymentOcrResponse(selfieJson);
    expect(parsed.is_valid_payment).toBe(false);
    expect(parsed.rejection_reason).toBe("Selfie / non-payment photo");
    expect(() => assertValidPaymentOcrResult(parsed)).toThrow(
      INVALID_PAYMENT_ATTACHMENT_ERROR,
    );

    const pendingJson = JSON.stringify({
      is_valid_payment: false,
      rejection_reason: "Transaction pending/failed",
      amount: 2500,
      amount_confidence: "high",
    });
    expect(() =>
      assertValidPaymentOcrResult(normalizePaymentOcrResponse(pendingJson)),
    ).toThrow(INVALID_PAYMENT_ATTACHMENT_ERROR);

    const garbage = normalizePaymentOcrResponse("Sorry, I cannot read this.");
    expect(garbage.is_valid_payment).toBe(false);
    expect(() => assertValidPaymentOcrResult(garbage)).toThrow(
      INVALID_PAYMENT_ATTACHMENT_ERROR,
    );
  });

  it("extracts amount, high confidence, UTR, app, date, time, and merchant for valid PhonePe/UPI receipt", () => {
    const phonePeJson = `\`\`\`json
    {
      "is_valid_payment": true,
      "amount": 10000,
      "amount_confidence": "high",
      "txn_id": "T261211142233445566",
      "date": "2026-12-11",
      "time": "14:22",
      "app": "PhonePe",
      "payer_name": "Rama Rao",
      "merchant_name": "Hotel Excella"
    }
    \`\`\``;
    const parsed = normalizePaymentOcrResponse(phonePeJson);
    expect(() => assertValidPaymentOcrResult(parsed)).not.toThrow();
    expect(parsed).toMatchObject({
      is_valid_payment: true,
      amount: 10000,
      amount_confidence: "high",
      txn_id: "T261211142233445566",
      date: "2026-12-11",
      time: "14:22",
      app: "PhonePe",
      payer_name: "Rama Rao",
      merchant_name: "Hotel Excella",
    });
  });

  it("downgrades confidence to unreadable if amount is missing or invalid", () => {
    const missingAmt = normalizePaymentOcrResponse(
      JSON.stringify({
        is_valid_payment: true,
        amount_confidence: "high",
        txn_id: "UTR998877",
      }),
    );
    expect(missingAmt.is_valid_payment).toBe(true);
    expect(missingAmt.amount).toBeUndefined();
    expect(missingAmt.amount_confidence).toBe("unreadable");
  });
});

// ---------------------------------------------------------------------------
// 2. Server-Side Payment Creation, Tamper Guard & Cash Exemption
// ---------------------------------------------------------------------------

const { mockState, insertedPayloads, supabaseMock } = vi.hoisted(() => {
  const mockState = {
    userEmail: "reception@hotelexcella.in",
    roles: ["fo_staff"] as string[],
  };
  const insertedPayloads: Array<Record<string, unknown>> = [];

  const supabaseMock = {
    auth: {
      getUser: vi.fn(async () => ({
        data: { user: { id: "staff-1", email: mockState.userEmail } },
      })),
    },
    from: vi.fn((table: string) => {
      if (table === "user_roles") {
        return {
          select: () => ({
            eq: async () => ({
              data: mockState.roles.map((role) => ({ role })),
              error: null,
            }),
          }),
        };
      }
      if (table === "master_data") {
        return {
          select: () => ({
            eq: async () => ({ data: [], error: null }),
          }),
        };
      }
      if (table === "booking_payments") {
        return {
          insert: (payload: Record<string, unknown>) => {
            insertedPayloads.push(payload);
            return {
              select: () => ({
                single: async () => ({
                  data: { id: "pay-1", ...payload },
                  error: null,
                }),
              }),
            };
          },
        };
      }
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: null, error: null }),
          }),
        }),
      };
    }),
  };

  return { mockState, insertedPayloads, supabaseMock };
});

vi.mock("@/integrations/supabase/client", () => ({
  supabase: supabaseMock,
}));

vi.mock("@/lib/activity-log", () => ({
  logActivity: vi.fn(async () => {}),
}));

vi.mock("@/lib/booking-activities-api", () => ({
  logBookingActivity: vi.fn(async () => {}),
}));

vi.mock("@/lib/notification-engine", () => ({
  emitPaymentReceived: vi.fn(async () => {}),
}));

import {
  assertPaymentScreenshotAllowed,
  createBookingPayment,
} from "@/lib/booking-payments-api";

describe("createBookingPayment anti-tamper & Cash exemption", () => {
  beforeEach(() => {
    insertedPayloads.length = 0;
    mockState.userEmail = "reception@hotelexcella.in";
    mockState.roles = ["fo_staff"];
  });

  it("rejects regular staff attempting to alter high-confidence OCR amount", async () => {
    await expect(
      createBookingPayment({
        booking_id: "bk-1",
        amount: 12000,
        payment_mode: "UPI",
        collected_by: "Receptionist",
        ocr_image_path: "bk-1/upi-receipt.jpg",
        ocr_data: {
          is_valid_payment: true,
          amount: 10000,
          amount_confidence: "high",
          txn_id: "UTR10000",
        },
      }),
    ).rejects.toThrow(
      "Submitted amount (₹12000) does not match verified screenshot amount (₹10000).",
    );
    expect(insertedPayloads).toHaveLength(0);
  });

  it("accepts matching high-confidence amount and records verified timestamp", async () => {
    const saved = await createBookingPayment({
      booking_id: "bk-1",
      amount: 10000,
      payment_mode: "UPI",
      collected_by: "Receptionist",
      utr: "UTR10000",
      ocr_image_path: "bk-1/upi-receipt.jpg",
      ocr_data: {
        is_valid_payment: true,
        amount: 10000,
        amount_confidence: "high",
        txn_id: "UTR10000",
      },
    });
    expect(saved.amount).toBe(10000);
    expect(insertedPayloads[0]).toMatchObject({
      ocr_amount_unverified: false,
    });
    expect(typeof insertedPayloads[0].ocr_verified_at).toBe("string");
  });

  it("allows manual amount entry with ocr_amount_unverified: true when OCR confidence is low or unreadable", async () => {
    const saved = await createBookingPayment({
      booking_id: "bk-2",
      amount: 4500,
      payment_mode: "UPI",
      collected_by: "Receptionist",
      ocr_image_path: "bk-2/cropped.jpg",
      ocr_amount_unverified: true,
      ocr_data: {
        is_valid_payment: true,
        amount_confidence: "unreadable",
        txn_id: "UTR4500",
      },
    });
    expect(saved.amount).toBe(4500);
    expect(insertedPayloads[0]).toMatchObject({
      ocr_amount_unverified: true,
    });
  });

  it("exempts Cash payment mode from mandatory screenshot upload while enforcing digital modes", async () => {
    expect(() =>
      assertPaymentScreenshotAllowed({
        email: "reception@hotelexcella.in",
        paymentMode: "Cash",
        ocrImagePath: null,
      }),
    ).not.toThrow();

    expect(() =>
      assertPaymentScreenshotAllowed({
        email: "reception@hotelexcella.in",
        paymentMode: "UPI",
        ocrImagePath: null,
      }),
    ).toThrow(/mandatory/i);

    const cashPayment = await createBookingPayment({
      booking_id: "bk-3",
      amount: 2000,
      payment_mode: "Cash",
      collected_by: "Receptionist",
      ocr_image_path: null,
    });
    expect(cashPayment.payment_mode).toBe("Cash");
    expect(insertedPayloads).toHaveLength(1);
  });

  it("exempts Super Admin from mandatory screenshot and high-confidence amount locking", async () => {
    mockState.userEmail = "shobhan.india@gmail.com";
    mockState.roles = ["owner"];

    // 1) Super Admin saves UPI without screenshot
    const noImg = await createBookingPayment({
      booking_id: "bk-4",
      amount: 7500,
      payment_mode: "UPI",
      collected_by: "Shobhan Kumar",
      ocr_image_path: null,
    });
    expect(noImg.amount).toBe(7500);

    // 2) Super Admin overrides high-confidence OCR amount
    expect(() =>
      assertSubmittedAmountMatchesVerifiedOcr({
        amount: 9000,
        email: "shobhan.india@gmail.com",
        ocrData: { is_valid_payment: true, amount: 8500, amount_confidence: "high" },
      }),
    ).not.toThrow();

    const overridden = await createBookingPayment({
      booking_id: "bk-5",
      amount: 9000,
      payment_mode: "UPI",
      collected_by: "Shobhan Kumar",
      ocr_image_path: "bk-5/receipt.jpg",
      ocr_data: {
        is_valid_payment: true,
        amount: 8500,
        amount_confidence: "high",
      },
    });
    expect(overridden.amount).toBe(9000);
    expect(insertedPayloads).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// 3. Migration & UI Integration Structural Checks
// ---------------------------------------------------------------------------

describe("migration 0059 & UI tamper-lock wiring", () => {
  const repoRoot = path.resolve(__dirname, "..");

  it("registers migration 0059_payment_screenshot_ai_verification cleanly", () => {
    const sqlPath = path.join(
      repoRoot,
      "drizzle/migrations/0059_payment_screenshot_ai_verification.sql",
    );
    expect(fs.existsSync(sqlPath)).toBe(true);
    const sql = fs.readFileSync(sqlPath, "utf8");
    expect(sql).toContain("ocr_amount_unverified");
    expect(sql).toContain("ocr_verified_at");

    const journal = JSON.parse(
      fs.readFileSync(
        path.join(repoRoot, "drizzle/migrations/meta/_journal.json"),
        "utf8",
      ),
    );
    const entry = journal.entries.find((e: { idx: number }) => e.idx === 59);
    expect(entry?.tag).toBe("0059_payment_screenshot_ai_verification");
  });

  it("cleans up invalid attachments in payment-ocr.functions.ts and payment-ocr-picker.tsx", () => {
    const fnSrc = fs.readFileSync(
      path.join(repoRoot, "src/lib/payment-ocr.functions.ts"),
      "utf8",
    );
    expect(fnSrc).toContain("is_valid_payment");
    expect(fnSrc).toContain("amount_confidence");
    expect(fnSrc).toContain('.from("payment-screenshots").remove');

    const pickerSrc = fs.readFileSync(
      path.join(repoRoot, "src/components/payment-ocr-picker.tsx"),
      "utf8",
    );
    expect(pickerSrc).toContain("INVALID_PAYMENT_ATTACHMENT_ERROR");
    expect(pickerSrc).toContain("cleanupRejectedUpload");
  });

  it("enforces lock badge, unverified banner, and Cash exemption in AddBookingPaymentModal", () => {
    const modalSrc = fs.readFileSync(
      path.join(repoRoot, "src/components/add-booking-payment-modal.tsx"),
      "utf8",
    );
    expect(modalSrc).toContain("disabled={isHighConfidenceAmountLocked}");
    expect(modalSrc).toContain("Amount locked to verified receipt (₹");
    expect(modalSrc).toContain(
      "Amount unverified by AI — please double-check. This payment will be flagged for audit review.",
    );
    expect(modalSrc).toContain("isCashPaymentMode");
  });
});
