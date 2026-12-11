import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  computeEyeAspectRatio,
  DEFAULT_FACE_MATCH_THRESHOLD,
  evaluateLivenessSession,
  findBestFaceMatch,
  type Point2D,
} from "@/lib/face-recognition";
import { DEFAULT_HR_SETTINGS } from "@/lib/app-settings-api";

const OPEN_EYE: Point2D[] = [
  { x: 0, y: 0 },
  { x: 1, y: 1.1 },
  { x: 2, y: 1.1 },
  { x: 3, y: 0 },
  { x: 2, y: -1.1 },
  { x: 1, y: -1.1 },
];

const BLINK_EYE: Point2D[] = [
  { x: 0, y: 0 },
  { x: 1, y: 0.2 },
  { x: 2, y: 0.2 },
  { x: 3, y: 0 },
  { x: 2, y: -0.2 },
  { x: 1, y: -0.2 },
];

const STILL_LANDMARKS: Point2D[] = [
  { x: 0.5, y: 0.5 },
  { x: 0.4, y: 0.4 },
  { x: 0.6, y: 0.4 },
];

describe("Kiosk Anti-Spoofing Liveness & Sensitivity Controls", () => {
  it("defaults face match threshold to 0.45 and liveness_required to true", () => {
    expect(DEFAULT_FACE_MATCH_THRESHOLD).toBe(0.45);
    expect(DEFAULT_HR_SETTINGS.face_match_threshold).toBe(0.45);
    expect(DEFAULT_HR_SETTINGS.liveness_required).toBe(true);
  });

  it("distinguishes open eye vs closed blink eye via Eye Aspect Ratio (EAR)", () => {
    expect(computeEyeAspectRatio(OPEN_EYE)).toBeGreaterThan(0.35);
    expect(computeEyeAspectRatio(BLINK_EYE)).toBeLessThan(0.18);
  });

  it("rejects static smartphone photos held still and passes live blink or head motion", () => {
    const tooFew = evaluateLivenessSession([
      { ear: 0.3, landmarks: STILL_LANDMARKS, timestamp: 1000 },
      { ear: 0.3, landmarks: STILL_LANDMARKS, timestamp: 1500 },
    ]);
    expect(tooFew.passed).toBe(false);
    expect(tooFew.reason).toBe("insufficient_frames");

    const staticPhoto = evaluateLivenessSession([
      { ear: 0.3, landmarks: STILL_LANDMARKS, timestamp: 1000 },
      { ear: 0.302, landmarks: STILL_LANDMARKS, timestamp: 1600 },
      { ear: 0.299, landmarks: STILL_LANDMARKS, timestamp: 2200 },
    ]);
    expect(staticPhoto.passed).toBe(false);
    expect(staticPhoto.reason).toBe("static_spoof");

    const liveBlink = evaluateLivenessSession([
      { ear: 0.31, landmarks: STILL_LANDMARKS, timestamp: 1000 },
      { ear: 0.14, landmarks: STILL_LANDMARKS, timestamp: 1600 },
      { ear: 0.3, landmarks: STILL_LANDMARKS, timestamp: 2200 },
    ]);
    expect(liveBlink.passed).toBe(true);
    expect(liveBlink.reason).toBe("blink");

    const liveMotion = evaluateLivenessSession([
      { ear: 0.3, landmarks: STILL_LANDMARKS, timestamp: 1000 },
      {
        ear: 0.3,
        landmarks: STILL_LANDMARKS.map((p) => ({ x: p.x + 0.03, y: p.y + 0.01 })),
        timestamp: 1600,
      },
      {
        ear: 0.3,
        landmarks: STILL_LANDMARKS.map((p) => ({ x: p.x + 0.05, y: p.y + 0.01 })),
        timestamp: 2200,
      },
    ]);
    expect(liveMotion.passed).toBe(true);
    expect(liveMotion.reason).toBe("motion");
  });

  it("applies default 0.45 match tolerance", () => {
    const cands = [{ staffId: "s1", name: "Priya", descriptor: [0, 0, 0, 0] }];
    // Distance = sqrt(0.46^2) = 0.46 -> rejected at 0.45, accepted at 0.48
    expect(findBestFaceMatch([0.46, 0, 0, 0], cands)).toBeNull();
    expect(findBestFaceMatch([0.44, 0, 0, 0], cands)?.staffId).toBe("s1");
  });
});

describe("Migration 0053 Payroll Month Locks security & trigger rules", () => {
  const sql = fs.readFileSync(
    path.resolve(__dirname, "../drizzle/migrations/0053_hrms_payroll_month_locks.sql"),
    "utf8",
  );

  it("enforces property isolation, mandatory reopen_reason, payslip_shared_at exception, and trigger privileges", () => {
    expect(sql).toContain("public.has_property_access(property_id)");
    expect(sql).toContain("length(btrim(COALESCE(reopen_reason, ''))) > 0");
    expect(sql).toContain("to_jsonb(NEW) - 'payslip_shared_at' - 'updated_at'");
    expect(sql).toContain("CREATE TRIGGER trg_guard_staff_attendance_payroll_lock");
    expect(sql).toContain("CREATE TRIGGER trg_guard_salary_payments_payroll_lock");
    expect(sql).toContain("REVOKE EXECUTE ON FUNCTION public.guard_staff_attendance_payroll_lock() FROM PUBLIC, anon, authenticated");
    expect(sql).toContain("REVOKE EXECUTE ON FUNCTION public.guard_salary_payments_payroll_lock() FROM PUBLIC, anon, authenticated");
  });
});
