import { describe, expect, it } from "vitest";
import { matchesBookingSearch, searchBookings } from "@/lib/booking-search";

describe("Booking Search — FabHotels / external_ref support", () => {
  it("matches bookings by external_ref in matchesBookingSearch", () => {
    const hits = matchesBookingSearch("FAB123456", {
      guest_name: "Aarav Sharma",
      booking_reference: "HEXB-1001",
      external_ref: "FAB-123456",
    });
    expect(hits).toContain("external_ref");
  });

  it("queries bookings.external_ref in searchBookings and returns external_ref on the result", async () => {
    const orClauses: string[] = [];
    const bookingsRows = [
      {
        id: "bk-fab-1",
        property_id: "hotel-excella",
        booking_reference: "HEXB-202701",
        external_ref: "FAB998877",
        guest_name: "Priya Nair",
        phone: "+919876543210",
        email: null,
        check_in: "2027-01-02",
        check_out: "2027-01-04",
        status: "Confirmed",
        customer_id: null,
        deleted_at: null,
      },
    ];

    const mockClient: any = {
      from: (table: string) => {
        let matchedIds: string[] | null = null;
        let isBookingsOr = false;
        const chain: any = {
          select: () => chain,
          or: (expr: string) => {
            if (table === "bookings") {
              isBookingsOr = true;
              orClauses.push(expr);
            }
            return chain;
          },
          ilike: () => chain,
          is: () => chain,
          eq: () => chain,
          in: (_col: string, vals: string[]) => {
            matchedIds = vals;
            return chain;
          },
          order: () => chain,
          limit: () => {
            if (table === "bookings" && isBookingsOr) {
              const found = bookingsRows.filter((b) =>
                orClauses.some((c) => c.includes("external_ref.ilike")) && b.external_ref.includes("998877"),
              );
              return Promise.resolve({ data: found.map((b) => ({ id: b.id })), error: null });
            }
            if (table === "bookings" && matchedIds) {
              return Promise.resolve({
                data: bookingsRows.filter((b) => matchedIds!.includes(b.id)),
                error: null,
              });
            }
            return Promise.resolve({ data: [], error: null });
          },
          then: (resolve: any) => {
            if (table === "bookings" && matchedIds) {
              return resolve({ data: bookingsRows.filter((b) => matchedIds!.includes(b.id)), error: null });
            }
            return resolve({ data: [], error: null });
          },
        };
        return chain;
      },
    };

    const results = await searchBookings("FAB998877", { propertyId: "hotel-excella" }, mockClient);
    expect(orClauses.some((c) => c.includes("external_ref.ilike.%FAB998877%"))).toBe(true);
    expect(results).toHaveLength(1);
    expect(results[0]?.id).toBe("bk-fab-1");
    expect(results[0]?.external_ref).toBe("FAB998877");
    expect(results[0]?.matchedOn).toContain("external_ref");
  });
});
