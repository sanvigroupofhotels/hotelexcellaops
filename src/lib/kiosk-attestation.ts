import crypto from "node:crypto";

export const KIOSK_FACE_ATTESTATION_TTL_MS = 90_000;

export function getKioskAttestationSecret(): string {
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!secret) {
    throw new Error("Server misconfiguration: SUPABASE_SERVICE_ROLE_KEY is required for kiosk attestation.");
  }
  return secret;
}

export function getIstDateAndTime(now: Date = new Date()): { istDateYmd: string; istTimeHHMM: string } {
  const istDateYmd = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  const istTimeHHMM = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(now);
  return { istDateYmd, istTimeHHMM };
}

export function signKioskFaceAttestation(
  opts: {
    id: string;
    callerUserId: string;
    staffId: string;
    propertyId: string;
    dateYmd: string;
    expiresAtMs: number;
  },
  secret: string,
): string {
  const payload = `${opts.id}.${opts.callerUserId}.${opts.staffId}.${opts.propertyId}.${opts.dateYmd}.${opts.expiresAtMs}`;
  const sig = crypto.createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function verifyKioskFaceAttestationToken(
  token: string,
  expected: {
    callerUserId: string;
    staffId: string;
    propertyId: string;
    dateYmd: string;
    nowMs?: number;
  },
  secret: string,
): { id: string; expiresAtMs: number } {
  const parts = token.split(".");
  if (parts.length !== 7) {
    throw new Error("Forbidden: malformed face verification attestation.");
  }
  const [id, callerUserId, staffId, propertyId, dateYmd, expiresAtStr, sig] = parts;
  const payload = `${id}.${callerUserId}.${staffId}.${propertyId}.${dateYmd}.${expiresAtStr}`;
  const expectedSig = crypto.createHmac("sha256", secret).update(payload).digest("base64url");

  const sigBuf = Buffer.from(sig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    throw new Error("Forbidden: invalid face verification attestation signature.");
  }

  if (callerUserId !== expected.callerUserId) {
    throw new Error("Forbidden: face verification attestation belongs to another caller.");
  }
  if (staffId !== expected.staffId) {
    throw new Error("Forbidden: face verification attestation does not match target employee.");
  }
  if (propertyId !== expected.propertyId) {
    throw new Error("Forbidden: face verification attestation does not match target property.");
  }
  if (dateYmd !== expected.dateYmd) {
    throw new Error("Forbidden: face verification attestation does not match current IST attendance date.");
  }

  const expiresAtMs = Number(expiresAtStr);
  const nowMs = expected.nowMs ?? Date.now();
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs) {
    throw new Error("Forbidden: face verification attestation has expired. Please scan again.");
  }

  return { id, expiresAtMs };
}

export interface LivenessSampleInput {
  ear: number;
  landmarks: Array<{ x: number; y: number }>;
  timestamp: number;
}

/**
 * Validates structural and numeric bounds on browser-submitted liveness telemetry.
 * Note: bounds validation enforces input hygiene only and does NOT prevent
 * an authenticated caller from synthesizing telemetry that satisfies these ranges.
 */
export function validateLivenessSamplesBounds(
  samples: LivenessSampleInput[] | null | undefined,
  nowMs: number = Date.now(),
): asserts samples is LivenessSampleInput[] {
  if (!Array.isArray(samples) || samples.length < 3 || samples.length > 20) {
    throw new Error("Forbidden: liveness verification requires between 3 and 20 samples.");
  }

  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (!Number.isFinite(s.ear) || s.ear <= 0 || s.ear > 1.5) {
      throw new Error("Forbidden: liveness EAR value is out of valid bounds.");
    }
    if (!Array.isArray(s.landmarks) || s.landmarks.length < 5 || s.landmarks.length > 128) {
      throw new Error("Forbidden: liveness landmark count is out of valid bounds.");
    }
    for (const pt of s.landmarks) {
      if (
        !Number.isFinite(pt.x) ||
        !Number.isFinite(pt.y) ||
        pt.x < -10_000 ||
        pt.x > 10_000 ||
        pt.y < -10_000 ||
        pt.y > 10_000
      ) {
        throw new Error("Forbidden: liveness landmark coordinates are out of valid bounds.");
      }
    }
    if (!Number.isFinite(s.timestamp) || s.timestamp > nowMs + 10_000) {
      throw new Error("Forbidden: liveness sample timestamp is invalid.");
    }
    if (i > 0) {
      const delta = s.timestamp - samples[i - 1].timestamp;
      if (delta < 50 || delta > 5_000) {
        throw new Error("Forbidden: liveness sample timestamps must be strictly ordered with valid spacing.");
      }
    }
  }

  const totalSpan = samples[samples.length - 1].timestamp - samples[0].timestamp;
  if (totalSpan > 15_000) {
    throw new Error("Forbidden: liveness sample session span exceeds maximum allowed duration.");
  }
}
