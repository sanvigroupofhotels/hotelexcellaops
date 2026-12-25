import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const mockInsert = vi.fn();

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getUser: vi.fn(async () => ({
        data: { user: { id: "user-1", email: "shobhan.india@gmail.com" } },
        error: null,
      })),
    },
    from: vi.fn(() => ({
      insert: (row: any) => {
        mockInsert(row);
        return {
          select: () => ({
            single: async () => ({
              data: { id: "bk-1", booking_reference: "HEXB-TEST", ...row },
              error: null,
            }),
          }),
        };
      },
    })),
  },
}));

describe("bookings.advance_paid ledger-only enforcement", () => {
  it("createBooking forces advance_paid: 0 and setAdvancePaid rejects direct updates", async () => {
    mockInsert.mockClear();
    const { createBooking, setAdvancePaid } = await import("@/lib/bookings-api");

    await createBooking(
      {
        guest_name: "Test Guest",
        phone: "9876543210",
        check_in: "2026-12-26",
        check_out: "2026-12-27",
        room_type: "Oak Room",
        rooms: 1,
        adults: 2,
        children: 0,
        guests: 2,
        amount: 3000,
        advance_paid: 1500,
      } as any,
      { skipCreatedActivity: true },
    );

    expect(mockInsert).toHaveBeenCalledTimes(1);
    expect(mockInsert.mock.calls[0][0].advance_paid).toBe(0);

    await expect(setAdvancePaid("bk-1", 1500)).rejects.toThrow(/createBookingPayment/i);
  });

  it("ota-email-sync-runner never writes advance_paid directly and keeps record_ota_prepaid", () => {
    const otaSrc = readFileSync(resolve(process.cwd(), "src/lib/ota-email-sync-runner.ts"), "utf8");
    expect(otaSrc).toContain("advance_paid: 0");
    expect(otaSrc).not.toContain("existing?.advance_paid ?? 0");
    expect(otaSrc).not.toContain("(contactRepairPayload as any).advance_paid");
    expect(otaSrc).not.toContain("Math.max(Number(bookingPayload.advance_paid");
    expect(otaSrc).toContain('rpc("record_ota_prepaid"');
  });

  it("DB migration enforces SECURITY INVOKER, resets transaction flag, and blocks direct advance_paid writes", () => {
    const supaSql = readFileSync(
      resolve(process.cwd(), "supabase/migrations/20261225120000_enforce_ledger_advance_paid.sql"),
      "utf8",
    );
    const drizzleSql = readFileSync(
      resolve(process.cwd(), "drizzle/migrations/0090_enforce_ledger_advance_paid.sql"),
      "utf8",
    );
    expect(supaSql).toBe(drizzleSql);
    expect(supaSql).toContain("SECURITY INVOKER");
    expect(supaSql).not.toContain("SECURITY DEFINER");
    expect(supaSql).toContain("PERFORM set_config('heos.allow_advance_paid_write', '1', true);");
    expect(supaSql).toContain("PERFORM set_config('heos.allow_advance_paid_write', '0', true);");
    expect(supaSql).toContain("CREATE OR REPLACE FUNCTION public.guard_booking_advance_paid()");
    expect(supaSql).toContain("BEFORE INSERT OR UPDATE OF advance_paid ON public.bookings");
    expect(supaSql).toContain("SET search_path TO 'public'");
    expect(supaSql).toContain("RAISE EXCEPTION 'Direct non-zero advance_paid on INSERT is not permitted");
    expect(supaSql).toContain("RAISE EXCEPTION 'Direct update to bookings.advance_paid is not permitted");
    // Must not touch or backfill historical bookings
    expect(supaSql.toLowerCase()).not.toContain("hexb-c2b6f9");

    const journal = readFileSync(
      resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"),
      "utf8",
    );
    expect(journal).toContain('"tag": "0090_enforce_ledger_advance_paid"');

    const snap89 = JSON.parse(
      readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/0089_snapshot.json"), "utf8"),
    );
    const snap90 = JSON.parse(
      readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/0090_snapshot.json"), "utf8"),
    );
    expect(snap90.prevId).toBe(snap89.id);
    expect(snap90.version).toBe("7");
  });
});
