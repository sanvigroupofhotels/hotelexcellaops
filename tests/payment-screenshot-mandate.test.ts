import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const getUserMock = vi.fn();
const insertMock = vi.fn();
const selectMock = vi.fn();
const singleMock = vi.fn();

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getUser: (...args: any[]) => getUserMock(...args),
    },
    from: (table: string) => {
      if (table === "booking_payments") {
        return {
          insert: (...args: any[]) => {
            insertMock(...args);
            return {
              select: (...sArgs: any[]) => {
                selectMock(...sArgs);
                return {
                  single: (...gArgs: any[]) => singleMock(...gArgs),
                };
              },
            };
          },
        };
      }
      if (table === "user_roles") {
        return {
          select: () => ({
            eq: async () => ({ data: [{ role: "fo_staff" }], error: null }),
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
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: null, error: null }),
          }),
        }),
      };
    },
  },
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
  isSuperAdminPaymentExempt,
} from "@/lib/booking-payments-api";

const REPO_ROOT = path.resolve(__dirname, "..");

describe("Mandatory Payment Screenshot & Super Admin Exemption", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    singleMock.mockResolvedValue({
      data: {
        id: "pay-1",
        booking_id: "bk-1",
        amount: 2500,
        payment_mode: "UPI",
        collected_by: "Front Desk",
        is_refund: false,
        utr: "UTR123",
      },
      error: null,
    });
  });

  it("identifies Super Admin exemption cleanly by email", () => {
    expect(isSuperAdminPaymentExempt("shobhan.india@gmail.com")).toBe(true);
    expect(isSuperAdminPaymentExempt("SHOBHAN.INDIA@GMAIL.COM")).toBe(true);
    expect(isSuperAdminPaymentExempt("shoban@hotelexcella.in")).toBe(false);
    expect(isSuperAdminPaymentExempt("attacker+shoban@example.com")).toBe(false);
    expect(isSuperAdminPaymentExempt("reception@hotelexcella.in")).toBe(false);
    expect(isSuperAdminPaymentExempt("")).toBe(false);
    expect(() => assertPaymentScreenshotAllowed({ email: "reception@hotelexcella.in", ocrImagePath: null })).toThrow(
      /mandatory/i,
    );
  });

  it("rejects a regular staff user recording a payment without ocr_image_path", async () => {
    getUserMock.mockResolvedValue({
      data: { user: { id: "staff-1", email: "reception@hotelexcella.in" } },
    });

    await expect(
      createBookingPayment({
        booking_id: "bk-1",
        amount: 2500,
        payment_mode: "UPI",
        collected_by: "Receptionist",
        ocr_image_path: null,
      }),
    ).rejects.toThrow(/Payment screenshot \/ receipt is mandatory/i);

    expect(insertMock).not.toHaveBeenCalled();
  });

  it("allows a regular staff user when ocr_image_path is uploaded", async () => {
    getUserMock.mockResolvedValue({
      data: { user: { id: "staff-1", email: "reception@hotelexcella.in" } },
    });

    const created = await createBookingPayment({
      booking_id: "bk-1",
      amount: 2500,
      payment_mode: "UPI",
      collected_by: "Receptionist",
      ocr_image_path: "bk-1/receipt-123.jpg",
    });

    expect(created.id).toBe("pay-1");
    expect(insertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        booking_id: "bk-1",
        ocr_image_path: "bk-1/receipt-123.jpg",
      }),
    );
  });

  it("exempts Super Admin shobhan.india@gmail.com even without ocr_image_path", async () => {
    getUserMock.mockResolvedValue({
      data: { user: { id: "admin-1", email: "shobhan.india@gmail.com" } },
    });

    const created = await createBookingPayment({
      booking_id: "bk-1",
      amount: 5000,
      payment_mode: "Cash",
      collected_by: "Shobhan Kumar",
      ocr_image_path: null,
    });

    expect(created.id).toBe("pay-1");
    expect(insertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        booking_id: "bk-1",
        ocr_image_path: null,
      }),
    );
  });

  it("enforces the UI validation guard inside AddBookingPaymentModal", () => {
    const modalSrc = readFileSync(
      path.join(REPO_ROOT, "src/components/add-booking-payment-modal.tsx"),
      "utf8",
    );
    expect(modalSrc).toContain("Payment screenshot / receipt is mandatory to record this payment.");
    expect(modalSrc).toContain("Please upload the payment screenshot before saving.");
    expect(modalSrc).toContain("supabase.auth.getUser()");
    expect(modalSrc).toContain("isSuperAdminPaymentExempt");
  });
});
