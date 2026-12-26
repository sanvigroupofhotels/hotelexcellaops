import { describe, expect, it, vi } from "vitest";
import {
  addDaysYmd,
  canShowBulkNightAudit,
  diffDaysYmd,
  performBulkNightAudit,
} from "@/lib/perform-night-audit";

describe("Bulk Night Audit (Catch-Up)", () => {
  it("1. rejects non-admin / front-office users before any session writes", async () => {
    const performSingleDay = vi.fn();
    const generateContinueTasks = vi.fn();

    await expect(
      performBulkNightAudit(
        {
          propertyId: "the-sunrise-inn",
          targetDate: "2026-12-26",
          reason: "Catch-up after missed daily audits",
        },
        {
          todayYmd: "2026-12-26",
          verifyRole: async () => ({ roles: ["fo_staff"], email: "reception@hotel.com" }),
          getCurrentBusinessDate: async () => "2026-12-20",
          performSingleDay,
          generateContinueTasks,
        },
      ),
    ).rejects.toThrow(/Forbidden/i);

    expect(performSingleDay).not.toHaveBeenCalled();
    expect(generateContinueTasks).not.toHaveBeenCalled();
  });

  it("2. closes 3 missed days sequentially and runs generateContinueServiceTasks only once on the final date", async () => {
    let bd = "2026-12-23";
    const calls: Array<{ bd: string; propertyId: string; skip: boolean; notes: string }> = [];
    const progressEvents: Array<{ currentDay: number; totalDays: number; closingDate: string }> = [];
    const generateContinueTasks = vi.fn(async () => {});

    const res = await performBulkNightAudit(
      {
        propertyId: "the-sunrise-inn",
        targetDate: "2026-12-26",
        reason: "Missed daily audits — catching up Sunrise Inn",
        onProgress: (p) => progressEvents.push(p),
      },
      {
        todayYmd: "2026-12-26",
        verifyRole: async () => ({ roles: ["owner"], email: "owner@hotel.com" }),
        getCurrentBusinessDate: async () => bd,
        performSingleDay: async ({ notes, propertyId, skipContinueServiceTasks }) => {
          const prev = bd;
          const next = addDaysYmd(prev, 1);
          calls.push({ bd: prev, propertyId, skip: skipContinueServiceTasks, notes });
          bd = next;
          return { ok: true, previousBusinessDate: prev, newBusinessDate: next };
        },
        generateContinueTasks,
      },
    );

    expect(res).toEqual({
      ok: true,
      propertyId: "the-sunrise-inn",
      startBusinessDate: "2026-12-23",
      targetDate: "2026-12-26",
      finalBusinessDate: "2026-12-26",
      closedDates: ["2026-12-23", "2026-12-24", "2026-12-25"],
      blockedOnDate: undefined,
      pendingCheckIns: undefined,
      pendingCheckOuts: undefined,
    });
    expect(calls).toHaveLength(3);
    expect(calls.every((c) => c.skip === true && c.propertyId === "the-sunrise-inn")).toBe(true);
    expect(calls[0].notes).toBe("Missed daily audits — catching up Sunrise Inn");
    expect(progressEvents).toEqual([
      { currentDay: 1, totalDays: 3, closingDate: "2026-12-23" },
      { currentDay: 2, totalDays: 3, closingDate: "2026-12-24" },
      { currentDay: 3, totalDays: 3, closingDate: "2026-12-25" },
    ]);
    expect(generateContinueTasks).toHaveBeenCalledTimes(1);
    expect(generateContinueTasks).toHaveBeenCalledWith("2026-12-26", "the-sunrise-inn");
  });

  it("3. stops cleanly on day 2 blocker while keeping day 1 closed and running HK tasks for the stopped date", async () => {
    let bd = "2026-12-23";
    const generateContinueTasks = vi.fn(async () => {});

    const res = await performBulkNightAudit(
      {
        propertyId: "the-sunrise-inn",
        targetDate: "2026-12-26",
        reason: "Catch-up",
      },
      {
        todayYmd: "2026-12-26",
        verifyRole: async () => ({ roles: ["admin"], email: "admin@hotel.com" }),
        getCurrentBusinessDate: async () => bd,
        performSingleDay: async () => {
          if (bd === "2026-12-24") {
            return { ok: false, reason: "pending", pendingCheckIns: 1, pendingCheckOuts: 2 };
          }
          const prev = bd;
          const next = addDaysYmd(prev, 1);
          bd = next;
          return { ok: true, previousBusinessDate: prev, newBusinessDate: next };
        },
        generateContinueTasks,
      },
    );

    expect(res).toEqual({
      ok: false,
      propertyId: "the-sunrise-inn",
      startBusinessDate: "2026-12-23",
      targetDate: "2026-12-26",
      finalBusinessDate: "2026-12-24",
      closedDates: ["2026-12-23"],
      blockedOnDate: "2026-12-24",
      pendingCheckIns: 1,
      pendingCheckOuts: 2,
    });
    expect(generateContinueTasks).toHaveBeenCalledTimes(1);
    expect(generateContinueTasks).toHaveBeenCalledWith("2026-12-24", "the-sunrise-inn");
  });

  it("4. rejects target dates beyond today (Asia/Kolkata) and All Properties mode", async () => {
    await expect(
      performBulkNightAudit(
        { propertyId: "the-sunrise-inn", targetDate: "2026-12-27", reason: "Catch-up" },
        {
          todayYmd: "2026-12-26",
          verifyRole: async () => ({ roles: ["admin"], email: "admin@hotel.com" }),
          getCurrentBusinessDate: async () => "2026-12-20",
        },
      ),
    ).rejects.toThrow(/exceed today/i);

    await expect(
      performBulkNightAudit(
        { propertyId: "all", targetDate: "2026-12-26", reason: "Catch-up" },
        {
          todayYmd: "2026-12-26",
          verifyRole: async () => ({ roles: ["admin"], email: "admin@hotel.com" }),
        },
      ),
    ).rejects.toThrow(/single property/i);
  });

  it("5. shows Bulk Catch-Up card only when Business Date is at least 2 days behind today", () => {
    expect(diffDaysYmd("2026-12-13", "2026-12-26")).toBe(13);
    expect(canShowBulkNightAudit("2026-12-13", "2026-12-26")).toBe(true);
    expect(canShowBulkNightAudit("2026-12-24", "2026-12-26")).toBe(true);
    expect(canShowBulkNightAudit("2026-12-25", "2026-12-26")).toBe(false);
    expect(canShowBulkNightAudit("2026-12-26", "2026-12-26")).toBe(false);
  });
});
