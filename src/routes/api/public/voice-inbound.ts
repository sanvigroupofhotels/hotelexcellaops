import { createFileRoute } from "@tanstack/react-router";
import { WEBSITE_BRIDGE_CORS_HEADERS } from "@/lib/food-ordering-server";
import {
  getExecutionWaitUntil,
  resolveWorkerEnv,
  type DurableObjectNamespaceLike,
} from "@/lib/cf-execution-context";
import {
  buildRealtimeToolDefinitions,
  connectOpenAiRealtimeSideband,
  handleVoiceInboundWebhook,
  normalizeNativeVoicePayload,
  type SidebandWebSocketFactory,
  type VoiceBeforeAcceptResult,
} from "@/lib/voice-inbound-server";
import {
  timingSafeEqualString,
  verifyExotelCallback,
  verifyOpenAiStandardWebhook,
  type WebhookAuthResult,
} from "@/lib/voice-provider-adapter";
import {
  createVoiceSidebandBridgeClient,
  getVoiceBridgeSecret,
  getVoiceBridgeUrl,
} from "@/lib/voice-bridge-server";

export const MAX_VOICE_WEBHOOK_BODY_BYTES = 64 * 1024; // 64 KB ceiling

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...WEBSITE_BRIDGE_CORS_HEADERS },
  });
}

export async function verifyPublicVoiceWebhook(
  request: Request,
  rawBody: string,
  payload: any,
  env: {
    openaiSecrets?: string;
    exotelHmacSecrets?: string;
    exotelCallbackTokens?: string;
    exotelAllowedIps?: string;
    sharedSecret?: string;
  } = {},
): Promise<WebhookAuthResult> {
  const hasStandardWebhookHeaders =
    request.headers.has("webhook-id") ||
    request.headers.has("webhook-timestamp") ||
    request.headers.has("webhook-signature");
  const hasExotelHeaders =
    request.headers.has("x-exotel-signature") ||
    request.headers.has("x-voice-callback-token");

  const declaredProvider = String(payload?.provider_key ?? "").trim().toLowerCase();
  const hasExotelPayload = Boolean(payload?.CallSid || payload?.CallTo || payload?.CallFrom);

  if (hasStandardWebhookHeaders || declaredProvider === "openai_sip" || declaredProvider === "openai") {
    return verifyOpenAiStandardWebhook(request, rawBody, {
      secretsRaw: env.openaiSecrets,
    });
  }

  if (hasExotelHeaders || declaredProvider === "exotel" || (!declaredProvider && hasExotelPayload)) {
    return verifyExotelCallback(request, rawBody, {
      hmacSecretsRaw: env.exotelHmacSecrets,
      callbackTokensRaw: env.exotelCallbackTokens,
      allowedIpsRaw: env.exotelAllowedIps,
    });
  }

  const secret = (env.sharedSecret ?? process.env.VOICE_WEBHOOK_SECRET ?? "").trim();
  if (!secret) {
    return { ok: false, providerKey: declaredProvider || "unknown", scheme: "shared_secret", reason: "missing_secret" };
  }
  const headerSecret = request.headers.get("x-voice-webhook-secret")?.trim() ?? "";
  const authHeader = request.headers.get("authorization")?.trim() ?? "";
  const bearer = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
  const candidate = headerSecret || bearer;
  const matched = Boolean(candidate) && secret
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .some((s) => timingSafeEqualString(s, candidate));

  return matched
    ? { ok: true, providerKey: declaredProvider || "generic", scheme: "shared_secret" }
    : { ok: false, providerKey: declaredProvider || "unknown", scheme: "shared_secret", reason: "unauthorized" };
}

/**
 * Legacy sync helper retained for unit-test compatibility; delegates to shared-secret check.
 */
export function verifyVoiceWebhookRequest(
  request: Request,
  _payload: any,
  configuredSecret = process.env.VOICE_WEBHOOK_SECRET,
): boolean {
  const secret = (configuredSecret ?? "").trim();
  if (!secret) return false;
  const headerSecret = request.headers.get("x-voice-webhook-secret")?.trim() ?? "";
  const authHeader = request.headers.get("authorization")?.trim() ?? "";
  const bearer = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
  const candidate = headerSecret || bearer;
  return Boolean(candidate) && timingSafeEqualString(secret, candidate);
}

export async function acceptOpenAiRealtimeCall(opts: {
  callId: string;
  callSessionId?: string;
  propertyId?: string;
  alreadyAccepted?: boolean;
  onAccepted?: () => Promise<void>;
  instructions?: string;
  sessionConfig?: {
    property_id?: string | null;
    voice?: string | null;
    instructions?: string | null;
    greeting?: string | null;
    enabled_tools?: string[] | null;
    max_call_seconds?: number | null;
  };
  apiKey?: string;
  fetchFn?: typeof fetch;
  db?: any;
  webSocketFactory?: SidebandWebSocketFactory;
  waitUntil?: (p: Promise<unknown>) => void;
  durableObjectNamespace?: DurableObjectNamespaceLike;
}): Promise<VoiceBeforeAcceptResult & { sidebandDone?: Promise<void> }> {
  const workerEnv = await resolveWorkerEnv();
  const apiKey = (opts.apiKey ?? workerEnv?.OPENAI_API_KEY ?? process.env.OPENAI_API_KEY ?? "").trim();
  if (!apiKey) {
    return {
      ok: false,
      accepted: Boolean(opts.alreadyAccepted),
      stage: opts.alreadyAccepted ? "sideband_failed" : "accept_failed",
      status: 503,
      error: "openai_api_key_not_configured",
    };
  }
  const fetchImpl = opts.fetchFn ?? fetch;
  const instructions =
    opts.instructions ?? opts.sessionConfig?.instructions ?? opts.sessionConfig?.greeting ?? undefined;
  const voice = opts.sessionConfig?.voice ? String(opts.sessionConfig.voice).trim() : undefined;
  const tools = buildRealtimeToolDefinitions(
    Array.isArray(opts.sessionConfig?.enabled_tools) ? opts.sessionConfig.enabled_tools : [],
  );

  let accepted = Boolean(opts.alreadyAccepted);

  if (!accepted) {
    try {
      const signal =
        typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
          ? AbortSignal.timeout(10_000)
          : undefined;
      const res = await fetchImpl(
        `https://api.openai.com/v1/realtime/calls/${encodeURIComponent(opts.callId)}/accept`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          ...(signal ? { signal } : {}),
          body: JSON.stringify({
            type: "realtime",
            model: "gpt-realtime",
            ...(instructions ? { instructions } : {}),
            ...(voice ? { audio: { output: { voice } } } : {}),
            ...(tools.length > 0 ? { tools } : {}),
          }),
        },
      );
      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        return {
          ok: false,
          accepted: false,
          stage: "accept_failed",
          status: 502,
          error: `openai_accept_failed_${res.status}:${errText.slice(0, 120)}`,
        };
      }
      accepted = true;
      await opts.onAccepted?.();
    } catch (err: any) {
      const msg =
        err?.name === "TimeoutError"
          ? "openai_accept_timeout"
          : String(err?.message || "openai_accept_network_error");
      return {
        ok: false,
        accepted: false,
        stage: "accept_failed",
        status: 502,
        error: msg.slice(0, 160),
      };
    }
  }

  let sidebandDone: Promise<void> | undefined;
  if (opts.callSessionId) {
    const doNamespace = opts.durableObjectNamespace ?? workerEnv?.VOICE_SIDEBAND_DO;
    const propertyId = String(opts.propertyId ?? opts.sessionConfig?.property_id ?? "").trim();

    if (doNamespace) {
      try {
        const stub = doNamespace.get(doNamespace.idFromName(`call:${opts.callId}`));
        const doRes = await stub.fetch("https://voice-sideband.internal/start", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            callId: opts.callId,
            callSessionId: opts.callSessionId,
            propertyId,
            maxCallSeconds: opts.sessionConfig?.max_call_seconds ?? 600,
          }),
        });
        if (!doRes.ok) {
          const errJson: any = await doRes.json().catch(() => ({}));
          return {
            ok: false,
            accepted: true,
            stage: "sideband_failed",
            status: doRes.status >= 400 && doRes.status < 600 ? doRes.status : 502,
            error: String(errJson?.error || `sideband_do_failed_${doRes.status}`).slice(0, 160),
          };
        }
      } catch (err: any) {
        return {
          ok: false,
          accepted: true,
          stage: "sideband_failed",
          status: 502,
          error: String(err?.message || "sideband_do_unreachable").slice(0, 160),
        };
      }
    } else if (opts.webSocketFactory || opts.waitUntil || getExecutionWaitUntil()) {
      try {
        const sideband = await connectOpenAiRealtimeSideband({
          callId: opts.callId,
          callSessionId: opts.callSessionId,
          apiKey,
          db: opts.db,
          fetchFn: opts.fetchFn,
          webSocketFactory: opts.webSocketFactory,
          maxCallSeconds: opts.sessionConfig?.max_call_seconds,
        });
        sidebandDone = sideband.done;
        const effectiveWaitUntil = opts.waitUntil ?? getExecutionWaitUntil();
        effectiveWaitUntil?.(sideband.done);
      } catch (err: any) {
        return {
          ok: false,
          accepted: true,
          stage: "sideband_failed",
          status: 502,
          error: String(err?.message || "sideband_connect_failed").slice(0, 160),
        };
      }
    } else {
      return {
        ok: false,
        accepted: true,
        stage: "sideband_failed",
        status: 503,
        error: "voice_sideband_durable_object_not_configured",
      };
    }
  }

  return { ok: true, stage: "in_progress", ...(sidebandDone ? { sidebandDone } : {}) };
}

type VoiceInboundDeps = {
  handleWebhook?: typeof handleVoiceInboundWebhook;
  env?: Parameters<typeof verifyPublicVoiceWebhook>[3] & {
    openaiApiKey?: string;
    voiceSidebandBridgeUrl?: string;
    voiceSidebandBridgeSecret?: string;
  };
  fetchFn?: typeof fetch;
  db?: any;
  webSocketFactory?: SidebandWebSocketFactory;
  waitUntil?: (p: Promise<unknown>) => void;
  durableObjectNamespace?: DurableObjectNamespaceLike;
};

async function executeNormalizedInbound(
  method: "GET" | "POST",
  auth: WebhookAuthResult,
  payload: any,
  deps?: VoiceInboundDeps,
): Promise<Response> {
  const workerEnv = await resolveWorkerEnv();
  const doNamespace = deps?.durableObjectNamespace ?? workerEnv?.VOICE_SIDEBAND_DO;
  const durableObjectBound = Boolean(doNamespace);
  const sidebandRuntime: "durable_object" | "wait_until" | "none" = durableObjectBound
    ? "durable_object"
    : deps?.waitUntil || getExecutionWaitUntil()
      ? "wait_until"
      : "none";

  const bridgeUrl =
    !deps?.db && !deps?.handleWebhook
      ? getVoiceBridgeUrl(
          deps?.env?.voiceSidebandBridgeUrl ??
            (typeof workerEnv?.VOICE_SIDEBAND_BRIDGE_URL === "string"
              ? workerEnv.VOICE_SIDEBAND_BRIDGE_URL
              : undefined),
        )
      : "";
  const bridgeMode = Boolean(bridgeUrl);

  console.info(
    JSON.stringify({
      event: "voice_inbound_runtime",
      method,
      provider: auth.providerKey,
      durable_object_bound: durableObjectBound,
      sideband_runtime: sidebandRuntime,
      bridge_mode: bridgeMode,
    }),
  );

  const attachRuntimeMeta = (body: any) =>
    body && typeof body === "object" && !Array.isArray(body)
      ? { ...body, durable_object_bound: durableObjectBound, sideband_runtime: sidebandRuntime }
      : body;

  const normalizedPayload =
    auth.providerKey === "exotel" || auth.providerKey === "openai_sip"
      ? normalizeNativeVoicePayload(payload ?? {}, auth.providerKey)
      : (payload ?? {});

  if (bridgeMode) {
    const bridgeSecret = getVoiceBridgeSecret(
      deps?.env?.voiceSidebandBridgeSecret ??
        (typeof workerEnv?.VOICE_SIDEBAND_BRIDGE_SECRET === "string"
          ? workerEnv.VOICE_SIDEBAND_BRIDGE_SECRET
          : undefined),
    );
    if (!bridgeSecret) {
      return json(
        attachRuntimeMeta({ ok: false, action: "hangup", error: "bridge_secret_not_configured" }),
        503,
      );
    }
    const bridgeClient = createVoiceSidebandBridgeClient({
      bridgeUrl,
      bridgeSecret,
      fetchFn: deps?.fetchFn,
    });
    const bridgeRes = await bridgeClient.inboundWebhook({
      payload: normalizedPayload,
      authenticatedProvider: auth.providerKey,
    });
    const resBody = bridgeRes.body as Record<string, any>;
    if (
      bridgeRes.status === 200 &&
      resBody?.action === "accept" &&
      auth.providerKey === "openai_sip" &&
      (normalizedPayload as any)?.type === "realtime.call.incoming" &&
      normalizedPayload?.provider_call_id
    ) {
      const callSessionId = String(resBody.call_id ?? "").trim();
      const propertyId = String(resBody.property_id ?? resBody.session_config?.property_id ?? "").trim();
      const webhookEventId = resBody.webhook_event_id ? String(resBody.webhook_event_id) : undefined;
      const acceptRes = await acceptOpenAiRealtimeCall({
        callId: String(normalizedPayload.provider_call_id),
        callSessionId,
        propertyId,
        alreadyAccepted: Boolean(resBody.already_accepted),
        onAccepted: async () => {
          await bridgeClient.markAccepted({ callSessionId, propertyId });
        },
        instructions:
          resBody.session_config?.instructions ?? resBody.session_config?.greeting ?? undefined,
        sessionConfig: resBody.session_config,
        apiKey:
          deps?.env?.openaiApiKey ??
          (typeof workerEnv?.OPENAI_API_KEY === "string" ? workerEnv.OPENAI_API_KEY : undefined),
        fetchFn: deps?.fetchFn,
        webSocketFactory: deps?.webSocketFactory,
        waitUntil: deps?.waitUntil,
        durableObjectNamespace: doNamespace,
      });
      if (!acceptRes.ok) {
        if (acceptRes.accepted || acceptRes.stage === "sideband_failed") {
          await bridgeClient
            .reportCallState({
              callSessionId,
              propertyId,
              status: "sideband_failed",
              errorCode: acceptRes.error,
              webhookEventId,
            })
            .catch(() => {});
        }
        return json(
          attachRuntimeMeta({
            ok: false,
            action: acceptRes.accepted ? "retry_sideband" : "hangup",
            error: acceptRes.error,
            call_id: callSessionId,
            property_id: propertyId,
          }),
          acceptRes.status,
        );
      }
      await bridgeClient.reportCallState({
        callSessionId,
        propertyId,
        status: "in_progress",
        webhookEventId,
      });
    }
    return json(attachRuntimeMeta(resBody), bridgeRes.status);
  }

  const handler = deps?.handleWebhook ?? handleVoiceInboundWebhook;
  let acceptedViaHook = false;
  const res = await handler(normalizedPayload, deps?.db, {
    authenticatedProvider: auth.providerKey,
    onBeforeAccept:
      auth.providerKey === "openai_sip" &&
      (normalizedPayload as any)?.type === "realtime.call.incoming" &&
      normalizedPayload?.provider_call_id
        ? async (accepted) => {
            acceptedViaHook = true;
            return acceptOpenAiRealtimeCall({
              callId: String(normalizedPayload.provider_call_id),
              callSessionId: accepted.call_id,
              propertyId: accepted.property_id,
              alreadyAccepted: accepted.already_accepted,
              onAccepted: accepted.markAccepted,
              instructions:
                accepted.session_config.instructions ??
                accepted.session_config.greeting ??
                undefined,
              sessionConfig: accepted.session_config,
              apiKey:
          deps?.env?.openaiApiKey ??
          (typeof workerEnv?.OPENAI_API_KEY === "string" ? workerEnv.OPENAI_API_KEY : undefined),
              fetchFn: deps?.fetchFn,
              db: deps?.db,
              webSocketFactory: deps?.webSocketFactory,
              waitUntil: deps?.waitUntil,
              durableObjectNamespace: doNamespace,
            });
          }
        : undefined,
  });
  if (
    !acceptedViaHook &&
    auth.providerKey === "openai_sip" &&
    (normalizedPayload as any)?.type === "realtime.call.incoming" &&
    res.status === 200 &&
    (res.body as any)?.action === "accept" &&
    normalizedPayload?.provider_call_id
  ) {
    const acceptRes = await acceptOpenAiRealtimeCall({
      callId: String(normalizedPayload.provider_call_id),
      callSessionId: (res.body as any)?.call_id,
      propertyId: (res.body as any)?.property_id ?? (res.body as any)?.session_config?.property_id,
      instructions:
        (res.body as any)?.session_config?.instructions ??
        (res.body as any)?.greeting ??
        undefined,
      sessionConfig: (res.body as any)?.session_config,
      apiKey: deps?.env?.openaiApiKey,
      fetchFn: deps?.fetchFn,
      db: deps?.db,
      webSocketFactory: deps?.webSocketFactory,
      waitUntil: deps?.waitUntil,
      durableObjectNamespace: doNamespace,
    });
    if (!acceptRes.ok) {
      return json(
        attachRuntimeMeta({ ok: false, action: "hangup", error: acceptRes.error }),
        acceptRes.status,
      );
    }
  }
  return json(attachRuntimeMeta(res.body), res.status);
}

export async function handleVoiceInboundPost(
  request: Request,
  deps?: VoiceInboundDeps,
): Promise<Response> {
  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > MAX_VOICE_WEBHOOK_BODY_BYTES) {
    return json({ ok: false, error: "payload_too_large" }, 413);
  }

  let rawBody: string;
  try {
    rawBody = await request.text();
  } catch {
    return json({ ok: false, error: "Invalid request body" }, 400);
  }

  if (new TextEncoder().encode(rawBody).length > MAX_VOICE_WEBHOOK_BODY_BYTES) {
    return json({ ok: false, error: "payload_too_large" }, 413);
  }

  let payload: any;
  const contentType = String(request.headers.get("content-type") ?? "").toLowerCase();
  if (contentType.includes("application/x-www-form-urlencoded")) {
    const params = new URLSearchParams(rawBody);
    payload = Object.fromEntries(params.entries());
  } else {
    try {
      payload = rawBody ? JSON.parse(rawBody) : {};
    } catch {
      return json({ ok: false, error: "Invalid JSON body" }, 400);
    }
  }

  if (
    !payload.provider_key &&
    (payload.CallSid ||
      payload.CallTo ||
      payload.CallFrom ||
      request.headers.has("x-exotel-signature") ||
      request.headers.has("x-voice-callback-token"))
  ) {
    payload.provider_key = "exotel";
  }

  const auth = await verifyPublicVoiceWebhook(request, rawBody, payload, deps?.env);
  if (!auth.ok) {
    return json({ ok: false, error: "unauthorized_webhook" }, 401);
  }

  try {
    return await executeNormalizedInbound("POST", auth, payload, deps);
  } catch (err: any) {
    return json({ ok: false, action: "hangup", error: err?.message || "Webhook error" }, 500);
  }
}

export async function handleVoiceInboundGet(
  request: Request,
  deps?: VoiceInboundDeps,
): Promise<Response> {
  const url = new URL(request.url);
  const rawQuery = url.search.startsWith("?") ? url.search.slice(1) : url.search;
  const payload: Record<string, string> = Object.fromEntries(url.searchParams.entries());
  if (!payload.provider_key && (payload.CallSid || request.headers.has("x-exotel-signature") || request.headers.has("x-voice-callback-token"))) {
    payload.provider_key = "exotel";
  }

  const auth = await verifyPublicVoiceWebhook(request, rawQuery, payload, deps?.env);
  if (!auth.ok) {
    return json({ ok: false, error: "unauthorized_webhook" }, 401);
  }

  try {
    return await executeNormalizedInbound("GET", auth, payload, deps);
  } catch (err: any) {
    return json({ ok: false, action: "hangup", error: err?.message || "Webhook error" }, 500);
  }
}

export const Route = createFileRoute("/api/public/voice-inbound")({
  server: {
    handlers: {
      OPTIONS: async () => new Response(null, { status: 204, headers: WEBSITE_BRIDGE_CORS_HEADERS }),
      GET: async ({ request }) => handleVoiceInboundGet(request),
      POST: async ({ request }) => handleVoiceInboundPost(request),
    },
  },
});
