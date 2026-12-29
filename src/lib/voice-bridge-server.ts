import { getWorkerEnv } from "@/lib/cf-execution-context";
import {
  executeLiveVoiceTool,
  handleVoiceInboundWebhook,
  type VoiceInboundPayload,
} from "@/lib/voice-inbound-server";
import { parseRotationSecrets, timingSafeEqualString } from "@/lib/voice-provider-adapter";

export const MAX_VOICE_BRIDGE_BODY_BYTES = 64 * 1024;
export const VOICE_BRIDGE_REPLAY_WINDOW_SECONDS = 300;
const BRIDGE_TIMEOUT_MS = 8_000;
const REQUEST_ID_RE = /^[A-Za-z0-9_-]{8,128}$/;

export const ALLOWED_BRIDGE_PROVIDERS = new Set(["exotel", "openai_sip", "generic"]);
export const ALLOWED_BRIDGE_TOOLS = new Set([
  "get_property_info",
  "get_room_types",
  "get_room_rates",
  "check_availability",
  "get_transfer_target",
  "search_booking",
]);

const NON_TERMINAL_CALL_STATUSES = [
  "initiated",
  "ringing",
  "accepted",
  "in_progress",
  "sideband_failed",
] as const;

const TERMINAL_CALL_STATUSES = new Set(["completed", "failed", "ended"]);

const textEncoder = new TextEncoder();

async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    textEncoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = await crypto.subtle.sign("HMAC", key, textEncoder.encode(message));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function getVoiceBridgeSecret(override?: string): string {
  const workerEnv = getWorkerEnv() as Record<string, unknown> | undefined;
  const fromOverride = typeof override === "string" ? override.trim() : "";
  const fromWorker =
    typeof workerEnv?.VOICE_SIDEBAND_BRIDGE_SECRET === "string"
      ? workerEnv.VOICE_SIDEBAND_BRIDGE_SECRET.trim()
      : "";
  const fromProcess =
    typeof process !== "undefined" && typeof process.env?.VOICE_SIDEBAND_BRIDGE_SECRET === "string"
      ? process.env.VOICE_SIDEBAND_BRIDGE_SECRET.trim()
      : "";
  return fromOverride || fromWorker || fromProcess;
}

export function getVoiceBridgeUrl(override?: string): string {
  const workerEnv = getWorkerEnv() as Record<string, unknown> | undefined;
  const fromOverride = typeof override === "string" ? override.trim() : "";
  const fromWorker =
    typeof workerEnv?.VOICE_SIDEBAND_BRIDGE_URL === "string"
      ? workerEnv.VOICE_SIDEBAND_BRIDGE_URL.trim()
      : "";
  const fromProcess =
    typeof process !== "undefined" && typeof process.env?.VOICE_SIDEBAND_BRIDGE_URL === "string"
      ? process.env.VOICE_SIDEBAND_BRIDGE_URL.trim()
      : "";
  return fromOverride || fromWorker || fromProcess;
}

export async function signVoiceBridgeRequest(
  rawBody: string,
  secret: string,
  timestampSec = Math.floor(Date.now() / 1000),
  requestId = crypto.randomUUID(),
): Promise<{ timestamp: string; requestId: string; signature: string }> {
  const ts = String(timestampSec);
  const reqId = String(requestId).trim();
  const hex = await hmacSha256Hex(secret, `${ts}.${reqId}.${rawBody}`);
  return { timestamp: ts, requestId: reqId, signature: `v1=${hex}` };
}

export async function verifyVoiceBridgeRequest(
  request: Request,
  rawBody: string,
  secretsRaw?: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<{
  ok: boolean;
  status: 200 | 401 | 503;
  reason?: string;
  requestId?: string;
  timestamp?: number;
}> {
  const secrets = parseRotationSecrets(secretsRaw ?? getVoiceBridgeSecret());
  if (secrets.length === 0) {
    return { ok: false, status: 503, reason: "bridge_secret_not_configured" };
  }

  const tsRaw = request.headers.get("x-voice-bridge-timestamp")?.trim() ?? "";
  const requestId = request.headers.get("x-voice-bridge-request-id")?.trim() ?? "";
  const sigHeader = request.headers.get("x-voice-bridge-signature")?.trim() ?? "";

  if (!tsRaw || !sigHeader || !/^\d+$/.test(tsRaw)) {
    return { ok: false, status: 401, reason: "missing_or_invalid_timestamp" };
  }
  if (!requestId || !REQUEST_ID_RE.test(requestId)) {
    return { ok: false, status: 401, reason: "missing_or_invalid_request_id" };
  }

  const ts = Number(tsRaw);
  if (!Number.isSafeInteger(ts) || Math.abs(nowSec - ts) > VOICE_BRIDGE_REPLAY_WINDOW_SECONDS) {
    return { ok: false, status: 401, reason: "timestamp_outside_replay_window" };
  }

  if (!sigHeader.startsWith("v1=")) {
    return { ok: false, status: 401, reason: "invalid_signature_format" };
  }
  const providedHex = sigHeader.slice(3).toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(providedHex)) {
    return { ok: false, status: 401, reason: "invalid_signature_format" };
  }

  const signedPayload = `${tsRaw}.${requestId}.${rawBody}`;
  for (const secret of secrets) {
    const expectedHex = await hmacSha256Hex(secret, signedPayload);
    if (timingSafeEqualString(expectedHex, providedHex)) {
      return { ok: true, status: 200, requestId, timestamp: ts };
    }
  }
  return { ok: false, status: 401, reason: "signature_mismatch" };
}

/**
 * Atomically consumes a signed bridge request_id via voice_webhook_events
 * UNIQUE(provider_key, provider_event_id) so replayed requests are rejected with 409.
 */
export async function consumeVoiceBridgeRequestId(
  client: any,
  requestId: string,
  action: string,
  timestamp: number,
): Promise<{ ok: true } | { ok: false; status: 409 | 500; error: string }> {
  const { error } = await client
    .from("voice_webhook_events")
    .insert({
      provider_key: "voice_bridge",
      provider_event_id: `bridge:${requestId}`,
      event_type: `bridge_${action || "unknown"}`,
      payload: { request_id: requestId, action: action || "unknown", timestamp },
      processed_at: new Date().toISOString(),
    })
    .select("id")
    .single();

  if (error) {
    const isDuplicate =
      (error as { code?: string }).code === "23505" ||
      String((error as { message?: string }).message ?? "")
        .toLowerCase()
        .includes("duplicate key");
    if (isDuplicate) {
      return { ok: false, status: 409, error: "replayed_request" };
    }
    return { ok: false, status: 500, error: "replay_guard_storage_failed" };
  }
  return { ok: true };
}

interface ScopedCallRow {
  id: string;
  property_id: string;
  status: string;
  provider_key?: string | null;
  provider_call_id?: string | null;
  error_code?: string | null;
  updated_at?: string | null;
}

async function loadScopedVoiceCall(
  client: any,
  callSessionId: string,
  propertyId: string,
): Promise<{ ok: true; row: ScopedCallRow } | { ok: false; status: number; error: string }> {
  if (!callSessionId || !propertyId) {
    return { ok: false, status: 400, error: "missing_call_or_property_scope" };
  }
  const { data: row, error } = await client
    .from("voice_calls")
    .select("id,property_id,status,provider_key,provider_call_id,error_code,updated_at")
    .eq("id", callSessionId)
    .eq("property_id", propertyId)
    .maybeSingle();

  if (error) {
    return { ok: false, status: 500, error: "voice_call_lookup_failed" };
  }
  if (!row) {
    return { ok: false, status: 404, error: "voice_call_not_found" };
  }
  return { ok: true, row: row as ScopedCallRow };
}

export async function handleVoiceSidebandBridgeAction(
  body: Record<string, unknown>,
  db?: any,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const action = String(body?.action ?? "").trim();
  const client = db ?? (await import("@/integrations/supabase/client.server")).supabaseAdmin;

  if (action === "inbound_webhook") {
    const authenticatedProvider = String(body.authenticated_provider ?? "").trim().toLowerCase();
    if (!ALLOWED_BRIDGE_PROVIDERS.has(authenticatedProvider)) {
      return { status: 400, body: { ok: false, error: "invalid_provider" } };
    }
    const rawPayload = body.payload;
    if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) {
      return { status: 400, body: { ok: false, error: "invalid_payload" } };
    }
    return await handleVoiceInboundWebhook(rawPayload as VoiceInboundPayload, client, {
      authenticatedProvider,
      beforeAccept: "bridge_defer",
    });
  }

  const callSessionId = String(body.call_session_id ?? "").trim();
  const propertyId = String(body.property_id ?? "").trim();
  const scoped = await loadScopedVoiceCall(client, callSessionId, propertyId);
  if (!scoped.ok) {
    return { status: scoped.status, body: { ok: false, error: scoped.error } };
  }
  const currentStatus = String(scoped.row.status ?? "").toLowerCase();
  const nowIso = new Date().toISOString();

  if (action === "mark_accepted") {
    if (currentStatus === "accepted") {
      return { status: 200, body: { ok: true, idempotent: true } };
    }
    if (TERMINAL_CALL_STATUSES.has(currentStatus)) {
      return { status: 409, body: { ok: false, error: "invalid_state_transition" } };
    }
    const { data: updated, error } = await client
      .from("voice_calls")
      .update({
        status: "accepted",
        answered_at: nowIso,
        error_code: null,
        updated_at: nowIso,
      })
      .eq("id", callSessionId)
      .eq("property_id", propertyId)
      .in("status", ["initiated", "ringing"])
      .select("id,status")
      .maybeSingle();

    if (error) {
      return { status: 500, body: { ok: false, error: "mark_accepted_failed" } };
    }
    if (!updated) {
      const recheck = await loadScopedVoiceCall(client, callSessionId, propertyId);
      if (recheck.ok && String(recheck.row.status ?? "").toLowerCase() === "accepted") {
        return { status: 200, body: { ok: true, idempotent: true } };
      }
      return { status: 409, body: { ok: false, error: "invalid_state_transition" } };
    }
    return { status: 200, body: { ok: true } };
  }

  if (action === "report_call_state") {
    const nextState = String(body.status ?? "").trim().toLowerCase();
    if (nextState !== "in_progress" && nextState !== "sideband_failed") {
      return { status: 400, body: { ok: false, error: "invalid_call_state" } };
    }
    if (TERMINAL_CALL_STATUSES.has(currentStatus)) {
      return { status: 409, body: { ok: false, error: "invalid_state_transition" } };
    }

    const errorCode =
      nextState === "sideband_failed" && body.error_code
        ? String(body.error_code).slice(0, 120)
        : null;

    // 1. Validate webhook_event_id relationship BEFORE mutating voice_calls (fail-closed, zero side effects).
    const webhookEventId = String(body.webhook_event_id ?? "").trim();
    if (webhookEventId) {
      const { data: evtRow, error: evtLookupErr } = await client
        .from("voice_webhook_events")
        .select("id,property_id,provider_key,payload")
        .eq("id", webhookEventId)
        .maybeSingle();

      if (evtLookupErr) {
        return { status: 500, body: { ok: false, error: "webhook_event_lookup_failed" } };
      }

      const evtProvider = String(evtRow?.provider_key ?? "").trim().toLowerCase();
      const callProvider = String(scoped.row.provider_key ?? "").trim().toLowerCase();
      const evtPropertyId = evtRow?.property_id ? String(evtRow.property_id).trim() : "";
      const evtCallId = String((evtRow?.payload as any)?.provider_call_id ?? "").trim();
      const callProviderId = String(scoped.row.provider_call_id ?? "").trim();

      if (
        !evtRow ||
        !evtPropertyId ||
        evtPropertyId !== propertyId ||
        !evtProvider ||
        !callProvider ||
        evtProvider !== callProvider ||
        !evtCallId ||
        !callProviderId ||
        evtCallId !== callProviderId
      ) {
        return { status: 403, body: { ok: false, error: "webhook_event_scope_mismatch" } };
      }
    }

    // 2. Atomically transition voice_calls with explicit allowed-from + optimistic updated_at predicates.
    const allowedFrom =
      nextState === "in_progress"
        ? ["initiated", "ringing", "accepted", "sideband_failed"]
        : ["initiated", "ringing", "accepted"];
    const priorErrorCode = scoped.row.error_code ?? null;
    const priorUpdatedAt = scoped.row.updated_at ? String(scoped.row.updated_at) : null;
    let mutationUpdatedAt = new Date().toISOString();
    if (priorUpdatedAt && mutationUpdatedAt === priorUpdatedAt) {
      const parsedMs = Date.parse(priorUpdatedAt);
      mutationUpdatedAt = new Date((Number.isFinite(parsedMs) ? parsedMs : Date.now()) + 1).toISOString();
    }
    let callMutated = false;

    if (currentStatus !== nextState) {
      let updateQuery = client
        .from("voice_calls")
        .update({
          status: nextState,
          error_code: errorCode,
          updated_at: mutationUpdatedAt,
        })
        .eq("id", callSessionId)
        .eq("property_id", propertyId)
        .in("status", allowedFrom);
      if (priorUpdatedAt !== null) {
        updateQuery = updateQuery.eq("updated_at", priorUpdatedAt);
      }
      const { data: updated, error } = await updateQuery.select("id,status,updated_at").maybeSingle();

      if (error) {
        return { status: 500, body: { ok: false, error: "report_call_state_failed" } };
      }
      if (!updated) {
        const recheck = await loadScopedVoiceCall(client, callSessionId, propertyId);
        if (!recheck.ok || String(recheck.row.status ?? "").toLowerCase() !== nextState) {
          return { status: 409, body: { ok: false, error: "invalid_state_transition" } };
        }
      } else {
        callMutated = true;
      }
    }

    // 3. Enforce exact scope predicates on voice_webhook_events update and verify 1 row affected.
    //    If event update fails or affects 0 rows, roll back voice_calls ONLY if updated_at still matches mutationUpdatedAt.
    if (webhookEventId) {
      const callProvider = String(scoped.row.provider_key ?? "").trim().toLowerCase();
      const { data: evtUpdated, error: evtUpdateErr } = await client
        .from("voice_webhook_events")
        .update(
          nextState === "in_progress"
            ? { processed_at: nowIso, processing_error: null }
            : { processing_error: errorCode ?? "sideband_failed" },
        )
        .eq("id", webhookEventId)
        .eq("property_id", propertyId)
        .eq("provider_key", callProvider)
        .select("id")
        .maybeSingle();

      if (evtUpdateErr || !evtUpdated) {
        let reverted = !callMutated;
        if (callMutated) {
          const { data: rbData, error: rbErr } = await client
            .from("voice_calls")
            .update({
              status: currentStatus,
              error_code: priorErrorCode,
              updated_at: priorUpdatedAt ?? new Date().toISOString(),
            })
            .eq("id", callSessionId)
            .eq("property_id", propertyId)
            .eq("status", nextState)
            .eq("updated_at", mutationUpdatedAt)
            .select("id,status")
            .maybeSingle();
          reverted = !rbErr && Boolean(rbData);
        }
        if (!reverted) {
          return {
            status: 500,
            body: {
              ok: false,
              error: "partial_commit_call_updated_event_failed",
              call_state_reverted: false,
            },
          };
        }
        return evtUpdateErr
          ? { status: 500, body: { ok: false, error: "webhook_event_update_failed", call_state_reverted: true } }
          : { status: 409, body: { ok: false, error: "webhook_event_not_updated", call_state_reverted: true } };
      }
    }
    return { status: 200, body: { ok: true } };
  }

  if (action === "execute_tool") {
    const toolName = String(body.tool_name ?? "").trim();
    if (!ALLOWED_BRIDGE_TOOLS.has(toolName)) {
      return { status: 400, body: { ok: false, error: "tool_not_allowed" } };
    }
    if (currentStatus !== "accepted" && currentStatus !== "in_progress") {
      return { status: 409, body: { ok: false, error: "call_not_active" } };
    }
    const toolArgs =
      body.tool_args && typeof body.tool_args === "object" && !Array.isArray(body.tool_args)
        ? (body.tool_args as Record<string, unknown>)
        : {};
    const result = await executeLiveVoiceTool(callSessionId, toolName, toolArgs, client);
    return { status: 200, body: { ok: true, result } };
  }

  if (action === "finalize_call") {
    const terminalStatus = String(body.status ?? "").trim().toLowerCase();
    if (!TERMINAL_CALL_STATUSES.has(terminalStatus)) {
      return { status: 400, body: { ok: false, error: "invalid_terminal_status" } };
    }
    if (TERMINAL_CALL_STATUSES.has(currentStatus)) {
      if (currentStatus === terminalStatus) {
        return { status: 200, body: { ok: true, idempotent: true } };
      }
      return { status: 409, body: { ok: false, error: "call_already_finalized" } };
    }

    const errorCode = body.error_code ? String(body.error_code).slice(0, 120) : null;
    const { data: updated, error } = await client
      .from("voice_calls")
      .update({
        status: terminalStatus,
        ended_at: nowIso,
        ...(errorCode ? { error_code: errorCode } : {}),
        updated_at: nowIso,
      })
      .eq("id", callSessionId)
      .eq("property_id", propertyId)
      .in("status", [...NON_TERMINAL_CALL_STATUSES])
      .select("id,status")
      .maybeSingle();

    if (error) {
      return { status: 500, body: { ok: false, error: "finalize_call_failed" } };
    }
    if (!updated) {
      const recheck = await loadScopedVoiceCall(client, callSessionId, propertyId);
      if (recheck.ok && String(recheck.row.status ?? "").toLowerCase() === terminalStatus) {
        return { status: 200, body: { ok: true, idempotent: true } };
      }
      return { status: 409, body: { ok: false, error: "call_already_finalized" } };
    }
    return { status: 200, body: { ok: true } };
  }

  return { status: 400, body: { ok: false, error: "unknown_bridge_action" } };
}

export interface VoiceSidebandBridgeClient {
  inboundWebhook(params: {
    payload: VoiceInboundPayload;
    authenticatedProvider: string;
  }): Promise<{ status: number; body: Record<string, unknown> }>;
  markAccepted(params: { callSessionId: string; propertyId: string }): Promise<void>;
  reportCallState(params: {
    callSessionId: string;
    propertyId: string;
    status: "in_progress" | "sideband_failed";
    errorCode?: string;
    webhookEventId?: string;
  }): Promise<void>;
  executeTool(params: {
    callSessionId: string;
    propertyId: string;
    toolName: string;
    toolArgs: Record<string, unknown>;
  }): Promise<unknown>;
  finalizeCall(params: {
    callSessionId: string;
    propertyId: string;
    status: "completed" | "failed" | "ended";
    errorCode?: string;
  }): Promise<void>;
}

export function createVoiceSidebandBridgeClient(opts: {
  bridgeUrl: string;
  bridgeSecret: string;
  fetchFn?: typeof fetch;
}): VoiceSidebandBridgeClient {
  const fetchImpl = opts.fetchFn ?? fetch;
  const url = opts.bridgeUrl.trim();
  const secret = opts.bridgeSecret.trim();

  async function postBridge(
    payload: Record<string, unknown>,
    maxRetries: number,
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    const rawBody = JSON.stringify(payload);
    if (textEncoder.encode(rawBody).length > MAX_VOICE_BRIDGE_BODY_BYTES) {
      throw new Error("bridge_payload_too_large");
    }

    let lastErr: Error | null = null;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        const { timestamp, requestId, signature } = await signVoiceBridgeRequest(rawBody, secret);
        const signal =
          typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
            ? AbortSignal.timeout(BRIDGE_TIMEOUT_MS)
            : undefined;
        const res = await fetchImpl(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-voice-bridge-timestamp": timestamp,
            "x-voice-bridge-request-id": requestId,
            "x-voice-bridge-signature": signature,
          },
          body: rawBody,
          ...(signal ? { signal } : {}),
        });
        const parsed: any = await res.json().catch(() => ({}));
        if (res.status < 500 || attempt === maxRetries) {
          return { status: res.status, body: parsed && typeof parsed === "object" ? parsed : {} };
        }
        lastErr = new Error(`bridge_http_${res.status}`);
      } catch (err: any) {
        lastErr = err instanceof Error ? err : new Error(String(err || "bridge_request_failed"));
        if (attempt === maxRetries) {
          throw lastErr;
        }
      }
      const delayMs = attempt === 0 ? 200 : 600;
      await new Promise((r) => setTimeout(r, delayMs));
    }
    throw lastErr ?? new Error("bridge_request_failed");
  }

  return {
    async inboundWebhook({ payload, authenticatedProvider }) {
      return postBridge(
        {
          action: "inbound_webhook",
          authenticated_provider: authenticatedProvider,
          payload,
        },
        2,
      );
    },
    async markAccepted({ callSessionId, propertyId }) {
      const res = await postBridge(
        { action: "mark_accepted", call_session_id: callSessionId, property_id: propertyId },
        2,
      );
      if (res.status >= 400) {
        throw new Error(String(res.body?.error || `bridge_mark_accepted_${res.status}`));
      }
    },
    async reportCallState({ callSessionId, propertyId, status, errorCode, webhookEventId }) {
      const res = await postBridge(
        {
          action: "report_call_state",
          call_session_id: callSessionId,
          property_id: propertyId,
          status,
          ...(errorCode ? { error_code: errorCode } : {}),
          ...(webhookEventId ? { webhook_event_id: webhookEventId } : {}),
        },
        2,
      );
      if (res.status >= 400) {
        throw new Error(String(res.body?.error || `bridge_report_state_${res.status}`));
      }
    },
    async executeTool({ callSessionId, propertyId, toolName, toolArgs }) {
      const res = await postBridge(
        {
          action: "execute_tool",
          call_session_id: callSessionId,
          property_id: propertyId,
          tool_name: toolName,
          tool_args: toolArgs,
        },
        0,
      );
      if (res.status >= 400) {
        throw new Error(String(res.body?.error || `bridge_execute_tool_${res.status}`));
      }
      return res.body?.result;
    },
    async finalizeCall({ callSessionId, propertyId, status, errorCode }) {
      const res = await postBridge(
        {
          action: "finalize_call",
          call_session_id: callSessionId,
          property_id: propertyId,
          status,
          ...(errorCode ? { error_code: errorCode } : {}),
        },
        2,
      );
      if (res.status >= 400) {
        throw new Error(String(res.body?.error || `bridge_finalize_${res.status}`));
      }
    },
  };
}
