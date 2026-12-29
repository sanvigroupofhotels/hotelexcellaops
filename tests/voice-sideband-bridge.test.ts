import { describe, expect, it, vi } from "vitest";
import {
  getVoiceBridgeSecret,
  getVoiceBridgeUrl,
  MAX_VOICE_BRIDGE_BODY_BYTES,
  signVoiceBridgeRequest,
  verifyVoiceBridgeRequest,
} from "../src/lib/voice-bridge-server";
import { handleVoiceSidebandBridgePost } from "../src/routes/api/public/voice-sideband-bridge";
import { handleVoiceInboundPost } from "../src/routes/api/public/voice-inbound";
import { VoiceSidebandSessionDO } from "../src/lib/voice-sideband-do";

const BRIDGE_SECRET = "bridge_secret_test_0123456789abcdef";

function createBridgeDbMock(opts?: {
  callRow?: {
    id: string;
    property_id: string;
    status: string;
    agent_id?: string;
    config_id?: string;
    provider_key?: string;
    provider_call_id?: string;
    error_code?: string | null;
    updated_at?: string | null;
  } | null;
  propertyRow?: { id: string; name: string; active: boolean } | null;
  webhookEvents?: Array<{
    id: string;
    property_id: string | null;
    provider_key: string;
    provider_event_id: string;
    payload?: Record<string, unknown>;
    processed_at?: string | null;
    processing_error?: string | null;
  }>;
  failWebhookUpdate?: boolean;
  zeroWebhookUpdate?: boolean;
  onBeforeWebhookUpdate?: () => void;
}) {
  const updates: Array<{ table: string; values: Record<string, unknown>; eqs: Record<string, unknown> }> = [];
  const callRow =
    opts && "callRow" in opts
      ? opts.callRow
      : {
          id: "call-sess-1",
          property_id: "prop-1",
          status: "initiated",
          agent_id: "agent-1",
          config_id: "cfg-1",
          provider_key: "openai_sip",
          provider_call_id: "rtc_1",
        };
  const eventsStore = [...(opts?.webhookEvents ?? [])];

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
          single: async () => {
            if (table === "voice_webhook_events") {
              const dup = eventsStore.find(
                (e) =>
                  e.provider_key === values.provider_key &&
                  e.provider_event_id === values.provider_event_id,
              );
              if (dup) {
                return { data: null, error: { code: "23505", message: "duplicate key" } };
              }
              const newEvt = {
                id: `${table}-new-${eventsStore.length + 1}`,
                property_id: (values.property_id as string | null) ?? null,
                provider_key: String(values.provider_key ?? ""),
                provider_event_id: String(values.provider_event_id ?? ""),
                payload: (values.payload as Record<string, unknown>) ?? {},
                processed_at: (values.processed_at as string | null) ?? null,
                processing_error: null,
              };
              eventsStore.push(newEvt);
              return { data: newEvt, error: null };
            }
            return { data: { id: `${table}-new-1`, ...values }, error: null };
          },
        }),
      }),
      update: (values: Record<string, unknown>) => {
        const updEqs: Record<string, unknown> = {};
        const updIns: Record<string, unknown[]> = {};
        let wantsSelect = false;
        const applyUpdate = () => {
          updates.push({ table, values, eqs: updEqs });
          if (table === "voice_webhook_events") {
            opts?.onBeforeWebhookUpdate?.();
            if (opts?.failWebhookUpdate) {
              return { data: null, error: { message: "db_update_failed" } };
            }
            if (opts?.zeroWebhookUpdate) {
              return { data: null, error: null };
            }
            const evt = eventsStore.find(
              (e) =>
                (!updEqs.id || e.id === updEqs.id) &&
                (!updEqs.property_id || e.property_id === updEqs.property_id) &&
                (!updEqs.provider_key || e.provider_key === updEqs.provider_key),
            );
            if (!evt) {
              return { data: null, error: null };
            }
            if (typeof values.property_id === "string") evt.property_id = values.property_id;
            if ("processed_at" in values) evt.processed_at = values.processed_at as string | null;
            if ("processing_error" in values) evt.processing_error = values.processing_error as string | null;
            return { data: { id: evt.id }, error: null };
          }
          if (table === "voice_calls" && callRow) {
            const matchesId = !updEqs.id || updEqs.id === callRow.id;
            const matchesProp = !updEqs.property_id || updEqs.property_id === callRow.property_id;
            const matchesEqStatus = !updEqs.status || updEqs.status === callRow.status;
            const matchesUpdatedAt = !updEqs.updated_at || updEqs.updated_at === callRow.updated_at;
            const matchesInStatus = !updIns.status || updIns.status.includes(callRow.status);
            if (matchesId && matchesProp && matchesEqStatus && matchesUpdatedAt && matchesInStatus) {
              if (typeof values.status === "string") {
                callRow.status = values.status;
              }
              if ("error_code" in values) {
                callRow.error_code = (values.error_code as string | null) ?? null;
              }
              if (typeof values.updated_at === "string") {
                callRow.updated_at = values.updated_at;
              }
              return { data: { id: callRow.id, status: callRow.status, updated_at: callRow.updated_at }, error: null };
            }
            return { data: null, error: null };
          }
          return { data: { id: String(updEqs.id ?? "ok") }, error: null };
        };

        const updBuilder: any = {
          eq: (col: string, val: unknown) => {
            updEqs[col] = val;
            return updBuilder;
          },
          in: (col: string, vals: unknown[]) => {
            updIns[col] = vals;
            return updBuilder;
          },
          select: () => {
            wantsSelect = true;
            return updBuilder;
          },
          maybeSingle: async () => applyUpdate(),
          then: (resolve: (v: any) => void) => {
            const res = applyUpdate();
            resolve(wantsSelect ? res : { error: res.error });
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
            return { data: { ...callRow }, error: null };
          }
          return { data: null, error: null };
        }
        if (table === "voice_webhook_events") {
          const found = eventsStore.find(
            (e) =>
              (!eqs.id || e.id === eqs.id) &&
              (!eqs.provider_key || e.provider_key === eqs.provider_key) &&
              (!eqs.provider_event_id || e.provider_event_id === eqs.provider_event_id),
          );
          return { data: found ?? null, error: null };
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
    eventsStore,
    callRow,
    db: {
      from: (table: string) => makeTableBuilder(table),
      rpc: async (fnName: string, params: Record<string, any>) => {
        if (fnName !== "report_voice_call_state_atomic") {
          return { data: null, error: { message: `unknown_rpc_${fnName}` } };
        }
        const nextStatus = String(params.p_next_status ?? "").toLowerCase();
        if (!callRow || callRow.id !== params.p_call_session_id || callRow.property_id !== params.p_property_id) {
          return { data: { ok: false, http_status: 404, error: "voice_call_not_found" }, error: null };
        }
        const curStatus = String(callRow.status ?? "").toLowerCase();
        if (["completed", "failed", "ended"].includes(curStatus)) {
          return { data: { ok: false, http_status: 409, error: "invalid_state_transition" }, error: null };
        }
        if (curStatus !== nextStatus) {
          const allowed =
            nextStatus === "in_progress"
              ? ["initiated", "ringing", "accepted", "sideband_failed"]
              : ["initiated", "ringing", "accepted"];
          if (!allowed.includes(curStatus)) {
            return { data: { ok: false, http_status: 409, error: "invalid_state_transition" }, error: null };
          }
        }
        const evtId = params.p_webhook_event_id ? String(params.p_webhook_event_id) : "";
        let evt: (typeof eventsStore)[number] | undefined;
        if (evtId) {
          evt = eventsStore.find((e) => e.id === evtId);
          const evtProp = evt?.property_id ? String(evt.property_id) : "";
          const evtProv = String(evt?.provider_key ?? "").toLowerCase();
          const callProv = String(callRow.provider_key ?? "").toLowerCase();
          const evtCallId = String((evt?.payload as any)?.provider_call_id ?? "");
          const callProvId = String(callRow.provider_call_id ?? "");
          if (
            !evt ||
            !evtProp ||
            evtProp !== params.p_property_id ||
            !evtProv ||
            !callProv ||
            evtProv !== callProv ||
            !evtCallId ||
            !callProvId ||
            evtCallId !== callProvId
          ) {
            return { data: { ok: false, http_status: 403, error: "webhook_event_scope_mismatch" }, error: null };
          }
        }

        // Snapshot for ACID transaction rollback on failure
        const snapStatus = callRow.status;
        const snapErr = callRow.error_code ?? null;
        const snapTs = callRow.updated_at ?? null;
        const nowIso = new Date().toISOString();

        if (curStatus !== nextStatus) {
          callRow.status = nextStatus;
          callRow.error_code = nextStatus === "sideband_failed" ? (params.p_error_code ?? null) : null;
          callRow.updated_at = nowIso;
          updates.push({
            table: "voice_calls",
            values: { status: callRow.status, error_code: callRow.error_code },
            eqs: { id: callRow.id, property_id: callRow.property_id },
          });
        }

        if (evtId) {
          opts?.onBeforeWebhookUpdate?.();
          if (opts?.failWebhookUpdate || opts?.zeroWebhookUpdate) {
            // ACID rollback: restore callRow completely
            callRow.status = snapStatus;
            callRow.error_code = snapErr;
            callRow.updated_at = snapTs;
            updates.pop();
            return {
              data: null,
              error: {
                message: opts.zeroWebhookUpdate ? "webhook_event_not_updated" : "db_update_failed",
              },
            };
          }
          if (nextStatus === "in_progress") {
            evt!.processed_at = nowIso;
            evt!.processing_error = null;
          } else {
            evt!.processing_error = params.p_error_code ?? "sideband_failed";
          }
          updates.push({
            table: "voice_webhook_events",
            values: { processed_at: evt!.processed_at, processing_error: evt!.processing_error },
            eqs: { id: evt!.id, property_id: evt!.property_id },
          });
        }

        return { data: { ok: true, http_status: 200 }, error: null };
      },
    },
  };
}

function makeSignedReq(body: string, sig: { timestamp: string; requestId: string; signature: string }) {
  return new Request("https://ops.hotelexcella.in/api/public/voice-sideband-bridge", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-voice-bridge-timestamp": sig.timestamp,
      "x-voice-bridge-request-id": sig.requestId,
      "x-voice-bridge-signature": sig.signature,
    },
    body,
  });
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

  it("rejects expired timestamps, missing request IDs, bad HMAC signatures, and identical request replays", async () => {
    const rawBody = JSON.stringify({
      action: "mark_accepted",
      call_session_id: "call-sess-1",
      property_id: "prop-1",
    });
    const nowSec = Math.floor(Date.now() / 1000);

    const staleSig = await signVoiceBridgeRequest(rawBody, BRIDGE_SECRET, nowSec - 301, "req-stale-1234");
    const staleVerify = await verifyVoiceBridgeRequest(makeSignedReq(rawBody, staleSig), rawBody, BRIDGE_SECRET, nowSec);
    expect(staleVerify).toEqual({ ok: false, status: 401, reason: "timestamp_outside_replay_window" });

    const badSig = await signVoiceBridgeRequest(rawBody, "wrong_secret", nowSec, "req-wrong-1234");
    const badVerify = await verifyVoiceBridgeRequest(makeSignedReq(rawBody, badSig), rawBody, BRIDGE_SECRET, nowSec);
    expect(badVerify).toEqual({ ok: false, status: 401, reason: "signature_mismatch" });

    const noReqId = new Request("https://ops.hotelexcella.in/api/public/voice-sideband-bridge", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-voice-bridge-timestamp": String(nowSec),
        "x-voice-bridge-signature": badSig.signature,
      },
      body: rawBody,
    });
    const noReqIdVerify = await verifyVoiceBridgeRequest(noReqId, rawBody, BRIDGE_SECRET, nowSec);
    expect(noReqIdVerify).toEqual({ ok: false, status: 401, reason: "missing_or_invalid_request_id" });

    // Atomic replay protection: identical signed request accepted once, rejected on replay with 409
    const { db } = createBridgeDbMock({
      callRow: { id: "call-sess-1", property_id: "prop-1", status: "initiated" },
    });
    const freshSig = await signVoiceBridgeRequest(rawBody, BRIDGE_SECRET, nowSec, "req-unique-0001");
    const first = await handleVoiceSidebandBridgePost(makeSignedReq(rawBody, freshSig), {
      secretsRaw: BRIDGE_SECRET,
      db,
      nowSec,
    });
    expect(first.status).toBe(200);

    const replay = await handleVoiceSidebandBridgePost(makeSignedReq(rawBody, freshSig), {
      secretsRaw: BRIDGE_SECRET,
      db,
      nowSec,
    });
    expect(replay.status).toBe(409);
    expect(await replay.json()).toEqual({ ok: false, error: "replayed_request" });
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
    const res1 = await handleVoiceSidebandBridgePost(makeSignedReq(mismatchBody, sig1), {
      secretsRaw: BRIDGE_SECRET,
      db,
      nowSec,
    });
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
    const res2 = await handleVoiceSidebandBridgePost(makeSignedReq(mutToolBody, sig2), {
      secretsRaw: BRIDGE_SECRET,
      db,
      nowSec,
    });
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
    const res3 = await handleVoiceSidebandBridgePost(makeSignedReq(readToolBody, sig3), {
      secretsRaw: BRIDGE_SECRET,
      db,
      nowSec,
    });
    expect(res3.status).toBe(200);
    const json3: any = await res3.json();
    expect(json3.ok).toBe(true);
    expect(json3.result?.propertyName).toBe("Hotel Excella");
  });

  it("preserves retryable state on inbound_webhook bridge_defer and scopes webhook_event updates", async () => {
    const { db, updates } = createBridgeDbMock({
      callRow: {
        id: "call-sess-1",
        property_id: "prop-1",
        status: "sideband_failed",
        agent_id: "agent-1",
        config_id: "cfg-1",
        provider_key: "openai_sip",
        provider_call_id: "rtc_1",
      },
      webhookEvents: [
        {
          id: "evt-other-prop",
          property_id: "prop-other",
          provider_key: "openai_sip",
          provider_event_id: "oai:other",
          payload: { provider_call_id: "rtc_other" },
        },
      ],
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
    const res1 = await handleVoiceSidebandBridgePost(makeSignedReq(inboundBody, sig1), {
      secretsRaw: BRIDGE_SECRET,
      db,
      nowSec,
    });
    expect(res1.status).toBe(200);
    const json1: any = await res1.json();
    expect(json1.action).toBe("accept");
    expect(json1.already_accepted).toBe(true);
    expect(updates.some((u) => u.table === "voice_calls" && u.values.status === "in_progress")).toBe(false);

    // Cross-property webhook_event_id rejected with 403 and ZERO side effects on voice_calls
    const badEvtBody = JSON.stringify({
      action: "report_call_state",
      call_session_id: "call-sess-1",
      property_id: "prop-1",
      status: "in_progress",
      webhook_event_id: "evt-other-prop",
    });
    const sigBadEvt = await signVoiceBridgeRequest(badEvtBody, BRIDGE_SECRET, nowSec);
    const resBadEvt = await handleVoiceSidebandBridgePost(makeSignedReq(badEvtBody, sigBadEvt), {
      secretsRaw: BRIDGE_SECRET,
      db,
      nowSec,
    });
    expect(resBadEvt.status).toBe(403);
    expect(await resBadEvt.json()).toEqual({ ok: false, error: "webhook_event_scope_mismatch" });
    expect(updates.some((u) => u.table === "voice_calls")).toBe(false);

    // Valid scoped report_call_state succeeds
    const stateBody = JSON.stringify({
      action: "report_call_state",
      call_session_id: "call-sess-1",
      property_id: "prop-1",
      status: "in_progress",
      webhook_event_id: json1.webhook_event_id,
    });
    const sig2 = await signVoiceBridgeRequest(stateBody, BRIDGE_SECRET, nowSec);
    const res2 = await handleVoiceSidebandBridgePost(makeSignedReq(stateBody, sig2), {
      secretsRaw: BRIDGE_SECRET,
      db,
      nowSec,
    });
    expect(res2.status).toBe(200);
    expect(updates.some((u) => u.table === "voice_calls" && u.values.status === "in_progress")).toBe(true);
    expect(updates.some((u) => u.table === "voice_webhook_events" && Boolean(u.values.processed_at))).toBe(true);
  });

  it("rejects NULL property_id, missing/mismatched provider_call_id, and zero-row webhook updates", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const { db, updates } = createBridgeDbMock({
      callRow: {
        id: "call-sess-1",
        property_id: "prop-1",
        status: "accepted",
        provider_key: "openai_sip",
        provider_call_id: "rtc_1",
      },
      webhookEvents: [
        {
          id: "evt-null-prop",
          property_id: null,
          provider_key: "openai_sip",
          provider_event_id: "oai:null",
          payload: { provider_call_id: "rtc_1" },
        },
        {
          id: "evt-missing-call",
          property_id: "prop-1",
          provider_key: "openai_sip",
          provider_event_id: "oai:missing_call",
          payload: {},
        },
        {
          id: "evt-wrong-call",
          property_id: "prop-1",
          provider_key: "openai_sip",
          provider_event_id: "oai:wrong_call",
          payload: { provider_call_id: "rtc_other" },
        },
      ],
    });

    for (const evtId of ["evt-null-prop", "evt-missing-call", "evt-wrong-call"]) {
      const body = JSON.stringify({
        action: "report_call_state",
        call_session_id: "call-sess-1",
        property_id: "prop-1",
        status: "in_progress",
        webhook_event_id: evtId,
      });
      const sig = await signVoiceBridgeRequest(body, BRIDGE_SECRET, nowSec);
      const res = await handleVoiceSidebandBridgePost(makeSignedReq(body, sig), {
        secretsRaw: BRIDGE_SECRET,
        db,
        nowSec,
      });
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ ok: false, error: "webhook_event_scope_mismatch" });
      expect(updates.some((u) => u.table === "voice_calls")).toBe(false);
    }

    // Zero affected rows on voice_webhook_events update => 409 and BOTH voice_calls + voice_webhook_events remain unchanged
    const zeroCallRow = {
      id: "call-sess-1",
      property_id: "prop-1",
      status: "accepted",
      provider_key: "openai_sip",
      provider_call_id: "rtc_1",
    };
    const { db: zeroDb, eventsStore: zeroEvents } = createBridgeDbMock({
      callRow: zeroCallRow,
      webhookEvents: [
        {
          id: "evt-1",
          property_id: "prop-1",
          provider_key: "openai_sip",
          provider_event_id: "oai:1",
          payload: { provider_call_id: "rtc_1" },
          processed_at: null,
        },
      ],
      zeroWebhookUpdate: true,
    });
    const zeroBody = JSON.stringify({
      action: "report_call_state",
      call_session_id: "call-sess-1",
      property_id: "prop-1",
      status: "in_progress",
      webhook_event_id: "evt-1",
    });
    const zeroSig = await signVoiceBridgeRequest(zeroBody, BRIDGE_SECRET, nowSec);
    const zeroRes = await handleVoiceSidebandBridgePost(makeSignedReq(zeroBody, zeroSig), {
      secretsRaw: BRIDGE_SECRET,
      db: zeroDb,
      nowSec,
    });
    expect(zeroRes.status).toBe(409);
    expect(await zeroRes.json()).toEqual({
      ok: false,
      error: "webhook_event_not_updated",
    });
    expect(zeroCallRow.status).toBe("accepted");
    expect(zeroEvents[0].processed_at).toBeNull();
  });

  it("rolls back atomically via RPC and restores prior error_code when voice_webhook_events update fails", async () => {
    const failCallRow = {
      id: "call-sess-1",
      property_id: "prop-1",
      status: "sideband_failed",
      provider_key: "openai_sip",
      provider_call_id: "rtc_1",
      error_code: "prior_err_123",
      updated_at: "2026-12-29T00:00:00.000Z",
    };
    const { db, eventsStore } = createBridgeDbMock({
      callRow: failCallRow,
      webhookEvents: [
        {
          id: "evt-1",
          property_id: "prop-1",
          provider_key: "openai_sip",
          provider_event_id: "oai:1",
          payload: { provider_call_id: "rtc_1" },
          processed_at: null,
        },
      ],
      failWebhookUpdate: true,
    });
    const nowSec = Math.floor(Date.now() / 1000);
    const body = JSON.stringify({
      action: "report_call_state",
      call_session_id: "call-sess-1",
      property_id: "prop-1",
      status: "in_progress",
      webhook_event_id: "evt-1",
    });
    const sig = await signVoiceBridgeRequest(body, BRIDGE_SECRET, nowSec);
    const res = await handleVoiceSidebandBridgePost(makeSignedReq(body, sig), {
      secretsRaw: BRIDGE_SECRET,
      db,
      nowSec,
    });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      ok: false,
      error: "webhook_event_update_failed",
    });
    expect(failCallRow.status).toBe("sideband_failed");
    expect(failCallRow.error_code).toBe("prior_err_123");
    expect(failCallRow.updated_at).toBe("2026-12-29T00:00:00.000Z");
    expect(eventsStore[0].processed_at).toBeNull();
  });

  it("fails closed when report_voice_call_state_atomic RPC errors instead of concealing partial state", async () => {
    const { db } = createBridgeDbMock({
      callRow: {
        id: "call-sess-1",
        property_id: "prop-1",
        status: "accepted",
        provider_key: "openai_sip",
        provider_call_id: "rtc_1",
      },
    });
    (db as any).rpc = async () => ({ data: null, error: { message: "voice_call_update_conflict" } });
    const nowSec = Math.floor(Date.now() / 1000);
    const body = JSON.stringify({
      action: "report_call_state",
      call_session_id: "call-sess-1",
      property_id: "prop-1",
      status: "in_progress",
    });
    const sig = await signVoiceBridgeRequest(body, BRIDGE_SECRET, nowSec);
    const res = await handleVoiceSidebandBridgePost(makeSignedReq(body, sig), {
      secretsRaw: BRIDGE_SECRET,
      db,
      nowSec,
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ ok: false, error: "voice_call_update_conflict" });
  });

  it("registers migration 0109 report_voice_call_state_atomic with service_role-only grants", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const sql = readFileSync(
      resolve(process.cwd(), "drizzle/migrations/0109_voice_bridge_report_call_state_atomic.sql"),
      "utf8",
    );
    const journal = JSON.parse(
      readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
    );
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.report_voice_call_state_atomic");
    expect(sql).toContain("SECURITY DEFINER");
    expect(sql).toContain("FOR UPDATE");
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.report_voice_call_state_atomic");
    expect(sql).toContain("GRANT EXECUTE ON FUNCTION public.report_voice_call_state_atomic");
    expect(sql).toContain("TO service_role");
    expect(journal.entries.some((e: any) => e.idx === 109 && e.tag === "0109_voice_bridge_report_call_state_atomic")).toBe(true);
  });

  it("guards against terminal call-state regressions and allows idempotent finalize_call", async () => {
    const { db } = createBridgeDbMock({
      callRow: { id: "call-sess-1", property_id: "prop-1", status: "completed" },
    });
    const nowSec = Math.floor(Date.now() / 1000);

    for (const payload of [
      { action: "mark_accepted", call_session_id: "call-sess-1", property_id: "prop-1" },
      { action: "report_call_state", call_session_id: "call-sess-1", property_id: "prop-1", status: "in_progress" },
      { action: "finalize_call", call_session_id: "call-sess-1", property_id: "prop-1", status: "failed" },
    ]) {
      const raw = JSON.stringify(payload);
      const sig = await signVoiceBridgeRequest(raw, BRIDGE_SECRET, nowSec);
      const res = await handleVoiceSidebandBridgePost(makeSignedReq(raw, sig), {
        secretsRaw: BRIDGE_SECRET,
        db,
        nowSec,
      });
      expect(res.status).toBe(409);
    }

    // Same terminal status is idempotent
    const sameRaw = JSON.stringify({
      action: "finalize_call",
      call_session_id: "call-sess-1",
      property_id: "prop-1",
      status: "completed",
    });
    const sameSig = await signVoiceBridgeRequest(sameRaw, BRIDGE_SECRET, nowSec);
    const sameRes = await handleVoiceSidebandBridgePost(makeSignedReq(sameRaw, sameSig), {
      secretsRaw: BRIDGE_SECRET,
      db,
      nowSec,
    });
    expect(sameRes.status).toBe(200);
    expect(await sameRes.json()).toEqual({ ok: true, idempotent: true });
  });

  it("resolves VOICE_SIDEBAND_BRIDGE_SECRET and URL from process.env when no Worker env exists", () => {
    const prevSecret = process.env.VOICE_SIDEBAND_BRIDGE_SECRET;
    const prevUrl = process.env.VOICE_SIDEBAND_BRIDGE_URL;
    try {
      process.env.VOICE_SIDEBAND_BRIDGE_SECRET = "proc_secret_123";
      process.env.VOICE_SIDEBAND_BRIDGE_URL = "https://ops.hotelexcella.in/api/public/voice-sideband-bridge";
      expect(getVoiceBridgeSecret()).toBe("proc_secret_123");
      expect(getVoiceBridgeSecret("")).toBe("proc_secret_123");
      expect(getVoiceBridgeUrl()).toBe("https://ops.hotelexcella.in/api/public/voice-sideband-bridge");
      expect(getVoiceBridgeUrl("")).toBe("https://ops.hotelexcella.in/api/public/voice-sideband-bridge");
    } finally {
      if (prevSecret === undefined) delete process.env.VOICE_SIDEBAND_BRIDGE_SECRET;
      else process.env.VOICE_SIDEBAND_BRIDGE_SECRET = prevSecret;
      if (prevUrl === undefined) delete process.env.VOICE_SIDEBAND_BRIDGE_URL;
      else process.env.VOICE_SIDEBAND_BRIDGE_URL = prevUrl;
    }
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
      return new Response(JSON.stringify({ ok: true, result: { propertyName: "Hotel Excella" } }), {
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

    const serializedStore = JSON.stringify(Array.from(store.entries()));
    expect(serializedStore).not.toContain("sk-test-secret");
    expect(serializedStore).not.toContain(BRIDGE_SECRET);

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
