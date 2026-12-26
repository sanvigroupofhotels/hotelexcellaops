import { describe, expect, it, vi, beforeEach } from "vitest";

const state = vi.hoisted(() => ({
  queries: [] as Array<{ table: string; eqs: Array<[string, unknown]> }>,
  inserts: [] as Array<{ table: string; row: any }>,
  upserts: [] as Array<{ table: string; row: any }>,
}));

vi.mock("@/context/property-context", () => ({
  DEFAULT_PROPERTY_ID: "hotel-excella",
  getRawActivePropertyIdSnapshot: () => "all",
  resolveConcretePropertyId: (p?: string | null) => (!p || p === "all" ? "hotel-excella" : p),
  scopedPropertyFilter: (p?: string | null) => (p && p !== "all" ? p : null),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getUser: async () => ({ data: { user: { id: "u-1", email: "admin@test.com" } } }),
    },
    from: (table: string) => {
      const eqs: Array<[string, unknown]> = [];
      const chain: any = {
        select: () => chain,
        eq: (c: string, v: unknown) => {
          eqs.push([c, v]);
          return chain;
        },
        contains: () => chain,
        order: () => chain,
        maybeSingle: async () => {
          state.queries.push({ table, eqs: [...eqs] });
          return { data: null, error: null };
        },
        single: async () => ({ data: { id: "new-1" }, error: null }),
        insert: (row: any) => {
          state.inserts.push({ table, row });
          return chain;
        },
        upsert: (row: any) => {
          state.upserts.push({ table, row });
          return Promise.resolve({ error: null });
        },
        then: (resolve: any) => {
          state.queries.push({ table, eqs: [...eqs] });
          return Promise.resolve({ data: [], error: null }).then(resolve);
        },
      };
      return chain;
    },
  },
}));

import { listQuotes, createQuote, listFollowups, addFollowup } from "@/lib/quotes-api";
import { listVendors, createVendor } from "@/lib/vendors-api";
import { listMasterData, createMasterData } from "@/lib/master-data-api";
import { listHkIssueTypes, createHkIssueType } from "@/lib/hk-issue-types-api";
import { listLinenTypes, createLinenType } from "@/lib/linen-master-api";
import { listComplaintCategories, createComplaintCategory } from "@/lib/complaints-api";
import { setDocumentsRetention, setRecycleBinRetention, setAuditLogRetention } from "@/lib/app-settings-api";
import { setSalaryBasis } from "@/lib/staff-hr-api";

describe("PR 3 property-scoped quotes, catalogs, and retention settings", () => {
  beforeEach(() => {
    state.queries = [];
    state.inserts = [];
    state.upserts = [];
  });

  it("scopes quotes & followups by property_id and fails closed on 'all' writes", async () => {
    await listQuotes("hotel-the-sunrise-inn");
    await listFollowups("hotel-the-sunrise-inn");
    expect(state.queries[0]?.eqs).toContainEqual(["property_id", "hotel-the-sunrise-inn"]);
    expect(state.queries[1]?.eqs).toContainEqual(["property_id", "hotel-the-sunrise-inn"]);

    await listQuotes("all");
    expect(state.queries[2]?.eqs).not.toContainEqual(["property_id", "all"]);

    await expect(
      createQuote({
        guest_name: "Test",
        phone: "9999999999",
        room_type: "Oak Room",
        rooms: 1,
        adults: 2,
        children: 0,
        check_in: "2026-12-27",
        check_out: "2026-12-28",
        breakfast_included: false,
        extra_bed: 0,
        discount: 0,
        lead_source: "Direct",
        early_check_in: false,
        late_check_out: false,
        pet_size: "none",
        extra_adults: 0,
        drivers: 0,
        extra_breakfast_guests: 0,
        property_id: "all",
      } as any),
    ).rejects.toThrow(/specific property/i);

    await expect(addFollowup("q-1", "2026-12-27T10:00:00Z", "call", "all")).rejects.toThrow(/specific property/i);
  });

  it("scopes all master/catalog reads by property_id and fails closed on 'all' writes", async () => {
    await listVendors({ propertyId: "hotel-the-sunrise-inn" });
    await listMasterData("lead_source", "hotel-the-sunrise-inn");
    await listHkIssueTypes(true, "hotel-the-sunrise-inn");
    await listLinenTypes(true, "hotel-the-sunrise-inn");
    await listComplaintCategories(true, "hotel-the-sunrise-inn");

    for (const q of state.queries) {
      expect(q.eqs).toContainEqual(["property_id", "hotel-the-sunrise-inn"]);
    }

    await expect(createVendor({ name: "V1", property_id: "all" } as any)).rejects.toThrow(/specific property/i);
    await expect(createMasterData({ category: "tag", value: "vip", label: "VIP", property_id: "all" })).rejects.toThrow(/specific property/i);
    await expect(createHkIssueType({ label: "AC", property_id: "all" })).rejects.toThrow(/specific property/i);
    await expect(createLinenType({ name: "Towel", property_id: "all" })).rejects.toThrow(/specific property/i);
    await expect(createComplaintCategory("Noise", "all")).rejects.toThrow(/specific property/i);
  });

  it("scopes retention and salary_basis settings per property and fails closed on 'all'", async () => {
    expect(() => setDocumentsRetention({ retention_days: 30 }, "all")).toThrow(/specific property/i);
    await expect(setRecycleBinRetention({ retention_days: 30 }, "all")).rejects.toThrow(/specific property/i);
    await expect(setAuditLogRetention({ retention_days: 365 }, "all")).rejects.toThrow(/specific property/i);
    await expect(setSalaryBasis("calendar", "all")).rejects.toThrow(/specific property/i);

    await setSalaryBasis("calendar", "hotel-the-sunrise-inn");
    expect(state.upserts[0]?.row?.key).toBe("salary_basis:hotel-the-sunrise-inn");
  });
});
