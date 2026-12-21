export type VoiceRouteFailureCode =
  | "invalid_did"
  | "unmapped_number"
  | "number_disabled"
  | "agent_missing"
  | "agent_disabled"
  | "property_disabled"
  | "config_missing"
  | "scope_mismatch";

export interface VoiceNumberRouteRecord {
  id: string;
  property_id: string;
  agent_id: string;
  did_e164: string;
  provider_key: string;
  active: boolean;
}

export interface VoiceAgentRouteRecord {
  id: string;
  property_id: string;
  name: string;
  enabled: boolean;
  active_config_id: string | null;
}

export interface VoicePropertyRouteRecord {
  id: string;
  name: string;
  active: boolean;
}

export interface VoiceConfigRouteRecord {
  id: string;
  property_id: string;
}

export interface TrustedVoiceRoute {
  propertyId: string;
  propertyName: string;
  agentId: string;
  agentName: string;
  configId: string;
  numberId: string;
  providerKey: string;
  did: string;
}

export type VoiceRouteResolution =
  | { ok: true; route: TrustedVoiceRoute }
  | { ok: false; code: VoiceRouteFailureCode };

export function normalizeVoiceDid(raw: string): string | null {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return null;
  const hasPlus = trimmed.startsWith("+");
  const digits = trimmed.replace(/\D/g, "");
  if (!hasPlus || !/^[1-9]\d{7,14}$/.test(digits)) return null;
  return `+${digits}`;
}

export function maskVoicePhone(raw: string | null | undefined): string {
  const did = normalizeVoiceDid(String(raw ?? ""));
  if (!did) return "Unavailable";
  return `${did.slice(0, 3)}••••${did.slice(-4)}`;
}

/** Resolve only from provider-mapped records; never defaults to a property. */
export function resolveVoiceRoute(input: {
  number: VoiceNumberRouteRecord | null;
  agent: VoiceAgentRouteRecord | null;
  property: VoicePropertyRouteRecord | null;
  config: VoiceConfigRouteRecord | null;
}): VoiceRouteResolution {
  const { number, agent, property, config } = input;
  if (!number) return { ok: false, code: "unmapped_number" };
  const did = normalizeVoiceDid(number.did_e164);
  if (!did) return { ok: false, code: "invalid_did" };
  if (!number.active) return { ok: false, code: "number_disabled" };
  if (!agent) return { ok: false, code: "agent_missing" };
  if (
    number.property_id !== agent.property_id ||
    number.agent_id !== agent.id ||
    property?.id !== number.property_id ||
    (config && config.property_id !== number.property_id)
  ) {
    return { ok: false, code: "scope_mismatch" };
  }
  if (!property?.active) return { ok: false, code: "property_disabled" };
  if (!agent.enabled) return { ok: false, code: "agent_disabled" };
  if (!agent.active_config_id || !config || config.id !== agent.active_config_id) {
    return { ok: false, code: "config_missing" };
  }
  return {
    ok: true,
    route: {
      propertyId: property.id,
      propertyName: property.name,
      agentId: agent.id,
      agentName: agent.name,
      configId: config.id,
      numberId: number.id,
      providerKey: number.provider_key,
      did,
    },
  };
}
