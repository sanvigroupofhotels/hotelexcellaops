/**
 * Browser-only AI Face Recognition helpers (PagarBook Lens style) + pure vector & liveness math.
 *
 * SSR SAFETY: `@vladmandic/face-api` is NEVER imported statically at top level,
 * so Cloudflare Worker / Nitro server builds stay completely clean.
 */

export interface FaceCandidate {
  staffId: string;
  name: string;
  descriptor: number[];
}

export interface FaceMatchResult {
  staffId: string;
  name: string;
  distance: number;
  confidencePct: number;
}

export interface Point2D {
  x: number;
  y: number;
}

export interface LivenessSample {
  ear: number;
  landmarks: Point2D[];
  timestamp: number;
}

export interface LivenessEvaluation {
  passed: boolean;
  reason: "blink" | "motion" | "insufficient_frames" | "static_spoof";
  minEar: number;
  maxEar: number;
  motionDelta: number;
}

export const DEFAULT_FACE_MATCH_THRESHOLD = 0.45;
export const DEFAULT_LIVENESS_EAR_THRESHOLD = 0.21;
export const DEFAULT_LIVENESS_MOTION_MIN = 0.015;

export function euclideanDistance(a: readonly number[], b: readonly number[]): number {
  if (a.length === 0 || a.length !== b.length) return Number.POSITIVE_INFINITY;
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const diff = a[i] - b[i];
    sum += diff * diff;
  }
  return Math.sqrt(sum);
}

function dist2D(a: Point2D, b: Point2D): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * Compute Eye Aspect Ratio (EAR) from 6 ordered eye landmarks:
 *   p0=outer, p1=top-outer, p2=top-inner, p3=inner, p4=bottom-inner, p5=bottom-outer
 */
export function computeEyeAspectRatio(eye6: readonly Point2D[]): number {
  if (eye6.length !== 6) return 0.3;
  const v1 = dist2D(eye6[1], eye6[5]);
  const v2 = dist2D(eye6[2], eye6[4]);
  const h = dist2D(eye6[0], eye6[3]);
  if (h <= 1e-6) return 0.3;
  return (v1 + v2) / (2 * h);
}

/**
 * Compute mean per-landmark displacement across two normalized landmark frames.
 */
export function computeLandmarkMotionDelta(
  prev: readonly Point2D[],
  curr: readonly Point2D[],
): number {
  const n = Math.min(prev.length, curr.length);
  if (n === 0) return 0;
  let total = 0;
  for (let i = 0; i < n; i++) {
    total += dist2D(prev[i], curr[i]);
  }
  return total / n;
}

/**
 * Evaluate consecutive video samples to distinguish a live human from a static photo.
 */
export function evaluateLivenessSession(
  samples: readonly LivenessSample[],
  opts?: { earThreshold?: number; motionMin?: number; minFrames?: number },
): LivenessEvaluation {
  const earThreshold = opts?.earThreshold ?? DEFAULT_LIVENESS_EAR_THRESHOLD;
  const motionMin = opts?.motionMin ?? DEFAULT_LIVENESS_MOTION_MIN;
  const minFrames = opts?.minFrames ?? 3;

  if (samples.length < minFrames) {
    return {
      passed: false,
      reason: "insufficient_frames",
      minEar: samples[0]?.ear ?? 0,
      maxEar: samples[0]?.ear ?? 0,
      motionDelta: 0,
    };
  }

  let minEar = Number.POSITIVE_INFINITY;
  let maxEar = 0;
  let maxMotion = 0;

  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (s.ear < minEar) minEar = s.ear;
    if (s.ear > maxEar) maxEar = s.ear;
    if (i > 0) {
      const delta = computeLandmarkMotionDelta(samples[i - 1].landmarks, s.landmarks);
      if (delta > maxMotion) maxMotion = delta;
    }
  }

  // Blink detected: eye closed below threshold and opened noticeably (>= 0.04 EAR swing)
  if (minEar <= earThreshold && maxEar - minEar >= 0.04) {
    return { passed: true, reason: "blink", minEar, maxEar, motionDelta: maxMotion };
  }

  // Natural head/facial micro-motion across frames
  if (maxMotion >= motionMin) {
    return { passed: true, reason: "motion", minEar, maxEar, motionDelta: maxMotion };
  }

  return { passed: false, reason: "static_spoof", minEar, maxEar, motionDelta: maxMotion };
}

/**
 * Pure 1-to-N Euclidean descriptor matcher.
 * Returns the closest staff match within `maxDistance`, or null if no match is confident enough.
 */
export function findBestFaceMatch(
  probe: readonly number[],
  candidates: readonly FaceCandidate[],
  maxDistance = DEFAULT_FACE_MATCH_THRESHOLD,
): FaceMatchResult | null {
  let best: FaceMatchResult | null = null;
  for (const c of candidates) {
    if (!Array.isArray(c.descriptor) || c.descriptor.length !== probe.length) continue;
    const dist = euclideanDistance(probe, c.descriptor);
    if (dist <= maxDistance && (!best || dist < best.distance)) {
      const confidencePct = Math.max(0, Math.min(100, Math.round((1 - dist) * 100)));
      best = {
        staffId: c.staffId,
        name: c.name,
        distance: Math.round(dist * 10000) / 10000,
        confidencePct,
      };
    }
  }
  return best;
}

let _modelsLoaded = false;
let _modelsPromise: Promise<void> | null = null;

async function getFaceApi() {
  if (import.meta.env.SSR || typeof window === "undefined") {
    throw new Error("Face recognition is only available in the browser");
  }
  return import("@vladmandic/face-api");
}

export const DEFAULT_FACE_MODEL_URL = "https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.15/model";

export async function ensureFaceModelsLoaded(modelBaseUrl = DEFAULT_FACE_MODEL_URL): Promise<void> {
  if (_modelsLoaded) return;
  if (_modelsPromise) return _modelsPromise;

  _modelsPromise = (async () => {
    const faceapi = await getFaceApi();
    await Promise.all([
      faceapi.nets.tinyFaceDetector.loadFromUri(modelBaseUrl),
      faceapi.nets.faceLandmark68TinyNet.loadFromUri(modelBaseUrl),
      faceapi.nets.faceRecognitionNet.loadFromUri(modelBaseUrl),
    ]);
    _modelsLoaded = true;
  })().catch(() => {
    _modelsPromise = null;
    throw new Error("Failed to load Face ID neural models from CDN. Please check internet connectivity.");
  });

  return _modelsPromise;
}

export async function extractFaceDescriptorFromVideo(
  videoEl: HTMLVideoElement,
  modelBaseUrl = DEFAULT_FACE_MODEL_URL,
): Promise<number[] | null> {
  const frame = await extractFaceFrameWithLandmarksFromVideo(videoEl, modelBaseUrl);
  return frame?.descriptor ?? null;
}

export async function extractFaceFrameWithLandmarksFromVideo(
  videoEl: HTMLVideoElement,
  modelBaseUrl = DEFAULT_FACE_MODEL_URL,
): Promise<{ descriptor: number[]; ear: number; landmarks: Point2D[] } | null> {
  await ensureFaceModelsLoaded(modelBaseUrl);
  const faceapi = await getFaceApi();
  const det = await faceapi
    .detectSingleFace(videoEl, new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.4 }))
    .withFaceLandmarks(true)
    .withFaceDescriptor();
  if (!det?.descriptor) return null;

  const leftEye = det.landmarks.getLeftEye().map((p) => ({ x: p.x, y: p.y }));
  const rightEye = det.landmarks.getRightEye().map((p) => ({ x: p.x, y: p.y }));
  const ear = (computeEyeAspectRatio(leftEye) + computeEyeAspectRatio(rightEye)) / 2;

  const boxW = Math.max(1, det.detection.box.width);
  const boxX = det.detection.box.x;
  const boxY = det.detection.box.y;
  // Normalize key landmarks (nose, mouth, eyes) relative to face box so scale/position variance stays clean
  const landmarks = [
    ...det.landmarks.getNose(),
    ...det.landmarks.getMouth().slice(0, 4),
    ...leftEye,
    ...rightEye,
  ].map((p) => ({ x: (p.x - boxX) / boxW, y: (p.y - boxY) / boxW }));

  return {
    descriptor: Array.from(det.descriptor),
    ear,
    landmarks,
  };
}

export async function extractFaceDescriptorFromImageFile(
  file: File,
  modelBaseUrl = DEFAULT_FACE_MODEL_URL,
): Promise<number[]> {
  await ensureFaceModelsLoaded(modelBaseUrl);
  const faceapi = await getFaceApi();
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Could not decode image"));
      el.src = url;
    });
    const det = await faceapi
      .detectSingleFace(img, new faceapi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.4 }))
      .withFaceLandmarks(true)
      .withFaceDescriptor();
    if (!det?.descriptor) {
      throw new Error("No clear face detected in the photo. Please use a front-facing, well-lit photo.");
    }
    return Array.from(det.descriptor);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function captureVideoFrameAsFile(
  videoEl: HTMLVideoElement,
  filename = `kiosk_${Date.now()}.jpg`,
): Promise<File | null> {
  if (typeof document === "undefined" || !videoEl.videoWidth || !videoEl.videoHeight) return null;
  const canvas = document.createElement("canvas");
  canvas.width = videoEl.videoWidth;
  canvas.height = videoEl.videoHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
  if (!blob) return null;
  return new File([blob], filename, { type: "image/jpeg" });
}
