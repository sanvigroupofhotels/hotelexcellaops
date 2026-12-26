import { useEffect, useRef, useState } from "react";
import { Camera, CheckCircle2, ScanFace, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { compressUploadImage } from "@/lib/compress-upload-image";
import { captureVideoFrameAsFile, extractFaceDescriptorFromImageFile } from "@/lib/face-recognition";
import { clearMyFaceFn, enrollMyFaceFn, getMyFacePhotoUrlFn } from "@/lib/my-hr.functions";
import { fileToBase64 } from "@/lib/my-hr-helpers";
import { clearStaffFace, enrollStaffFace, signedKioskMediaUrl, type StaffHrRow } from "@/lib/staff-hr-api";

export function FaceEnrollmentPanel({
  staff,
  onChanged,
  selfService = false,
  canViewExistingPhoto = true,
  canClear = true,
}: {
  staff: StaffHrRow;
  onChanged: (s: StaffHrRow) => void;
  selfService?: boolean;
  canViewExistingPhoto?: boolean;
  canClear?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [camActive, setCamActive] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const isEnrolled =
    Boolean((staff as { has_face_enrolled?: boolean }).has_face_enrolled) ||
    (Array.isArray(staff.face_descriptor) && staff.face_descriptor.length > 0);

  useEffect(() => {
    return () => {
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };
  }, []);

  async function loadExistingPreview() {
    if (!staff.face_photo_path) return;
    try {
      if (selfService) {
        const res = await getMyFacePhotoUrlFn();
        setPreviewUrl(res.url ?? null);
      } else {
        const url = await signedKioskMediaUrl(staff.face_photo_path);
        setPreviewUrl(url);
      }
    } catch {
      /* ignore preview errors */
    }
  }

  async function handleFileEnroll(file: File) {
    setBusy(true);
    try {
      const descriptor = await extractFaceDescriptorFromImageFile(file);
      if (selfService) {
        const compressed = await compressUploadImage(file);
        const base64Data = await fileToBase64(compressed);
        const res = await enrollMyFaceFn({
          data: {
            fileName: compressed.name || `face_${staff.id}.jpg`,
            mimeType: compressed.type || "image/jpeg",
            base64Data,
            descriptor,
          },
        });
        toast.success("Your Face ID is enrolled for attendance kiosk");
        onChanged({ ...staff, face_descriptor: descriptor, has_face_enrolled: true, ...res } as StaffHrRow);
      } else {
        const res = await enrollStaffFace({
          staffId: staff.id,
          staffName: staff.name,
          propertyId: staff.property_id,
          photoFile: file,
          descriptor,
        });
        toast.success(`Face ID enrolled for ${staff.name}`);
        onChanged({ ...staff, face_descriptor: descriptor, has_face_enrolled: true, ...res } as StaffHrRow);
      }
    } catch (e: any) {
      toast.error(e?.message ?? "Face enrollment failed");
    } finally {
      setBusy(false);
    }
  }

  async function startCamera() {
    if (!navigator.mediaDevices?.getUserMedia) {
      toast.error("Camera not supported in this browser");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user" }, audio: false });
      streamRef.current = stream;
      setCamActive(true);
      setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play();
        }
      }, 50);
    } catch (e: any) {
      toast.error(e?.message ?? "Camera permission denied");
    }
  }

  function stopCamera() {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setCamActive(false);
  }

  async function captureAndEnroll() {
    if (!videoRef.current) return;
    const file = await captureVideoFrameAsFile(videoRef.current, `enroll_${staff.id}.jpg`);
    if (!file) return;
    stopCamera();
    await handleFileEnroll(file);
  }

  async function handleClear() {
    if (
      typeof window !== "undefined" &&
      !window.confirm(
        `Remove Face ID for ${staff.name}? They will reappear in the unregistered staff list so a new face can be captured.`,
      )
    ) {
      return;
    }
    setBusy(true);
    try {
      if (selfService) {
        await clearMyFaceFn();
      } else {
        await clearStaffFace(staff.id, staff.name, staff.face_photo_path);
      }
      setPreviewUrl(null);
      toast.success("Cleared Face ID");
      onChanged({
        ...staff,
        face_descriptor: null,
        face_photo_path: null,
        face_enrolled_at: null,
        has_face_enrolled: false,
      } as StaffHrRow);
    } catch (e: any) {
      toast.error(e?.message ?? "Failed to clear");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-border bg-muted/30 p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="font-medium text-sm flex items-center gap-2">
            {isEnrolled ? <CheckCircle2 className="h-4 w-4 text-emerald-400" /> : <ScanFace className="h-4 w-4 text-gold" />}
            {isEnrolled ? "Face ID Enrolled" : "Face ID Not Enrolled"}
          </div>
          <div className="text-xs text-muted-foreground mt-0.5">
            {isEnrolled
              ? `Enrolled ${staff.face_enrolled_at ? new Date(staff.face_enrolled_at).toLocaleString() : ""} · Ready for Attendance Kiosk`
              : "Take a quick selfie or upload a front-facing portrait photo."}
          </div>
        </div>
        <div className="flex gap-2">
          {canViewExistingPhoto && staff.face_photo_path && !previewUrl && (
            <Button type="button" variant="outline" size="sm" onClick={() => void loadExistingPreview()}>View Photo</Button>
          )}
          {canClear && isEnrolled && (
            <Button type="button" variant="outline" size="sm" onClick={() => void handleClear()} disabled={busy}>
              <Trash2 className="h-3.5 w-3.5 text-red-400" /> Clear
            </Button>
          )}
        </div>
      </div>

      {canViewExistingPhoto && previewUrl && (
        <img src={previewUrl} alt="Enrolled reference" className="w-36 h-36 object-cover rounded-lg border border-border" />
      )}

      {camActive ? (
        <div className="space-y-2">
          <video ref={videoRef} playsInline muted className="w-full max-w-sm rounded-lg border border-border scale-x-[-1]" />
          <div className="flex gap-2">
            <Button type="button" onClick={() => void captureAndEnroll()} disabled={busy}>
              {busy ? "Processing..." : "Capture & Enroll Face"}
            </Button>
            <Button type="button" variant="outline" onClick={stopCamera}>Cancel</Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-3">
          <Button type="button" variant="outline" onClick={() => void startCamera()} disabled={busy}>
            <Camera className="h-4 w-4" /> Capture Selfie via Camera
          </Button>
          <label className="inline-flex items-center gap-2 rounded-md border border-border bg-card px-4 py-2 text-sm cursor-pointer hover:border-gold/50">
            <Upload className="h-4 w-4 text-gold" />
            <span>{busy ? "Detecting Face..." : "Upload Portrait Photo"}</span>
            <input
              type="file"
              accept="image/*"
              className="hidden"
              disabled={busy}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleFileEnroll(f);
                e.target.value = "";
              }}
            />
          </label>
        </div>
      )}
    </div>
  );
}
