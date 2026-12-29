/**
 * Provider-neutral contracts for HEOS Voice AI Phase 2 (Milestone 1).
 * Keeps telephony framing/auth (e.g. Exotel AgentStream, OpenAI SIP) decoupled
 * from the AI voice runtime (e.g. OpenAI Realtime WS, Indic STT/TTS).
 */

export type VoiceSampleRate = 8000 | 16000 | 24000;

export type VoiceTransferStatus =
  | "target_identified"
  | "transfer_requested"
  | "transfer_initiated"
  | "connected"
  | "failed"
  | "timed_out";

const VALID_TRANSFER_TRANSITIONS: Record<VoiceTransferStatus, ReadonlySet<VoiceTransferStatus>> = {
  target_identified: new Set(["transfer_requested", "failed"]),
  transfer_requested: new Set(["transfer_initiated", "failed", "timed_out"]),
  transfer_initiated: new Set(["connected", "failed", "timed_out"]),
  connected: new Set([]),
  failed: new Set([]),
  timed_out: new Set([]),
};

export function assertValidVoiceTransferTransition(
  from: VoiceTransferStatus,
  to: VoiceTransferStatus,
): void {
  if (!VALID_TRANSFER_TRANSITIONS[from]?.has(to)) {
    throw new Error(`Invalid voice transfer state transition: ${from} -> ${to}`);
  }
}

/**
 * Map Exotel Connect Applet DialCallStatus cautiously:
 * a generic "completed" leg without positive answer duration does not prove
 * the guest spoke with reception.
 */
export function mapExotelDialStatusToTransferOutcome(
  dialCallStatus: string | null | undefined,
  dialDurationSeconds?: number | null,
): "connected" | "failed" | "timed_out" {
  const status = String(dialCallStatus ?? "").trim().toLowerCase();
  if (status === "answered") return "connected";
  if (status === "completed" && typeof dialDurationSeconds === "number" && dialDurationSeconds > 0) {
    return "connected";
  }
  if (status === "busy" || status === "no-answer" || status === "timeout") {
    return "timed_out";
  }
  return "failed";
}

export interface WebhookAuthResult {
  ok: boolean;
  providerKey: string;
  scheme: "openai_standard_webhooks" | "exotel_hmac" | "exotel_callback_token" | "shared_secret";
  reason?: string;
}

export interface NormalizedTelephonyEvent {
  providerKey: string;
  providerEventId: string;
  providerCallId: string;
  eventType: string;
  toDid: string;
  fromPhone: string;
  durationSeconds?: number;
  resolution?: string;
}

export type NormalizedMediaEvent =
  | { type: "connected" }
  | { type: "start"; streamSid: string; callSid?: string; sampleRate?: VoiceSampleRate }
  | { type: "media"; streamSid: string; pcm16: Uint8Array }
  | { type: "dtmf"; digit: string }
  | { type: "mark"; name: string }
  | { type: "stop"; streamSid?: string };

export interface TelephonyProviderAdapter {
  readonly providerKey: string;
  verifyWebhook(request: Request, rawBody: string): Promise<WebhookAuthResult>;
  parseInboundEvent(rawBody: string): NormalizedTelephonyEvent;
  parseMediaFrame(rawFrame: string): NormalizedMediaEvent | null;
  encodeAudioFrame(pcm16: Uint8Array, sampleRate: VoiceSampleRate, streamSid: string): string;
  encodeBargeInClear(streamSid: string): string;
}

export interface PropertyVoiceSessionConfig {
  callSessionId: string;
  propertyId: string;
  agentId: string;
  configId: string;
  languages: string[];
  fallbackLanguage: string;
  greeting: string;
  maxCallSeconds: number;
  enabledTools: string[];
}

export interface VoiceAiRuntimeAdapter {
  connect(sessionConfig: PropertyVoiceSessionConfig): Promise<void>;
  sendCallerAudio(pcm16: Uint8Array, sampleRate: VoiceSampleRate): Promise<void>;
  cancelResponse(): Promise<void>;
  submitToolResult(toolCallId: string, result: unknown): Promise<void>;
  reconnect(): Promise<void>;
  close(reason?: string): Promise<void>;
  getBufferStats(): { queuedBytes: number; droppedFrames: number };
  onAudioOutput(cb: (pcm16: Uint8Array, sampleRate: VoiceSampleRate) => void): void;
  onBargeIn(cb: () => void): void;
  onToolCall(
    cb: (toolCallId: string, name: string, args: Record<string, unknown>) => Promise<unknown>,
  ): void;
  onError(cb: (err: Error) => void): void;
  onClose(cb: (reason?: string) => void): void;
}

// ============================================================================
// Constant-time & Web Crypto helpers
// ============================================================================

const encoder = new TextEncoder();

export function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export function timingSafeEqualString(a: string, b: string): boolean {
  return timingSafeEqualBytes(encoder.encode(a), encoder.encode(b));
}

export function parseRotationSecrets(raw: string | undefined): string[] {
  return String(raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function base64ToBytes(b64: string): Uint8Array {
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(b64, "base64"));
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64");
  }
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

async function hmacSha256(keyBytes: Uint8Array, message: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    keyBytes as unknown as BufferSource,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return new Uint8Array(sig);
}

// ============================================================================
// OpenAI Standard Webhooks Verification
// ============================================================================

export async function verifyOpenAiStandardWebhook(
  request: Request,
  rawBody: string,
  options?: {
    secretsRaw?: string;
    nowSeconds?: number;
    maxDriftSeconds?: number;
  },
): Promise<WebhookAuthResult> {
  const secrets = parseRotationSecrets(options?.secretsRaw ?? process.env.OPENAI_WEBHOOK_SECRET);
  if (secrets.length === 0) {
    return { ok: false, providerKey: "openai_sip", scheme: "openai_standard_webhooks", reason: "missing_secret" };
  }

  const webhookId = request.headers.get("webhook-id")?.trim() ?? "";
  const webhookTimestamp = request.headers.get("webhook-timestamp")?.trim() ?? "";
  const webhookSignature = request.headers.get("webhook-signature")?.trim() ?? "";

  if (!webhookId || !webhookTimestamp || !webhookSignature) {
    return { ok: false, providerKey: "openai_sip", scheme: "openai_standard_webhooks", reason: "missing_headers" };
  }

  const tsNum = Number(webhookTimestamp);
  const nowSec = options?.nowSeconds ?? Math.floor(Date.now() / 1000);
  const maxDrift = options?.maxDriftSeconds ?? 300;
  if (!Number.isFinite(tsNum) || Math.abs(nowSec - tsNum) > maxDrift) {
    return { ok: false, providerKey: "openai_sip", scheme: "openai_standard_webhooks", reason: "stale_timestamp" };
  }

  const signedContent = `${webhookId}.${webhookTimestamp}.${rawBody}`;
  const candidateSigs = webhookSignature
    .split(/\s+/)
    .map((part) => part.trim())
    .filter((part) => part.startsWith("v1,"))
    .map((part) => part.slice(3));

  if (candidateSigs.length === 0) {
    return { ok: false, providerKey: "openai_sip", scheme: "openai_standard_webhooks", reason: "invalid_signature_format" };
  }

  for (const rawSecret of secrets) {
    const clean = rawSecret.replace(/^whsec_/, "");
    const keyBytes = base64ToBytes(clean);
    const digest = await hmacSha256(keyBytes, signedContent);
    const expectedB64 = bytesToBase64(digest);
    for (const candidate of candidateSigs) {
      if (timingSafeEqualString(expectedB64, candidate)) {
        return { ok: true, providerKey: "openai_sip", scheme: "openai_standard_webhooks" };
      }
    }
  }

  return { ok: false, providerKey: "openai_sip", scheme: "openai_standard_webhooks", reason: "signature_mismatch" };
}

// ============================================================================
// Exotel Callback Verification (HMAC when header present; static token fallback)
// ============================================================================

export function isTrustedHttpsRequest(request: Request, allowedHosts?: string[]): boolean {
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return false;
  }
  const isHttps = url.protocol === "https:";
  const isLocalTest = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (!isHttps && !isLocalTest) return false;
  if (allowedHosts && allowedHosts.length > 0 && !allowedHosts.includes(url.hostname)) {
    return false;
  }
  return true;
}

export async function verifyExotelCallback(
  request: Request,
  rawBody: string,
  options?: {
    hmacSecretsRaw?: string;
    callbackTokensRaw?: string;
    allowedIpsRaw?: string;
    allowedHosts?: string[];
  },
): Promise<WebhookAuthResult> {
  if (!isTrustedHttpsRequest(request, options?.allowedHosts)) {
    return { ok: false, providerKey: "exotel", scheme: "exotel_callback_token", reason: "insecure_transport" };
  }

  // Only trust edge-injected cf-connecting-ip; never trust arbitrary X-Forwarded-For.
  const allowedIps = parseRotationSecrets(options?.allowedIpsRaw ?? process.env.EXOTEL_ALLOWED_IPS);
  if (allowedIps.length > 0) {
    const edgeIp = request.headers.get("cf-connecting-ip")?.trim() ?? "";
    if (!edgeIp || !allowedIps.includes(edgeIp)) {
      return { ok: false, providerKey: "exotel", scheme: "exotel_callback_token", reason: "ip_not_allowed" };
    }
  }

  // NOTE: X-Exotel-Signature (HMAC-SHA256) is documented for Exotel Messaging/WhatsApp webhooks,
  // not confirmed for classic App Bazaar Voice Flow Passthru callbacks. Keep as an adapter option
  // only for Exotel endpoints documented to emit it.
  const sigHeader = request.headers.get("x-exotel-signature")?.trim() ?? "";
  const hmacSecrets = parseRotationSecrets(options?.hmacSecretsRaw ?? process.env.EXOTEL_WEBHOOK_SECRET);
  if (sigHeader && hmacSecrets.length > 0) {
    if (!sigHeader.startsWith("sha256=")) {
      return { ok: false, providerKey: "exotel", scheme: "exotel_hmac", reason: "invalid_signature_format" };
    }
    const providedHex = sigHeader.slice(7).toLowerCase();
    for (const secret of hmacSecrets) {
      const digest = await hmacSha256(encoder.encode(secret), rawBody);
      const expectedHex = bytesToHex(digest);
      if (timingSafeEqualString(expectedHex, providedHex)) {
        return { ok: true, providerKey: "exotel", scheme: "exotel_hmac" };
      }
    }
    return { ok: false, providerKey: "exotel", scheme: "exotel_hmac", reason: "signature_mismatch" };
  }

  // Classic App Bazaar Voice Flow callbacks (Passthru / Dynamic URL) do not support arbitrary
  // custom HTTP headers in Flow Builder; Exotel supports URL query tokens (?auth_token=...)
  // or HTTP Basic Auth, plus edge IP allowlisting. We also accept x-voice-callback-token if
  // set by a trusted proxy. Never log request.url or tokens.
  const callbackTokens = parseRotationSecrets(options?.callbackTokensRaw ?? process.env.EXOTEL_CALLBACK_TOKEN);
  if (callbackTokens.length === 0) {
    return { ok: false, providerKey: "exotel", scheme: "exotel_callback_token", reason: "missing_secret" };
  }
  const headerToken = request.headers.get("x-voice-callback-token")?.trim() ?? "";
  let queryToken = "";
  if (!headerToken) {
    try {
      queryToken = new URL(request.url).searchParams.get("auth_token")?.trim() ?? "";
    } catch {
      queryToken = "";
    }
  }
  let basicToken = "";
  const authHeader = request.headers.get("authorization")?.trim() ?? "";
  if (authHeader.toLowerCase().startsWith("basic ")) {
    try {
      const decoded = new TextDecoder().decode(base64ToBytes(authHeader.slice(6).trim()));
      const colonIdx = decoded.indexOf(":");
      basicToken = colonIdx >= 0 ? decoded.slice(colonIdx + 1).trim() : decoded.trim();
    } catch {
      basicToken = "";
    }
  }
  const providedToken = headerToken || basicToken || queryToken;
  if (!providedToken) {
    return { ok: false, providerKey: "exotel", scheme: "exotel_callback_token", reason: "missing_token" };
  }
  for (const token of callbackTokens) {
    if (timingSafeEqualString(token, providedToken)) {
      return { ok: true, providerKey: "exotel", scheme: "exotel_callback_token" };
    }
  }
  return { ok: false, providerKey: "exotel", scheme: "exotel_callback_token", reason: "token_mismatch" };
}

// ============================================================================
// Exotel AgentStream Sample-Rate-Aware Audio Frame Codec
// ============================================================================

export function getExotelFrameBytes(sampleRate: VoiceSampleRate): number {
  // 20 ms of 16-bit (2 bytes) mono linear PCM
  return (sampleRate * 2 * 20) / 1000;
}

export function getExotelRecommendedChunkBytes(sampleRate: VoiceSampleRate, frameCount = 5): number {
  // ~100 ms recommended outbound chunk (5 x 20 ms frames)
  return getExotelFrameBytes(sampleRate) * frameCount;
}

const EXOTEL_MAX_CHUNK_BYTES = 100 * 1024;

/**
 * Splits PCM16 audio into frame-aligned chunks for Exotel AgentStream
 * (multiples of 20ms frame bytes for the negotiated sample rate, <= 100 KB),
 * returning complete chunks and any unaligned trailing remainder bytes.
 */
export function chunkPcmForExotel(
  pcm16: Uint8Array,
  sampleRate: VoiceSampleRate,
  targetFramesPerChunk = 5,
): { chunks: Uint8Array[]; remainder: Uint8Array } {
  const frameBytes = getExotelFrameBytes(sampleRate);
  const desiredChunkBytes = Math.min(
    EXOTEL_MAX_CHUNK_BYTES - (EXOTEL_MAX_CHUNK_BYTES % frameBytes),
    Math.max(frameBytes, frameBytes * targetFramesPerChunk),
  );

  const alignedTotal = pcm16.length - (pcm16.length % frameBytes);
  const chunks: Uint8Array[] = [];
  for (let offset = 0; offset < alignedTotal; offset += desiredChunkBytes) {
    const end = Math.min(offset + desiredChunkBytes, alignedTotal);
    chunks.push(pcm16.subarray(offset, end));
  }
  const remainder = pcm16.subarray(alignedTotal);
  return { chunks, remainder };
}

export function encodeExotelMediaFrame(
  pcm16: Uint8Array,
  sampleRate: VoiceSampleRate,
  streamSid: string,
): string {
  const frameBytes = getExotelFrameBytes(sampleRate);
  if (pcm16.length === 0 || pcm16.length % frameBytes !== 0 || pcm16.length > EXOTEL_MAX_CHUNK_BYTES) {
    throw new Error(
      `Exotel media chunk must be 1..${EXOTEL_MAX_CHUNK_BYTES} bytes and a multiple of ${frameBytes} bytes for ${sampleRate}Hz.`,
    );
  }
  return JSON.stringify({
    event: "media",
    stream_sid: streamSid,
    media: { payload: bytesToBase64(pcm16) },
  });
}

export function encodeExotelClearFrame(streamSid: string): string {
  return JSON.stringify({ event: "clear", stream_sid: streamSid });
}
