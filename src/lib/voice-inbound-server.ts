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

export async function handleVoiceInboundWebhook(rawPayload: VoiceInboundPayload, db?: any) {
  const client = db ?? (await import("@/integrations/supabase/client.server")).supabaseAdmin;

  const providerKey = String(rawPayload.provider_key || "generic").trim().toLowerCase();
  const eventType = String(rawPayload.event_type || "call_initiated").trim().toLowerCase();
  const providerCallId = String(
    rawPayload.provider_call_id || rawPayload.CallSid || rawPayload.call_id || "",
  ).trim();
  const providerEventId = String(
    rawPayload.provider_event_id || (providerCallId ? `${providerCallId}:${eventType}` : ""),
  ).trim();

  if (!providerEventId || !providerCallId) {
    return {
      status: 400,
      body: { ok: false, action: "reject", code: "missing_call_identifiers" },
    };
  }

  // 1. Atomic Event Deduplication via voice_webhook_events UNIQUE(provider_key, provider_event_id)
  const { data: insertedEvent, error: evtErr } = await client
    .from("voice_webhook_events")
    .insert({
      provider_key: providerKey,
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
        .select("id,property_id")
        .eq("provider_key", providerKey)
        .eq("provider_event_id", providerEventId)
        .maybeSingle();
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
    throw evtErr;
  }
  const webhookEventId = insertedEvent.id;

  // 2. Call Status / Teardown Events
  if (eventType === "call_completed" || eventType === "hangup" || eventType === "completed") {
    const durationRaw = Number(rawPayload.duration_seconds ?? rawPayload.duration);
    const durationSeconds = Number.isFinite(durationRaw) && durationRaw >= 0 ? Math.round(durationRaw) : null;
    const { data: updatedCall } = await client
      .from("voice_calls")
      .update({
        ended_at: new Date().toISOString(),
        status: "completed",
        duration_seconds: durationSeconds,
        resolution: rawPayload.resolution ?? "normal_hangup",
        updated_at: new Date().toISOString(),
      })
      .eq("provider_key", providerKey)
      .eq("provider_call_id", providerCallId)
      .select("id,property_id")
      .maybeSingle();

    await client
      .from("voice_webhook_events")
      .update({
        property_id: updatedCall?.property_id ?? null,
        processed_at: new Date().toISOString(),
      })
      .eq("id", webhookEventId);

    return {
      status: 200,
      body: {
        ok: true,
        action: "completed",
        call_id: updatedCall?.id ?? null,
        property_id: updatedCall?.property_id ?? null,
      },
    };
  }

  // 3. Inbound Call DID Resolution (fail-closed)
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
    String(number.provider_key ?? "").trim().toLowerCase() !== providerKey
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
        .select("id,property_id")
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
  const { data: createdCall, error: callErr } = await client
    .from("voice_calls")
    .insert({
      property_id: resolved.route.propertyId,
      agent_id: resolved.route.agentId,
      config_id: resolved.route.configId,
      number_id: resolved.route.numberId,
      provider_key: providerKey,
      provider_call_id: providerCallId,
      direction: "inbound",
      status: "initiated",
      caller_masked: callerMasked,
      started_at: new Date().toISOString(),
    })
    .select("id,property_id,agent_id,config_id,status,caller_masked")
    .single();
  if (callErr) throw callErr;

  await client
    .from("voice_webhook_events")
    .update({
      property_id: resolved.route.propertyId,
      processed_at: new Date().toISOString(),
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
    },
  };
}
