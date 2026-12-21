import { z } from "zod";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { handleVoiceInboundWebhook } from "@/lib/voice-inbound-server";

export type VoiceServerContext = {
  supabase: import("@supabase/supabase-js").SupabaseClient<import("@/integrations/supabase/types").Database>;
  userId?: string;
};

export const DEFAULT_VOICE_READ_TOOLS = [
  "get_property_info",
  "get_room_types",
  "check_availability",
  "get_room_rates",
] as const;

export const CONFIGURABLE_VOICE_TOOLS = [
  ...DEFAULT_VOICE_READ_TOOLS,
  "search_booking",
  "get_transfer_target",
  "create_guest_service_request",
] as const;

export async function assertVoiceAdmin(context: VoiceServerContext): Promise<boolean> {
  const { data, error } = await context.supabase.rpc("is_admin");
  if (error) throw error;
  if (!data) throw new Error("Voice AI configuration is restricted to central administrators.");
  return true;
}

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
  context: VoiceServerContext;
}) {
  await assertVoiceAdmin(context);
  const { data: agent, error: agentError } = await context.supabase
    .from("voice_agents")
    .select("id,property_id")
    .eq("id", data.agent_id)
    .maybeSingle();
  if (agentError) throw agentError;
  if (!agent || agent.property_id !== data.property_id) {
    throw new Error("The agent does not belong to the selected property.");
  }
  const enabledTools = data.enabled_tools
    ? Array.from(new Set(data.enabled_tools))
    : data.enable_guest_service_requests
      ? [...DEFAULT_VOICE_READ_TOOLS, "create_guest_service_request"]
      : [...DEFAULT_VOICE_READ_TOOLS];
  const { data: config, error } = await context.supabase
    .from("voice_agent_configs")
    .insert({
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
    })
    .select("id,agent_id,property_id,version,enabled_tools")
    .single();
  if (error) throw error;
  const { error: activateError } = await context.supabase
    .from("voice_agents")
    .update({ active_config_id: config.id, updated_at: new Date().toISOString() })
    .eq("id", data.agent_id);
  if (activateError) throw activateError;
  return config;
}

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
  context: VoiceServerContext;
}) {
  await assertVoiceAdmin(context);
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

export const getVoiceCallDetailsInputSchema = z.object({ call_id: z.string().uuid() });

export async function executeGetVoiceCallDetails({
  data,
  context,
}: {
  data: z.infer<typeof getVoiceCallDetailsInputSchema>;
  context: VoiceServerContext;
}) {
  const { data: isAdmin, error: adminError } = await context.supabase.rpc("is_admin");
  if (adminError) throw adminError;
  const { data: assignedPropertyId } = await context.supabase.rpc("current_assigned_property_id");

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
