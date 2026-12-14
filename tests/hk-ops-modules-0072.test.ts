import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { buildHkPhotoPath, HK_PHOTO_BUCKET } from "@/lib/hk-ops-api";
import {
  enqueueOfflineTaskCompletion,
  flushOfflineTaskQueue,
  HK_OFFLINE_QUEUE_KEY,
  isLikelyNetworkError,
  readOfflineTaskQueue,
} from "@/lib/hk-offline-queue";

const store = new Map<string, string>();
const mockLocalStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v); },
  removeItem: (k: string) => { store.delete(k); },
};

describe("HK & Ops Modules (Migration 0072)", () => {
  beforeEach(() => {
    store.clear();
    (globalThis as any).window = { localStorage: mockLocalStorage };
  });

  it("buildHkPhotoPath enforces <property_id>/<folder>/ unique sanitized paths in hk-issue-photos", () => {
    expect(HK_PHOTO_BUCKET).toBe("hk-issue-photos");
    const p1 = buildHkPhotoPath("hotel-the-sunrise-inn", "issues", "my broken tap!.jpg");
    const p2 = buildHkPhotoPath("hotel-the-sunrise-inn", "issues", "my broken tap!.jpg");
    expect(p1.startsWith("hotel-the-sunrise-inn/issues/")).toBe(true);
    expect(p1).toContain("my_broken_tap_.jpg");
    expect(p1).not.toBe(p2);

    const lf = buildHkPhotoPath("hotel-excella", "lost-and-found", "watch.png");
    expect(lf.startsWith("hotel-excella/lost-and-found/")).toBe(true);
  });

  it("detects network errors cleanly for offline queueing", () => {
    expect(isLikelyNetworkError(new TypeError("Failed to fetch"))).toBe(true);
    expect(isLikelyNetworkError(new Error("NetworkError when attempting to fetch"))).toBe(true);
    expect(isLikelyNetworkError(new Error("Task is skipped"))).toBe(false);
  });

  it("enqueues offline completions and flushes only succeeded entries", async () => {
    const basePayload = {
      consumables: [],
      linen: [],
      issues: [],
      performer: { id: "u1", name: "Raju" },
      recorder: { id: "u1", name: "Raju" },
    };
    enqueueOfflineTaskCompletion({ taskId: "t-ok", roomLabel: "101", payload: basePayload });
    enqueueOfflineTaskCompletion({ taskId: "t-fail", roomLabel: "102", payload: basePayload });
    expect(readOfflineTaskQueue()).toHaveLength(2);
    expect(store.has(HK_OFFLINE_QUEUE_KEY)).toBe(true);

    const res = await flushOfflineTaskQueue(async (tid) => {
      if (tid === "t-fail") throw new Error("still offline");
    });
    expect(res.synced).toBe(1);
    expect(res.failed).toBe(1);
    expect(res.remaining.map((e) => e.taskId)).toEqual(["t-fail"]);
    expect(readOfflineTaskQueue().map((e) => e.taskId)).toEqual(["t-fail"]);
  });

  it("wires Lost & Found, Restock, Inspection Sign-Off, Issue Photo & Offline Queue in housekeeping.tsx", () => {
    const hk = readFileSync(path.resolve(process.cwd(), "src/routes/_authenticated/housekeeping.tsx"), "utf8");
    expect(hk).toContain("<LostAndFoundPanel");
    expect(hk).toContain("<RestockRequestsPanel");
    expect(hk).toContain("inspectHousekeepingTask");
    expect(hk).toContain("Attach Issue Photo");
    expect(hk).toContain("flushOfflineTaskQueue");
    expect(hk).toContain("enqueueOfflineTaskCompletion");
  });
});
