import { describe, expect, it, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";

const mockNightAudit = vi.hoisted(() => ({
  getPendingForAudit: vi.fn(async (_bd?: string, _client?: any, propertyId?: string) => ({
    businessDate: propertyId === "hotel-the-sunrise-inn" ? "2026-12-11" : "2026-12-18",
    pendingCheckIns: [],
    pendingCheckOuts: [],
  })),
  getOpenSession: vi.fn(async () => null),
  activePropertyId: "hotel-the-sunrise-inn",
  capturedQueryOptions: null as any,
}));

vi.mock("@/context/property-context", () => ({
  useActivePropertyId: () => mockNightAudit.activePropertyId,
  useProperty: () => ({ properties: [], activeProperty: null }),
  resolveConcretePropertyId: (id?: string | null) => (!id || id === "all" ? "hotel-excella" : id),
}));

vi.mock("@/lib/night-audit-api", () => ({
  getPendingForAudit: mockNightAudit.getPendingForAudit,
}));

vi.mock("@/lib/night-audit-sessions-api", () => ({
  getOpenSession: mockNightAudit.getOpenSession,
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: (opts: any) => {
    mockNightAudit.capturedQueryOptions = opts;
    return { data: undefined, isLoading: false };
  },
  useMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));

import { useNightAuditStatus } from "@/hooks/use-night-audit-status";

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");
}

describe("UI parity, night audit scoping & fo_staff role defaults", () => {
  beforeEach(() => {
    mockNightAudit.activePropertyId = "hotel-the-sunrise-inn";
    mockNightAudit.capturedQueryOptions = null;
    mockNightAudit.getPendingForAudit.mockClear();
    mockNightAudit.getOpenSession.mockClear();
  });

  it("WP1: useNightAuditStatus scopes queryKey and returns property-specific business date", async () => {
    useNightAuditStatus();
    expect(mockNightAudit.capturedQueryOptions.queryKey).toEqual([
      "night-audit-status",
      "hotel-the-sunrise-inn",
    ]);
    const result = await mockNightAudit.capturedQueryOptions.queryFn();
    expect(mockNightAudit.getPendingForAudit).toHaveBeenCalledWith(
      undefined,
      undefined,
      "hotel-the-sunrise-inn",
    );
    expect(result.businessDate).toBe("2026-12-11");
  });

  it("WP2: operations.tsx does not render a duplicate Topbar", () => {
    const src = readRepoFile("src/routes/_authenticated/operations.tsx");
    expect(src).not.toContain("<Topbar");
  });

  it("WP3: reporting.activity.tsx uses flex-wrap for Action filter to prevent overlap", () => {
    const src = readRepoFile("src/routes/_authenticated/reporting.activity.tsx");
    expect(src).toContain("flex flex-wrap gap-2");
    expect(src).toContain("sm:w-[150px]");
  });

  it("WP4: rooms.tsx filters out zero-count ghost category badges", () => {
    const src = readRepoFile("src/routes/_authenticated/rooms.tsx");
    expect(src).toContain("export function buildRoomTypeCounts");
    expect(src).toContain(".filter((c) => c.count > 0)");
  });

  it("WP5: rates.tsx supports property tabs when activePropertyId === 'all'", () => {
    const src = readRepoFile("src/routes/_authenticated/rates.tsx");
    expect(src).toContain('activePropertyId === "all"');
    expect(src).toContain("<RatesContent propertyId={propertyId} />");
  });

  it("WP6: migration 0081 grants bookings.view and reporting.night_audit.view to fo_staff", () => {
    const sql = readRepoFile("drizzle/migrations/archive/0081_fo_staff_bookings_view_permission.sql");
    expect(sql).toContain("('fo_staff', 'bookings.view')");
    expect(sql).toContain("('fo_staff', 'reporting.night_audit.view')");
  });
});
