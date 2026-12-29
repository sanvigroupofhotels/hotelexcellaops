import { createFileRoute } from "@tanstack/react-router";
import {
  consumeVoiceBridgeRequestId,
  handleVoiceSidebandBridgeAction,
  MAX_VOICE_BRIDGE_BODY_BYTES,
  verifyVoiceBridgeRequest,
} from "@/lib/voice-bridge-server";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export async function handleVoiceSidebandBridgePost(
  request: Request,
  deps?: {
    secretsRaw?: string;
    db?: any;
    nowSec?: number;
  },
): Promise<Response> {
  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > MAX_VOICE_BRIDGE_BODY_BYTES) {
    return json({ ok: false, error: "payload_too_large" }, 413);
  }

  let rawBody: string;
  try {
    rawBody = await request.text();
  } catch {
    return json({ ok: false, error: "invalid_body" }, 400);
  }

  if (new TextEncoder().encode(rawBody).length > MAX_VOICE_BRIDGE_BODY_BYTES) {
    return json({ ok: false, error: "payload_too_large" }, 413);
  }

  const auth = await verifyVoiceBridgeRequest(request, rawBody, deps?.secretsRaw, deps?.nowSec);
  if (!auth.ok || !auth.requestId || auth.timestamp === undefined) {
    return json({ ok: false, error: auth.reason ?? "unauthorized" }, auth.status);
  }

  let body: Record<string, unknown>;
  try {
    const parsed = rawBody ? JSON.parse(rawBody) : null;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return json({ ok: false, error: "invalid_json_object" }, 400);
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return json({ ok: false, error: "invalid_json" }, 400);
  }

  try {
    const client = deps?.db ?? (await import("@/integrations/supabase/client.server")).supabaseAdmin;
    const action = String(body.action ?? "").trim();
    const consumed = await consumeVoiceBridgeRequestId(client, auth.requestId, action, auth.timestamp);
    if (!consumed.ok) {
      return json({ ok: false, error: consumed.error }, consumed.status);
    }

    // Bridge executes strictly against the local server DB and never forwards to VOICE_SIDEBAND_BRIDGE_URL.
    const result = await handleVoiceSidebandBridgeAction(body, client);
    return json(result.body, result.status);
  } catch (err: any) {
    return json(
      { ok: false, error: String(err?.message || "bridge_execution_error").slice(0, 160) },
      500,
    );
  }
}

export const Route = createFileRoute("/api/public/voice-sideband-bridge")({
  server: {
    handlers: {
      POST: async ({ request }) => handleVoiceSidebandBridgePost(request),
    },
  },
});
