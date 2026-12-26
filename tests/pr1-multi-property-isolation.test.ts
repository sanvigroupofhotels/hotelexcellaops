import { describe, expect, it, vi, beforeEach } from "vitest";

const state = vi.hoisted(() => ({
  bdByProp: {
    "hotel-excella": "2026-07-02",
    "hotel-the-sunrise-inn": "2026-07-02",
  } as Record<string, string>,
  pendingByProp: {
    "hotel-excella": 0,
    "hotel-the-sunrise-inn": 1,
  } as Record<string, number>,
  setBusinessDateCalls: [] as Array<{ date: string; propertyId?: string | null }>,
  complaintQueries: [] as Array<{ eqs: Array<[string, unknown]>; limit?: number }>,
  cashAuditQueries: [] as Array<{ eqs: Array<[string, unknown]> }>,
  rawPropertySnapshot: "all" as string,
}));

vi.mock("@/context/property-context", () => ({
  DEFAULT_PROPERTY_ID: "hotel-excella",
  resolveConcretePropertyId: (p?: string | null) => (!p || p === "all" ? "hotel-excella" : p),
  getRawActivePropertyIdSnapshot: () => state.rawPropertySnapshot,
  getActivePropertyIdSnapshot: () => "hotel-excella",
}));

vi.mock("@/lib/db", () => ({
  db: () => ({
    from: (table: string) => {
      if (table === "properties") {
        return {
          select: () => ({
            order: async () => ({
              data: [{ id: "hotel-excella" }, { id: "hotel-the-sunrise-inn" }],
              error: null,
            }),
          }),
        };
      }
      if (table === "night_audit_sessions") {
        const eqs: Array<[string, unknown]> = [];
        const chain: any = {
          select: () => chain,
          eq: (col: string, val: unknown) => {
            eqs.push([col, val]);
            return chain;
          },
          order: () => chain,
          limit: () => ({
            maybeSingle: async () => {
              const statusEq = eqs.find(([c]) => c === "status")?.[1];
              const propEq = eqs.find(([c]) => c === "property_id")?.[1];
              if (statusEq === "closed" && eqs.some(([c]) => c === "business_date")) {
                return { data: null, error: null };
              }
              if (statusEq === "open") {
                return { data: { id: `open-${propEq}`, property_id: propEq, business_date: "2026-07-02", status: "open" }, error: null };
              }
              return {
                data: {
                  id: `sess-${propEq}`,
                  property_id: propEq,
                  business_date: "2026-07-01",
                  status: "closed",
                },
                error: null,
              };
            },
          }),
          maybeSingle: async () => {
            const statusEq = eqs.find(([c]) => c === "status")?.[1];
            const propEq = eqs.find(([c]) => c === "property_id")?.[1];
            const idEq = eqs.find(([c]) => c === "id")?.[1];
            if (statusEq === "open" || idEq) {
              return { data: { id: String(idEq || `open-${propEq}`), property_id: propEq || "hotel-excella", business_date: "2026-07-02", status: "open" }, error: null };
            }
            return { data: null, error: null };
          },
          insert: () => ({
            select: () => ({
              single: async () => ({ data: { id: "sess-new", business_date: "2026-07-02", status: "open" }, error: null }),
            }),
          }),
          update: () => {
            const uChain: any = {
              eq: () => uChain,
              select: async () => ({
                data: [{ id: "sess-reopened", business_date: "2026-07-01" }],
                error: null,
              }),
            };
            return uChain;
          },
        };
        return chain;
      }
      const chain: any = {
        select: () => chain,
        eq: () => chain,
        limit: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
        insert: async () => ({ error: null }),
      };
      return chain;
    },
    auth: {
      getUser: async () => ({ data: { user: { id: "u-1", email: "admin@test.com" } } }),
    },
  }),
}));

vi.mock("@/lib/night-audit-api", () => ({
  getBusinessDate: async (_client: any, prop?: string | null) =>
    state.bdByProp[prop || "hotel-excella"] ?? "2026-07-02",
  setBusinessDate: async (date: string, propertyId?: string | null) => {
    state.bdByProp[propertyId || "hotel-excella"] = date;
    state.setBusinessDateCalls.push({ date, propertyId });
  },
  getPendingForAudit: async (bd: string, _client?: any, prop?: string | null) => {
    const count = state.pendingByProp[prop || "hotel-excella"] ?? 0;
    return {
      businessDate: bd,
      pendingCheckIns: Array.from({ length: count }, (_, i) => ({ id: `ci-${i}` })),
      pendingCheckOuts: [],
    };
  },
}));

vi.mock("@/lib/activity-log", () => ({
  logActivity: async () => {},
  newCorrelationId: () => "corr-pr1",
}));

vi.mock("@/lib/perform-night-audit", () => ({
  snapshotEodTotals: async () => ({}),
  buildEodHtml: () => "",
}));

vi.mock("@/lib/hk-generator", () => ({
  generateContinueServiceTasks: async () => 0,
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getUser: async () => ({ data: { user: { id: "u-1", email: "admin@test.com" } } }),
    },
    from: (table: string) => {
      const eqs: Array<[string, unknown]> = [];
      let limitVal: number | undefined;
      const chain: any = {
        select: () => chain,
        eq: (col: string, val: unknown) => {
          eqs.push([col, val]);
          return chain;
        },
        is: () => chain,
        gte: () => chain,
        lte: () => chain,
        order: () => chain,
        limit: (n: number) => {
          limitVal = n;
          if (table === "complaints") {
            state.complaintQueries.push({ eqs: [...eqs], limit: limitVal });
            return Promise.resolve({
              data: [
                {
                  id: "c-1",
                  property_id: "hotel-the-sunrise-inn",
                  complaint_number: "CMP-1",
                  category: "Housekeeping",
                  priority: "Medium",
                  status: "Open",
                  created_at: "2026-07-02T10:00:00Z",
                },
              ],
              error: null,
            });
          }
          if (table === "cash_audit_activities") {
            state.cashAuditQueries.push({ eqs: [...eqs] });
            return Promise.resolve({ data: [], error: null });
          }
          return Promise.resolve({ data: [], error: null });
        },
      };
      return chain;
    },
  },
}));

import { runScheduledNightAuditForAllProperties } from "@/lib/night-audit-scheduler";
import { reopenLastClosedSession } from "@/lib/night-audit-sessions-api";
import { listComplaints, createComplaint } from "@/lib/complaints-api";
import { createCashTx } from "@/lib/cash-api";
import { createCashAuditClose, listCashAuditActivities } from "@/lib/cash-audit-api";

describe("PR 1 multi-property isolation", () => {
  beforeEach(() => {
    state.bdByProp = { "hotel-excella": "2026-07-02", "hotel-the-sunrise-inn": "2026-07-02" };
    state.pendingByProp = { "hotel-excella": 0, "hotel-the-sunrise-inn": 1 };
    state.setBusinessDateCalls = [];
    state.complaintQueries = [];
    state.cashAuditQueries = [];
    state.rawPropertySnapshot = "all";
  });

  it("runs scheduled night audit per property so pending Sunrise Inn work does not block Hotel Excella", async () => {
    const out = await runScheduledNightAuditForAllProperties({
      now: new Date("2026-07-03T00:30:00Z"),
    });
    const excella = out.results.find((r) => r.propertyId === "hotel-excella");
    const sunrise = out.results.find((r) => r.propertyId === "hotel-the-sunrise-inn");
    expect(excella?.error).toBeUndefined();
    expect(excella?.status).toBe("advanced");
    expect(sunrise?.status).toBe("blocked");
    expect(sunrise?.pendingCheckIns).toBe(1);
  });

  it("reopenLastClosedSession fails closed for 'all' and passes propertyId to setBusinessDate", async () => {
    await expect(reopenLastClosedSession({ reason: "fix", propertyId: "all" })).rejects.toThrow(/specific property/i);
    await reopenLastClosedSession({ reason: "fix", propertyId: "hotel-the-sunrise-inn" });
    expect(state.setBusinessDateCalls).toEqual([{ date: "2026-07-01", propertyId: "hotel-the-sunrise-inn" }]);
  });

  it("pushes property_id filter into complaints SQL and fails closed on createComplaint in 'all' mode", async () => {
    await listComplaints({ propertyId: "hotel-the-sunrise-inn" });
    expect(state.complaintQueries[0]?.eqs).toContainEqual(["property_id", "hotel-the-sunrise-inn"]);

    const allRows = await listComplaints({ propertyId: "all" });
    expect(allRows).toHaveLength(1);
    expect(state.complaintQueries[1]?.eqs).not.toContainEqual(["property_id", "all"]);

    await expect(
      createComplaint({
        complaint_type: "Room",
        room_number: "101",
        category: "Housekeeping",
        priority: "Medium",
        description: "Test",
        entered_by_staff_id: "s-1",
        entered_by_name: "Staff",
        property_id: "all",
      }),
    ).rejects.toThrow(/specific property/i);
  });

  it("fails closed on cash writes without concrete property_id and scopes listCashAuditActivities", async () => {
    await expect(
      createCashTx({
        kind: "expense",
        type_name: "Other",
        description: "Test",
        amount: 100,
        staff_id: "s-1",
        property_id: "all",
      }),
    ).rejects.toThrow(/specific property/i);

    await expect(createCashAuditClose("2026-07-02", "all")).rejects.toThrow(/specific property/i);

    await listCashAuditActivities("hotel-the-sunrise-inn");
    expect(state.cashAuditQueries[0]?.eqs).toContainEqual(["cash_audit_closes.property_id", "hotel-the-sunrise-inn"]);
  });
});
