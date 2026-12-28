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
  tool_name?: string;
  tool_args?: Record<string, unknown>;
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

export interface RealtimeToolDefinition {
  type: "function";
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

const REALTIME_TOOL_SCHEMAS: Record<string, Omit<RealtimeToolDefinition, "type" | "name">> = {
  get_property_info: {
    description: "Get hotel property details, address, check-in/check-out times, and policies for this call's property.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
  get_room_types: {
    description: "List available room categories and occupancy details for this hotel property.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
  get_room_rates: {
    description: "Fetch weekday, weekend, and default nightly room rates for this hotel property.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
  check_availability: {
    description: "Check room availability and estimated rates for a stay window.",
    parameters: {
      type: "object",
      properties: {
        checkIn: { type: "string", description: "Check-in date (YYYY-MM-DD)" },
        checkOut: { type: "string", description: "Check-out date (YYYY-MM-DD)" },
        guests: { type: "number", description: "Number of guests" },
      },
      required: ["checkIn", "checkOut"],
      additionalProperties: false,
    },
  },
  get_transfer_target: {
    description: "Look up the warm-transfer phone number for a hotel department (reception, reservations, support).",
    parameters: {
      type: "object",
      properties: {
        department: { type: "string", description: "Department name" },
      },
      additionalProperties: false,
    },
  },
  search_booking: {
    description: "Search a guest booking by reference code or phone number scoped to this property.",
    parameters: {
      type: "object",
      properties: {
        reference: { type: "string" },
        phone: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  create_guest_service_request: {
    description: "Create an in-stay guest service, housekeeping, or maintenance request for a checked-in guest.",
    parameters: {
      type: "object",
      properties: {
        bookingId: { type: "string" },
        category: { type: "string" },
        description: { type: "string" },
      },
      required: ["category", "description"],
      additionalProperties: false,
    },
  },
};

export function buildRealtimeToolDefinitions(enabledTools: string[]): RealtimeToolDefinition[] {
  const defs: RealtimeToolDefinition[] = [];
  const seen = new Set<string>();
  for (const rawName of enabledTools) {
    const name = String(rawName ?? "").trim();
    if (!name || seen.has(name)) continue;
    const schema = REALTIME_TOOL_SCHEMAS[name];
    if (!schema) continue;
    seen.add(name);
    defs.push({ type: "function", name, ...schema });
  }
  return defs;
}

export async function executeLiveVoiceTool(
  callSessionId: string,
  toolName: string,
  toolArgs: Record<string, unknown> = {},
  db?: any,
) {
  const {
    voiceToolGetPropertyInfo,
    voiceToolGetRoomTypes,
    voiceToolGetRoomRates,
    voiceToolCheckAvailabilityAndRates,
    voiceToolGetTransferTarget,
    voiceToolSearchGuestBooking,
    voiceToolCreateGuestServiceRequest,
  } = await import("@/lib/voice-ai-tools");

  if (toolName === "get_property_info") {
    return voiceToolGetPropertyInfo(callSessionId, db);
  }
  if (toolName === "get_room_types") {
    return voiceToolGetRoomTypes(callSessionId, db);
  }
  if (toolName === "get_room_rates") {
    return voiceToolGetRoomRates(callSessionId, db);
  }
  if (toolName === "check_availability") {
    return voiceToolCheckAvailabilityAndRates(
      callSessionId,
      {
        checkIn: String(toolArgs.checkIn ?? ""),
        checkOut: String(toolArgs.checkOut ?? ""),
        adults: toolArgs.guests != null ? Number(toolArgs.guests) : 2,
      },
      db,
    );
  }
  if (toolName === "get_transfer_target") {
    return voiceToolGetTransferTarget(
      callSessionId,
      { department: toolArgs.department ? String(toolArgs.department) : undefined },
      db,
    );
  }
  if (toolName === "search_booking") {
    return voiceToolSearchGuestBooking(
      callSessionId,
      {
        bookingRef: toolArgs.bookingRef ? String(toolArgs.bookingRef) : undefined,
        guestPhone: toolArgs.guestPhone ? String(toolArgs.guestPhone) : undefined,
        checkInDate: toolArgs.checkInDate ? String(toolArgs.checkInDate) : undefined,
      },
      db,
    );
  }
  if (toolName === "create_guest_service_request") {
    return voiceToolCreateGuestServiceRequest(
      callSessionId,
      {
        roomNumber: String(toolArgs.roomNumber ?? ""),
        guestPhone: toolArgs.guestPhone ? String(toolArgs.guestPhone) : undefined,
        bookingRef: toolArgs.bookingRef ? String(toolArgs.bookingRef) : undefined,
        itemKey: String(toolArgs.itemKey ?? ""),
        quantity: toolArgs.quantity != null ? Number(toolArgs.quantity) : 1,
        notes: toolArgs.notes ? String(toolArgs.notes) : undefined,
        priority:
          toolArgs.priority === "urgent" || toolArgs.priority === "high" ? toolArgs.priority : "normal",
        idempotencyKey: toolArgs.idempotencyKey ? String(toolArgs.idempotencyKey) : undefined,
      },
      db,
    );
  }
  throw new Error(`Unsupported Voice AI tool: ${toolName}`);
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

  // 1b. Live Realtime Tool Call Execution (e.g. get_room_rates during an active call)
  if (eventType === "tool_call") {
    const toolName = String((rawPayload as any).tool_name ?? (rawPayload as any).name ?? "").trim();
    let toolArgs: Record<string, unknown> = {};
    const rawArgs = (rawPayload as any).tool_args ?? (rawPayload as any).arguments;
    if (rawArgs && typeof rawArgs === "object") {
      toolArgs = rawArgs as Record<string, unknown>;
    } else if (typeof rawArgs === "string" && rawArgs.trim()) {
      try {
        toolArgs = JSON.parse(rawArgs);
      } catch {
        toolArgs = {};
      }
    }

    const { data: activeCall, error: activeCallErr } = await client
      .from("voice_calls")
      .select("id,property_id,status,ended_at")
      .eq("provider_key", effectiveProviderKey)
      .eq("provider_call_id", providerCallId)
      .maybeSingle();
    if (activeCallErr) throw activeCallErr;

    if (!activeCall || activeCall.ended_at || String(activeCall.status ?? "").toLowerCase() === "completed") {
      await client
        .from("voice_webhook_events")
        .update({
          property_id: activeCall?.property_id ?? null,
          processing_error: "call_not_active",
          processed_at: new Date().toISOString(),
        })
        .eq("id", webhookEventId);
      return {
        status: 403,
        body: { ok: false, action: "reject", code: "call_not_active" },
      };
    }

    try {
      const result = await executeLiveVoiceTool(activeCall.id, toolName, toolArgs, client);
      await client
        .from("voice_webhook_events")
        .update({
          property_id: activeCall.property_id,
          processed_at: new Date().toISOString(),
          processing_error: null,
        })
        .eq("id", webhookEventId);
      return {
        status: 200,
        body: {
          ok: true,
          action: "tool_result",
          call_id: activeCall.id,
          property_id: activeCall.property_id,
          tool_name: toolName,
          result,
        },
      };
    } catch (err: any) {
      const errMsg = String(err?.message || "tool_execution_failed").slice(0, 160);
      await client
        .from("voice_webhook_events")
        .update({
          property_id: activeCall.property_id,
          processing_error: errMsg,
          processed_at: new Date().toISOString(),
        })
        .eq("id", webhookEventId);
      return {
        status: 403,
        body: { ok: false, action: "reject", code: "tool_execution_failed", error: errMsg },
      };
    }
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
