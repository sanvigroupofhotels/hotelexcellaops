import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Topbar } from "@/components/topbar";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Camera, CheckCircle2, Eye, MapPin, Menu, RefreshCw, ScanFace, ShieldAlert, ShieldCheck, SwitchCamera, UserCheck, WifiOff, X } from "lucide-react";
import { toast } from "sonner";
import { PermissionGate } from "@/components/permission-gate";
import { FaceEnrollmentPanel } from "@/components/face-enrollment-panel";
import { useCanAccessFaceKiosk } from "@/components/floating-face-kiosk-button";
import { useUserRole } from "@/hooks/use-role";
import { useProperty } from "@/context/property-context";
import { DEFAULT_HR_SETTINGS } from "@/lib/app-settings-api";
import { compressUploadImage } from "@/lib/compress-upload-image";
import {
  enqueueOfflineKioskPunch,
  flushOfflineKioskPunches,
  isNetworkErrorForOfflineQueue,
  readOfflineKioskPunches,
} from "@/lib/kiosk-offline-queue";
import { haversineDistanceMeters } from "@/lib/payroll-engine";
import { getUniversalKioskDataFn, recordUniversalKioskPunchFn, verifyKioskFaceDescriptorFn } from "@/lib/my-hr.functions";
import { fileToBase64 } from "@/lib/my-hr-helpers";
import { assertStaffKioskGeofence } from "@/lib/staff-geofence";
import type { AttendanceRow, StaffHrRow, StaffShiftRow } from "@/lib/staff-hr-api";
import {
  captureVideoFrameAsFile,
  DEFAULT_FACE_MATCH_THRESHOLD,
  ensureFaceModelsLoaded,
  evaluateLivenessSession,
  extractFaceFrameWithLandmarksFromVideo,
  type FaceMatchResult,
  type LivenessEvaluation,
  type LivenessSample,
} from "@/lib/face-recognition";

export const Route = createFileRoute("/_authenticated/staff-management/kiosk")({
  component: () => (
    <PermissionGate anyOf={["staff.kiosk"]}>
      <FaceKioskGate />
    </PermissionGate>
  ),
});

function FaceKioskGate() {
  const { allowed, isLoading } = useCanAccessFaceKiosk();
  if (isLoading) {
    return (
      <div className="min-h-screen">
        <Topbar title="Face Attendance Kiosk" subtitle="Universal contactless AI check-in terminal" />
        <div className="p-20 text-center text-sm text-muted-foreground">Verifying kiosk access…</div>
      </div>
    );
  }
  if (!allowed) {
    return (
      <div className="min-h-screen">
        <Topbar title="Face Attendance Kiosk" subtitle="Universal contactless AI check-in terminal" />
        <main className="p-6 max-w-xl mx-auto">
          <div className="luxe-card rounded-xl p-6 text-center space-y-2">
            <ShieldAlert className="h-8 w-8 text-amber-400 mx-auto" />
            <h2 className="font-display text-lg">Kiosk Restricted</h2>
            <p className="text-xs text-muted-foreground">
              Face Attendance Kiosk is enabled only for internal hotel staff (Owner, Admin, Front Desk, Housekeeping, and In-House Kitchen).
            </p>
          </div>
        </main>
      </div>
    );
  }
  return <FaceKioskPage />;
}

function nowHHMMSS() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:00`;
}

function todayIstYmd(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function FaceKioskPage() {
  const qc = useQueryClient();
  const { activePropertyId } = useProperty();
  const today = todayIstYmd();

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const livenessSamplesRef = useRef<LivenessSample[]>([]);
  const lastMatchedIdRef = useRef<string | null>(null);
  const unregisteredStreakRef = useRef<number>(0);
  const scanningRef = useRef<boolean>(false);
  const scanOnceRef = useRef<() => Promise<void>>(async () => {});
  const lastAutoPunchAtRef = useRef<Record<string, number>>({});
  const formatWorkedHours = (inTime?: string | null, outTime?: string | null) => {
    if (!inTime || !outTime) return null;
    const p1 = inTime.slice(0, 5).split(":").map(Number);
    const p2 = outTime.slice(0, 5).split(":").map(Number);
    if (p1.length !== 2 || p2.length !== 2) return null;
    const diff = p2[0] * 60 + p2[1] - (p1[0] * 60 + p1[1]);
    if (!Number.isFinite(diff) || diff <= 0) return null;
    return `${Math.floor(diff / 60)}h ${diff % 60}m`;
  };

  const [cameraReady, setCameraReady] = useState(false);
  const [facingMode, setFacingMode] = useState<"user" | "environment">("user");
  const [modelsReady, setModelsReady] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [autoScan, setAutoScan] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [matched, setMatched] = useState<FaceMatchResult | null>(null);
  const [matchedAttestationToken, setMatchedAttestationToken] = useState<string | null>(null);
  const [liveness, setLiveness] = useState<LivenessEvaluation | null>(null);
  const { isAdmin, isOwner, isFoStaff } = useUserRole();
  const canEnrollStaffFace = isAdmin || isOwner || isFoStaff;
  const [enrollOpen, setEnrollOpen] = useState(false);
  const [enrollStaff, setEnrollStaff] = useState<StaffHrRow | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [unregisteredFace, setUnregisteredFace] = useState(false);
  const [spoofSuspected, setSpoofSuspected] = useState(false);
  const [faceVerificationUnavailable, setFaceVerificationUnavailable] = useState(false);
  const [gps, setGps] = useState<{ lat: number; lng: number; distanceMeters: number | null; verified: boolean } | null>(null);
  const [manualStaffId, setManualStaffId] = useState("");
  const [queuedCount, setQueuedCount] = useState(() => readOfflineKioskPunches().length);
  const [syncingOffline, setSyncingOffline] = useState(false);
  const [lastConfirmation, setLastConfirmation] = useState<{
    name: string;
    direction: "in" | "out" | "queued";
    time: string;
    lateMinutes: number;
  } | null>(null);

  async function syncQueuedOfflinePunches(silentIfEmpty = true) {
    if (syncingOffline) return;
    const pending = readOfflineKioskPunches();
    if (pending.length === 0) {
      setQueuedCount(0);
      if (!silentIfEmpty) toast.info("No offline punches waiting to sync.");
      return;
    }
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      if (!silentIfEmpty) toast.error("Still offline — punches remain queued locally.");
      return;
    }
    setSyncingOffline(true);
    try {
      const res = await flushOfflineKioskPunches(async (item) => {
        await recordUniversalKioskPunchFn({
          data: {
            staffId: item.staffId,
            dateYmd: item.dateYmd,
            timeHHMM: item.timeHHMM,
            method: item.method,
            action: item.action,
            selfieBase64: item.selfieBase64 ?? null,
            lat: item.lat ?? null,
            lng: item.lng ?? null,
            gpsVerified: item.gpsVerified ?? false,
            distanceMeters: item.distanceMeters ?? null,
            faceDistance: item.faceDistance ?? null,
          },
        });
      });
      setQueuedCount(res.remainingCount);
      if (res.syncedCount > 0) {
        toast.success(`Synced ${res.syncedCount} offline attendance punches.`);
        qc.invalidateQueries({ queryKey: ["universal-kiosk-data"] });
        qc.invalidateQueries({ queryKey: ["attendance"] });
        qc.invalidateQueries({ queryKey: ["my-hr-bundle"] });
      }
    } finally {
      setSyncingOffline(false);
    }
  }

  useEffect(() => {
    if (typeof window === "undefined") return;
    void syncQueuedOfflinePunches(true);
    const onOnline = () => {
      setFaceVerificationUnavailable(false);
      void syncQueuedOfflinePunches(true);
    };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, []);

  const kioskQ = useQuery({
    queryKey: ["universal-kiosk-data", activePropertyId, today],
    queryFn: () => getUniversalKioskDataFn({ data: { propertyId: activePropertyId, date: today } }),
  });

  const hrSettings = kioskQ.data?.hrSettings ?? DEFAULT_HR_SETTINGS;
  const staff = (kioskQ.data?.staff ?? []) as unknown as StaffHrRow[];
  const shifts = (kioskQ.data?.shifts ?? []) as StaffShiftRow[];
  const todayAttendance = (kioskQ.data?.todayAttendance ?? []) as AttendanceRow[];

  const attByStaffId = useMemo(() => new Map(todayAttendance.map((a) => [a.staff_id, a])), [todayAttendance]);
  const staffById = useMemo(() => new Map(staff.map((s) => [s.id, s])), [staff]);

  const enrolledCount = useMemo(
    () =>
      staff.filter(
        (s) => Boolean((s as any).has_face_enrolled) || (Array.isArray(s.face_descriptor) && s.face_descriptor.length > 0),
      ).length,
    [staff],
  );

  // Browser-only initialization of camera + face-api models
  useEffect(() => {
    if (typeof window === "undefined") return;
    let active = true;

    async function init() {
      try {
        await ensureFaceModelsLoaded();
        if (active) setModelsReady(true);
      } catch (e: any) {
        if (active) setCameraError(e?.message || "Could not load face recognition models");
      }

      if (!navigator.mediaDevices?.getUserMedia) {
        if (active) setCameraError("Camera not available in this browser");
        return;
      }
      try {
        streamRef.current?.getTracks().forEach((t) => t.stop());
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode, width: { ideal: 640 }, height: { ideal: 480 } },
          audio: false,
        });
        if (!active) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
        setCameraError(null);
        setCameraReady(true);
      } catch (err: any) {
        if (active) setCameraError(err?.message || "Camera permission denied — use Manual Fallback below");
      }
    }

    init();

    return () => {
      active = false;
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };
  }, [facingMode]);

  // Optional GPS Geo-Fence Check
  useEffect(() => {
    if (typeof window === "undefined" || !navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = pos.coords.latitude;
        const lng = pos.coords.longitude;
        let dist: number | null = null;
        let verified = true;
        if (hrSettings.geo_fence_enabled && hrSettings.property_lat != null && hrSettings.property_lng != null) {
          dist = Math.round(haversineDistanceMeters(lat, lng, hrSettings.property_lat, hrSettings.property_lng));
          verified = dist <= (hrSettings.geo_radius_meters || 150);
        }
        setGps({ lat, lng, distanceMeters: dist, verified });
      },
      () => {
        setGps(null);
      },
      { enableHighAccuracy: true, timeout: 8000 },
    );
  }, [hrSettings.geo_fence_enabled, hrSettings.property_lat, hrSettings.property_lng, hrSettings.geo_radius_meters]);

  const livenessRequired = hrSettings.liveness_required ?? true;
  const matchThreshold = hrSettings.face_match_threshold || DEFAULT_FACE_MATCH_THRESHOLD;

  async function scanOnce() {
    if (!videoRef.current || !cameraReady || !modelsReady || scanningRef.current) return;
    scanningRef.current = true;
    setScanning(true);
    try {
      const frame = await extractFaceFrameWithLandmarksFromVideo(videoRef.current);
      if (!frame) {
        unregisteredStreakRef.current = 0;
        setUnregisteredFace(false);
        setSpoofSuspected(false);
        setMatched(null);
        livenessSamplesRef.current = [];
        lastMatchedIdRef.current = null;
        setLiveness(null);
        return;
      }

      if (enrolledCount === 0) {
        unregisteredStreakRef.current += 1;
        setUnregisteredFace(true);
        setSpoofSuspected(false);
        setMatched(null);
        livenessSamplesRef.current = [];
        lastMatchedIdRef.current = null;
        setLiveness(null);
        return;
      }

      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        setFaceVerificationUnavailable(true);
        unregisteredStreakRef.current = 0;
        setUnregisteredFace(false);
        setSpoofSuspected(false);
        setMatched(null);
        setMatchedAttestationToken(null);
        livenessSamplesRef.current = [];
        lastMatchedIdRef.current = null;
        setLiveness(null);
        return;
      }

      let best: FaceMatchResult | null = null;
      let attestationToken: string | null = null;
      try {
        const res = await verifyKioskFaceDescriptorFn({
          data: {
            propertyId: activePropertyId,
            descriptor: frame.descriptor,
          },
        });
        best = res.matched;
        const rawToken = (res as { attestationToken?: unknown }).attestationToken;
        attestationToken = typeof rawToken === "string" ? rawToken : null;
        setFaceVerificationUnavailable(false);
      } catch (verifyErr) {
        if (
          isNetworkErrorForOfflineQueue(verifyErr) ||
          (typeof navigator !== "undefined" && navigator.onLine === false)
        ) {
          setFaceVerificationUnavailable(true);
          unregisteredStreakRef.current = 0;
          setUnregisteredFace(false);
          setSpoofSuspected(false);
          setMatched(null);
          setMatchedAttestationToken(null);
          livenessSamplesRef.current = [];
          lastMatchedIdRef.current = null;
          setLiveness(null);
          return;
        }
        throw verifyErr;
      }
      setMatched(best);
      setMatchedAttestationToken(best ? attestationToken : null);

      if (!best) {
        unregisteredStreakRef.current += 1;
        setUnregisteredFace(unregisteredStreakRef.current >= 2);
        setSpoofSuspected(false);
        livenessSamplesRef.current = [];
        lastMatchedIdRef.current = null;
        setLiveness(null);
        return;
      }

      unregisteredStreakRef.current = 0;
      setUnregisteredFace(false);

      if (lastMatchedIdRef.current !== best.staffId) {
        livenessSamplesRef.current = [];
        lastMatchedIdRef.current = best.staffId;
        setSpoofSuspected(false);
      }

      const now = Date.now();
      const recent = livenessSamplesRef.current.filter((s) => now - s.timestamp <= 4500);
      recent.push({ ear: frame.ear, landmarks: frame.landmarks, timestamp: now });
      livenessSamplesRef.current = recent.slice(-8);

      const liveEval = evaluateLivenessSession(livenessSamplesRef.current, {
        earThreshold: hrSettings.liveness_ear_threshold ?? 0.21,
        motionMin: hrSettings.liveness_motion_min ?? 0.015,
        minFrames: 3,
      });
      setLiveness(liveEval);
      setSpoofSuspected(livenessRequired && livenessSamplesRef.current.length >= 5 && !liveEval.passed);
    } catch {
      // ignore transient frame read errors
    } finally {
      scanningRef.current = false;
      setScanning(false);
    }
  }

  scanOnceRef.current = scanOnce;

  useEffect(() => {
    if (!autoScan || !cameraReady || !modelsReady) return;
    const timer = setInterval(() => {
      void scanOnceRef.current();
    }, 650);
    return () => clearInterval(timer);
  }, [autoScan, cameraReady, modelsReady]);

  const confirmPunch = useMutation({
    mutationFn: async (opts: { staffRow: StaffHrRow; method: "kiosk_face" | "manual"; distance?: number | null }) => {
      if (opts.method === "kiosk_face" && livenessRequired && !liveness?.passed) {
        throw new Error("Liveness check not yet passed — blink once or move slightly in front of camera");
      }
      const needsGeofence = opts.staffRow.geofence_required ?? true;
      assertStaffKioskGeofence({
        geoFenceEnabled: hrSettings.geo_fence_enabled,
        geoRadiusMeters: hrSettings.geo_radius_meters,
        staffGeofenceRequired: needsGeofence,
        gps,
        method: opts.method,
      });

      const selfieFile = videoRef.current && cameraReady ? await captureVideoFrameAsFile(videoRef.current) : null;
      let selfieBase64: string | null = null;
      if (selfieFile) {
        try {
          const compressed = await compressUploadImage(selfieFile);
          selfieBase64 = await fileToBase64(compressed);
        } catch {
          selfieBase64 = null;
        }
      }

      const timeNow = nowHHMMSS();
      const existing = attByStaffId.get(opts.staffRow.id);
      const offlineAction: "in" | "out" =
        existing?.check_in_time && !existing?.check_out_time ? "out" : "in";

      const punchInput = {
        staffId: opts.staffRow.id,
        dateYmd: today,
        timeHHMM: timeNow,
        method: opts.method,
        action: offlineAction,
        selfieBase64,
        lat: gps?.lat ?? null,
        lng: gps?.lng ?? null,
        gpsVerified: gps?.verified ?? false,
        distanceMeters: gps?.distanceMeters ?? null,
        faceDistance: null,
        faceAttestationToken: opts.method === "kiosk_face" ? matchedAttestationToken : null,
        livenessSamples: opts.method === "kiosk_face" ? livenessSamplesRef.current : null,
      };

      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        if (opts.method === "kiosk_face") {
          throw new Error("Connection lost before face punch could be verified on the server. Retry online or use Manual Fallback.");
        }
        const nextQueue = enqueueOfflineKioskPunch({
          ...punchInput,
          staffName: opts.staffRow.name,
        });
        setQueuedCount(nextQueue.length);
        return {
          name: opts.staffRow.name,
          time: timeNow.slice(0, 5),
          direction: "queued" as const,
          lateMinutes: 0,
        };
      }

      try {
        const res = await recordUniversalKioskPunchFn({ data: punchInput });
        if (readOfflineKioskPunches().length > 0) {
          void syncQueuedOfflinePunches(true);
        }
        return { name: opts.staffRow.name, time: timeNow.slice(0, 5), ...res };
      } catch (err) {
        if (opts.method !== "kiosk_face" && isNetworkErrorForOfflineQueue(err)) {
          const nextQueue = enqueueOfflineKioskPunch({
            ...punchInput,
            staffName: opts.staffRow.name,
          });
          setQueuedCount(nextQueue.length);
          return {
            name: opts.staffRow.name,
            time: timeNow.slice(0, 5),
            direction: "queued" as const,
            lateMinutes: 0,
          };
        }
        throw err;
      }
    },
    onSuccess: (res) => {
      setLastConfirmation({ name: res.name, direction: res.direction, time: res.time, lateMinutes: res.lateMinutes });
      if (res.direction === "queued") {
        toast.info(`${res.name} attendance queued offline at ${res.time} IST — will sync automatically`);
      } else {
        const worked =
          typeof (res as any).workedMinutes === "number" && (res as any).workedMinutes > 0
            ? ` · ${Math.floor((res as any).workedMinutes / 60)}h ${(res as any).workedMinutes % 60}m worked`
            : "";
        toast.success(
          res.direction === "in"
            ? `${res.name} — First scan recorded at ${res.time} IST`
            : `${res.name} — Last scan updated to ${res.time} IST${worked}`,
        );
      }
      setMatched(null);
      setMatchedAttestationToken(null);
      setLiveness(null);
      setUnregisteredFace(false);
      setSpoofSuspected(false);
      unregisteredStreakRef.current = 0;
      livenessSamplesRef.current = [];
      lastMatchedIdRef.current = null;
      setManualStaffId("");
      qc.invalidateQueries({ queryKey: ["universal-kiosk-data"] });
      qc.invalidateQueries({ queryKey: ["attendance"] });
      qc.invalidateQueries({ queryKey: ["my-hr-bundle"] });
    },
    onError: (e: any) => toast.error(e.message ?? "Punch failed"),
  });

  const unregisteredStaff = useMemo(
    () => staff.filter((s) => !(s as any).has_face_enrolled && (!Array.isArray(s.face_descriptor) || s.face_descriptor.length === 0)),
    [staff],
  );
  const matchedStaff = matched ? staffById.get(matched.staffId) : null;
  const matchedExisting = matchedStaff ? attByStaffId.get(matchedStaff.id) : null;
  const nextDirection = matchedExisting?.check_in_time ? "Update Out" : "First In";
  const canConfirmFace = !!matchedStaff && (!livenessRequired || !!liveness?.passed);

  // Automatic First-In / Last-Out recording: no button click needed once face matches & liveness passes.
  useEffect(() => {
    if (!canConfirmFace || !matchedStaff || !matched || confirmPunch.isPending || enrollOpen) return;
    const now = Date.now();
    const lastAt = lastAutoPunchAtRef.current[matchedStaff.id] ?? 0;
    if (now - lastAt < 60_000) return;
    lastAutoPunchAtRef.current[matchedStaff.id] = now;
    confirmPunch.mutate({
      staffRow: matchedStaff,
      method: "kiosk_face",
      distance: matched.distance,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canConfirmFace, matchedStaff?.id, matched?.distance, enrollOpen]);

  return (
    <div className="min-h-screen">
      <Topbar title="Face Attendance Kiosk" subtitle="Contactless face matching with camera motion checks" />
      <main className="p-4 md:p-6 max-w-7xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: Live Camera Scanner */}
        <div className="lg:col-span-7 space-y-4">
          <div className="luxe-card rounded-xl p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ScanFace className="h-5 w-5 text-gold" />
                <span className="font-display text-lg">Live Recognition Terminal</span>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {canEnrollStaffFace && (
                  <button
                    type="button"
                    onClick={() => {
                      setEnrollStaff(null);
                      setEnrollOpen(true);
                    }}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-gold/50 bg-gold-soft text-gold font-medium hover:bg-gold/20"
                  >
                    <UserCheck className="h-3.5 w-3.5" />
                    Register Staff Face
                    {unregisteredStaff.length > 0 && (
                      <span className="rounded-full bg-gold/25 px-1.5 text-[10px] tabular-nums">
                        {unregisteredStaff.length}
                      </span>
                    )}
                  </button>
                )}
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-border">
                  <Eye className="h-3 w-3 text-gold" />
                  {livenessRequired ? "Motion Check ON" : "Motion Check OFF"} · Tol {matchThreshold.toFixed(2)}
                </span>
                {queuedCount > 0 && (
                  <button
                    type="button"
                    onClick={() => void syncQueuedOfflinePunches(false)}
                    disabled={syncingOffline}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-amber-500/40 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25"
                    title="Sync offline punches now"
                  >
                    {syncingOffline ? <RefreshCw className="h-3 w-3 animate-spin" /> : <WifiOff className="h-3 w-3" />}
                    {queuedCount} Offline Queued
                  </button>
                )}
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-border">
                  <MapPin className="h-3 w-3 text-gold" />
                  {gps
                    ? gps.verified
                      ? `Geo Verified${gps.distanceMeters != null ? ` (${gps.distanceMeters}m)` : ""}`
                      : `Outside Fence (${gps.distanceMeters}m)`
                    : hrSettings.geo_fence_enabled
                      ? "Awaiting GPS"
                      : "GPS Optional"}
                </span>
                <label className="flex items-center gap-1.5">
                  <Switch checked={autoScan} onCheckedChange={setAutoScan} /> Auto-Scan
                </label>
              </div>
            </div>

            <div className="fixed inset-0 z-50 bg-black flex items-center justify-center md:relative md:inset-auto md:z-auto md:rounded-xl md:overflow-hidden md:bg-black/80 md:border md:border-border md:aspect-video">
              <video
                ref={videoRef}
                playsInline
                muted
                className={`h-full w-full object-cover ${facingMode === "user" ? "scale-x-[-1]" : ""}`}
              />

              {/* Mobile Full-Screen Portrait Top Controls */}
              <div className="md:hidden fixed top-0 inset-x-0 z-20 flex items-center justify-between gap-2 px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3 bg-gradient-to-b from-black/80 via-black/40 to-transparent">
                <button
                  type="button"
                  onClick={() => window.history.back()}
                  aria-label="Close scanner"
                  className="h-10 w-10 rounded-full bg-black/60 border border-white/20 flex items-center justify-center text-white backdrop-blur"
                >
                  <X className="h-5 w-5" />
                </button>
                <div className="flex items-center gap-1.5 text-[10px] font-medium text-white">
                  <span className="inline-flex items-center gap-1 rounded-full bg-black/60 border border-white/20 px-2.5 py-1 backdrop-blur">
                    <ShieldCheck className={`h-3 w-3 ${livenessRequired ? "text-emerald-400" : "text-white/60"}`} />
                    {livenessRequired ? "Camera Motion Check Active" : "Motion Check Off"}
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-full bg-black/60 border border-white/20 px-2.5 py-1 backdrop-blur">
                    <MapPin className={`h-3 w-3 ${gps?.verified ? "text-emerald-400" : "text-amber-300"}`} />
                    {gps ? (gps.verified ? "GPS OK" : `${gps.distanceMeters}m`) : "GPS"}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setFacingMode((m) => (m === "user" ? "environment" : "user"))}
                    aria-label="Flip camera"
                    className="h-10 w-10 rounded-full bg-black/60 border border-white/20 flex items-center justify-center text-white backdrop-blur"
                  >
                    <SwitchCamera className="h-5 w-5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setMobileMenuOpen(true)}
                    aria-label="Open kiosk menu"
                    className="h-10 w-10 rounded-full bg-black/60 border border-white/20 flex items-center justify-center text-white backdrop-blur"
                  >
                    <Menu className="h-5 w-5" />
                  </button>
                </div>
              </div>

              {/* Mobile Biometric Oval Face-Scanning Frame */}
              {cameraReady && !matched && (
                <div className="md:hidden pointer-events-none fixed inset-0 z-10 flex flex-col items-center justify-center px-6">
                  <div
                    className={`w-[68vw] max-w-[280px] aspect-[3/4] rounded-[50%] border-2 shadow-[0_0_0_9999px_rgba(0,0,0,0.42)] flex items-end justify-center pb-5 transition-colors ${
                      unregisteredFace ? "border-amber-400" : "border-gold/80"
                    }`}
                  />
                  {unregisteredFace ? (
                    <div className="pointer-events-auto mt-5 max-w-xs rounded-xl bg-amber-950/95 border border-amber-400/70 px-4 py-3 text-center text-xs text-amber-100 backdrop-blur shadow-lg space-y-2">
                      <div className="font-semibold text-amber-300">Face not registered</div>
                      <div className="text-[11px] leading-snug">
                        Go to <b>My HR → Profile</b> to register your face, or reach out to Admin.
                      </div>
                      {canEnrollStaffFace && (
                        <button
                          type="button"
                          onClick={() => {
                            setEnrollStaff(null);
                            setEnrollOpen(true);
                          }}
                          className="w-full rounded-lg gold-gradient px-3 py-2 text-xs font-semibold text-charcoal"
                        >
                          Register Now
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="mt-5 rounded-full bg-black/70 border border-white/20 px-4 py-1.5 text-xs font-medium text-white backdrop-blur">
                      {scanning
                        ? "Scanning..."
                        : !modelsReady
                          ? "Loading AI models..."
                          : "Align Face in Frame"}
                    </div>
                  )}
                </div>
              )}

              {/* Desktop Unregistered Face Alert */}
              {cameraReady && !matched && unregisteredFace && (
                <div className="hidden md:flex items-center justify-between gap-3 absolute bottom-3 left-3 right-3 z-20 rounded-lg border border-amber-500/60 bg-amber-950/90 px-4 py-3 text-xs text-amber-100 backdrop-blur shadow-lg">
                  <div className="flex items-center gap-3">
                    <ShieldAlert className="h-5 w-5 text-amber-400 shrink-0" />
                    <div>
                      <div className="font-semibold text-amber-300">Face not registered</div>
                      <div className="text-[11px] text-amber-100/90">
                        This face is not enrolled yet. Please go to <b>My HR → Profile</b> to register your face, or contact Admin for help.
                      </div>
                    </div>
                  </div>
                  {canEnrollStaffFace && (
                    <Button
                      size="sm"
                      type="button"
                      onClick={() => {
                        setEnrollStaff(null);
                        setEnrollOpen(true);
                      }}
                      className="shrink-0 gold-gradient text-charcoal text-xs font-semibold"
                    >
                      Register Now
                    </Button>
                  )}
                </div>
              )}

              {!cameraReady && (
                <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center text-sm text-muted-foreground bg-black/70 z-10">
                  <Camera className="h-8 w-8 text-gold mb-2" />
                  {cameraError ?? "Initializing camera & AI face models..."}
                </div>
              )}
              {matched && matchedStaff && (
                <div
                  className={`fixed bottom-0 inset-x-0 z-30 rounded-t-2xl md:rounded-lg md:absolute md:bottom-3 md:left-3 md:right-3 bg-background/95 md:bg-background/90 backdrop-blur border-t md:border p-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:p-3 flex flex-col gap-3 ${
                    spoofSuspected ? "border-rose-500/80" : "border-gold/50"
                  }`}
                >
                  {spoofSuspected && (
                    <div className="flex items-start gap-2.5 rounded-lg border border-rose-500/50 bg-rose-500/15 px-3 py-2 text-xs text-rose-200">
                      <ShieldAlert className="h-4 w-4 text-rose-400 shrink-0 mt-0.5" />
                      <div>
                        <div className="font-semibold text-rose-300">Motion check not passed</div>
                        <div className="text-[11px] leading-snug">
                          The required blink or movement was not detected. Please face the camera and try again.
                        </div>
                      </div>
                    </div>
                  )}
                  <div className="flex flex-col md:flex-row md:flex-wrap md:items-center md:justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    {(matchedStaff as any).photo_url ? (
                      <img
                        src={(matchedStaff as any).photo_url}
                        alt={matchedStaff.name}
                        className="h-14 w-14 md:h-11 md:w-11 rounded-full object-cover border border-gold/50 shrink-0"
                      />
                    ) : (
                      <div className="h-14 w-14 md:h-11 md:w-11 rounded-full gold-gradient flex items-center justify-center text-charcoal font-bold text-base shrink-0">
                        {(matchedStaff.name || "S").slice(0, 2).toUpperCase()}
                      </div>
                    )}
                    <div className="min-w-0">
                      <div className="text-xs text-emerald-400 font-medium flex flex-wrap items-center gap-2">
                        <span className="inline-flex items-center gap-1">
                          <CheckCircle2 className="h-3.5 w-3.5" /> Match {matched.confidencePct}%
                        </span>
                        {livenessRequired && (
                          liveness?.passed ? (
                            <span className="inline-flex items-center gap-1 text-emerald-300 bg-emerald-500/20 px-1.5 py-0.5 rounded text-[10px]">
                              <ShieldCheck className="h-3 w-3" /> Motion OK
                            </span>
                          ) : spoofSuspected ? (
                            <span className="inline-flex items-center gap-1 text-rose-300 bg-rose-500/20 px-1.5 py-0.5 rounded text-[10px] font-semibold">
                              Motion check failed
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-amber-300 bg-amber-500/20 px-1.5 py-0.5 rounded text-[10px]">
                              Blink / move ({livenessSamplesRef.current.length}/3)
                            </span>
                          )
                        )}
                      </div>
                      <div className="font-display text-lg truncate">{matchedStaff.name}</div>
                      <div className="text-[11px] text-muted-foreground truncate">
                        {matchedStaff.designation ?? "Staff"}
                        {matchedExisting?.check_in_time ? ` · In at ${matchedExisting.check_in_time.slice(0, 5)}` : ""}
                      </div>
                    </div>
                  </div>
                  <Button
                    size="lg"
                    className="w-full md:w-auto h-12 md:h-9 text-sm font-semibold gold-gradient text-charcoal"
                    onClick={() => confirmPunch.mutate({ staffRow: matchedStaff, method: "kiosk_face", distance: matched.distance })}
                    disabled={!canConfirmFace || confirmPunch.isPending}
                  >
                    <UserCheck className="h-4 w-4" /> Confirm {nextDirection}
                  </Button>
                  </div>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>
                Enrolled Staff Faces: <b className="text-foreground">{enrolledCount}</b> / {staff.length}
                {!modelsReady && " · Loading AI models..."}
                {shifts.length > 0 && ` · ${shifts.length} shifts active`}
              </span>
              <Button variant="outline" size="sm" onClick={() => void scanOnce()} disabled={!cameraReady || !modelsReady || scanning}>
                {scanning ? "Scanning..." : "Scan Face Now"}
              </Button>
            </div>

            {faceVerificationUnavailable && (
              <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200 flex items-center gap-2">
                <WifiOff className="h-4 w-4 shrink-0" />
                <span>
                  Face verification is temporarily unavailable while offline or unable to reach the server.
                  {isAdmin || isOwner
                    ? " Use Manual / Lighting Fallback below — punches will queue offline and sync automatically when connection returns."
                    : " Please use Manual Fallback with an Admin/Owner or retry once connection returns."}
                </span>
              </div>
            )}

            {enrolledCount === 0 && (
              <div className="rounded-md border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200 flex items-center gap-2">
                <ShieldAlert className="h-4 w-4 shrink-0" />
                No staff faces enrolled yet for this hotel. Enroll your Face ID under My HR → Face ID or Staff Master.
              </div>
            )}

            {lastConfirmation && (
              <div className="rounded-md border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-200 flex items-center justify-between">
                <span>
                  {lastConfirmation.direction === "queued" ? (
                    <>
                      <b>{lastConfirmation.name}</b> punch saved offline at <b>{lastConfirmation.time}</b> (waiting for connection)
                    </>
                  ) : (
                    <>
                      <b>{lastConfirmation.name}</b> punched <b>{lastConfirmation.direction.toUpperCase()}</b> at <b>{lastConfirmation.time}</b>
                      {lastConfirmation.lateMinutes > 0 && ` · Late ${lastConfirmation.lateMinutes} mins`}
                    </>
                  )}
                </span>
                <CheckCircle2 className="h-4 w-4 text-emerald-400" />
              </div>
            )}
          </div>

          {/* Manual / Admin Fallback (Admin & Super Admin ONLY) */}
          {(isAdmin || isOwner) && (
            <div className="luxe-card rounded-xl p-4 space-y-3">
              <div className="text-sm font-medium">Manual / Lighting Fallback Punch</div>
              <div className="flex flex-wrap gap-2">
                <select
                  className="w-full sm:flex-1 min-w-0 bg-input/60 border border-border rounded-md px-3 py-2 text-sm"
                  value={manualStaffId}
                  onChange={(e) => setManualStaffId(e.target.value)}
                >
                  <option value="">Select staff member...</option>
                  {staff.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} {s.designation ? `(${s.designation})` : ""}
                    </option>
                  ))}
                </select>
                <Button
                  variant="outline"
                  disabled={!manualStaffId || confirmPunch.isPending}
                  onClick={() => {
                    const row = staffById.get(manualStaffId);
                    if (row) confirmPunch.mutate({ staffRow: row, method: "manual" });
                  }}
                >
                  Clock In / Out
                </Button>
              </div>
            </div>
          )}
        </div>

        {/* Right: Today's Live Attendance Feed */}
        <div className="lg:col-span-5">
          <div className="luxe-card rounded-xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg">Today's Live Punches</h3>
              <span className="text-xs text-muted-foreground">{today}</span>
            </div>
            <div className="space-y-2 max-h-[540px] overflow-y-auto">
              {todayAttendance.length === 0 && (
                <div className="text-center py-10 text-sm text-muted-foreground">No punches recorded today yet.</div>
              )}
              {todayAttendance.map((a) => {
                const st = staffById.get(a.staff_id);
                const worked = formatWorkedHours(a.check_in_time, a.check_out_time);
                return (
                  <div key={a.id} className="rounded-lg border border-border/60 bg-card/50 p-3 flex items-center justify-between gap-2 text-xs">
                    <div>
                      <div className="font-medium text-sm">{st?.name ?? "Staff"}</div>
                      <div className="text-muted-foreground mt-0.5">
                        In: <b className="text-foreground">{a.check_in_time?.slice(0, 5) ?? "—"}</b>
                        {" · "}
                        Out: <b className="text-foreground">{a.check_out_time?.slice(0, 5) ?? "—"}</b>
                        {worked && <span className="text-emerald-400"> · {worked}</span>}
                        {a.late_minutes > 0 && <span className="text-amber-400"> · Late {a.late_minutes}m</span>}
                      </div>
                    </div>
                    <div className="text-right space-y-1">
                      <span className="inline-block px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 text-[10px]">
                        {a.punch_method === "kiosk_face" ? "Face ID" : a.punch_method === "self_kiosk" ? "Self" : "Manual"}
                      </span>
                      {a.geo_verified && <div className="text-[10px] text-emerald-400">GPS ✓</div>}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </main>

      {/* Mobile Slide-Up Kiosk Controls Sheet (Hamburger Menu) */}
      {mobileMenuOpen && (
        <div className="md:hidden fixed inset-0 z-[55] flex items-end bg-black/70 backdrop-blur-sm" onClick={() => setMobileMenuOpen(false)}>
          <div
            className="w-full max-h-[85vh] overflow-y-auto rounded-t-2xl border-t border-gold/40 bg-card/95 backdrop-blur-xl p-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-border/60 pb-3">
              <div>
                <h3 className="font-display text-lg">Attendance Controls</h3>
                <p className="text-[11px] text-muted-foreground">
                  Enrolled: <b className="text-foreground">{enrolledCount}</b> / {staff.length}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close kiosk menu"
                className="h-9 w-9 rounded-full border border-border flex items-center justify-center text-muted-foreground hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {canEnrollStaffFace && (
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  setEnrollStaff(null);
                  setEnrollOpen(true);
                }}
                className="w-full flex items-center justify-between gap-3 rounded-xl gold-gradient px-4 py-3 text-sm font-semibold text-charcoal"
              >
                <span className="inline-flex items-center gap-2">
                  <UserCheck className="h-4 w-4" /> Register Staff Face
                </span>
                {unregisteredStaff.length > 0 && (
                  <span className="rounded-full bg-black/20 px-2 py-0.5 text-xs tabular-nums">
                    {unregisteredStaff.length} pending
                  </span>
                )}
              </button>
            )}

            {(isAdmin || isOwner) && (
              <div className="rounded-xl border border-border bg-background/60 p-3.5 space-y-2.5">
                <div className="text-xs font-semibold">Manual Attendance Fallback (Admin Only)</div>
                <select
                  className="w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm"
                  value={manualStaffId}
                  onChange={(e) => setManualStaffId(e.target.value)}
                >
                  <option value="">Select staff member...</option>
                  {staff.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} {s.designation ? `(${s.designation})` : ""}
                    </option>
                  ))}
                </select>
                <Button
                  variant="outline"
                  className="w-full"
                  disabled={!manualStaffId || confirmPunch.isPending}
                  onClick={() => {
                    const row = staffById.get(manualStaffId);
                    if (row) {
                      confirmPunch.mutate({ staffRow: row, method: "manual" });
                      setMobileMenuOpen(false);
                    }
                  }}
                >
                  Clock In / Out
                </Button>
              </div>
            )}

            {queuedCount > 0 && (
              <Button
                variant="outline"
                className="w-full border-amber-500/40 bg-amber-500/15 text-amber-300"
                disabled={syncingOffline}
                onClick={() => void syncQueuedOfflinePunches(false)}
              >
                {syncingOffline ? <RefreshCw className="h-4 w-4 animate-spin" /> : <WifiOff className="h-4 w-4" />}
                Sync Offline Punches ({queuedCount})
              </Button>
            )}

            <div className="rounded-xl border border-border bg-background/60 p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
              <label className="flex items-center gap-2">
                <Switch checked={autoScan} onCheckedChange={setAutoScan} /> Auto-Scan
              </label>
              <span className="inline-flex items-center gap-1 text-muted-foreground">
                <Eye className="h-3.5 w-3.5 text-gold" /> {livenessRequired ? "Motion Check ON" : "Motion Check OFF"}
              </span>
              <span className="inline-flex items-center gap-1 text-muted-foreground">
                <MapPin className="h-3.5 w-3.5 text-gold" />
                {gps ? (gps.verified ? "GPS OK" : `${gps.distanceMeters}m`) : "GPS"}
              </span>
            </div>

            <div className="space-y-2">
              <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Today&apos;s Live Punches ({todayAttendance.length})
              </div>
              {todayAttendance.length === 0 ? (
                <div className="text-xs text-muted-foreground py-3 text-center">No scans recorded today yet.</div>
              ) : (
                <div className="space-y-1.5 max-h-48 overflow-y-auto">
                  {todayAttendance.map((a) => {
                    const st = staffById.get(a.staff_id);
                    const worked = formatWorkedHours(a.check_in_time, a.check_out_time);
                    return (
                      <div key={a.id} className="rounded-lg border border-border/60 bg-background/40 px-3 py-2 flex items-center justify-between text-xs">
                        <div className="min-w-0">
                          <div className="font-medium truncate">{st?.name ?? "Staff"}</div>
                          <div className="text-[11px] text-muted-foreground">
                            In {a.check_in_time?.slice(0, 5) ?? "—"} · Out {a.check_out_time?.slice(0, 5) ?? "—"}
                            {worked && <span className="text-emerald-400"> · {worked}</span>}
                          </div>
                        </div>
                        <span className="shrink-0 text-[10px] rounded px-1.5 py-0.5 bg-emerald-500/15 text-emerald-300">
                          {a.punch_method === "kiosk_face" ? "Face" : "Manual"}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Register Unregistered Staff Face Dialog (Reception / Admin / Owner only) */}
      {enrollOpen && canEnrollStaffFace && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl border border-border bg-card p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="font-display text-lg">Register Staff Face</h3>
                <p className="text-xs text-muted-foreground">
                  {enrollStaff
                    ? `Capturing face for ${enrollStaff.name}`
                    : "Only staff members whose face is not registered yet are shown below."}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setEnrollStaff(null);
                  setEnrollOpen(false);
                }}
                aria-label="Close"
                className="rounded-md p-1.5 text-muted-foreground hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {!enrollStaff ? (
              unregisteredStaff.length === 0 ? (
                <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-5 text-center text-sm text-emerald-300">
                  All active staff members already have a registered face.
                  <div className="mt-1 text-xs text-muted-foreground">
                    To register a new person, first add them in Staff Management → Staff Master.
                  </div>
                </div>
              ) : (
                <div className="space-y-2 max-h-[55vh] overflow-y-auto pr-1">
                  {unregisteredStaff.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => setEnrollStaff(s)}
                      className="w-full flex items-center justify-between gap-3 rounded-xl border border-border bg-background/60 px-3.5 py-3 text-left hover:border-gold/60 transition-colors"
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-medium truncate">{s.name}</div>
                        <div className="text-[11px] text-muted-foreground truncate">
                          {s.designation || s.department || "Staff"}
                        </div>
                      </div>
                      <span className="shrink-0 rounded-full bg-gold-soft px-2.5 py-1 text-[11px] font-semibold text-gold">
                        Enroll Face
                      </span>
                    </button>
                  ))}
                </div>
              )
            ) : (
              <div className="space-y-3">
                <button
                  type="button"
                  onClick={() => setEnrollStaff(null)}
                  className="text-xs text-muted-foreground hover:text-foreground underline underline-offset-2"
                >
                  ← Back to unregistered staff list
                </button>
                <FaceEnrollmentPanel
                  staff={enrollStaff}
                  canViewExistingPhoto={isAdmin || isOwner}
                  canClear={isAdmin || isOwner}
                  onChanged={() => {
                    toast.success(`Face registered for ${enrollStaff.name} — ready to clock in!`);
                    setEnrollStaff(null);
                    setEnrollOpen(false);
                    qc.invalidateQueries({ queryKey: ["universal-kiosk-data"] });
                    qc.invalidateQueries({ queryKey: ["staff-hr"] });
                  }}
                />
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
