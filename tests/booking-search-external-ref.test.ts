import { describe, expect, it } from "vitest";
import { externalRefLikePatterns, matchesBookingSearch, searchBookings } from "@/lib/booking-search";

function sqlIlike(value: string | null | undefined, pattern: string): boolean {
  if (!value) return false;
  const escaped = pattern
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replace(/%/g, ".*");
  return new RegExp(`^${escaped}$`, "i").test(value);
}

describe("Booking Search — FabHotels / external_ref normalization", () => {
  it("matches punctuated and unpunctuated external_ref formats in matchesBookingSearch", () => {
    expect(
      matchesBookingSearch("FAB123456", {
        guest_name: "Aarav Sharma",
        booking_reference: "HEXB-1001",
        external_ref: "FAB-123456",
      }),
    ).toContain("external_ref");

    expect(
      matchesBookingSearch("FAB-123456", {
        guest_name: "Aarav Sharma",
        booking_reference: "HEXB-1001",
        external_ref: "FAB123456",
      }),
    ).toContain("external_ref");
  });

  it("generates both exact and punctuation-tolerant SQL ilike patterns", () => {
    const patterns = externalRefLikePatterns("FAB123456");
    expect(patterns).toContain("%FAB123456%");
    expect(patterns).toContain("%f%a%b%1%2%3%4%5%6%");

    const hashPatterns = externalRefLikePatterns("#LYFPIX");
    expect(hashPatterns).toContain("%LYFPIX%");
    expect(hashPatterns).toContain("%l%y%f%p%i%x%");
    expect(hashPatterns.some((p) => p.includes("#"))).toBe(false);
  });

  it("finds FAB-123456 when searching FAB123456 (and vice versa) while preserving property scoping, soft-delete exclusion, and existing searches", async () => {
    const bookingsRows = [
      {
        id: "bk-punct",
        property_id: "hotel-excella",
        booking_reference: "HEXB-202701",
        external_ref: "FAB-123456",
        guest_name: "Priya Nair",
        phone: "+919876543210",
        email: null,
        check_in: "2027-01-02",
        check_out: "2027-01-04",
        status: "Confirmed",
        customer_id: null,
        deleted_at: null,
      },
      {
        id: "bk-plain",
        property_id: "hotel-excella",
        booking_reference: "HEXB-202702",
        external_ref: "FAB998877",
        guest_name: "Rohan Verma",
        phone: "+919811112222",
        email: null,
        check_in: "2027-01-03",
        check_out: "2027-01-05",
        status: "Confirmed",
        customer_id: null,
        deleted_at: null,
      },
      {
        id: "bk-deleted",
        property_id: "hotel-excella",
        booking_reference: "HEXB-202703",
        external_ref: "FAB-123456",
        guest_name: "Deleted Guest",
        phone: "+919800000000",
        email: null,
        check_in: "2027-01-02",
        check_out: "2027-01-04",
        status: "Confirmed",
        customer_id: null,
        deleted_at: "2027-01-01T10:00:00Z",
      },
      {
        id: "bk-other-prop",
        property_id: "sunrise-inn",
        booking_reference: "SUN-202704",
        external_ref: "FAB-123456",
        guest_name: "Other Property Guest",
        phone: "+919822223333",
        email: null,
        check_in: "2027-01-02",
        check_out: "2027-01-04",
        status: "Confirmed",
        customer_id: null,
        deleted_at: null,
      },
    ];

    const createMockClient = () => ({
      from: (table: string) => {
        let orExpr = "";
        let deletedFilterNull = false;
        let propFilter: string | null = null;
        let idFilter: string[] | null = null;

        const evaluateBookings = () => {
          let rows = [...bookingsRows];
          if (orExpr) {
            const clauses = orExpr.split(",");
            rows = rows.filter((b) =>
              clauses.some((clause) => {
                const idx = clause.indexOf(".ilike.");
                if (idx === -1) return false;
                const col = clause.slice(0, idx) as keyof typeof b;
                const pat = clause.slice(idx + ".ilike.".length);
                return sqlIlike(String(b[col] ?? ""), pat);
              }),
            );
          }
          if (deletedFilterNull) rows = rows.filter((b) => b.deleted_at === null);
          if (propFilter) rows = rows.filter((b) => b.property_id === propFilter);
          if (idFilter) rows = rows.filter((b) => idFilter!.includes(b.id));
          return rows;
        };

        const chain: any = {
          select: () => chain,
          or: (expr: string) => {
            if (table === "bookings") orExpr = expr;
            return chain;
          },
          ilike: () => chain,
          is: (col: string, val: any) => {
            if (table === "bookings" && col === "deleted_at" && val === null) {
              deletedFilterNull = true;
            }
            return chain;
          },
          eq: (col: string, val: any) => {
            if (table === "bookings" && col === "property_id") propFilter = val;
            return chain;
          },
          in: (col: string, vals: string[]) => {
            if (table === "bookings" && col === "id") idFilter = vals;
            return chain;
          },
          order: () => chain,
          limit: () =>
            Promise.resolve({
              data: table === "bookings" ? evaluateBookings() : [],
              error: null,
            }),
          then: (resolve: any) =>
            resolve({
              data: table === "bookings" ? evaluateBookings() : [],
              error: null,
            }),
        };
        return chain;
      },
    });

    // Unpunctuated query finds punctuated FAB-123456, scoped to hotel-excella & non-deleted
    const res1 = await searchBookings("FAB123456", { propertyId: "hotel-excella" }, createMockClient() as any);
    expect(res1.map((r) => r.id)).toEqual(["bk-punct"]);
    expect(res1[0]?.external_ref).toBe("FAB-123456");
    expect(res1[0]?.matchedOn).toContain("external_ref");

    // Punctuated query finds unpunctuated FAB998877
    const res2 = await searchBookings("FAB-998877", { propertyId: "hotel-excella" }, createMockClient() as any);
    expect(res2.map((r) => r.id)).toEqual(["bk-plain"]);
    expect(res2[0]?.external_ref).toBe("FAB998877");
    expect(res2[0]?.matchedOn).toContain("external_ref");

    // Existing booking_reference, guest_name, and phone searches still work
    const resRef = await searchBookings("HEXB-202702", { propertyId: "hotel-excella" }, createMockClient() as any);
    expect(resRef.map((r) => r.id)).toEqual(["bk-plain"]);

    const resGuest = await searchBookings("Priya Nair", { propertyId: "hotel-excella" }, createMockClient() as any);
    expect(resGuest.map((r) => r.id)).toEqual(["bk-punct"]);

    const resPhone = await searchBookings("9811112222", { propertyId: "hotel-excella" }, createMockClient() as any);
    expect(resPhone.map((r) => r.id)).toEqual(["bk-plain"]);
  });
});
