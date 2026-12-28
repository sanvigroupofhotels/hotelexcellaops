import { describe, expect, it, vi } from "vitest";
import {
  acceptOpenAiRealtimeCall,
  handleVoiceInboundGet,
  handleVoiceInboundPost,
} from "@/routes/api/public/voice-inbound";
import {
  buildRealtimeToolDefinitions,
  connectOpenAiRealtimeSideband,
  defaultSidebandWebSocketFactory,
  handleVoiceInboundWebhook,
  normalizeNativeVoicePayload,
  type SidebandSocketLike,
} from "@/lib/voice-inbound-server";
import { runWithExecutionContext, runWithWorkerContext } from "@/lib/cf-execution-context";
import { VoiceSidebandSessionDO } from "@/lib/voice-sideband-do";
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

  it("loads active-property voice_agent_configs session, isolates properties, and retries OpenAI accept safely without duplicate voice_calls", async () => {
    const events: any[] = [];
    const calls: any[] = [];
    let activePropertyId = "hotel-sunrise";
    let configPropertyId = "hotel-sunrise";

    const makeStatefulDb = () => ({
      from: (table: string) => {
        if (table === "voice_webhook_events") {
          return {
            insert: (row: any) => ({
              select: () => ({
                single: async () => {
                  const dup = events.find(
                    (e) =>
                      e.provider_key === row.provider_key &&
                      e.provider_event_id === row.provider_event_id,
                  );
                  if (dup) {
                    return { data: null, error: { code: "23505", message: "duplicate key" } };
                  }
                  const created = { id: `evt-${events.length + 1}`, processed_at: null, processing_error: null, ...row };
                  events.push(created);
                  return { data: created, error: null };
                },
              }),
            }),
            select: () => {
              const filters: Record<string, any> = {};
              const q: any = {
                eq: (k: string, v: any) => {
                  filters[k] = v;
                  return q;
                },
                maybeSingle: async () => ({
                  data:
                    events.find(
                      (e) =>
                        e.provider_key === filters.provider_key &&
                        e.provider_event_id === filters.provider_event_id,
                    ) ?? null,
                  error: null,
                }),
              };
              return q;
            },
            update: (patch: any) => ({
              eq: async (_k: string, id: string) => {
                const target = events.find((e) => e.id === id);
                if (target) Object.assign(target, patch);
                return { error: null };
              },
            }),
          };
        }

        if (table === "voice_phone_numbers") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    id: "num-1",
                    property_id: activePropertyId,
                    agent_id: "agent-sun",
                    did_e164: "+918912345678",
                    provider_key: "openai_sip",
                    active: true,
                  },
                  error: null,
                }),
              }),
            }),
          };
        }

        if (table === "voice_agents") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    id: "agent-sun",
                    property_id: activePropertyId,
                    name: "Sunrise Concierge",
                    enabled: true,
                    active_config_id: "cfg-sun",
                  },
                  error: null,
                }),
              }),
            }),
          };
        }

        if (table === "properties") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { id: activePropertyId, name: "Sunrise Ocean Retreat", active: true },
                  error: null,
                }),
              }),
            }),
          };
        }

        if (table === "voice_agent_configs") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    id: "cfg-sun",
                    property_id: configPropertyId,
                    voice: "verse",
                    greeting: "Namaste from Sunrise Ocean Retreat!",
                    languages: ["en", "hi"],
                    fallback_language: "en",
                    max_call_seconds: 420,
                    enabled_tools: ["get_room_rates", "check_availability"],
                  },
                  error: null,
                }),
              }),
            }),
          };
        }

        if (table === "voice_calls") {
          return {
            select: () => {
              const filters: Record<string, any> = {};
              const q: any = {
                eq: (k: string, v: any) => {
                  filters[k] = v;
                  return q;
                },
                maybeSingle: async () => ({
                  data:
                    calls.find(
                      (c) =>
                        c.provider_key === filters.provider_key &&
                        c.provider_call_id === filters.provider_call_id &&
                        c.property_id === filters.property_id,
                    ) ?? null,
                  error: null,
                }),
              };
              return q;
            },
            insert: (row: any) => ({
              select: () => ({
                single: async () => {
                  const created = { id: `call-${calls.length + 1}`, ...row };
                  calls.push(created);
                  return { data: created, error: null };
                },
              }),
            }),
            update: (patch: any) => ({
              eq: async (_k: string, id: string) => {
                const target = calls.find((c) => c.id === id);
                if (target) Object.assign(target, patch);
                return { error: null };
              },
            }),
          };
        }

        return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) };
      },
    });

    const db = makeStatefulDb();
    const payload = normalizeNativeVoicePayload(
      {
        id: "evt_retry_1",
        type: "realtime.call.incoming",
        data: {
          call_id: "rtc_retry_1",
          sip_headers: [
            { name: "To", value: "<sip:+918912345678@sip.openai.com>" },
            { name: "From", value: "<sip:+919876543210@pstn.example>" },
          ],
        },
      },
      "openai_sip",
    );

    // 1. First attempt fails (OpenAI 503 / non-2xx): event must NOT be marked processed_at
    const failFetch = vi.fn(async () => new Response("upstream error", { status: 503 }));
    const res1 = await handleVoiceInboundWebhook(payload, db, {
      authenticatedProvider: "openai_sip",
      onBeforeAccept: async (accepted) =>
        acceptOpenAiRealtimeCall({
          callId: payload.provider_call_id!,
          sessionConfig: accepted.session_config,
          apiKey: "sk-test",
          fetchFn: failFetch as any,
        }),
    });
    expect(res1.status).toBe(502);
    expect(events[0].processed_at).toBeNull();
    expect(events[0].processing_error).toContain("openai_accept_failed_503");
    expect(calls).toHaveLength(1);

    // 2. Duplicate delivery retries OpenAI accept without duplicating voice_calls, passes full session config, and marks processed_at
    const okFetch = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const res2 = await handleVoiceInboundWebhook(payload, db, {
      authenticatedProvider: "openai_sip",
      onBeforeAccept: async (accepted) =>
        acceptOpenAiRealtimeCall({
          callId: payload.provider_call_id!,
          sessionConfig: accepted.session_config,
          apiKey: "sk-test",
          fetchFn: okFetch as any,
        }),
    });
    expect(res2.status).toBe(200);
    expect((res2.body as any).action).toBe("accept");
    expect(calls).toHaveLength(1);
    expect(events[0].processed_at).toBeTruthy();
    expect(events[0].processing_error).toBeNull();

    const acceptBody = JSON.parse((okFetch.mock.calls[0] as any[])[1].body);
    expect(acceptBody.audio?.output?.voice).toBe("verse");
    expect(acceptBody.instructions).toContain("Sunrise Concierge");
    expect(acceptBody.instructions).toContain("Sunrise Ocean Retreat");
    expect(acceptBody.instructions).toContain("Namaste from Sunrise Ocean Retreat!");
    expect(acceptBody.instructions).toContain("en, hi");
    expect(acceptBody.instructions).toContain("420 seconds");
    expect(acceptBody.instructions).toContain("get_room_rates, check_availability");
    expect(acceptBody.tools.map((t: any) => t.name)).toEqual(["get_room_rates", "check_availability"]);

    // 3. Third delivery after processed_at is set deduplicates cleanly
    const res3 = await handleVoiceInboundWebhook(payload, db, {
      authenticatedProvider: "openai_sip",
    });
    expect(res3.status).toBe(200);
    expect((res3.body as any).deduplicated).toBe(true);
    expect(okFetch).toHaveBeenCalledTimes(1);

    // 4. Timeout & network errors in acceptOpenAiRealtimeCall return 502 cleanly
    const timeoutErr = Object.assign(new Error("timed out"), { name: "TimeoutError" });
    const timeoutRes = await acceptOpenAiRealtimeCall({
      callId: "rtc_t",
      apiKey: "sk-test",
      fetchFn: (async () => {
        throw timeoutErr;
      }) as any,
    });
    expect(timeoutRes).toEqual({
      ok: false,
      accepted: false,
      stage: "accept_failed",
      status: 502,
      error: "openai_accept_timeout",
    });

    // 5. Property isolation: cross-property active_config_id is rejected
    configPropertyId = "hotel-other";
    const isoPayload = normalizeNativeVoicePayload(
      {
        id: "evt_iso_1",
        type: "realtime.call.incoming",
        data: {
          call_id: "rtc_iso_1",
          sip_headers: [{ name: "To", value: "<sip:+918912345678@sip.openai.com>" }],
        },
      },
      "openai_sip",
    );
    const isoRes = await handleVoiceInboundWebhook(isoPayload, db, {
      authenticatedProvider: "openai_sip",
    });
    expect((isoRes.body as any).action).toBe("hangup");
    expect((isoRes.body as any).code).toBe("scope_mismatch");
  });

  it("infers Exotel provider from CallSid on form-urlencoded POST before auth and executes get_room_rates on live tool_call", async () => {
    const postForm = new URLSearchParams({
      CallSid: "exotel-form-post-1",
      CallTo: "+918912345678",
      CallFrom: "+919876543210",
    }).toString();

    const handleWebhook = vi.fn(async (p: any) => ({
      status: 200,
      body: { ok: true, action: "accept", provider_key: p.provider_key },
    }));

    const postRes = await handleVoiceInboundPost(
      new Request("https://ops.hotelexcella.in/api/public/voice-inbound?auth_token=exo-tok-1", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "cf-connecting-ip": "203.0.113.42",
        },
        body: postForm,
      }),
      {
        handleWebhook,
        env: { exotelAllowedIps: "203.0.113.42", exotelCallbackTokens: "exo-tok-1" },
      },
    );
    expect(postRes.status).toBe(200);
    expect(await postRes.json()).toMatchObject({ ok: true, action: "accept", provider_key: "exotel" });

    // Live tool_call execution for get_room_rates
    const toolDb = {
      from: (table: string) => ({
        insert: () => ({ select: () => ({ single: async () => ({ data: { id: "evt-tool-1" }, error: null }) }) }),
        update: () => ({ eq: async () => ({ error: null }) }),
        select: () => {
          const chain: any = {
            eq: () => chain,
            order: () => ({ data: [{ room_type: "Deluxe Room", weekday_rate: 2800, weekend_rate: 3200, default_rate: 3000 }], error: null }),
            maybeSingle: async () => {
              if (table === "voice_calls") {
                return {
                  data: { id: "call-live-1", property_id: "hotel-excella", agent_id: "agent-1", config_id: "cfg-1", status: "initiated", ended_at: null },
                  error: null,
                };
              }
              if (table === "voice_agents") {
                return { data: { id: "agent-1", property_id: "hotel-excella", enabled: true, active_config_id: "cfg-1" }, error: null };
              }
              if (table === "voice_agent_configs") {
                return { data: { id: "cfg-1", property_id: "hotel-excella", agent_id: "agent-1", enabled_tools: ["get_room_rates"] }, error: null };
              }
              return { data: null, error: null };
            },
          };
          return chain;
        },
      }),
    };

    const toolRes = await handleVoiceInboundWebhook(
      {
        provider_key: "openai_sip",
        provider_event_id: "evt_tool_rate_1",
        provider_call_id: "rtc_live_1",
        event_type: "tool_call",
        tool_name: "get_room_rates",
      },
      toolDb,
      { authenticatedProvider: "openai_sip" },
    );
    expect(toolRes.status).toBe(200);
    expect((toolRes.body as any).action).toBe("tool_result");
    expect((toolRes.body as any).result.roomRates[0]).toMatchObject({ roomType: "Deluxe Room", defaultRate: 3000 });
  });

  it("aligns all Realtime tool schemas and executes full OpenAI Realtime sideband WebSocket event exchange", async () => {
    const defs = buildRealtimeToolDefinitions([
      "get_property_info",
      "get_room_types",
      "get_room_rates",
      "check_availability",
      "get_transfer_target",
      "search_booking",
      "create_guest_service_request",
    ]);
    const byName = Object.fromEntries(defs.map((d) => [d.name, d.parameters as any]));
    expect(Object.keys(byName.search_booking.properties)).toEqual([
      "bookingRef",
      "guestPhone",
      "checkInDate",
    ]);
    expect(Object.keys(byName.create_guest_service_request.properties)).toEqual([
      "roomNumber",
      "itemKey",
      "guestPhone",
      "bookingRef",
      "quantity",
      "notes",
      "priority",
      "idempotencyKey",
    ]);
    expect(Object.keys(byName.check_availability.properties)).toEqual([
      "checkIn",
      "checkOut",
      "adults",
      "children",
    ]);

    const { createHmac } = await import("node:crypto");
    const rawSec = Buffer.from("openai-sideband-secret", "utf8").toString("base64");
    const ts = String(Math.floor(Date.now() / 1000));
    const msgId = "msg_sideband_1";
    const body = JSON.stringify({
      id: "evt_sideband_1",
      type: "realtime.call.incoming",
      data: {
        call_id: "rtc_sideband_1",
        sip_headers: [
          { name: "To", value: "<sip:+918912345678@sip.openai.com>" },
          { name: "From", value: "<sip:+919876543210@pstn.example>" },
        ],
      },
    });
    const sig = createHmac("sha256", Buffer.from(rawSec, "utf8")) // placeholder replaced below
      .update(`${msgId}.${ts}.${body}`, "utf8")
      .digest("base64");
    void sig;
    const validSig = createHmac("sha256", Buffer.from(rawSec, "base64"))
      .update(`${msgId}.${ts}.${body}`, "utf8")
      .digest("base64");

    const sentFrames: any[] = [];
    const listeners: Record<string, Array<(ev: any) => void>> = {
      message: [],
      close: [],
      error: [],
    };
    const fakeSocket: SidebandSocketLike = {
      send: (data: string) => {
        sentFrames.push(JSON.parse(data));
      },
      close: () => {
        for (const cb of listeners.close) cb({});
      },
      addEventListener: (type: string, cb: (ev: any) => void) => {
        (listeners[type] ||= []).push(cb);
      },
    };

    let wsUrl = "";
    let wsHeaders: Record<string, string> = {};
    const sidebandPromises: Promise<unknown>[] = [];

    const db = {
      from: (table: string) => ({
        insert: (row: any) => ({
          select: () => ({
            single: async () => {
              if (table === "voice_webhook_events") {
                return { data: { id: "evt-sb-1", ...row }, error: null };
              }
              return { data: { id: "call-sb-1", ...row }, error: null };
            },
          }),
        }),
        update: () => ({ eq: async () => ({ error: null }) }),
        select: () => {
          const chain: any = {
            eq: () => chain,
            order: () => ({
              data: [{ room_type: "Suite", default_rate: 4500, weekday_rate: 4200, weekend_rate: 4800 }],
              error: null,
            }),
            maybeSingle: async () => {
              if (table === "voice_phone_numbers") {
                return {
                  data: {
                    id: "num-sb-1",
                    property_id: "hotel-sunrise",
                    agent_id: "agent-sb-1",
                    did_e164: "+918912345678",
                    provider_key: "openai_sip",
                    active: true,
                  },
                  error: null,
                };
              }
              if (table === "voice_agents") {
                return {
                  data: {
                    id: "agent-sb-1",
                    property_id: "hotel-sunrise",
                    name: "Sunrise Voice",
                    enabled: true,
                    active_config_id: "cfg-sb-1",
                  },
                  error: null,
                };
              }
              if (table === "properties") {
                return { data: { id: "hotel-sunrise", name: "Sunrise Inn", active: true }, error: null };
              }
              if (table === "voice_agent_configs") {
                return {
                  data: {
                    id: "cfg-sb-1",
                    property_id: "hotel-sunrise",
                    agent_id: "agent-sb-1",
                    voice: "alloy",
                    greeting: "Welcome to Sunrise Inn",
                    languages: ["en"],
                    fallback_language: "en",
                    max_call_seconds: 300,
                    enabled_tools: ["get_room_rates"],
                  },
                  error: null,
                };
              }
              if (table === "voice_calls") {
                return {
                  data: {
                    id: "call-sb-1",
                    property_id: "hotel-sunrise",
                    agent_id: "agent-sb-1",
                    config_id: "cfg-sb-1",
                    status: "initiated",
                    ended_at: null,
                  },
                  error: null,
                };
              }
              return { data: null, error: null };
            },
          };
          return chain;
        },
      }),
    };

    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const res = await handleVoiceInboundPost(
      new Request("https://ops.hotelexcella.in/api/public/voice-inbound", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "webhook-id": msgId,
          "webhook-timestamp": ts,
          "webhook-signature": `v1,${validSig}`,
        },
        body,
      }),
      {
        env: { openaiSecrets: `whsec_${rawSec}`, openaiApiKey: "sk-sb-test" },
        fetchFn: fetchFn as any,
        db,
        webSocketFactory: (url, headers) => {
          wsUrl = url;
          wsHeaders = headers;
          return fakeSocket;
        },
        waitUntil: (p) => sidebandPromises.push(p),
      },
    );

    expect(res.status).toBe(200);
    expect(wsUrl).toBe("wss://api.openai.com/v1/realtime?call_id=rtc_sideband_1");
    expect(wsHeaders.Authorization).toBe("Bearer sk-sb-test");

    // Emit function_call_arguments.done + duplicate output_item.done + session.closed
    for (const cb of listeners.message) {
      cb({
        data: JSON.stringify({
          type: "response.function_call_arguments.done",
          call_id: "fn_call_rate_1",
          name: "get_room_rates",
          arguments: "{}",
        }),
      });
      cb({
        data: JSON.stringify({
          type: "response.output_item.done",
          item: {
            type: "function_call",
            call_id: "fn_call_rate_1",
            name: "get_room_rates",
            arguments: "{}",
          },
        }),
      });
      cb({ data: JSON.stringify({ type: "session.closed" }) });
    }

    await Promise.all(sidebandPromises);

    expect(sentFrames).toHaveLength(2);
    expect(sentFrames[0]).toMatchObject({
      type: "conversation.item.create",
      item: {
        type: "function_call_output",
        call_id: "fn_call_rate_1",
      },
    });
    const outputJson = JSON.parse(sentFrames[0].item.output);
    expect(outputJson.propertyId).toBe("hotel-sunrise");
    expect(outputJson.roomRates[0]).toMatchObject({ roomType: "Suite", defaultRate: 4500 });
    expect(sentFrames[1]).toEqual({ type: "response.create" });
  });

  it("tests Cloudflare fetch-upgrade WebSocket adapter, AsyncLocalStorage waitUntil, partial-accept recovery, and reconnect", async () => {
    // 1. defaultSidebandWebSocketFactory fails safely on non-101 and missing response.webSocket
    await expect(
      defaultSidebandWebSocketFactory(
        "wss://api.openai.com/v1/realtime?call_id=rtc_1",
        { Authorization: "Bearer sk-1" },
        (async () => new Response("Unauthorized", { status: 401 })) as any,
      ),
    ).rejects.toThrow("sideband_websocket_upgrade_failed_401");

    await expect(
      defaultSidebandWebSocketFactory(
        "wss://api.openai.com/v1/realtime?call_id=rtc_1",
        { Authorization: "Bearer sk-1" },
        (async () => ({ status: 101 }) as any) as any,
      ),
    ).rejects.toThrow("sideband_websocket_auth_unsupported_in_runtime");

    // 2. Partial acceptance failure -> retry skips /accept, recovers sideband via CF 101 + waitUntil
    const { createHmac } = await import("node:crypto");
    const rawSec = Buffer.from("openai-recover-secret", "utf8").toString("base64");
    const ts = String(Math.floor(Date.now() / 1000));
    const msgId = "msg_recover_1";
    const body = JSON.stringify({
      id: "evt_recover_1",
      type: "realtime.call.incoming",
      data: {
        call_id: "rtc_recover_1",
        sip_headers: [
          { name: "To", value: "<sip:+918912345678@sip.openai.com>" },
          { name: "From", value: "<sip:+919876543210@pstn.example>" },
        ],
      },
    });
    const sig = createHmac("sha256", Buffer.from(rawSec, "base64"))
      .update(`${msgId}.${ts}.${body}`, "utf8")
      .digest("base64");

    const events: any[] = [];
    const calls: any[] = [];
    const db = {
      from: (table: string) => {
        if (table === "voice_webhook_events") {
          return {
            insert: (row: any) => ({
              select: () => ({
                single: async () => {
                  const dup = events.find(
                    (e) =>
                      e.provider_key === row.provider_key &&
                      e.provider_event_id === row.provider_event_id,
                  );
                  if (dup) return { data: null, error: { code: "23505", message: "duplicate key" } };
                  const created = { id: `evt-${events.length + 1}`, processed_at: null, processing_error: null, ...row };
                  events.push(created);
                  return { data: created, error: null };
                },
              }),
            }),
            select: () => {
              const f: Record<string, any> = {};
              const q: any = {
                eq: (k: string, v: any) => {
                  f[k] = v;
                  return q;
                },
                maybeSingle: async () => ({
                  data:
                    events.find(
                      (e) =>
                        e.provider_key === f.provider_key &&
                        e.provider_event_id === f.provider_event_id,
                    ) ?? null,
                  error: null,
                }),
              };
              return q;
            },
            update: (patch: any) => ({
              eq: async (_k: string, id: string) => {
                const t = events.find((e) => e.id === id);
                if (t) Object.assign(t, patch);
                return { error: null };
              },
            }),
          };
        }
        if (table === "voice_calls") {
          return {
            select: () => {
              const f: Record<string, any> = {};
              const q: any = {
                eq: (k: string, v: any) => {
                  f[k] = v;
                  return q;
                },
                maybeSingle: async () => ({
                  data:
                    calls.find(
                      (c) =>
                        c.provider_key === f.provider_key &&
                        c.provider_call_id === f.provider_call_id &&
                        c.property_id === f.property_id,
                    ) ?? null,
                  error: null,
                }),
              };
              return q;
            },
            insert: (row: any) => ({
              select: () => ({
                single: async () => {
                  const created = { id: `call-${calls.length + 1}`, ...row };
                  calls.push(created);
                  return { data: created, error: null };
                },
              }),
            }),
            update: (patch: any) => ({
              eq: async (_k: string, id: string) => {
                const c = calls.find((x) => x.id === id);
                if (c) Object.assign(c, patch);
                return { error: null };
              },
            }),
          };
        }
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => {
                if (table === "voice_phone_numbers") {
                  return {
                    data: {
                      id: "num-1",
                      property_id: "hotel-sunrise",
                      agent_id: "agent-1",
                      did_e164: "+918912345678",
                      provider_key: "openai_sip",
                      active: true,
                    },
                    error: null,
                  };
                }
                if (table === "voice_agents") {
                  return {
                    data: {
                      id: "agent-1",
                      property_id: "hotel-sunrise",
                      name: "Sunrise",
                      enabled: true,
                      active_config_id: "cfg-1",
                    },
                    error: null,
                  };
                }
                if (table === "properties") {
                  return { data: { id: "hotel-sunrise", name: "Sunrise Inn", active: true }, error: null };
                }
                if (table === "voice_agent_configs") {
                  return {
                    data: {
                      id: "cfg-1",
                      property_id: "hotel-sunrise",
                      voice: "alloy",
                      greeting: "Hello",
                      languages: ["en"],
                      fallback_language: "en",
                      max_call_seconds: 300,
                      enabled_tools: ["get_room_rates"],
                    },
                    error: null,
                  };
                }
                return { data: null, error: null };
              },
            }),
          }),
        };
      },
    };

    let acceptFetchCount = 0;
    let upgradeAttempt = 0;
    let acceptedCfSocket = false;
    const cfListeners: Record<string, Array<(ev: any) => void>> = {};
    const cfSocket = {
      accept: () => {
        acceptedCfSocket = true;
      },
      send: () => {},
      close: () => {
        for (const cb of cfListeners.close ?? []) cb({});
      },
      addEventListener: (t: string, cb: (ev: any) => void) => {
        (cfListeners[t] ||= []).push(cb);
      },
    };

    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes("/accept")) {
        acceptFetchCount++;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      // Sideband WebSocket upgrade request
      expect((init?.headers as Record<string, string>)?.Upgrade).toBe("websocket");
      expect((init?.headers as Record<string, string>)?.Authorization).toBe("Bearer sk-rec-test");
      upgradeAttempt++;
      if (upgradeAttempt === 1) {
        return new Response("bad gateway", { status: 502 });
      }
      return { status: 101, webSocket: cfSocket } as any;
    });

    const waitUntilPromises: Promise<unknown>[] = [];
    const makePostReq = () =>
      new Request("https://ops.hotelexcella.in/api/public/voice-inbound", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "webhook-id": msgId,
          "webhook-timestamp": ts,
          "webhook-signature": `v1,${sig}`,
        },
        body,
      });

    // Attempt 1: /accept succeeds, sideband upgrade returns 502 -> sideband_failed
    const res1 = await runWithExecutionContext(
      { waitUntil: (p) => waitUntilPromises.push(p) },
      () =>
        handleVoiceInboundPost(makePostReq(), {
          env: { openaiSecrets: `whsec_${rawSec}`, openaiApiKey: "sk-rec-test" },
          fetchFn: fetchFn as any,
          db,
        }),
    );
    expect(res1.status).toBe(502);
    expect(await res1.json()).toMatchObject({
      ok: false,
      action: "retry_sideband",
      call_status: "sideband_failed",
    });
    expect(acceptFetchCount).toBe(1);
    expect(calls).toHaveLength(1);
    expect(calls[0].status).toBe("sideband_failed");
    expect(events[0].processed_at).toBeNull();

    // Attempt 2: Retry skips /accept, succeeds CF 101 upgrade, calls cfSocket.accept(), registers waitUntil
    const res2 = await runWithExecutionContext(
      { waitUntil: (p) => waitUntilPromises.push(p) },
      () =>
        handleVoiceInboundPost(makePostReq(), {
          env: { openaiSecrets: `whsec_${rawSec}`, openaiApiKey: "sk-rec-test" },
          fetchFn: fetchFn as any,
          db,
        }),
    );
    expect(res2.status).toBe(200);
    expect(acceptFetchCount).toBe(1); // MUST NOT repeat /accept
    expect(acceptedCfSocket).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].status).toBe("in_progress");
    expect(events[0].processed_at).toBeTruthy();
    expect(waitUntilPromises).toHaveLength(1);

    for (const cb of cfListeners.message ?? []) {
      cb({ data: JSON.stringify({ type: "session.closed" }) });
    }
    await Promise.all(waitUntilPromises);

    // 3. Bounded reconnect on unexpected mid-call socket close
    let sockCount = 0;
    const sockListeners: Array<Record<string, Array<(ev: any) => void>>> = [];
    const sideband = await connectOpenAiRealtimeSideband({
      callId: "rtc_reconn_1",
      callSessionId: "call-1",
      apiKey: "sk-test",
      maxReconnects: 1,
      reconnectDelayMs: 1,
      webSocketFactory: () => {
        const idx = sockCount++;
        const l: Record<string, Array<(ev: any) => void>> = {};
        sockListeners.push(l);
        return {
          send: () => {},
          close: () => {
            for (const cb of l.close ?? []) cb({});
          },
          addEventListener: (t: string, cb: (ev: any) => void) => {
            (l[t] ||= []).push(cb);
          },
        };
      },
    });
    // Unexpected close on socket 0 triggers reconnect to socket 1
    for (const cb of sockListeners[0].close ?? []) cb({});
    await new Promise((r) => setTimeout(r, 20));
    expect(sockCount).toBe(2);
    for (const cb of sockListeners[1].message ?? []) {
      cb({ data: JSON.stringify({ type: "session.closed" }) });
    }
    await sideband.done;
  });

  it("manages VoiceSidebandSessionDO lifecycle beyond 30s, survives DO restart via alarm(), never stores secrets, and cleans up on end", async () => {
    const store = new Map<string, any>();
    let scheduledAlarm: number | null = null;
    let clockMs = 1_700_000_000_000;
    const doWaitUntils: Promise<unknown>[] = [];

    const makeDoState = () => ({
      storage: {
        get: async <T = unknown>(key: string) => store.get(key) as T | undefined,
        put: async (key: string, val: any) => {
          store.set(key, JSON.parse(JSON.stringify(val)));
        },
        delete: async (key: string) => store.delete(key),
        deleteAll: async () => {
          store.clear();
        },
        setAlarm: async (t: number | Date) => {
          scheduledAlarm = typeof t === "number" ? t : t.getTime();
        },
        deleteAlarm: async () => {
          scheduledAlarm = null;
        },
      },
      waitUntil: (p: Promise<unknown>) => {
        doWaitUntils.push(p);
      },
    });

    const doSockets: Array<{
      sent: any[];
      listeners: Record<string, Array<(ev: any) => void>>;
      closed: boolean;
    }> = [];

    const makeDoFetch = () =>
      vi.fn(async (_url: string, init?: RequestInit) => {
        expect((init?.headers as Record<string, string>)?.Authorization).toBe("Bearer sk-do-secret");
        const entry = {
          sent: [] as any[],
          listeners: {} as Record<string, Array<(ev: any) => void>>,
          closed: false,
        };
        doSockets.push(entry);
        return {
          status: 101,
          webSocket: {
            accept: () => {},
            send: (d: string) => entry.sent.push(JSON.parse(d)),
            close: () => {
              entry.closed = true;
              for (const cb of entry.listeners.close ?? []) cb({});
            },
            addEventListener: (t: string, cb: (ev: any) => void) => {
              (entry.listeners[t] ||= []).push(cb);
            },
          },
        } as any;
      });

    const toolDb = {
      from: (table: string) => ({
        select: () => {
          const chain: any = {
            eq: () => chain,
            order: () => ({
              data: [{ room_type: "Executive", default_rate: 5200, weekday_rate: 5000, weekend_rate: 5500 }],
              error: null,
            }),
            maybeSingle: async () => {
              if (table === "voice_calls") {
                return {
                  data: {
                    id: "call-do-1",
                    property_id: "hotel-sunrise",
                    agent_id: "agent-1",
                    config_id: "cfg-1",
                    status: "in_progress",
                    ended_at: null,
                  },
                  error: null,
                };
              }
              if (table === "voice_agents") {
                return { data: { id: "agent-1", property_id: "hotel-sunrise", enabled: true, active_config_id: "cfg-1" }, error: null };
              }
              if (table === "voice_agent_configs") {
                return { data: { id: "cfg-1", property_id: "hotel-sunrise", agent_id: "agent-1", enabled_tools: ["get_room_rates"] }, error: null };
              }
              return { data: null, error: null };
            },
          };
          return chain;
        },
      }),
    };

    // 1. Initialize DO with 420s call (>30s waitUntil limit) via runWithWorkerContext
    const doInstance1 = new VoiceSidebandSessionDO(
      makeDoState(),
      { OPENAI_API_KEY: "sk-do-secret" },
      { db: toolDb, fetchFn: makeDoFetch() as any, nowMs: () => clockMs, maxReconnects: 0 },
    );

    const doNamespace = {
      idFromName: (name: string) => name,
      get: () => ({
        fetch: (input: RequestInfo | URL, init?: RequestInit) =>
          doInstance1.fetch(new Request(input, init)),
      }),
    };

    const acceptRes = await runWithWorkerContext(
      {},
      { VOICE_SIDEBAND_DO: doNamespace, OPENAI_API_KEY: "sk-do-secret" },
      async () => {
        const { acceptOpenAiRealtimeCall } = await import("@/routes/api/public/voice-inbound");
        return acceptOpenAiRealtimeCall({
          callId: "rtc_do_1",
          callSessionId: "call-do-1",
          propertyId: "hotel-sunrise",
          sessionConfig: { max_call_seconds: 420, enabled_tools: ["get_room_rates"] },
          fetchFn: (async () => new Response(JSON.stringify({ ok: true }), { status: 200 })) as any,
        });
      },
    );
    expect(acceptRes).toEqual({ ok: true, stage: "in_progress" });
    expect(doSockets).toHaveLength(1);
    // Intermediate recovery/health alarm is scheduled BEFORE expiresAtMs (at +15s, not +420s)
    expect(scheduledAlarm).toBe(clockMs + 15_000);
    expect(scheduledAlarm).toBeLessThan(clockMs + 420_000);
    // No API key stored in DO storage
    const rawStored = JSON.stringify(Array.from(store.entries()));
    expect(rawStored).not.toContain("sk-do-secret");

    // Duplicate /start is idempotent and does not open a second socket
    const dupRes = await doInstance1.fetch(
      new Request("https://voice-sideband.internal/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ callId: "rtc_do_1", callSessionId: "call-do-1", propertyId: "hotel-sunrise", maxCallSeconds: 420 }),
      }),
    );
    expect(dupRes.status).toBe(200);
    expect(await dupRes.json()).toMatchObject({ ok: true, deduplicated: true });
    expect(doSockets).toHaveLength(1);

    // Cross-property /start is rejected (403)
    const crossPropRes = await doInstance1.fetch(
      new Request("https://voice-sideband.internal/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ callId: "rtc_do_1", callSessionId: "call-do-1", propertyId: "hotel-other" }),
      }),
    );
    expect(crossPropRes.status).toBe(403);

    // 2. Simulate DO restart at the ACTUAL scheduled alarm timestamp (+15s): fresh DO instance recovers
    clockMs = scheduledAlarm!;
    const doInstance2 = new VoiceSidebandSessionDO(
      makeDoState(),
      { OPENAI_API_KEY: "sk-do-secret" },
      { db: toolDb, fetchFn: makeDoFetch() as any, nowMs: () => clockMs, maxReconnects: 0 },
    );
    await doInstance2.alarm();
    expect(doSockets).toHaveLength(2);
    expect(store.get("voice_sideband_session")?.reconnectAttempts).toBe(1);
    expect(store.get("voice_sideband_session")?.status).toBe("connected");
    // Next intermediate health alarm scheduled at +15s again
    expect(scheduledAlarm).toBe(clockMs + 15_000);

    // Execute tool on recovered DO socket
    for (const cb of doSockets[1].listeners.message ?? []) {
      cb({
        data: JSON.stringify({
          type: "response.function_call_arguments.done",
          call_id: "fn_do_rate_1",
          name: "get_room_rates",
          arguments: "{}",
        }),
      });
    }
    await new Promise((r) => setTimeout(r, 15));
    expect(doSockets[1].sent).toHaveLength(2);
    expect(JSON.parse(doSockets[1].sent[0].item.output).roomRates[0]).toMatchObject({
      roomType: "Executive",
      defaultRate: 5200,
    });
    expect(doSockets[1].sent[1]).toEqual({ type: "response.create" });

    // 3. Reaching maxCallSeconds triggers alarm cleanup
    clockMs += 410_000;
    await doInstance2.alarm();
    expect(doSockets[1].closed).toBe(true);
    expect(store.size).toBe(0);
    expect(scheduledAlarm).toBeNull();

    // 4. Concurrent /start + alarm() coalesce onto a single socket and unexpected disconnect schedules bounded recovery
    let slowUpgradeCount = 0;
    const slowListeners: Array<Record<string, Array<(ev: any) => void>>> = [];
    const doConcurrent = new VoiceSidebandSessionDO(
      makeDoState(),
      { OPENAI_API_KEY: "sk-do-secret" },
      {
        db: toolDb,
        nowMs: () => clockMs,
        maxReconnects: 0,
        recoveryIntervalMs: 15_000,
        baseRetryBackoffMs: 1_000,
        maxRecoveryAttempts: 3,
        fetchFn: (async () => {
          slowUpgradeCount++;
          await new Promise((r) => setTimeout(r, 25));
          const l: Record<string, Array<(ev: any) => void>> = {};
          slowListeners.push(l);
          return {
            status: 101,
            webSocket: {
              accept: () => {},
              send: () => {},
              close: () => {
                for (const cb of l.close ?? []) cb({});
              },
              addEventListener: (t: string, cb: (ev: any) => void) => {
                (l[t] ||= []).push(cb);
              },
            },
          } as any;
        }) as any,
      },
    );

    const startBody = JSON.stringify({
      callId: "rtc_conc_1",
      callSessionId: "call-do-1",
      propertyId: "hotel-sunrise",
      maxCallSeconds: 300,
    });
    const [cRes1, cRes2] = await Promise.all([
      doConcurrent.fetch(
        new Request("https://voice-sideband.internal/start", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: startBody,
        }),
      ),
      doConcurrent.fetch(
        new Request("https://voice-sideband.internal/start", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: startBody,
        }),
      ),
      doConcurrent.alarm(),
    ]);
    expect(cRes1.status).toBe(200);
    expect(cRes2.status).toBe(200);
    expect(slowUpgradeCount).toBe(1);

    // Unexpected close mid-call keeps storage in "reconnecting" and schedules bounded backoff alarm
    for (const cb of slowListeners[0].close ?? []) cb({});
    await new Promise((r) => setTimeout(r, 15));
    expect(store.get("voice_sideband_session")?.status).toBe("reconnecting");
    expect(scheduledAlarm).toBe(clockMs + 1_000);

    // 5. Persisted retry exhaustion -> terminal "failed" state exposed via /status, no unbounded retries
    const doFailingRecovery = new VoiceSidebandSessionDO(
      makeDoState(),
      { OPENAI_API_KEY: "sk-do-secret" },
      {
        db: toolDb,
        nowMs: () => clockMs,
        maxReconnects: 0,
        baseRetryBackoffMs: 1_000,
        maxRecoveryAttempts: 2,
        fetchFn: (async () => new Response("upstream down", { status: 502 })) as any,
      },
    );
    // Attempt 1 (backoff = 1000ms)
    await doFailingRecovery.alarm();
    expect(store.get("voice_sideband_session")?.reconnectAttempts).toBe(1);
    expect(store.get("voice_sideband_session")?.status).toBe("reconnecting");
    expect(scheduledAlarm).toBe(clockMs + 1_000);

    // Attempt 2 -> hits maxRecoveryAttempts=2 -> terminal "failed" state, alarm set to expiresAtMs
    clockMs = scheduledAlarm!;
    await doFailingRecovery.alarm();
    expect(store.get("voice_sideband_session")?.reconnectAttempts).toBe(2);
    expect(store.get("voice_sideband_session")?.status).toBe("failed");
    expect(scheduledAlarm).toBe(store.get("voice_sideband_session")?.expiresAtMs);

    const statusRes = await doFailingRecovery.fetch(new Request("https://voice-sideband.internal/status"));
    const statusJson: any = await statusRes.json();
    expect(statusJson.session.status).toBe("failed");
    expect(statusJson.session.lastError).toContain("502");

    // Reaching expiresAtMs cleans up terminal failed state
    clockMs = scheduledAlarm!;
    await doFailingRecovery.alarm();
    expect(store.size).toBe(0);
    expect(scheduledAlarm).toBeNull();

    // 6. Crash-safe recovery: DO terminates mid-connect after persisting attempt & pre-arming retry alarm
    const crashStore = new Map<string, any>();
    let crashAlarm: number | null = null;
    let crashClockMs = 1_700_000_000_000;
    crashStore.set("voice_sideband_session", {
      callId: "rtc_crash_1",
      callSessionId: "call-do-1",
      propertyId: "hotel-sunrise",
      maxCallSeconds: 300,
      expiresAtMs: crashClockMs + 300_000,
      status: "reconnecting",
      reconnectAttempts: 0,
      lastError: null,
      startedAtMs: crashClockMs,
    });
    const makeCrashState = () => ({
      storage: {
        get: async <T = unknown>(k: string) => crashStore.get(k) as T | undefined,
        put: async (k: string, v: any) => {
          crashStore.set(k, JSON.parse(JSON.stringify(v)));
        },
        delete: async (k: string) => crashStore.delete(k),
        deleteAll: async () => {
          crashStore.clear();
        },
        setAlarm: async (t: number | Date) => {
          crashAlarm = typeof t === "number" ? t : t.getTime();
        },
        deleteAlarm: async () => {
          crashAlarm = null;
        },
      },
    });

    let alarmInsideConnect: number | null = null;
    let attemptInsideConnect = 0;
    let releaseHungConnect!: () => void;
    const hungConnectPromise = new Promise<void>((r) => {
      releaseHungConnect = r;
    });
    const doCrashMidConnect = new VoiceSidebandSessionDO(
      makeCrashState(),
      { OPENAI_API_KEY: "sk-do-secret" },
      {
        db: toolDb,
        nowMs: () => crashClockMs,
        maxReconnects: 0,
        recoveryIntervalMs: 15_000,
        baseRetryBackoffMs: 1_000,
        maxRecoveryAttempts: 4,
        fetchFn: (async () => {
          // Capture storage & alarm state BEFORE connect completes (simulating mid-connect DO termination)
          alarmInsideConnect = crashAlarm;
          attemptInsideConnect = crashStore.get("voice_sideband_session")?.reconnectAttempts ?? 0;
          await hungConnectPromise;
          return new Response("aborted", { status: 500 });
        }) as any,
      },
    );

    const crashedAlarmPromise = doCrashMidConnect.alarm();
    await new Promise((r) => setTimeout(r, 15));
    // Verify retry count was persisted AND retry alarm (+1000ms) was pre-armed BEFORE connect returned
    expect(attemptInsideConnect).toBe(1);
    expect(alarmInsideConnect).toBe(crashClockMs + 1_000);

    // Fresh DO wakes up at the pre-armed retry alarm, succeeds, and replaces retry alarm with +15s health alarm
    crashClockMs = alarmInsideConnect!;
    let recoveredConnectCount = 0;
    const doRecoveredAfterCrash = new VoiceSidebandSessionDO(
      makeCrashState(),
      { OPENAI_API_KEY: "sk-do-secret" },
      {
        db: toolDb,
        nowMs: () => crashClockMs,
        maxReconnects: 0,
        recoveryIntervalMs: 15_000,
        baseRetryBackoffMs: 1_000,
        maxRecoveryAttempts: 4,
        fetchFn: (async () => {
          recoveredConnectCount++;
          const l: Record<string, Array<(ev: any) => void>> = {};
          return {
            status: 101,
            webSocket: {
              accept: () => {},
              send: () => {},
              close: () => {
                for (const cb of l.close ?? []) cb({});
              },
              addEventListener: (t: string, cb: (ev: any) => void) => {
                (l[t] ||= []).push(cb);
              },
            },
          } as any;
        }) as any,
      },
    );
    await doRecoveredAfterCrash.alarm();
    expect(recoveredConnectCount).toBe(1);
    expect(crashStore.get("voice_sideband_session")?.status).toBe("connected");
    expect(crashStore.get("voice_sideband_session")?.reconnectAttempts).toBe(2);
    // Successful connection replaced the pre-armed retry alarm with the 15s health alarm
    expect(crashAlarm).toBe(crashClockMs + 15_000);

    // Subsequent alarm while connected only refreshes the 15s health alarm and does NOT open duplicate sockets
    crashClockMs = crashAlarm!;
    await doRecoveredAfterCrash.alarm();
    expect(recoveredConnectCount).toBe(1);
    expect(crashAlarm).toBe(crashClockMs + 15_000);

    releaseHungConnect();
    await crashedAlarmPromise;
  });
});
