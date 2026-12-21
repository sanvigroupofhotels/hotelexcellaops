import { describe, expect, it } from "vitest";
import { handleVoiceInboundWebhook } from "@/lib/voice-inbound-server";
import {
  voiceToolGetPropertyInfo,
  voiceToolGetTransferTarget,
  voiceToolSearchGuestBooking,
} from "@/lib/voice-ai-tools";
import { verifyVoiceWebhookRequest } from "@/routes/api/public/voice-inbound";

function createSecurityMockDb(seed?: Partial<Record<string, any[]>>) {
  const tables: Record<string, any[]> = {
    properties: [
      { id: "hotel-excella", name: "Hotel Excella", active: true, address: "Beach Rd", phone: "+919985908131", email: "info@hotelexcella.in" },
    ],
    app_settings: [],
    voice_knowledge_sources: [],
    voice_agents: [
      { id: "ag-hex", property_id: "hotel-excella", name: "Excella AI", enabled: true, active_config_id: "cfg-hex" },
    ],
    voice_agent_configs: [{ id: "cfg-hex", property_id: "hotel-excella" }],
    voice_phone_numbers: [
      { id: "num-hex", property_id: "hotel-excella", agent_id: "ag-hex", did_e164: "+918912345001", provider_key: "exotel", active: true },
    ],
    voice_transfer_contacts: [
      { id: "tc-hex", property_id: "hotel-excella", label: "Excella Front Desk", destination_e164: "+919985908131", priority: 1, active: true, is_fallback: false },
    ],
    voice_transfer_logs: [],
    voice_webhook_events: [],
    voice_calls: [
      {
        id: "call-active",
        property_id: "hotel-excella",
        agent_id: "ag-hex",
        config_id: "cfg-hex",
        status: "in_progress",
        ended_at: null,
      },
      {
        id: "call-completed",
        property_id: "hotel-excella",
        agent_id: "ag-hex",
        config_id: "cfg-hex",
        status: "completed",
        ended_at: null,
      },
      {
        id: "call-ended-ts",
        property_id: "hotel-excella",
        agent_id: "ag-hex",
        config_id: "cfg-hex",
        status: "in_progress",
        ended_at: "2026-12-21T12:00:00Z",
      },
    ],
    bookings: [
      {
        id: "bk-1",
        property_id: "hotel-excella",
        booking_reference: "HEXB-5555AA",
        guest_name: "Anand Thite",
        phone: "+91 9833311075",
        check_in: "2026-12-24",
        check_out: "2026-12-26",
        room_details: "Oak Room × 1",
        status: "Checked-In",
        amount: 8000,
        advance_paid: 3000,
        deleted_at: null,
      },
    ],
    booking_charges: [
      { id: "chg-1", booking_id: "bk-1", amount: 599, category: "Food" },
      { id: "chg-2", booking_id: "bk-1", amount: 500, category: "Early Check-In" },
    ],
    ...seed,
  };

  let seq = 1;

  function makeBuilder(tableName: string) {
    const filters: Array<(row: any) => boolean> = [];
    let pendingInsert: any = null;
    let pendingUpdate: any = null;

    const execute = () => {
      const rows = tables[tableName] ?? (tables[tableName] = []);
      if (pendingInsert !== null) {
        const items = Array.isArray(pendingInsert) ? pendingInsert : [pendingInsert];
        if (tableName === "voice_webhook_events") {
          for (const item of items) {
            if (
              rows.some(
                (r) =>
                  r.provider_key === item.provider_key &&
                  r.provider_event_id === item.provider_event_id,
              )
            ) {
              return {
                data: null,
                error: { code: "23505", message: "duplicate key value violates unique constraint" },
              };
            }
          }
        }
        const inserted = items.map((item) => {
          const row = { id: item.id ?? `${tableName}-${seq++}`, ...item };
          rows.push(row);
          return row;
        });
        return { data: Array.isArray(pendingInsert) ? inserted : inserted[0], error: null };
      }
      if (pendingUpdate !== null) {
        const updated: any[] = [];
        for (const r of rows) {
          if (filters.every((f) => f(r))) {
            Object.assign(r, pendingUpdate);
            updated.push(r);
          }
        }
        return { data: updated, error: null };
      }
      return { data: rows.filter((r) => filters.every((f) => f(r))), error: null };
    };

    const api: any = {
      select: () => api,
      insert: (payload: any) => {
        pendingInsert = payload;
        return api;
      },
      update: (payload: any) => {
        pendingUpdate = payload;
        return api;
      },
      eq: (col: string, val: any) => {
        filters.push((r) => r?.[col] === val);
        return api;
      },
      is: (col: string, val: any) => {
        filters.push((r) => r?.[col] === val);
        return api;
      },
      in: (col: string, vals: any[]) => {
        filters.push((r) => vals.includes(r?.[col]));
        return api;
      },
      ilike: (col: string, val: string) => {
        const needle = val.toLowerCase();
        filters.push((r) => String(r?.[col] ?? "").toLowerCase() === needle);
        return api;
      },
      order: () => api,
      limit: () => api,
      maybeSingle: async () => {
        const res = execute();
        return { data: Array.isArray(res.data) ? (res.data[0] ?? null) : res.data, error: res.error };
      },
      single: async () => {
        const res = execute();
        return { data: Array.isArray(res.data) ? (res.data[0] ?? null) : res.data, error: res.error };
      },
      then: (resolve: any, reject: any) => Promise.resolve(execute()).then(resolve, reject),
    };
    return api;
  }

  return {
    from: (t: string) => makeBuilder(t),
    tables,
  };
}

describe("HEOS Voice AI Phase 1.6 Security & Financial Hardening", () => {
  it("1. loadVerifiedCallSession rejects calls with status 'completed' or with ended_at set", async () => {
    const db = createSecurityMockDb();

    await expect(voiceToolGetPropertyInfo("call-completed", db)).rejects.toThrow(
      "Call session is closed or inactive.",
    );
    await expect(voiceToolGetPropertyInfo("call-ended-ts", db)).rejects.toThrow(
      "Call session is closed or inactive.",
    );
  });

  it("2. voiceToolSearchGuestBooking rejects booking reference when phone/date confirmation is missing", async () => {
    const db = createSecurityMockDb();

    const refOnly = await voiceToolSearchGuestBooking(
      "call-active",
      { bookingRef: "HEXB-5555AA" },
      db,
    );
    expect(refOnly).toEqual({
      verified: false,
      message: "No verified reservation found matching the provided details.",
    });

    const wrongFactor = await voiceToolSearchGuestBooking(
      "call-active",
      { bookingRef: "HEXB-5555AA", checkInDate: "2026-12-29" },
      db,
    );
    expect(wrongFactor.verified).toBe(false);
  });

  it("3. voiceToolSearchGuestBooking calculates balance due including active booking_charges", async () => {
    const db = createSecurityMockDb();

    const res = await voiceToolSearchGuestBooking(
      "call-active",
      { bookingRef: "HEXB-5555AA", guestPhone: "1075" },
      db,
    );

    expect(res).toEqual({
      verified: true,
      bookingReference: "HEXB-5555AA",
      guestFirstName: "Anand",
      checkIn: "2026-12-24",
      checkOut: "2026-12-26",
      roomType: "Oak Room × 1",
      status: "Checked-In",
      balanceDue: 6099, // 8000 + (599 + 500) - 3000
    });
  });

  it("4. voice_transfer_logs records status as 'target_identified'", async () => {
    const db = createSecurityMockDb();

    const res = await voiceToolGetTransferTarget("call-active", { department: "front desk" }, db);
    expect(res).toMatchObject({
      targetIdentified: true,
      label: "Excella Front Desk",
      destinationE164: "+919985908131",
      status: "target_identified",
    });
    expect(db.tables.voice_transfer_logs).toHaveLength(1);
    expect(db.tables.voice_transfer_logs[0].status).toBe("target_identified");
  });

  it("5. Webhook rejects requests where provider_key does not match the DID's registered provider", async () => {
    const db = createSecurityMockDb();

    const res = await handleVoiceInboundWebhook(
      {
        provider_key: "openai_sip",
        provider_event_id: "evt-mismatch-1",
        provider_call_id: "call-mismatch-1",
        To: "+918912345001",
        From: "+919876543210",
      },
      db,
    );

    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ ok: false, code: "provider_mismatch" });
    expect(db.tables.voice_calls.some((c) => c.provider_call_id === "call-mismatch-1")).toBe(false);
  });

  it("6. Webhook deduplication handles duplicate event inserts atomically without throwing exceptions", async () => {
    const db = createSecurityMockDb();

    const first = await handleVoiceInboundWebhook(
      {
        provider_key: "exotel",
        provider_event_id: "evt-dup-1",
        provider_call_id: "call-dup-1",
        To: "+918912345001",
        From: "+919876543210",
      },
      db,
    );
    expect(first.status).toBe(200);
    expect(first.body.ok).toBe(true);

    const second = await handleVoiceInboundWebhook(
      {
        provider_key: "exotel",
        provider_event_id: "evt-dup-1",
        provider_call_id: "call-dup-1",
        To: "+918912345001",
        From: "+919876543210",
      },
      db,
    );
    expect(second.status).toBe(200);
    expect(second.body).toMatchObject({ ok: true, deduplicated: true });
    expect(db.tables.voice_webhook_events).toHaveLength(1);
    expect(db.tables.voice_webhook_events[0].payload.From).toBeUndefined();
  });

  it("7. voiceToolGetPropertyInfo returns null check-in/check-out times when absent in app_settings", async () => {
    const db = createSecurityMockDb();
    const info = await voiceToolGetPropertyInfo("call-active", db);
    expect(info.checkInTime).toBeNull();
    expect(info.checkOutTime).toBeNull();
  });

  it("8. verifyVoiceWebhookRequest enforces secret when configured and simulation flag when unset", () => {
    const reqWithSecret = new Request("https://example.com/api/public/voice-inbound", {
      method: "POST",
      headers: { "x-voice-webhook-secret": "top-secret" },
    });
    const reqWithoutSecret = new Request("https://example.com/api/public/voice-inbound", {
      method: "POST",
    });

    expect(verifyVoiceWebhookRequest(reqWithSecret, {}, "top-secret")).toBe(true);
    expect(verifyVoiceWebhookRequest(reqWithoutSecret, {}, "top-secret")).toBe(false);
    expect(verifyVoiceWebhookRequest(reqWithoutSecret, { provider_call_id: "real-1" }, "")).toBe(false);
    expect(verifyVoiceWebhookRequest(reqWithoutSecret, { provider_call_id: "sim_123" }, "")).toBe(true);
  });
});
