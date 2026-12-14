import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const uploadMock = vi.fn();
const removeMock = vi.fn();
const rpcMock = vi.fn();
const updateMock = vi.fn();
const logActivityMock = vi.fn();

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    storage: {
      from: () => ({
        upload: uploadMock,
        remove: removeMock,
      }),
    },
    rpc: (...args: any[]) => rpcMock(...args),
    from: () => ({
      update: updateMock,
    }),
  },
}));

vi.mock("@/lib/compress-upload-image", () => ({
  compressUploadImage: async (f: File) => f,
}));

vi.mock("@/lib/activity-log", () => ({
  logActivity: (...args: any[]) => logActivityMock(...args),
}));

import { enrollStaffFace } from "@/lib/staff-hr-api";

describe("RC-C2 — Kiosk Reception Face Enrollment RPC", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    uploadMock.mockResolvedValue({ error: null });
    removeMock.mockResolvedValue({ error: null });
    logActivityMock.mockResolvedValue(undefined);
  });

  it("uploads to <staffId>/face_* and calls enroll_staff_face_for_kiosk RPC (never direct staff UPDATE)", async () => {
    rpcMock.mockResolvedValue({ data: "2026-12-14T18:00:00.000Z", error: null });
    const file = new File(["img"], "selfie.jpg", { type: "image/jpeg" });
    const res = await enrollStaffFace({
      staffId: "staff-123",
      staffName: "Raju",
      propertyId: "hotel-excella",
      photoFile: file,
      descriptor: [0.1, 0.2, 0.3],
    });

    expect(uploadMock).toHaveBeenCalledTimes(1);
    const uploadedPath = uploadMock.mock.calls[0][0] as string;
    expect(uploadedPath.startsWith("staff-123/face_")).toBe(true);
    expect(updateMock).not.toHaveBeenCalled();
    expect(rpcMock).toHaveBeenCalledWith("enroll_staff_face_for_kiosk", {
      _staff_id: "staff-123",
      _face_descriptor: [0.1, 0.2, 0.3],
      _face_photo_path: uploadedPath,
    });
    expect(res.face_enrolled_at).toBe("2026-12-14T18:00:00.000Z");
    expect(res.face_photo_path).toBe(uploadedPath);
    expect(logActivityMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "staff_face_enrolled",
        entity_id: "staff-123",
      }),
    );
  });

  it("ignores storage delete errors on RPC 42501 and throws friendly message", async () => {
    rpcMock.mockResolvedValue({ data: null, error: { code: "42501", message: "forbidden" } });
    removeMock.mockRejectedValue(new Error("delete forbidden for fo_staff"));
    const file = new File(["img"], "selfie.jpg", { type: "image/jpeg" });

    await expect(
      enrollStaffFace({
        staffId: "staff-123",
        staffName: "Raju",
        photoFile: file,
        descriptor: [0.1, 0.2],
      }),
    ).rejects.toThrow("This face is already registered — ask Admin/Owner");
    expect(removeMock).toHaveBeenCalledTimes(1);
    expect(logActivityMock).not.toHaveBeenCalled();
  });

  it("hides View Photo and Clear/Re-register controls from fo_staff on the Kiosk", () => {
    const kioskSrc = readFileSync(
      path.resolve(process.cwd(), "src/routes/_authenticated/staff-management.kiosk.tsx"),
      "utf8",
    );
    const panelSrc = readFileSync(
      path.resolve(process.cwd(), "src/components/face-enrollment-panel.tsx"),
      "utf8",
    );
    expect(kioskSrc).toContain("canViewExistingPhoto={isAdmin || isOwner}");
    expect(kioskSrc).toContain("canClear={isAdmin || isOwner}");
    expect(panelSrc).toContain("canViewExistingPhoto && staff.face_photo_path");
    expect(panelSrc).toContain("canClear && isEnrolled");
  });
});
