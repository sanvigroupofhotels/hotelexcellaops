import { describe, expect, it } from "vitest";
import { assertBookingEmailAuthorized } from "@/lib/email.functions";
import { assertPaymentOcrAuthorized } from "@/lib/payment-ocr.functions";

function makeCaller({
  canAccess,
  visibleBookingId,
}: {
  canAccess: boolean;
  visibleBookingId: string | null;
}) {
  return {
    rpc: async (fn: string) => {
      if (fn !== "can_access_frontdesk_data") throw new Error(`Unexpected rpc ${fn}`);
      return { data: canAccess, error: null };
    },
    from: (table: string) => {
      if (table !== "bookings") throw new Error(`Unexpected table ${table}`);
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: visibleBookingId ? { id: visibleBookingId } : null,
              error: null,
            }),
          }),
        }),
      };
    },
  };
}

describe("Booking email & Payment OCR authorization guards", () => {
  it("rejects booking email when caller lacks frontdesk access (e.g. kitchen/housekeeping)", async () => {
    const caller = makeCaller({ canAccess: false, visibleBookingId: "booking-1" });
    await expect(assertBookingEmailAuthorized(caller, "booking-1")).rejects.toThrow(/Forbidden/);
  });

  it("rejects booking email when booking is hidden by caller RLS (cross-property isolation)", async () => {
    const caller = makeCaller({ canAccess: true, visibleBookingId: null });
    await expect(assertBookingEmailAuthorized(caller, "booking-other-prop")).rejects.toThrow(/Forbidden/);
  });

  it("allows booking email when caller has frontdesk access and booking is RLS-visible", async () => {
    const caller = makeCaller({ canAccess: true, visibleBookingId: "booking-1" });
    await expect(assertBookingEmailAuthorized(caller, "booking-1")).resolves.toBeUndefined();
  });

  it("rejects payment OCR when caller lacks frontdesk access and allows authorized frontdesk callers", async () => {
    const deniedCaller = makeCaller({ canAccess: false, visibleBookingId: null });
    await expect(assertPaymentOcrAuthorized(deniedCaller)).rejects.toThrow(/Forbidden/);

    const okCaller = makeCaller({ canAccess: true, visibleBookingId: null });
    await expect(assertPaymentOcrAuthorized(okCaller)).resolves.toBeUndefined();
  });
});
