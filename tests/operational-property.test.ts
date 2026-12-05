import { describe, expect, it, vi } from "vitest";

const { reads, client } = vi.hoisted(() => {
  const reads: { table: string; filters: [string, unknown][]; selection: string }[] = [];
  const client = {
    from(table: string) {
      const read = { table, filters: [] as [string, unknown][], selection: "" };
      reads.push(read);
      const chain = {
        select(selection: string) { read.selection = selection; return chain; },
        eq(key: string, value: unknown) { read.filters.push([key, value]); return chain; },
        or() { return chain; }, order() { return chain; }, range() { return chain; },
        lte() { return chain; }, gte() { return chain; },
        then(resolve: (result: { data: unknown[]; error: null }) => unknown) {
          return Promise.resolve({ data: [], error: null }).then(resolve);
        },
      };
      return chain;
    },
  };
  return { reads, client };
});
vi.mock("@/integrations/supabase/client", () => ({ supabase: client }));
import { loadOperationalWindow } from "@/lib/operational-window";

describe("property room-board isolation", () => {
  it("scopes every cohort source to the selected Sunrise Inn property", async () => {
    await loadOperationalWindow("2026-12-01", "2026-12-15", "hotel-the-sunrise-inn");
    expect(reads.find(r => r.table === "bookings")?.filters).toContainEqual(["property_id", "hotel-the-sunrise-inn"]);
    expect(reads.find(r => r.table === "booking_items")?.filters).toContainEqual(["property_id", "hotel-the-sunrise-inn"]);
    const assignments = reads.find(r => r.table === "booking_room_assignments");
    expect(assignments?.selection).toBe("booking_id,id,bookings!inner(property_id)");
    expect(assignments?.filters).toContainEqual(["bookings.property_id", "hotel-the-sunrise-inn"]);
  });
});