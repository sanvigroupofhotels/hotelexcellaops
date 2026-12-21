import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { loadBookingEngineAvailability } from "@/lib/booking-engine-availability-core";
import { normalizeVoiceDid, resolveVoiceRoute } from "@/lib/voice-routing";

type VoiceContext = { supabase: import("@supabase/supabase-js").SupabaseClient<import("@/integrations/supabase/types").Database> };

async function assertVoiceAdmin(context: VoiceContext): Promise<boolean> {
  const { data, error } = await context.supabase.rpc("is_admin");
  if (error) throw error;
  if (!data) throw new Error("Voice AI configuration is restricted to central administrators.");
  return true;
}

async function resolveTrustedVoiceRoute(supabase: any, rawDid: string) {
  const did = normalizeVoiceDid(rawDid);
  if (!did) return { ok: false as const, code: "invalid_did" as const };
  const { data: number, error: numberError } = await supabase
    .from("voice_phone_numbers")
    .select("id,property_id,agent_id,did_e164,provider_key,active")
    .eq("did_e164", did)
    .maybeSingle();
  if (numberError) throw numberError;
  if (!number) return { ok: false as const, code: "unmapped_number" as const };

  const [{ data: agent, error: agentError }, { data: property, error: propertyError }] = await Promise.all([
    supabase.from("voice_agents").select("id,property_id,name,enabled,active_config_id").eq("id", number.agent_id).maybeSingle(),
    supabase.from("properties").select("id,name,active").eq("id", number.property_id).maybeSingle(),
  ]);
  if (agentError) throw agentError;
  if (propertyError) throw propertyError;
  const { data: config, error: configError } = agent?.active_config_id
    ? await supabase.from("voice_agent_configs").select("id,property_id").eq("id", agent.active_config_id).maybeSingle()
    : { data: null, error: null };
  if (configError) throw configError;
  return resolveVoiceRoute({ number, agent, property, config });
}

const propertyInput = z.object({ property_id: z.string().optional() });

export const getVoiceAiOverview = createServerFn({ method: "GET" })
  .inputValidator((input) => propertyInput.parse(input ?? {}))
  .middleware([requireSupabaseAuth])
  .handler(async ({ data, context }) => {
    const { data: isAdmin, error: adminError } = await context.supabase.rpc("is_admin");
    if (adminError) throw adminError;
    const { data: assignedPropertyId } = await context.supabase.rpc("current_assigned_property_id");
    const propertyId = isAdmin ? data.property_id : assignedPropertyId;
    const scope = <T extends { eq: (column: string, value: string) => T }>(query: T) =>
      propertyId ? query.eq("property_id", propertyId) : query;

    const propertiesQuery = context.supabase.from("properties").select("id,name,active").eq("active", true).order("name");
    if (!isAdmin && assignedPropertyId) propertiesQuery.eq("id", assignedPropertyId);

    const [
      { data: properties, error: propertiesError },
      { data: agents, error: agentsError },
      { data: configs, error: configsError },
      { data: numbers, error: numbersError },
      { data: knowledge, error: knowledgeError },
      { data: contacts, error: contactsError },
      { data: calls, error: callsError },
    ] = await Promise.all([
      propertiesQuery,
      scope(context.supabase.from("voice_agents").select("id,property_id,name,persona,provider_key,enabled,active_config_id,created_at").order("created_at", { ascending: false })),
      scope(context.supabase.from("voice_agent_configs").select("id,agent_id,property_id,version,languages,fallback_language,voice,greeting,max_call_seconds,recording_enabled,outbound_enabled,created_at").order("created_at", { ascending: false })),
      scope(context.supabase.from("voice_phone_numbers").select("id,property_id,agent_id,did_e164,provider_key,active,provider_number_ref,created_at").order("created_at", { ascending: false })),
      scope(context.supabase.from("voice_knowledge_sources").select("id,property_id,title,content,language,version,status,verified_at,updated_at").order("updated_at", { ascending: false })),
      scope(context.supabase.from("voice_transfer_contacts").select("id,property_id,label,destination_e164,priority,active,is_fallback,updated_at").order("priority")),
      scope(context.supabase.from("voice_calls").select("id,property_id,agent_id,direction,status,caller_masked,detected_language,resolution,summary,started_at,ended_at,duration_seconds").order("started_at", { ascending: false }).limit(100)),
    ]);
    for (const error of [propertiesError, agentsError, configsError, numbersError, knowledgeError, contactsError, callsError]) {
      if (error) throw error;
    }
    return {
      canManage: Boolean(isAdmin),
      propertyId: propertyId ?? null,
      properties: properties ?? [],
      agents: agents ?? [],
      configs: configs ?? [],
      numbers: numbers ?? [],
      knowledge: knowledge ?? [],
      contacts: contacts ?? [],
      calls: calls ?? [],
    };
  });

export const saveVoiceAgent = createServerFn({ method: "POST" })
  .inputValidator((input) => z.object({
    id: z.string().uuid().optional(),
    property_id: z.string().min(1),
    name: z.string().trim().min(2).max(120),
    persona: z.string().trim().max(2000).default(""),
    provider_key: z.string().trim().min(2).max(60).default("unselected"),
    enabled: z.boolean().default(false),
  }).parse(input))
  .middleware([requireSupabaseAuth])
  .handler(async ({ data, context }) => {
    await assertVoiceAdmin(context);
    if (data.enabled) {
      const { data: existing } = await context.supabase.from("voice_agents").select("id,active_config_id").eq("id", data.id ?? "").maybeSingle();
      if (!existing?.active_config_id) throw new Error("Publish an agent configuration before enabling it.");
    }
    const payload = {
      property_id: data.property_id,
      name: data.name,
      persona: data.persona,
      provider_key: data.provider_key,
      enabled: data.enabled,
      updated_at: new Date().toISOString(),
    };
    const query = data.id
      ? context.supabase.from("voice_agents").update({ name: data.name, persona: data.persona, provider_key: data.provider_key, enabled: data.enabled, updated_at: payload.updated_at }).eq("id", data.id)
      : context.supabase.from("voice_agents").insert(payload);
    const { data: saved, error } = await query.select("id,property_id,name,enabled,active_config_id").single();
    if (error) throw error;
    return saved;
  });

const DEFAULT_VOICE_READ_TOOLS = [
  "get_property_info",
  "get_room_types",
  "check_availability",
  "get_room_rates",
] as const;

const CONFIGURABLE_VOICE_TOOLS = [
  ...DEFAULT_VOICE_READ_TOOLS,
  "search_booking",
  "get_transfer_target",
  "create_guest_service_request",
] as const;

export const saveVoiceAgentConfigInputSchema = z.object({
  agent_id: z.string().uuid(),
  property_id: z.string().min(1),
  version: z.number().int().min(1).max(10000),
  languages: z.array(z.string().trim().min(2).max(20)).min(1).max(12),
  fallback_language: z.string().trim().min(2).max(20),
  voice: z.string().trim().max(80).default(""),
  greeting: z.string().trim().max(2000).default(""),
  max_call_seconds: z.number().int().min(60).max(3600).default(900),
  enable_guest_service_requests: z.boolean().optional().default(false),
  enabled_tools: z.array(z.enum(CONFIGURABLE_VOICE_TOOLS)).optional(),
});

export async function executeSaveVoiceAgentConfig({
  data,
  context,
}: {
  data: z.infer<typeof saveVoiceAgentConfigInputSchema>;
  context: VoiceContext & { userId?: string };
}) {
  await assertVoiceAdmin(context);
  const { data: agent, error: agentError } = await context.supabase.from("voice_agents").select("id,property_id").eq("id", data.agent_id).maybeSingle();
  if (agentError) throw agentError;
  if (!agent || agent.property_id !== data.property_id) throw new Error("The agent does not belong to the selected property.");
  const enabledTools = data.enabled_tools
    ? Array.from(new Set(data.enabled_tools))
    : data.enable_guest_service_requests
      ? [...DEFAULT_VOICE_READ_TOOLS, "create_guest_service_request"]
      : [...DEFAULT_VOICE_READ_TOOLS];
  const { data: config, error } = await context.supabase.from("voice_agent_configs").insert({
    agent_id: data.agent_id,
    property_id: data.property_id,
    version: data.version,
    languages: data.languages,
    fallback_language: data.fallback_language,
    voice: data.voice,
    greeting: data.greeting,
    max_call_seconds: data.max_call_seconds,
    enabled_tools: enabledTools,
    booking_enabled: false,
    outbound_enabled: false,
    recording_enabled: false,
    created_by: context.userId,
  }).select("id,agent_id,property_id,version,enabled_tools").single();
  if (error) throw error;
  const { error: activateError } = await context.supabase.from("voice_agents").update({ active_config_id: config.id, updated_at: new Date().toISOString() }).eq("id", data.agent_id);
  if (activateError) throw activateError;
  return config;
}

export const saveVoiceAgentConfig = createServerFn({ method: "POST" })
  .inputValidator((input) => saveVoiceAgentConfigInputSchema.parse(input))
  .middleware([requireSupabaseAuth])
  .handler(async ({ data, context }) => executeSaveVoiceAgentConfig({ data, context }));

export const saveVoiceNumber = createServerFn({ method: "POST" })
  .inputValidator((input) => z.object({
    id: z.string().uuid().optional(),
    property_id: z.string().min(1),
    agent_id: z.string().uuid(),
    did_e164: z.string().trim().min(8).max(32),
    provider_key: z.string().trim().min(2).max(60),
    provider_number_ref: z.string().trim().max(160).default(""),
    active: z.boolean().default(false),
  }).parse(input))
  .middleware([requireSupabaseAuth])
  .handler(async ({ data, context }) => {
    await assertVoiceAdmin(context);
    const did = normalizeVoiceDid(data.did_e164);
    if (!did) throw new Error("Enter a full international number, for example +91 followed by the number.");
    const { data: agent, error: agentError } = await context.supabase.from("voice_agents").select("id,property_id,active_config_id").eq("id", data.agent_id).maybeSingle();
    if (agentError) throw agentError;
    if (!agent || agent.property_id !== data.property_id) throw new Error("The agent does not belong to the selected property.");
    if (data.active && !agent.active_config_id) throw new Error("Publish an agent configuration before activating its number.");
    const payload = {
      property_id: data.property_id,
      agent_id: data.agent_id,
      did_e164: did,
      provider_key: data.provider_key,
      provider_number_ref: data.provider_number_ref || null,
      active: data.active,
      routing_metadata: {},
      updated_at: new Date().toISOString(),
    };
    const query = data.id
      ? context.supabase.from("voice_phone_numbers").update(payload).eq("id", data.id)
      : context.supabase.from("voice_phone_numbers").insert(payload);
    const { data: saved, error } = await query.select("id,property_id,agent_id,did_e164,active").single();
    if (error) throw error;
    return saved;
  });

export const saveVoiceKnowledge = createServerFn({ method: "POST" })
  .inputValidator((input) => z.object({
    id: z.string().uuid().optional(),
    property_id: z.string().min(1),
    title: z.string().trim().min(2).max(200),
    content: z.string().trim().min(2).max(20000),
    language: z.string().trim().min(2).max(20).default("en-IN"),
    status: z.enum(["draft", "verified", "disabled"]).default("draft"),
  }).parse(input))
  .middleware([requireSupabaseAuth])
  .handler(async ({ data, context }) => {
    await assertVoiceAdmin(context);
    const verified = data.status === "verified";
    const payload = {
      property_id: data.property_id,
      source_type: "manual",
      title: data.title,
      content: data.content,
      language: data.language,
      status: data.status,
      verified_by: verified ? context.userId : null,
      verified_at: verified ? new Date().toISOString() : null,
      updated_at: new Date().toISOString(),
    };
    const query = data.id
      ? context.supabase.from("voice_knowledge_sources").update(payload).eq("id", data.id)
      : context.supabase.from("voice_knowledge_sources").insert({ ...payload, version: 1 });
    const { data: saved, error } = await query.select("id,property_id,title,status,version").single();
    if (error) throw error;
    return saved;
  });

export const saveVoiceTransferContact = createServerFn({ method: "POST" })
  .inputValidator((input) => z.object({
    id: z.string().uuid().optional(),
    property_id: z.string().min(1),
    label: z.string().trim().min(2).max(120),
    destination_e164: z.string().trim().min(8).max(32),
    priority: z.number().int().min(1).max(20).default(1),
    active: z.boolean().default(true),
    is_fallback: z.boolean().default(false),
  }).parse(input))
  .middleware([requireSupabaseAuth])
  .handler(async ({ data, context }) => {
    await assertVoiceAdmin(context);
    const destination = normalizeVoiceDid(data.destination_e164);
    if (!destination) throw new Error("Enter a full international transfer number.");
    const payload = {
      property_id: data.property_id,
      label: data.label,
      destination_e164: destination,
      priority: data.priority,
      active: data.active,
      is_fallback: data.is_fallback,
      business_hours: {},
      updated_at: new Date().toISOString(),
    };
    const query = data.id
      ? context.supabase.from("voice_transfer_contacts").update(payload).eq("id", data.id)
      : context.supabase.from("voice_transfer_contacts").insert(payload);
    const { data: saved, error } = await query.select("id,property_id,label,destination_e164,active").single();
    if (error) throw error;
    return saved;
  });

export const testVoiceRoute = createServerFn({ method: "POST" })
  .inputValidator((input) => z.object({ did_e164: z.string().trim().min(1).max(32) }).parse(input))
  .middleware([requireSupabaseAuth])
  .handler(async ({ data, context }) => {
    await assertVoiceAdmin(context);
    return resolveTrustedVoiceRoute(context.supabase, data.did_e164);
  });

export const getVoiceAvailabilityPreview = createServerFn({ method: "POST" })
  .inputValidator((input) => z.object({
    did_e164: z.string().trim().min(1).max(32),
    check_in: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    check_out: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  }).parse(input))
  .middleware([requireSupabaseAuth])
  .handler(async ({ data, context }) => {
    await assertVoiceAdmin(context);
    const resolved = await resolveTrustedVoiceRoute(context.supabase, data.did_e164);
    if (!resolved.ok) return resolved;
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const availability = await loadBookingEngineAvailability({
      check_in: data.check_in,
      check_out: data.check_out,
      guests: 2,
      property_id: resolved.route.propertyId,
    }, supabaseAdmin);
    return { ok: true as const, route: resolved.route, availability };
  });

export const simulateVoiceInboundCallInputSchema = z.object({
  did_e164: z.string().trim().min(1).max(32),
  from_phone: z.string().trim().max(32).optional(),
  provider_key: z.string().trim().min(1).max(32).default("exotel"),
});

export async function executeSimulateVoiceInboundCall({
  data,
  context,
}: {
  data: z.infer<typeof simulateVoiceInboundCallInputSchema>;
  context: VoiceContext;
}) {
  await assertVoiceAdmin(context);
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { handleVoiceInboundWebhook } = await import("@/lib/voice-inbound-server");
  const providerCallId = `sim_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const webhookRes = await handleVoiceInboundWebhook(
    {
      provider_key: data.provider_key,
      provider_call_id: providerCallId,
      event_type: "call_initiated",
      To: data.did_e164,
      From: data.from_phone || "+919800000000",
      simulation: true,
    },
    supabaseAdmin,
    { isSimulation: true },
  );
  const body = (webhookRes as { body?: Record<string, any> }).body ?? {};
  if (!body.ok) {
    return {
      ok: false as const,
      callId: null,
      route: null,
      code: (body.code as string | undefined) ?? "unmapped_number",
      providerCallId,
    };
  }
  const [{ data: prop }, { data: agent }] = await Promise.all([
    supabaseAdmin.from("properties").select("name").eq("id", body.property_id).maybeSingle(),
    supabaseAdmin.from("voice_agents").select("name").eq("id", body.agent_id).maybeSingle(),
  ]);
  return {
    ok: true as const,
    callId: (body.call_id as string) ?? null,
    route: {
      propertyId: body.property_id as string,
      propertyName: prop?.name ?? (body.property_id as string),
      agentName: agent?.name ?? "AI Reception",
      did: body.did as string,
      configId: body.config_id as string,
    },
    code: null,
    providerCallId,
  };
}

export const simulateVoiceInboundCall = createServerFn({ method: "POST" })
  .inputValidator((input) => simulateVoiceInboundCallInputSchema.parse(input))
  .middleware([requireSupabaseAuth])
  .handler(async ({ data, context }) => executeSimulateVoiceInboundCall({ data, context }));

export const executeVoiceToolSimulation = createServerFn({ method: "POST" })
  .inputValidator((input) =>
    z.object({
      callSessionId: z.string().uuid(),
      toolName: z.enum([
        "get_property_info",
        "get_room_types",
        "check_availability",
        "get_transfer_target",
        "search_booking",
        "create_guest_service_request",
      ]),
      toolArgs: z.record(z.string(), z.unknown()).optional(),
    }).parse(input),
  )
  .middleware([requireSupabaseAuth])
  .handler(async ({ data, context }) => {
    await assertVoiceAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const {
      voiceToolGetPropertyInfo,
      voiceToolGetRoomTypes,
      voiceToolCheckAvailabilityAndRates,
      voiceToolGetTransferTarget,
      voiceToolSearchGuestBooking,
      voiceToolCreateGuestServiceRequest,
    } = await import("@/lib/voice-ai-tools");
    const args = data.toolArgs ?? {};

    let result: any;
    if (data.toolName === "get_property_info") {
      result = await voiceToolGetPropertyInfo(data.callSessionId, supabaseAdmin);
    } else if (data.toolName === "get_room_types") {
      result = await voiceToolGetRoomTypes(data.callSessionId, supabaseAdmin);
    } else if (data.toolName === "check_availability") {
      result = await voiceToolCheckAvailabilityAndRates(
        data.callSessionId,
        {
          checkIn: String(args.checkIn ?? ""),
          checkOut: String(args.checkOut ?? ""),
          adults: args.guests != null ? Number(args.guests) : 2,
        },
        supabaseAdmin,
      );
    } else if (data.toolName === "get_transfer_target") {
      result = await voiceToolGetTransferTarget(
        data.callSessionId,
        { department: args.department ? String(args.department) : undefined },
        supabaseAdmin,
      );
    } else if (data.toolName === "search_booking") {
      result = await voiceToolSearchGuestBooking(
        data.callSessionId,
        {
          bookingRef: args.bookingRef ? String(args.bookingRef) : undefined,
          guestPhone: args.guestPhone ? String(args.guestPhone) : undefined,
          checkInDate: args.checkInDate ? String(args.checkInDate) : undefined,
        },
        supabaseAdmin,
      );
    } else {
      result = await voiceToolCreateGuestServiceRequest(
        data.callSessionId,
        {
          roomNumber: String(args.roomNumber ?? ""),
          guestPhone: args.guestPhone ? String(args.guestPhone) : undefined,
          bookingRef: args.bookingRef ? String(args.bookingRef) : undefined,
          itemKey: String(args.itemKey ?? ""),
          quantity: args.quantity != null ? Number(args.quantity) : 1,
          notes: args.notes ? String(args.notes) : undefined,
          priority:
            args.priority === "urgent" || args.priority === "high" ? args.priority : "normal",
          idempotencyKey: args.idempotencyKey ? String(args.idempotencyKey) : undefined,
        },
        supabaseAdmin,
        { dryRun: true },
      );
    }

    const { data: callRow } = await supabaseAdmin
      .from("voice_calls")
      .select("property_id")
      .eq("id", data.callSessionId)
      .maybeSingle();
    if (callRow?.property_id) {
      await supabaseAdmin.from("voice_actions").insert({
        call_id: data.callSessionId,
        property_id: callRow.property_id,
        action_type: data.toolName,
        status: "simulated",
        idempotency_key: `sim_${data.callSessionId}_${data.toolName}_${Date.now()}`,
      });
    }

    return { ok: true as const, toolName: data.toolName, result };
  });

export const endVoiceCallSimulation = createServerFn({ method: "POST" })
  .inputValidator((input) =>
    z.object({
      provider_call_id: z.string().trim().min(1),
      did_e164: z.string().trim().min(1).max(32),
      from_phone: z.string().trim().max(32).optional(),
      provider_key: z.string().trim().min(1).max(32).default("exotel"),
      duration_seconds: z.number().int().min(0).max(86400).default(45),
    }).parse(input),
  )
  .middleware([requireSupabaseAuth])
  .handler(async ({ data, context }) => {
    await assertVoiceAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { handleVoiceInboundWebhook } = await import("@/lib/voice-inbound-server");
    return handleVoiceInboundWebhook(
      {
        provider_key: data.provider_key,
        provider_call_id: data.provider_call_id,
        event_type: "call_completed",
        To: data.did_e164,
        From: data.from_phone || "+919800000000",
        duration_seconds: data.duration_seconds,
        resolution: "simulated_completed",
        simulation: true,
      },
      supabaseAdmin,
      { isSimulation: true },
    );
  });

export const getVoiceCallDetailsInputSchema = z.object({ call_id: z.string().uuid() });

export async function executeGetVoiceCallDetails({
  data,
  context,
}: {
  data: z.infer<typeof getVoiceCallDetailsInputSchema>;
  context: VoiceContext;
}) {
  const { data: isAdmin, error: adminError } = await context.supabase.rpc("is_admin");
  if (adminError) throw adminError;
  const { data: assignedPropertyId } = await context.supabase.rpc("current_assigned_property_id");
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

  const { data: call, error: callError } = await supabaseAdmin
    .from("voice_calls")
    .select("*")
    .eq("id", data.call_id)
    .maybeSingle();
  if (callError) throw callError;
  if (!call) throw new Error("Voice call not found.");

  if (!isAdmin && (!assignedPropertyId || call.property_id !== assignedPropertyId)) {
    throw new Error("You do not have access to this property's voice call details.");
  }

  const [
    { data: prop },
    { data: agent },
    { data: transferLogs, error: transferError },
    { data: actions, error: actionsError },
  ] = await Promise.all([
    supabaseAdmin.from("properties").select("id,name").eq("id", call.property_id).maybeSingle(),
    call.agent_id
      ? supabaseAdmin.from("voice_agents").select("id,name").eq("id", call.agent_id).maybeSingle()
      : Promise.resolve({ data: null }),
    supabaseAdmin
      .from("voice_transfer_logs")
      .select("*")
      .eq("call_id", data.call_id)
      .order("created_at", { ascending: true }),
    supabaseAdmin
      .from("voice_actions")
      .select("*")
      .eq("call_id", data.call_id)
      .order("created_at", { ascending: true }),
  ]);
  if (transferError) throw transferError;
  if (actionsError) throw actionsError;

  return {
    call,
    propertyName: prop?.name ?? call.property_id,
    agentName: agent?.name ?? null,
    transferLogs: transferLogs ?? [],
    actions: actions ?? [],
  };
}

export const getVoiceCallDetails = createServerFn({ method: "GET" })
  .inputValidator((input) => getVoiceCallDetailsInputSchema.parse(input))
  .middleware([requireSupabaseAuth])
  .handler(async ({ data, context }) => executeGetVoiceCallDetails({ data, context }));
