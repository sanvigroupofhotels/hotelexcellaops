import { describe, expect, it, vi } from "vitest";
import { handleVoiceInboundGet, handleVoiceInboundPost } from "@/routes/api/public/voice-inbound";
import { normalizeNativeVoicePayload } from "@/lib/voice-inbound-server";
import { voiceToolGetRoomRates } from "@/lib/voice-ai-tools";

describe("PR D — Voice AI Native Webhooks & get_room_rates Tool", () => {
  it("normalizes OpenAI SIP realtime.call.incoming and Exotel native payloads", () => {
    const oai = normalizeNativeVoicePayload(
      {
        id: "evt_oai_1",
        type: "realtime.call.incoming",
        data: {
          call_id: "rtc_call_99",
          sip_headers: [
            { name: "To", value: "<sip:+918912345678@sip.openai.com>" },
            { name: "From", value: "<sip:+919876543210@pstn.example>" },
          ],
        },
      },
      "openai_sip",
    );
    expect(oai.provider_key).toBe("openai_sip");
    expect(oai.provider_event_id).toBe("evt_oai_1");
    expect(oai.provider_call_id).toBe("rtc_call_99");
    expect(oai.to_number).toBe("+918912345678");
    expect(oai.To).toBe("+918912345678");
    expect(oai.to).toBe("+918912345678");
    expect(oai.from_number).toBe("+919876543210");
    expect(oai.From).toBe("+919876543210");
    expect(oai.from).toBe("+919876543210");

    const exotel = normalizeNativeVoicePayload(
      {
        CallSid: "exo_sid_1",
        CallTo: "08912345678",
        CallFrom: "09876543210",
        Status: "completed",
      },
      "exotel",
    );
    expect(exotel.provider_key).toBe("exotel");
    expect(exotel.To).toBe("08912345678");
    expect(exotel.From).toBe("09876543210");
    expect(exotel.event_type).toBe("call_completed");
    expect(exotel.provider_event_id).toBe("exotel:exo_sid_1:call_completed");
  });

  it("calls OpenAI Realtime accept endpoint for authenticated realtime.call.incoming when action is accept", async () => {
    const { createHmac } = await import("node:crypto");
    const rawSec = Buffer.from("openai-test-secret", "utf8").toString("base64");
    const ts = String(Math.floor(Date.now() / 1000));
    const msgId = "msg_oai_accept_1";
    const body = JSON.stringify({
      id: "evt_oai_accept_1",
      type: "realtime.call.incoming",
      data: {
        call_id: "rtc_call_accept_1",
        sip_headers: [
          { name: "To", value: "<sip:+918912345678@sip.openai.com>" },
          { name: "From", value: "<sip:+919876543210@pstn.example>" },
        ],
      },
    });
    const sig = createHmac("sha256", Buffer.from(rawSec, "base64"))
      .update(`${msgId}.${ts}.${body}`, "utf8")
      .digest("base64");
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const handleWebhook = vi.fn(async () => ({
      status: 200,
      body: { ok: true, action: "accept", greeting: "Welcome to Hotel Excella" },
    }));

    const res = await handleVoiceInboundPost(
      new Request("https://ops.hotelexcella.in/api/public/voice-inbound", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "webhook-id": msgId,
          "webhook-timestamp": ts,
          "webhook-signature": `v1,${sig}`,
        },
        body,
      }),
      {
        handleWebhook,
        env: { openaiSecrets: `whsec_${rawSec}`, openaiApiKey: "sk-test-123" },
        fetchFn: fetchFn as any,
      },
    );
    expect(res.status).toBe(200);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(String((fetchFn.mock.calls[0] as any[])[0])).toContain(
      "/v1/realtime/calls/rtc_call_accept_1/accept",
    );
  });

  it("accepts authenticated Exotel GET and form-urlencoded POST callbacks and rejects unauthenticated requests", async () => {
    const handleWebhook = vi.fn(async () => ({ status: 200, body: { ok: true, action: "answer" } }));

    const unauthGet = await handleVoiceInboundGet(
      new Request("https://ops.hotelexcella.in/api/public/voice-inbound?CallSid=exo1"),
      { handleWebhook, env: { exotelCallbackTokens: "tok_secret_1" } },
    );
    expect(unauthGet.status).toBe(401);
    expect(handleWebhook).not.toHaveBeenCalled();

    const authGet = await handleVoiceInboundGet(
      new Request("https://ops.hotelexcella.in/api/public/voice-inbound?CallSid=exo1&To=%2B918912345678", {
        headers: { "x-voice-callback-token": "tok_secret_1" },
      }),
      { handleWebhook, env: { exotelCallbackTokens: "tok_secret_1" } },
    );
    expect(authGet.status).toBe(200);
    expect(handleWebhook).toHaveBeenCalledTimes(1);

    const formPost = await handleVoiceInboundPost(
      new Request("https://ops.hotelexcella.in/api/public/voice-inbound", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "x-voice-callback-token": "tok_secret_1",
        },
        body: "CallSid=exo2&From=%2B919876543210&To=%2B918912345678",
      }),
      { handleWebhook, env: { exotelCallbackTokens: "tok_secret_1" } },
    );
    expect(formPost.status).toBe(200);
    expect(handleWebhook).toHaveBeenCalledTimes(2);
  });

  it("executes voiceToolGetRoomRates scoped to session.property_id and enforces enabled_tools", async () => {
    const db: any = {
      from: (table: string) => {
        const chain: any = {
          select: () => chain,
          eq: () => chain,
          order: async () => ({
            data: [{ room_type: "Deluxe Room", default_rate: 3000, weekday_rate: 2800, weekend_rate: 3400 }],
            error: null,
          }),
          maybeSingle: async () => {
            if (table === "voice_calls") {
              return {
                data: {
                  id: "call-1",
                  property_id: "hotel-excella",
                  agent_id: "agent-1",
                  config_id: "cfg-1",
                  status: "in_progress",
                  ended_at: null,
                },
                error: null,
              };
            }
            if (table === "voice_agents") {
              return { data: { id: "agent-1", property_id: "hotel-excella", enabled: true, active_config_id: "cfg-1" }, error: null };
            }
            if (table === "voice_agent_configs") {
              return {
                data: {
                  id: "cfg-1",
                  property_id: "hotel-excella",
                  agent_id: "agent-1",
                  enabled_tools: ["get_room_rates"],
                },
                error: null,
              };
            }
            return { data: null, error: null };
          },
        };
        return chain;
      },
    };

    const res = await voiceToolGetRoomRates("call-1", db);
    expect(res.propertyId).toBe("hotel-excella");
    expect(res.roomRates[0]).toMatchObject({ roomType: "Deluxe Room", defaultRate: 3000 });
  });
});
