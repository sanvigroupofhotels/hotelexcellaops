/**
 * Browser-only AI Face Recognition helpers (PagarBook Lens style) + pure vector matching.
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

export const DEFAULT_FACE_MATCH_THRESHOLD = 0.48;

export function euclideanDistance(a: readonly number[], b: readonly number[]): number {
  if (a.length === 0 || a.length !== b.length) return Number.POSITIVE_INFINITY;
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const diff = a[i] - b[i];
    sum += diff * diff;
  }
  return Math.sqrt(sum);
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

export async function ensureFaceModelsLoaded(modelBaseUrl = "/models/face-api"): Promise<void> {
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
  })().catch((err) => {
    _modelsPromise = null;
    throw err;
  });

  return _modelsPromise;
}

export async function extractFaceDescriptorFromVideo(
  videoEl: HTMLVideoElement,
  modelBaseUrl = "/models/face-api",
): Promise<number[] | null> {
  await ensureFaceModelsLoaded(modelBaseUrl);
  const faceapi = await getFaceApi();
  const det = await faceapi
    .detectSingleFace(videoEl, new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.5 }))
    .withFaceLandmarks(true)
    .withFaceDescriptor();
  if (!det?.descriptor) return null;
  return Array.from(det.descriptor);
}

export async function extractFaceDescriptorFromImageFile(
  file: File,
  modelBaseUrl = "/models/face-api",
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
