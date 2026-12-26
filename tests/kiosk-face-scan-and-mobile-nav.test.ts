import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = path.resolve(__dirname, "..");

describe("Face Kiosk zero-candidate scanning, manual fallback security & mobile hamburger nav", () => {
  it("runs face detection even when candidates.length === 0 and reports unregistered face immediately", () => {
    const kioskSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src/routes/_authenticated/staff-management.kiosk.tsx"),
      "utf8",
    );
    expect(kioskSrc).not.toContain("!modelsReady || candidates.length === 0 || scanning");
    expect(kioskSrc).not.toContain("!autoScan || !cameraReady || !modelsReady || candidates.length === 0");
    expect(kioskSrc).not.toContain("!modelsReady || enrolledCount === 0 || scanning");
    expect(kioskSrc).toContain("if (enrolledCount === 0)");
    expect(kioskSrc).toContain("setUnregisteredFace(true)");
    expect(kioskSrc).toContain("[autoScan, cameraReady, modelsReady]");

    const faceRecSrc = fs.readFileSync(path.join(REPO_ROOT, "src/lib/face-recognition.ts"), "utf8");
    expect(faceRecSrc).toContain("inputSize: 320, scoreThreshold: 0.4");
  });

  it("restricts manual attendance fallback strictly to Admin & Super Admin on both UI and server", () => {
    const kioskSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src/routes/_authenticated/staff-management.kiosk.tsx"),
      "utf8",
    );
    expect(kioskSrc).toContain("{(isAdmin || isOwner) && (");
    expect(kioskSrc).toContain("Open kiosk menu");
    expect(kioskSrc).toContain("Attendance Controls");

    const myHrFnSrc = fs.readFileSync(path.join(REPO_ROOT, "src/lib/my-hr.functions.ts"), "utf8");
    expect(myHrFnSrc).toContain('if (data.method === "manual" && !caller.isAdminOrOwner)');
    expect(myHrFnSrc).toContain("Manual attendance fallback is restricted to Hotel Admin and Super Admin.");
  });
});
