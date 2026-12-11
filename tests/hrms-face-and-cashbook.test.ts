import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { findBestFaceMatch, euclideanDistance } from "@/lib/face-recognition";

vi.mock("@/lib/cash-api", () => ({
  createCashTx: vi.fn(),
}));
vi.mock("@/lib/cash-audit-api", () => ({
  getActiveAuditClose: vi.fn(),
  isTxLocked: vi.fn(),
}));
vi.mock("@/lib/app-settings-api", () => ({
  getHrSettings: vi.fn(),
}));

import { createCashTx } from "@/lib/cash-api";
import { getActiveAuditClose, isTxLocked } from "@/lib/cash-audit-api";
import { getHrSettings } from "@/lib/app-settings-api";
import { syncStaffPayoutToCashbook } from "@/lib/staff-cashbook-sync";

describe("Face recognition pure matching & SSR safety", () => {
  it("selects closest matching staff descriptor within threshold and rejects unknowns", () => {
    const candidates = [
      { staffId: "s1", name: "Priya", descriptor: [0.1, 0.2, 0.3, 0.4] },
      { staffId: "s2", name: "Rahul", descriptor: [0.9, 0.8, 0.7, 0.6] },
    ];
    const match = findBestFaceMatch([0.12, 0.19, 0.31, 0.39], candidates, 0.48);
    expect(match).not.toBeNull();
    expect(match?.staffId).toBe("s1");
    expect(match?.confidencePct).toBeGreaterThan(80);

    const noMatch = findBestFaceMatch([-0.8, -0.5, 0.9, -0.9], candidates, 0.48);
    expect(noMatch).toBeNull();
    expect(euclideanDistance([1, 0], [0, 1])).toBeCloseTo(Math.SQRT2, 5);
  });

  it("never statically imports @vladmandic/face-api at top level (Cloudflare Worker SSR safe)", () => {
    const src = fs.readFileSync(path.resolve(__dirname, "../src/lib/face-recognition.ts"), "utf8");
    expect(src).not.toMatch(/^import\s+.*@vladmandic\/face-api/m);
    expect(src).toMatch(/import\(["']@vladmandic\/face-api["']\)/);
  });
});

describe("Cashbook auto-posting idempotency & audit lock guard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getHrSettings).mockResolvedValue({
      geo_fence_enabled: false,
      property_lat: null,
      property_lng: null,
      geo_radius_meters: 150,
      face_match_threshold: 0.45,
      liveness_required: true,
      liveness_ear_threshold: 0.21,
      liveness_motion_min: 0.015,
      auto_post_cashbook_default: true,
      salary_expense_type: "Staff Salary",
      advance_expense_type: "Staff Advance",
    });
  });

  it("skips creating a duplicate cash transaction when existingCashTxId is present", async () => {
    const res = await syncStaffPayoutToCashbook({
      propertyId: "hotel-excella",
      staffId: "s1",
      staffName: "Priya",
      amount: 15000,
      occurredAt: "2026-06-30",
      kind: "salary",
      existingCashTxId: "existing-tx-1",
    });
    expect(res).toEqual({ cashTxId: "existing-tx-1", created: false, skippedReason: "already_linked" });
    expect(createCashTx).not.toHaveBeenCalled();
  });

  it("rejects posting when date is covered by a closed Cash Audit", async () => {
    vi.mocked(getActiveAuditClose).mockResolvedValue({ closed_through_date: "2026-06-25" } as any);
    vi.mocked(isTxLocked).mockReturnValue(true);

    await expect(
      syncStaffPayoutToCashbook({
        propertyId: "hotel-excella",
        staffId: "s1",
        staffName: "Priya",
        amount: 2000,
        occurredAt: "2026-06-20",
        kind: "advance",
      }),
    ).rejects.toThrow(/Cashbook is locked through 2026-06-25/);
    expect(createCashTx).not.toHaveBeenCalled();
  });

  it("posts property-scoped expense transaction when open and unlinked", async () => {
    vi.mocked(getActiveAuditClose).mockResolvedValue(null);
    vi.mocked(isTxLocked).mockReturnValue(false);
    vi.mocked(createCashTx).mockResolvedValue({ id: "new-cash-tx" } as any);

    const res = await syncStaffPayoutToCashbook({
      propertyId: "hotel-the-sunrise-inn",
      staffId: "s2",
      staffName: "Rahul",
      amount: 5000,
      occurredAt: "2026-06-28",
      kind: "advance",
    });

    expect(res).toEqual({ cashTxId: "new-cash-tx", created: true });
    expect(createCashTx).toHaveBeenCalledWith(
      expect.objectContaining({
        property_id: "hotel-the-sunrise-inn",
        kind: "expense",
        type_name: "Staff Advance",
        staff_id: "s2",
        amount: 5000,
      }),
    );
  });
});

describe("HRMS self-service database access", () => {
  const sql = fs.readFileSync(
    path.resolve(__dirname, "../drizzle/migrations/0049_harden_hrms_self_service_access.sql"),
    "utf8",
  );

  it("limits kiosk attendance updates to the signed-in employee's own staff row", () => {
    const policy = sql.match(/CREATE POLICY "attendance_update_kiosk"[\s\S]*?;/);
    expect(policy?.[0]).toContain("s.id = staff_id AND s.auth_user_id = (select auth.uid())");
    expect(policy?.[0].match(/s\.id = staff_id/g)).toHaveLength(2);
  });

  it("requires employee-created leave requests to be pending and unreviewed", () => {
    const policy = sql.match(/CREATE POLICY "leave_requests_insert_policy"[\s\S]*?;/);
    expect(policy?.[0]).toContain("status = 'Pending'");
    expect(policy?.[0]).toContain("requested_by = (select auth.uid())");
    expect(policy?.[0]).toContain("reviewed_by IS NULL");
  });

  it("limits staff shift reads to the signed-in user's assigned properties", () => {
    const shiftSql = fs.readFileSync(
      path.resolve(__dirname, "../drizzle/migrations/0050_scope_staff_shift_reads.sql"),
      "utf8",
    );
    const policy = shiftSql.match(/CREATE POLICY "staff_shifts_select_all"[\s\S]*?;/);
    expect(policy?.[0]).toContain("USING (public.has_property_access(property_id))");
    expect(policy?.[0]).not.toContain("USING (true)");
  });
});
