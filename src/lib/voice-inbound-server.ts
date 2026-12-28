import { maskVoicePhone, normalizeVoiceDid, resolveVoiceRoute } from "@/lib/voice-routing";

export interface VoiceInboundPayload {
  provider_key?: string;
  provider_event_id?: string;
  event_type?: string;
  provider_call_id?: string;
  CallSid?: string;
  call_id?: string;
  From?: string;
  from?: string;
  Caller?: string;
  To?: string;
  to?: string;
  Called?: string;
  duration?: number | string;
  duration_seconds?: number | string;
  resolution?: string;
  simulation?: boolean;
}

function sanitizeWebhookPayload(rawPayload: VoiceInboundPayload) {
  const rawFrom = String(rawPayload.From ?? rawPayload.Caller ?? rawPayload.from ?? "");
  return {
    provider_key: rawPayload.provider_key ?? null,
    provider_event_id: rawPayload.provider_event_id ?? null,
    event_type: rawPayload.event_type ?? null,
    provider_call_id: rawPayload.provider_call_id ?? rawPayload.CallSid ?? rawPayload.call_id ?? null,
    to: rawPayload.To ?? rawPayload.Called ?? rawPayload.to ?? null,
    from_masked: rawFrom ? maskVoicePhone(rawFrom) : null,
    duration_seconds: rawPayload.duration_seconds ?? rawPayload.duration ?? null,
    resolution: rawPayload.resolution ?? null,
    simulation: Boolean(rawPayload.simulation),
  };
}

export interface VoiceSessionConfig {
  property_id: string;
  property_name: string | null;
  agent_id: string;
  agent_name: string | null;
  config_id: string;
  greeting: string | null;
  voice: string | null;
  languages: string[];
  fallback_language: string | null;
  max_call_seconds: number | null;
  enabled_tools: string[];
  instructions: string;
}

export function buildVoiceSessionInstructions(cfg: Omit<VoiceSessionConfig, "instructions">): string {
  const parts: string[] = [];
  if (cfg.agent_name || cfg.property_name) {
    parts.push(
      `You are ${cfg.agent_name || "the front-desk voice assistant"} for ${cfg.property_name || "the hotel"} (property ${cfg.property_id}).`,
    );
  }
  if (cfg.greeting) {
    parts.push(`Opening greeting: ${cfg.greeting}`);
  }
  if (cfg.languages.length > 0 || cfg.fallback_language) {
    parts.push(
      `Supported languages: ${cfg.languages.join(", ") || "en"}. Fallback language: ${cfg.fallback_language || "en"}.`,
    );
  }
  if (cfg.max_call_seconds) {
    parts.push(`Maximum call duration: ${cfg.max_call_seconds} seconds.`);
  }
  if (cfg.enabled_tools.length > 0) {
    parts.push(`Enabled tools: ${cfg.enabled_tools.join(", ")}.`);
  }
  return parts.join(" ");
}

export interface VoiceWebhookOptions {
  isSimulation?: boolean;
  /** Verified provider identity from route-level authentication (e.g. "exotel" | "openai_sip"). */
  authenticatedProvider?: string;
  /** Optional provider acceptance hook invoked before marking voice_webhook_events processed_at. */
  onBeforeAccept?: (accepted: {
    call_id: string;
    property_id: string;
    session_config: VoiceSessionConfig;
  }) => Promise<{ ok: true } | { ok: false; status?: number; error: string }>;
}

function extractSipHeaderPhone(headers: any, targetName: string): string | undefined {
  if (!Array.isArray(headers)) return undefined;
  const h = headers.find((item: any) => String(item?.name ?? "").toLowerCase() === targetName.toLowerCase());
  if (!h?.value) return undefined;
  const val = String(h.value);
  const sipMatch = val.match(/sip:([^@>;\s]+)/i);
  return sipMatch ? sipMatch[1] : val.trim();
}

export function normalizeNativeVoicePayload(
  raw: any,
  authenticatedProvider?: string,
): VoiceInboundPayload {
  const payload = { ...(raw ?? {}) };
  const authProv = String(authenticatedProvider ?? "").trim().toLowerCase();

  // OpenAI SIP realtime.call.incoming webhook
  if (payload.type === "realtime.call.incoming" && payload.data?.call_id) {
    const sipHeaders = payload.data?.sip_headers;
    const toPhone = payload.to_number || payload.To || payload.to || extractSipHeaderPhone(sipHeaders, "to");
    const fromPhone = payload.from_number || payload.From || payload.from || extractSipHeaderPhone(sipHeaders, "from");
    payload.provider_key = payload.provider_key || "openai_sip";
    payload.provider_event_id = payload.provider_event_id || payload.id || `oai:${payload.data.call_id}`;
    payload.provider_call_id = payload.provider_call_id || payload.data.call_id;
    payload.event_type = payload.event_type || "call_initiated";
    if (toPhone) {
      payload.to_number = toPhone;
      payload.To = toPhone;
      payload.to = toPhone;
    }
    if (fromPhone) {
      payload.from_number = fromPhone;
      payload.From = fromPhone;
      payload.from = fromPhone;
    }
    return payload;
  }

  // Native Exotel Voice Flow / Passthru callback (GET / form-urlencoded)
  if ((authProv === "exotel" || payload.CallSid || payload.CallTo || payload.CallFrom) && !payload.provider_key) {
    payload.provider_key = "exotel";
  }
  if (String(payload.provider_key ?? "").toLowerCase() === "exotel") {
    const callSid = String(payload.provider_call_id || payload.CallSid || payload.call_id || "").trim();
    const exotelTo = payload.To || payload.Called || payload.to || payload.CallTo || payload.to_number;
    const exotelFrom = payload.From || payload.Caller || payload.from || payload.CallFrom || payload.from_number;
    if (exotelTo) {
      payload.To = exotelTo;
      payload.to_number = exotelTo;
    }
    if (exotelFrom) {
      payload.From = exotelFrom;
      payload.from_number = exotelFrom;
    }
    const rawStatus = String(payload.Status ?? payload.CallStatus ?? "").trim().toLowerCase();
    if (!payload.event_type && rawStatus) {
      payload.event_type =
        rawStatus === "completed" || rawStatus === "busy" || rawStatus === "no-answer" || rawStatus === "failed"
          ? "call_completed"
          : "call_initiated";
    }
    if (!payload.provider_event_id && callSid) {
      payload.provider_event_id = `exotel:${callSid}:${payload.event_type || "call_initiated"}`;
    }
  }

  return payload;
}

export async function handleVoiceInboundWebhook(
  rawPayload: VoiceInboundPayload,
  db?: any,
  options?: VoiceWebhookOptions,
) {
  const client = db ?? (await import("@/integrations/supabase/client.server")).supabaseAdmin;

  const providerKey = String(rawPayload.provider_key || "").trim().toLowerCase();
  const authProvider = String(options?.authenticatedProvider || "").trim().toLowerCase();
  if (authProvider && authProvider !== "generic" && (!providerKey || authProvider !== providerKey)) {
    return {
      status: 403,
      body: { ok: false, action: "hangup", code: "provider_mismatch" },
    };
  }
  const effectiveProviderKey = authProvider && authProvider !== "generic" ? authProvider : providerKey;
  const eventType = String(rawPayload.event_type || "call_initiated").trim().toLowerCase();
  const providerCallId = String(
    rawPayload.provider_call_id || rawPayload.CallSid || rawPayload.call_id || "",
  ).trim();
  const explicitEventId = String(rawPayload.provider_event_id || "").trim();
  const providerEventId = explicitEventId || (
    options?.isSimulation && providerCallId
      ? `sim:${providerCallId}:${eventType}:${Date.now()}`
      : ""
  );

  if (!effectiveProviderKey || !providerEventId || !providerCallId) {
    return {
      status: 400,
      body: { ok: false, action: "reject", code: "missing_call_identifiers" },
    };
  }

  // 1. Atomic Event Deduplication via voice_webhook_events UNIQUE(provider_key, provider_event_id)
  let webhookEventId: string;
  const { data: insertedEvent, error: evtErr } = await client
    .from("voice_webhook_events")
    .insert({
      provider_key: effectiveProviderKey,
      provider_event_id: providerEventId,
      event_type: eventType,
      payload: sanitizeWebhookPayload(rawPayload),
    })
    .select("id")
    .single();

  if (evtErr) {
    const isDuplicate =
      (evtErr as { code?: string }).code === "23505" ||
      String((evtErr as { message?: string }).message ?? "")
        .toLowerCase()
        .includes("duplicate key");
    if (isDuplicate) {
      const { data: existingEvent } = await client
        .from("voice_webhook_events")
        .select("id,property_id,processed_at,processing_error")
        .eq("provider_key", effectiveProviderKey)
        .eq("provider_event_id", providerEventId)
        .maybeSingle();
      if (existingEvent?.processed_at || !existingEvent?.id || !existingEvent?.processing_error) {
        return {
          status: 200,
          body: {
            ok: true,
            deduplicated: true,
            event_id: existingEvent?.id ?? null,
            property_id: existingEvent?.property_id ?? null,
          },
        };
      }
      // Retry-safe: prior attempt recorded processing_error with processed_at still null; resume.
      webhookEventId = existingEvent.id;
    } else {
      throw evtErr;
    }
  } else {
    webhookEventId = insertedEvent.id;
  }

  // 2. Inbound DID & Provider Binding Resolution (fail-closed BEFORE any lifecycle transition)
  const rawTo = String(rawPayload.To ?? rawPayload.Called ?? rawPayload.to ?? "");
  const rawFrom = String(rawPayload.From ?? rawPayload.Caller ?? rawPayload.from ?? "");
  const did = normalizeVoiceDid(rawTo);

  if (!did) {
    await client
      .from("voice_webhook_events")
      .update({ processing_error: "invalid_did", processed_at: new Date().toISOString() })
      .eq("id", webhookEventId);
    return {
      status: 200,
      body: { ok: false, action: "hangup", code: "invalid_did" },
    };
  }

  const { data: number, error: numErr } = await client
    .from("voice_phone_numbers")
    .select("id,property_id,agent_id,did_e164,provider_key,active")
    .eq("did_e164", did)
    .maybeSingle();
  if (numErr) throw numErr;

  if (
    number &&
    String(number.provider_key ?? "").trim().toLowerCase() !== effectiveProviderKey
  ) {
    await client
      .from("voice_webhook_events")
      .update({
        property_id: number.property_id ?? null,
        processing_error: "provider_mismatch",
        processed_at: new Date().toISOString(),
      })
      .eq("id", webhookEventId);
    return {
      status: 403,
      body: { ok: false, action: "hangup", code: "provider_mismatch" },
    };
  }

  // 3. Call Status / Teardown Events (only after DID + provider binding verified)
  if (eventType === "call_completed" || eventType === "hangup" || eventType === "completed") {
    if (!number || !number.active) {
      await client
        .from("voice_webhook_events")
        .update({
          property_id: number?.property_id ?? null,
          processing_error: "call_identity_mismatch",
          processed_at: new Date().toISOString(),
        })
        .eq("id", webhookEventId);
      return {
        status: 403,
        body: { ok: false, action: "reject", code: "call_identity_mismatch" },
      };
    }

    const { data: existingCall, error: callLookupErr } = await client
      .from("voice_calls")
      .select("id,property_id,number_id,status,ended_at")
      .eq("provider_key", effectiveProviderKey)
      .eq("provider_call_id", providerCallId)
      .eq("property_id", number.property_id)
      .maybeSingle();
    if (callLookupErr) throw callLookupErr;

    if (
      !existingCall ||
      (existingCall.number_id && existingCall.number_id !== number.id) ||
      existingCall.ended_at ||
      String(existingCall.status ?? "").toLowerCase() === "completed"
    ) {
      await client
        .from("voice_webhook_events")
        .update({
          property_id: number.property_id,
          processing_error: existingCall ? "stale_call_completion" : "call_identity_mismatch",
          processed_at: new Date().toISOString(),
        })
        .eq("id", webhookEventId);
      return {
        status: 403,
        body: {
          ok: false,
          action: "reject",
          code: existingCall ? "stale_call_completion" : "call_identity_mismatch",
        },
      };
    }

    const durationRaw = Number(rawPayload.duration_seconds ?? rawPayload.duration);
    const durationSeconds = Number.isFinite(durationRaw) && durationRaw >= 0 ? Math.round(durationRaw) : null;
    const summaryText =
      typeof (rawPayload as any).summary === "string"
        ? (rawPayload as any).summary
        : typeof (rawPayload as any).transcript_summary === "string"
          ? (rawPayload as any).transcript_summary
          : null;
    const { data: updatedCall, error: updateErr } = await client
      .from("voice_calls")
      .update({
        ended_at: new Date().toISOString(),
        status: "completed",
        duration_seconds: durationSeconds,
        resolution: rawPayload.resolution ?? "normal_hangup",
        ...(summaryText !== null ? { summary: String(summaryText).slice(0, 4000) } : {}),
        ...(typeof (rawPayload as any).detected_language === "string"
          ? { detected_language: String((rawPayload as any).detected_language).slice(0, 32) }
          : {}),
        updated_at: new Date().toISOString(),
      })
      .eq("id", existingCall.id)
      .select("id,property_id")
      .maybeSingle();
    if (updateErr) throw updateErr;

    await client
      .from("voice_webhook_events")
      .update({
        property_id: updatedCall?.property_id ?? number.property_id,
        processed_at: new Date().toISOString(),
      })
      .eq("id", webhookEventId);

    return {
      status: 200,
      body: {
        ok: true,
        action: "completed",
        call_id: updatedCall?.id ?? existingCall.id,
        property_id: updatedCall?.property_id ?? number.property_id,
      },
    };
  }

  const [{ data: agent }, { data: property }] = number
    ? await Promise.all([
        client
          .from("voice_agents")
          .select("id,property_id,name,enabled,active_config_id")
          .eq("id", number.agent_id)
          .maybeSingle(),
        client.from("properties").select("id,name,active").eq("id", number.property_id).maybeSingle(),
      ])
    : [{ data: null }, { data: null }];

  const { data: config } = agent?.active_config_id
    ? await client
        .from("voice_agent_configs")
        .select("id,property_id,languages,fallback_language,voice,greeting,max_call_seconds,enabled_tools")
        .eq("id", agent.active_config_id)
        .maybeSingle()
    : { data: null };

  const resolved = resolveVoiceRoute({ number, agent, property, config });

  if (!resolved.ok) {
    await client
      .from("voice_webhook_events")
      .update({
        property_id: number?.property_id ?? null,
        processing_error: resolved.code,
        processed_at: new Date().toISOString(),
      })
      .eq("id", webhookEventId);
    return {
      status: 200,
      body: { ok: false, action: "hangup", code: resolved.code },
    };
  }

  const callerMasked = maskVoicePhone(rawFrom);
  const { data: existingInboundCall } = await client
    .from("voice_calls")
    .select("id,property_id,agent_id,config_id,status,caller_masked")
    .eq("provider_key", effectiveProviderKey)
    .eq("provider_call_id", providerCallId)
    .eq("property_id", resolved.route.propertyId)
    .maybeSingle();

  let createdCall = existingInboundCall;
  if (!createdCall) {
    const { data: insertedCall, error: callErr } = await client
      .from("voice_calls")
      .insert({
        property_id: resolved.route.propertyId,
        agent_id: resolved.route.agentId,
        config_id: resolved.route.configId,
        number_id: resolved.route.numberId,
        provider_key: effectiveProviderKey,
        provider_call_id: providerCallId,
        direction: "inbound",
        status: "initiated",
        caller_masked: callerMasked,
        started_at: new Date().toISOString(),
      })
      .select("id,property_id,agent_id,config_id,status,caller_masked")
      .single();
    if (callErr) throw callErr;
    createdCall = insertedCall;
  }

  const sessionBase: Omit<VoiceSessionConfig, "instructions"> = {
    property_id: resolved.route.propertyId,
    property_name: property?.name ?? null,
    agent_id: resolved.route.agentId,
    agent_name: agent?.name ?? null,
    config_id: resolved.route.configId,
    greeting: typeof (config as any)?.greeting === "string" ? (config as any).greeting : null,
    voice: typeof (config as any)?.voice === "string" ? (config as any).voice : null,
    languages: Array.isArray((config as any)?.languages) ? (config as any).languages.map(String) : [],
    fallback_language:
      typeof (config as any)?.fallback_language === "string" ? (config as any).fallback_language : null,
    max_call_seconds:
      typeof (config as any)?.max_call_seconds === "number" ? (config as any).max_call_seconds : null,
    enabled_tools: Array.isArray((config as any)?.enabled_tools)
      ? (config as any).enabled_tools.map(String)
      : [],
  };
  const sessionConfig: VoiceSessionConfig = {
    ...sessionBase,
    instructions: buildVoiceSessionInstructions(sessionBase),
  };

  if (options?.onBeforeAccept) {
    let acceptRes: { ok: true } | { ok: false; status?: number; error: string };
    try {
      acceptRes = await options.onBeforeAccept({
        call_id: createdCall.id,
        property_id: resolved.route.propertyId,
        session_config: sessionConfig,
      });
    } catch (err: any) {
      acceptRes = {
        ok: false,
        status: 502,
        error: String(err?.message || "openai_accept_error").slice(0, 160),
      };
    }
    if (!acceptRes.ok) {
      await client
        .from("voice_webhook_events")
        .update({
          property_id: resolved.route.propertyId,
          processing_error: acceptRes.error,
        })
        .eq("id", webhookEventId);
      return {
        status: acceptRes.status ?? 502,
        body: {
          ok: false,
          action: "hangup",
          error: acceptRes.error,
          call_id: createdCall.id,
          property_id: resolved.route.propertyId,
        },
      };
    }
  }

  await client
    .from("voice_webhook_events")
    .update({
      property_id: resolved.route.propertyId,
      processed_at: new Date().toISOString(),
      processing_error: null,
    })
    .eq("id", webhookEventId);

  return {
    status: 200,
    body: {
      ok: true,
      action: "accept",
      call_id: createdCall.id,
      property_id: resolved.route.propertyId,
      agent_id: resolved.route.agentId,
      config_id: resolved.route.configId,
      did: resolved.route.did,
      greeting: sessionConfig.greeting,
      session_config: sessionConfig,
    },
  };
}
