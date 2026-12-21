import { describe, expect, it } from "vitest";
import { maskVoicePhone, normalizeVoiceDid, resolveVoiceRoute } from "@/lib/voice-routing";

const number = {
  id: "number-1",
  property_id: "hotel-excella",
  agent_id: "agent-1",
  did_e164: "+919900000001",
  provider_key: "test",
  active: true,
};
const agent = {
  id: "agent-1",
  property_id: "hotel-excella",
  name: "Excella Reception",
  enabled: true,
  active_config_id: "config-1",
};
const property = { id: "hotel-excella", name: "Hotel Excella", active: true };
const config = { id: "config-1", property_id: "hotel-excella" };

describe("Voice AI trusted DID routing", () => {
  it("normalizes E.164 input and rejects unsafe identifiers", () => {
    expect(normalizeVoiceDid("+91 99000 00001")).toBe("+919900000001");
    expect(normalizeVoiceDid("9900000001")).toBeNull();
    expect(normalizeVoiceDid("+91 CALL ME")).toBeNull();
    expect(maskVoicePhone("+91 99000 00001")).toBe("+91••••0001");
  });

  it("fails closed for unmapped and disabled numbers", () => {
    expect(resolveVoiceRoute({ number: null, agent, property, config })).toEqual({ ok: false, code: "unmapped_number" });
    expect(resolveVoiceRoute({ number: { ...number, active: false }, agent, property, config })).toEqual({ ok: false, code: "number_disabled" });
  });

  it("rejects cross-property and cross-agent scope mismatches", () => {
    expect(resolveVoiceRoute({
      number: { ...number, property_id: "hotel-the-sunrise-inn" },
      agent,
      property,
      config,
    })).toEqual({ ok: false, code: "scope_mismatch" });
  });

  it("requires an enabled agent and its active configuration", () => {
    expect(resolveVoiceRoute({ number, agent: { ...agent, enabled: false }, property, config })).toEqual({ ok: false, code: "agent_disabled" });
    expect(resolveVoiceRoute({ number, agent, property, config: null })).toEqual({ ok: false, code: "config_missing" });
  });

  it("returns only the DID-resolved property, agent, and configuration", () => {
    const result = resolveVoiceRoute({ number, agent, property, config });
    expect(result).toEqual({
      ok: true,
      route: {
        propertyId: "hotel-excella",
        propertyName: "Hotel Excella",
        agentId: "agent-1",
        agentName: "Excella Reception",
        configId: "config-1",
        numberId: "number-1",
        providerKey: "test",
        did: "+919900000001",
      },
    });
  });
});
