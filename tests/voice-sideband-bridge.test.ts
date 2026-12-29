import { describe, expect, it, vi } from "vitest";
import {
  MAX_VOICE_BRIDGE_BODY_BYTES,
  signVoiceBridgeRequest,
  verifyVoiceBridgeRequest,
} from "../src/lib/voice-bridge-server";
import { handleVoiceSidebandBridgePost } from "../src/routes/api/public/voice-sideband-bridge";
import { handleVoiceInboundPost } from "../src/routes/api/public/voice-inbound";
import { VoiceSidebandSessionDO } from "../src/lib/voice-sideband-do";

const BRIDGE_SECRET = "bridge_secret_test_0123456789abcdef";

function createBridgeDbMock(opts?: {
  callRow?: { id: string; property_id: string; status: string; agent_id?: string; config_id?: string } | null;
  propertyRow?: { id: string; name: string; active: boolean } | null;
}) {
  const updates: Array<{ table: string; values: Record<string, unknown>; eqs: Record<string, unknown> }> = [];
  const callRow = opts && "callRow" in opts
    ? opts.callRow
    : { id: "call-sess-1", property_id: "prop-1", status: "initiated", agent_id: "agent-1", config_id: "cfg-1" };

  const makeTableBuilder = (table: string) => {
    const eqs: Record<string, unknown> = {};
    const builder: any = {
      select: () => builder,
      eq: (col: string, val: unknown) => {
        eqs[col] = val;
        return builder;
      },
      in: () => builder,
      is: () => builder,
      limit: () => builder,
      order: () => builder,
      then: (resolve: (v: any) => void) => {
        resolve({ data: [], error: null });
      },
      insert: (values: Record<string, unknown>) => ({
        select: () => ({
          single: async () => ({ data: { id: `${table}-new-1`, ...values }, error: null }),
        }),
      }),
      update: (values: Record<string, unknown>) => {
        const updEqs: Record<string, unknown> = {};
        const updBuilder: any = {
          eq: (col: string, val: unknown) => {
            updEqs[col] = val;
            return updBuilder;
          },
          then: (resolve: (v: any) => void) => {
            updates.push({ table, values, eqs: updEqs });
            resolve({ error: null });
          },
        };
        return updBuilder;
      },
      maybeSingle: async () => {
        if (table === "voice_calls") {
          if (
            callRow &&
            (!eqs.id || eqs.id === callRow.id) &&
            (!eqs.property_id || eqs.property_id === callRow.property_id)
          ) {
            return { data: callRow, error: null };
          }
          return { data: null, error: null };
        }
        if (table === "voice_phone_numbers") {
          return {
            data: {
              id: "num-1",
              property_id: "prop-1",
              agent_id: "agent-1",
              config_id: "cfg-1",
              provider_key: "openai_sip",
              did_e164: "+914045900415",
              active: true,
            },
            error: null,
          };
        }
        if (table === "voice_agents") {
          return {
            data: {
              id: "agent-1",
              name: "Excella AI",
              property_id: "prop-1",
              active_config_id: "cfg-1",
              enabled: true,
              active: true,
            },
            error: null,
          };
        }
        if (table === "properties") {
          return {
            data: opts?.propertyRow ?? {
              id: "prop-1",
              name: "Hotel Excella",
              active: true,
              address: "Hyderabad",
              phone: "+914000000000",
              check_in_time: "14:00",
              check_out_time: "11:00",
            },
            error: null,
          };
        }
        if (table === "voice_agent_configs") {
          return {
            data: {
              id: "cfg-1",
              property_id: "prop-1",
              agent_id: "agent-1",
              greeting: "Welcome to Hotel Excella",
              voice: "alloy",
              languages: ["en"],
              fallback_language: "en",
              max_call_seconds: 300,
              enabled_tools: ["get_property_info"],
            },
            error: null,
          };
        }
        return { data: null, error: null };
      },
      single: async () => ({ data: { id: `${table}-1` }, error: null }),
    };
    return builder;
  };

  return {
    updates,
    db: { from: (table: string) => makeTableBuilder(table) },
  };
}

describe("Voice Sideband Bridge", () => {
  it("fails closed with 503 when VOICE_SIDEBAND_BRIDGE_SECRET is unset", async () => {
    const req = new Request("https://ops.hotelexcella.in/api/public/voice-sideband-bridge", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "mark_accepted" }),
    });
    const res = await handleVoiceSidebandBridgePost(req, { secretsRaw: "" });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, error: "bridge_secret_not_configured" });
  });

  it("rejects oversized (>64 KB) bridge payloads with 413", async () => {
    const huge = "x".repeat(MAX_VOICE_BRIDGE_BODY_BYTES + 128);
    const req = new Request("https://ops.hotelexcella.in/api/public/voice-sideband-bridge", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "mark_accepted", pad: huge }),
    });
    const res = await handleVoiceSidebandBridgePost(req, { secretsRaw: BRIDGE_SECRET });
    expect(res.status).toBe(413);
  });

  it("rejects expired timestamps outside the 5-minute replay window and bad HMAC signatures", async () => {
    const rawBody = JSON.stringify({ action: "mark_accepted", call_session_id: "c1", property_id: "p1" });
    const nowSec = 1_700_000_000;
    const staleSig = await signVoiceBridgeRequest(rawBody, BRIDGE_SECRET, nowSec - 301);
    const staleReq = new Request("https://ops.hotelexcella.in/api/public/voice-sideband-bridge", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-voice-bridge-timestamp": staleSig.timestamp,
        "x-voice-bridge-signature": staleSig.signature,
      },
      body: rawBody,
    });
    const staleVerify = await verifyVoiceBridgeRequest(staleReq, rawBody, BRIDGE_SECRET, nowSec);
    expect(staleVerify).toEqual({ ok: false, status: 401, reason: "timestamp_outside_replay_window" });

    const freshSig = await signVoiceBridgeRequest(rawBody, "wrong_secret", nowSec);
    const badReq = new Request("https://ops.hotelexcella.in/api/public/voice-sideband-bridge", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-voice-bridge-timestamp": freshSig.timestamp,
        "x-voice-bridge-signature": freshSig.signature,
      },
      body: rawBody,
    });
    const badVerify = await verifyVoiceBridgeRequest(badReq, rawBody, BRIDGE_SECRET, nowSec);
    expect(badVerify).toEqual({ ok: false, status: 401, reason: "signature_mismatch" });
  });

  it("enforces property + call_session scoping and read-only tool allowlist", async () => {
    const { db, updates } = createBridgeDbMock({
      callRow: {
        id: "call-sess-1",
        property_id: "prop-1",
        status: "in_progress",
        agent_id: "agent-1",
        config_id: "cfg-1",
      },
    });
    const nowSec = Math.floor(Date.now() / 1000);

    // Cross-property mismatch => 404
    const mismatchBody = JSON.stringify({
      action: "mark_accepted",
      call_session_id: "call-sess-1",
      property_id: "prop-other",
    });
    const sig1 = await signVoiceBridgeRequest(mismatchBody, BRIDGE_SECRET, nowSec);
    const res1 = await handleVoiceSidebandBridgePost(
      new Request("https://ops.hotelexcella.in/api/public/voice-sideband-bridge", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-voice-bridge-timestamp": sig1.timestamp,
          "x-voice-bridge-signature": sig1.signature,
        },
        body: mismatchBody,
      }),
      { secretsRaw: BRIDGE_SECRET, db, nowSec },
    );
    expect(res1.status).toBe(404);
    expect(updates).toHaveLength(0);

    // Mutating tool rejected with 400
    const mutToolBody = JSON.stringify({
      action: "execute_tool",
      call_session_id: "call-sess-1",
      property_id: "prop-1",
      tool_name: "create_guest_service_request",
      tool_args: { roomNumber: "101" },
    });
    const sig2 = await signVoiceBridgeRequest(mutToolBody, BRIDGE_SECRET, nowSec);
    const res2 = await handleVoiceSidebandBridgePost(
      new Request("https://ops.hotelexcella.in/api/public/voice-sideband-bridge", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-voice-bridge-timestamp": sig2.timestamp,
          "x-voice-bridge-signature": sig2.signature,
        },
        body: mutToolBody,
      }),
      { secretsRaw: BRIDGE_SECRET, db, nowSec },
    );
    expect(res2.status).toBe(400);
    expect(await res2.json()).toEqual({ ok: false, error: "tool_not_allowed" });

    // Read-only allowlisted tool succeeds
    const readToolBody = JSON.stringify({
      action: "execute_tool",
      call_session_id: "call-sess-1",
      property_id: "prop-1",
      tool_name: "get_property_info",
      tool_args: {},
    });
    const sig3 = await signVoiceBridgeRequest(readToolBody, BRIDGE_SECRET, nowSec);
    const res3 = await handleVoiceSidebandBridgePost(
      new Request("https://ops.hotelexcella.in/api/public/voice-sideband-bridge", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-voice-bridge-timestamp": sig3.timestamp,
          "x-voice-bridge-signature": sig3.signature,
        },
        body: readToolBody,
      }),
      { secretsRaw: BRIDGE_SECRET, db, nowSec },
    );
    expect(res3.status).toBe(200);
    const json3: any = await res3.json();
    expect(json3.ok).toBe(true);
    expect(json3.result?.propertyName).toBe("Hotel Excella");
  });

  it("preserves retryable state on inbound_webhook bridge_defer and supports report_call_state", async () => {
    const { db, updates } = createBridgeDbMock({
      callRow: { id: "call-sess-1", property_id: "prop-1", status: "sideband_failed", agent_id: "agent-1", config_id: "cfg-1" },
    });
    const nowSec = Math.floor(Date.now() / 1000);

    const inboundBody = JSON.stringify({
      action: "inbound_webhook",
      authenticated_provider: "openai_sip",
      payload: {
        provider_key: "openai_sip",
        provider_event_id: "evt_1",
        provider_call_id: "rtc_1",
        event_type: "call_initiated",
        To: "+914045900415",
        From: "+919999999999",
      },
    });
    const sig1 = await signVoiceBridgeRequest(inboundBody, BRIDGE_SECRET, nowSec);
    const res1 = await handleVoiceSidebandBridgePost(
      new Request("https://ops.hotelexcella.in/api/public/voice-sideband-bridge", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-voice-bridge-timestamp": sig1.timestamp,
          "x-voice-bridge-signature": sig1.signature,
        },
        body: inboundBody,
      }),
      { secretsRaw: BRIDGE_SECRET, db, nowSec },
    );
    expect(res1.status).toBe(200);
    const json1: any = await res1.json();
    expect(json1.action).toBe("accept");
    expect(json1.already_accepted).toBe(true);
    expect(updates.some((u) => u.table === "voice_calls" && u.values.status === "in_progress")).toBe(false);

    // Report in_progress back over bridge
    const stateBody = JSON.stringify({
      action: "report_call_state",
      call_session_id: "call-sess-1",
      property_id: "prop-1",
      status: "in_progress",
      webhook_event_id: "voice_webhook_events-new-1",
    });
    const sig2 = await signVoiceBridgeRequest(stateBody, BRIDGE_SECRET, nowSec);
    const res2 = await handleVoiceSidebandBridgePost(
      new Request("https://ops.hotelexcella.in/api/public/voice-sideband-bridge", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-voice-bridge-timestamp": sig2.timestamp,
          "x-voice-bridge-signature": sig2.signature,
        },
        body: stateBody,
      }),
      { secretsRaw: BRIDGE_SECRET, db, nowSec },
    );
    expect(res2.status).toBe(200);
    expect(updates.some((u) => u.table === "voice_calls" && u.values.status === "in_progress")).toBe(true);
    expect(updates.some((u) => u.table === "voice_webhook_events" && Boolean(u.values.processed_at))).toBe(true);
  });

  it("VoiceSidebandSessionDO stores no secrets and executes tools + finalize over bridge", async () => {
    const store = new Map<string, unknown>();
    const doState = {
      storage: {
        get: async <T,>(k: string) => store.get(k) as T | undefined,
        put: async (k: string, v: unknown) => {
          store.set(k, v);
        },
        delete: async (k: string) => store.delete(k),
        deleteAll: async () => store.clear(),
        setAlarm: async () => {},
        deleteAlarm: async () => {},
      },
      waitUntil: () => {},
    };

    const bridgeCalls: Array<{ action: string; tool_name?: string }> = [];
    const fetchMock = vi.fn(async (_url: any, init: any) => {
      const parsed = JSON.parse(String(init?.body ?? "{}"));
      bridgeCalls.push({ action: parsed.action, tool_name: parsed.tool_name });
      return new Response(JSON.stringify({ ok: true, result: { name: "Hotel Excella" } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    let messageListener: ((ev: any) => void) | null = null;
    let closeListener: ((ev: any) => void) | null = null;
    const sentMessages: string[] = [];
    const socketMock = {
      addEventListener: (type: string, fn: any) => {
        if (type === "message") messageListener = fn;
        if (type === "close") closeListener = fn;
      },
      send: (data: string) => {
        sentMessages.push(data);
      },
      close: () => {
        closeListener?.({ wasClean: true, code: 1000 });
      },
    };

    const durableObj = new VoiceSidebandSessionDO(
      doState as any,
      {
        OPENAI_API_KEY: "sk-test-secret",
        VOICE_SIDEBAND_BRIDGE_URL: "https://ops.hotelexcella.in/api/public/voice-sideband-bridge",
        VOICE_SIDEBAND_BRIDGE_SECRET: BRIDGE_SECRET,
      } as any,
      {
        fetchFn: fetchMock as any,
        webSocketFactory: async () => socketMock as any,
      },
    );

    const startRes = await durableObj.fetch(
      new Request("https://voice-sideband.internal/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          callId: "rtc_do_1",
          callSessionId: "call-sess-1",
          propertyId: "prop-1",
          maxCallSeconds: 120,
        }),
      }),
    );
    expect(startRes.status).toBe(200);

    // Ensure zero secrets are ever stored in DO storage
    const serializedStore = JSON.stringify(Array.from(store.entries()));
    expect(serializedStore).not.toContain("sk-test-secret");
    expect(serializedStore).not.toContain(BRIDGE_SECRET);

    // Simulate OpenAI Realtime function call + clean close
    messageListener?.({
      data: JSON.stringify({
        type: "response.function_call_arguments.done",
        call_id: "fn_1",
        name: "get_property_info",
        arguments: "{}",
      }),
    });
    await new Promise((r) => setTimeout(r, 30));
    messageListener?.({ data: JSON.stringify({ type: "call.ended" }) });
    await new Promise((r) => setTimeout(r, 30));

    expect(bridgeCalls.some((c) => c.action === "execute_tool" && c.tool_name === "get_property_info")).toBe(true);
    expect(bridgeCalls.some((c) => c.action === "finalize_call")).toBe(true);
    expect(sentMessages.some((m) => m.includes("Hotel Excella"))).toBe(true);
  });

  it("emits durable_object_bound and sideband_runtime on non-accept voice-inbound responses", async () => {
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      const req = new Request("https://ops.hotelexcella.in/api/public/voice-inbound?auth_token=tok_1", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: "CallSid=exo_probe_1&CallFrom=%2B919999999999&CallTo=09513886363",
      });
      const res = await handleVoiceInboundPost(req, {
        env: { exotelCallbackTokens: "tok_1" },
        handleWebhook: async () => ({ status: 200, body: { ok: true, status: "ignored" } }),
        waitUntil: () => {},
      });
      expect(res.status).toBe(200);
      const body: any = await res.json();
      expect(body.durable_object_bound).toBe(false);
      expect(body.sideband_runtime).toBe("wait_until");
      expect(infoSpy).toHaveBeenCalled();
    } finally {
      infoSpy.mockRestore();
    }
  });
});
