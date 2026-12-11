import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  INVALID_PAYMENT_ATTACHMENT_ERROR,
  SCREENSHOT_AMOUNT_MISMATCH_ERROR,
  isPaymentAuditFlagged,
  verifyPaymentPayee,
} from "@/lib/payment-ocr-validation";
import { verifyCopilotPaymentScreenshot } from "@/lib/copilot-payment-verification";
import { resolveNotificationRoute } from "@/lib/notification-routing";

// ---------------------------------------------------------------------------
// 1. Copilot Screenshot Validation, Amount Matching & Advisory Payee Check
// ---------------------------------------------------------------------------

const SAMPLE_IMG = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/";

describe("Copilot screenshot & payee verification", () => {
  it("1. rejects non-receipt / pending screenshots with INVALID_PAYMENT_ATTACHMENT_ERROR", async () => {
    await expect(
      verifyCopilotPaymentScreenshot({
        imageData: SAMPLE_IMG,
        paymentMode: "UPI",
        expectedAmount: 2000,
        propertyId: "hotel-excella",
        userEmail: "reception@hotelexcella.in",
        extractOcr: async () => ({
          extracted: {
            is_valid_payment: false,
            rejection_reason: "Random photo / non-payment image",
            amount_confidence: "unreadable",
          },
        }),
      }),
    ).rejects.toThrow(INVALID_PAYMENT_ATTACHMENT_ERROR);
  });

  it("2. rejects screenshot amount mismatch with exact error message", async () => {
    await expect(
      verifyCopilotPaymentScreenshot({
        imageData: SAMPLE_IMG,
        paymentMode: "UPI",
        expectedAmount: 2000,
        propertyId: "hotel-excella",
        userEmail: "reception@hotelexcella.in",
        extractOcr: async () => ({
          extracted: {
            is_valid_payment: true,
            amount: 1500,
            amount_confidence: "high",
            txn_id: "UTR1500",
            merchant_name: "Hotel Excella",
          },
        }),
      }),
    ).rejects.toThrow(SCREENSHOT_AMOUNT_MISMATCH_ERROR);
  });

  it("prompts gently (non-blocking) when digital advance screenshot is missing for regular staff", async () => {
    const res = await verifyCopilotPaymentScreenshot({
      imageData: null,
      paymentMode: "UPI",
      expectedAmount: 2000,
      propertyId: "hotel-excella",
      userEmail: "reception@hotelexcella.in",
    });
    expect(res.verified).toBe(false);
    expect(res.needsScreenshot).toBe(true);
    expect(res.promptMessage).toContain("₹0 advance");
  });

  it("3. allows mismatched personal payee with advisory flag ocrPayeeUnverified = true", async () => {
    const res = await verifyCopilotPaymentScreenshot({
      imageData: SAMPLE_IMG,
      paymentMode: "UPI",
      expectedAmount: 2000,
      propertyId: "hotel-excella",
      userEmail: "reception@hotelexcella.in",
      extractOcr: async () => ({
        extracted: {
          is_valid_payment: true,
          amount: 2000,
          amount_confidence: "high",
          txn_id: "UTR2000",
          merchant_name: "Ramesh Personal VPA",
        },
      }),
    });

    expect(res.verified).toBe(true);
    expect(res.ocrAmountUnverified).toBe(false);
    expect(res.ocrPayeeUnverified).toBe(true);
    expect(res.ocrExtractedPayee).toBe("Ramesh Personal VPA");
    expect(res.advisoryWarning).toContain(
      "Advisory: Payment payee 'Ramesh Personal VPA' does not match hotel account.",
    );

    expect(verifyPaymentPayee("Hotel Excella Official", "hotel-excella").isMatch).toBe(true);
    expect(verifyPaymentPayee("Sanvi Group Hospitality", "hotel-the-sunrise-inn").isMatch).toBe(true);
    expect(
      verifyPaymentPayee("9848012345@okbizaxis", { upiId: "9848012345@okbizaxis" }).isMatch,
    ).toBe(true);
    expect(verifyPaymentPayee("John Personal", "hotel-excella").isMatch).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 2. Notification Alert & Server Audit Clearing Tests
// ---------------------------------------------------------------------------

const {
  mockState,
  insertedPayloads,
  clearedUpdates,
  emittedAlerts,
  activityLogs,
  supabaseMock,
} = vi.hoisted(() => {
  const mockState = {
    userId: "staff-1",
    userEmail: "reception@hotelexcella.in",
    roles: ["fo_staff"] as string[],
    superAdminId: "super-shobhan-uuid",
  };
  const insertedPayloads: Array<Record<string, unknown>> = [];
  const clearedUpdates: Array<Record<string, unknown>> = [];
  const emittedAlerts: Array<Record<string, unknown>> = [];
  const activityLogs: Array<Record<string, unknown>> = [];

  const supabaseMock = {
    auth: {
      getUser: vi.fn(async () => ({
        data: { user: { id: mockState.userId, email: mockState.userEmail } },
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
      if (table === "profiles") {
        return {
          select: () => ({
            ilike: () => ({
              maybeSingle: async () => ({
                data: { id: mockState.superAdminId },
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === "bookings") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: { property_id: "hotel-excella", booking_reference: "HEXB-777" },
                error: null,
              }),
            }),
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
                  data: { id: "pay-unv-1", ...payload },
                  error: null,
                }),
              }),
            };
          },
          update: (patch: Record<string, unknown>) => {
            clearedUpdates.push(patch);
            return {
              eq: () => ({
                select: () => ({
                  single: async () => ({
                    data: { id: "pay-unv-1", ...patch },
                    error: null,
                  }),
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

  return {
    mockState,
    insertedPayloads,
    clearedUpdates,
    emittedAlerts,
    activityLogs,
    supabaseMock,
  };
});

vi.mock("@/integrations/supabase/client", () => ({
  supabase: supabaseMock,
}));

vi.mock("@/lib/activity-log", () => ({
  logActivity: vi.fn(async () => {}),
}));

vi.mock("@/lib/booking-activities-api", () => ({
  logBookingActivity: vi.fn(async (entry: any) => {
    activityLogs.push(entry);
  }),
}));

vi.mock("@/lib/notification-engine", () => ({
  emitPaymentReceived: vi.fn(async () => {}),
  emitUnverifiedPaymentAlert: vi.fn(async (payload: any) => {
    emittedAlerts.push(payload);
  }),
}));

import { createBookingPayment } from "@/lib/booking-payments-api";
import { clearPaymentAuditFlagServer } from "@/lib/payment-audit.functions";

describe("createBookingPayment Super Admin alert, audit log & flag clearing", () => {
  beforeEach(() => {
    insertedPayloads.length = 0;
    clearedUpdates.length = 0;
    emittedAlerts.length = 0;
    activityLogs.length = 0;
    mockState.userId = "staff-1";
    mockState.userEmail = "reception@hotelexcella.in";
    mockState.roles = ["fo_staff"];
  });

  it("4. emits exclusive Super Admin alert & advisory activity log when mismatched payee or unverified amount recorded by staff", async () => {
    await createBookingPayment({
      booking_id: "bk-777",
      amount: 2000,
      payment_mode: "UPI",
      collected_by: "Front Desk",
      ocr_image_path: "bk-777/receipt.jpg",
      ocr_amount_unverified: false,
      ocr_payee_unverified: true,
      ocr_extracted_payee: "Ramesh Personal",
      ocr_data: {
        is_valid_payment: true,
        amount: 2000,
        amount_confidence: "high",
        merchant_name: "Ramesh Personal",
      },
    });

    await vi.waitFor(() => {
      expect(emittedAlerts).toHaveLength(1);
    });

    expect(emittedAlerts[0]).toMatchObject({
      booking_id: "bk-777",
      booking_reference: "HEXB-777",
      payment_id: "pay-unv-1",
      ocr_payee_unverified: true,
      ocr_extracted_payee: "Ramesh Personal",
      target_user_id: "super-shobhan-uuid",
    });

    expect(activityLogs.some((l) => l.action === "payment_advisory" && String(l.notes).includes("Ramesh Personal"))).toBe(true);

    // Notification deep-link routing points straight to /reporting/payments?filter=unverified
    expect(
      resolveNotificationRoute({
        entity_type: "payment",
        entity_id: "pay-unv-1",
        metadata: { booking_id: "bk-777", unverified: true },
      }),
    ).toBe("/reporting/payments?filter=unverified");
  });

  it("does NOT emit Super Admin unverified alert when payment is verified OR when recorded by Super Admin", async () => {
    // Verified normal payment by staff -> no unverified alert
    await createBookingPayment({
      booking_id: "bk-777",
      amount: 2000,
      payment_mode: "UPI",
      collected_by: "Front Desk",
      ocr_image_path: "bk-777/verified.jpg",
      ocr_amount_unverified: false,
      ocr_payee_unverified: false,
      ocr_extracted_payee: "Hotel Excella",
      ocr_data: {
        is_valid_payment: true,
        amount: 2000,
        amount_confidence: "high",
        merchant_name: "Hotel Excella",
      },
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(emittedAlerts).toHaveLength(0);

    // Flagged / manual entry by Super Admin -> bypasses screenshot & suppresses self-alert
    mockState.userId = "super-shobhan-uuid";
    mockState.userEmail = "shobhan.india@gmail.com";
    mockState.roles = ["owner"];

    await createBookingPayment({
      booking_id: "bk-777",
      amount: 5000,
      payment_mode: "UPI",
      collected_by: "Shobhan Kumar",
      ocr_image_path: null,
      ocr_amount_unverified: true,
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(emittedAlerts).toHaveLength(0);
  });

  it("5. allows only Super Admin to clear audit flags and removes row from unverified queue", async () => {
    await expect(
      clearPaymentAuditFlagServer(
        "pay-unv-1",
        { id: "mgr-1", email: "manager@hotelexcella.in" },
        supabaseMock,
      ),
    ).rejects.toThrow();

    const cleared = await clearPaymentAuditFlagServer(
      "pay-unv-1",
      { id: "super-shobhan-uuid", email: "shobhan.india@gmail.com" },
      supabaseMock,
    );
    expect(clearedUpdates).toHaveLength(1);
    expect(cleared.ocr_flag_cleared_by).toBe("super-shobhan-uuid");
    expect(typeof cleared.ocr_flag_cleared_at).toBe("string");

    expect(
      isPaymentAuditFlagged({
        ocr_amount_unverified: true,
        ocr_payee_unverified: false,
        ocr_flag_cleared_at: null,
      }),
    ).toBe(true);
    expect(
      isPaymentAuditFlagged({
        ocr_amount_unverified: true,
        ocr_payee_unverified: true,
        ocr_flag_cleared_at: String(cleared.ocr_flag_cleared_at),
      }),
    ).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 3. Structural & Migration Wiring Verification
// ---------------------------------------------------------------------------

describe("migration 0061, booking-create & /reporting/payments queue checks", () => {
  const repoRoot = path.resolve(__dirname, "..");

  it("includes migration 0061 registered at idx 61", () => {
    const sqlPath = path.join(repoRoot, "drizzle/migrations/0061_unverified_payment_tracking.sql");
    expect(fs.existsSync(sqlPath)).toBe(true);
    const sql = fs.readFileSync(sqlPath, "utf8");
    expect(sql).toContain("ocr_payee_unverified");
    expect(sql).toContain("ocr_extracted_payee");
    expect(sql).toContain("ocr_flag_cleared_at");
    expect(sql).toContain("ocr_flag_cleared_by");

    const journal = JSON.parse(
      fs.readFileSync(path.join(repoRoot, "drizzle/migrations/meta/_journal.json"), "utf8"),
    );
    expect(journal.entries.find((e: { idx: number }) => e.idx === 61)?.tag).toBe(
      "0061_unverified_payment_tracking",
    );
  });

  it("removes skip_screenshot_check bypass from booking-create.ts and copilot-stay-ops payment handler", () => {
    const bookingCreateSrc = fs.readFileSync(path.join(repoRoot, "src/lib/booking-create.ts"), "utf8");
    expect(bookingCreateSrc).not.toContain("skip_screenshot_check");

    const stayOpsSrc = fs.readFileSync(path.join(repoRoot, "src/lib/copilot-stay-ops.ts"), "utf8");
    const payBlock = stayOpsSrc.slice(stayOpsSrc.indexOf('op.kind === "payment"'), stayOpsSrc.indexOf('op.kind === "guest_id_doc"'));
    expect(payBlock).not.toContain("skip_screenshot_check");
  });

  it("renders Flagged filter, Unverified Amount / Mismatched Payee chips, and Approve & Clear Flag action", () => {
    const reportsSrc = fs.readFileSync(
      path.join(repoRoot, "src/routes/_authenticated/payments-reports.tsx"),
      "utf8",
    );
    expect(reportsSrc).toContain("⚠️ Flagged (");
    expect(reportsSrc).toContain("⚠️ Unverified Amount");
    expect(reportsSrc).toContain("⚠️ Mismatched Payee:");
    expect(reportsSrc).toContain("Approve & Clear Flag");
    expect(reportsSrc).toContain("clearPaymentAuditFlag");
  });
});
