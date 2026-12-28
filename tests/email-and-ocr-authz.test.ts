import { describe, expect, it } from "vitest";
import { assertBookingEmailAuthorized } from "@/lib/email.functions";
import { assertPaymentOcrAuthorized } from "@/lib/payment-ocr.functions";

function makeCaller({
  canAccess,
  visibleBookingId,
  orphanAllowed = true,
}: {
  canAccess: boolean;
  visibleBookingId: string | null;
  orphanAllowed?: boolean;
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
    storage: {
      from: (bucket: string) => {
        if (bucket !== "payment-screenshots") throw new Error(`Unexpected bucket ${bucket}`);
        return {
          createSignedUrl: async (objectPath: string) =>
            orphanAllowed
              ? { data: { signedUrl: `https://example.test/${objectPath}` }, error: null }
              : { data: null, error: { message: "new row violates row-level security policy" } },
        };
      },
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

  it("rejects payment OCR when caller lacks frontdesk access and enforces booking-path RLS", async () => {
    const deniedCaller = makeCaller({ canAccess: false, visibleBookingId: null });
    await expect(assertPaymentOcrAuthorized(deniedCaller)).rejects.toThrow(/Forbidden/);

    const okCaller = makeCaller({ canAccess: true, visibleBookingId: "11111111-1111-4111-8111-111111111111" });
    await expect(assertPaymentOcrAuthorized(okCaller)).resolves.toBeUndefined();
    await expect(
      assertPaymentOcrAuthorized(okCaller, "11111111-1111-4111-8111-111111111111/receipt.jpg"),
    ).resolves.toBe("11111111-1111-4111-8111-111111111111/receipt.jpg");
    await expect(assertPaymentOcrAuthorized(okCaller, "///_orphan/receipt.jpg")).resolves.toBe(
      "_orphan/receipt.jpg",
    );

    const orphanDeniedCaller = makeCaller({
      canAccess: true,
      visibleBookingId: null,
      orphanAllowed: false,
    });
    await expect(assertPaymentOcrAuthorized(orphanDeniedCaller, "_orphan/other-user.jpg")).rejects.toThrow(
      /Forbidden/,
    );

    const crossPropertyCaller = makeCaller({ canAccess: true, visibleBookingId: null });
    await expect(
      assertPaymentOcrAuthorized(crossPropertyCaller, "22222222-2222-4222-8222-222222222222/receipt.jpg"),
    ).rejects.toThrow(/Forbidden/);
    await expect(assertPaymentOcrAuthorized(okCaller, "other-folder/receipt.jpg")).rejects.toThrow(/Forbidden/);
    await expect(assertPaymentOcrAuthorized(okCaller, "../secret.jpg")).rejects.toThrow(/Forbidden/);
  });
});
