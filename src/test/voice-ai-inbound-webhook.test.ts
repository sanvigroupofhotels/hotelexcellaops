import { describe, expect, it } from "vitest";
import { handleVoiceInboundWebhook } from "@/lib/voice-inbound-server";
import {
  voiceToolCheckAvailabilityAndRates,
  voiceToolGetPropertyInfo,
  voiceToolGetRoomTypes,
  voiceToolGetTransferTarget,
} from "@/lib/voice-ai-tools";

function createMockDb(seed?: Partial<Record<string, any[]>>) {
  const tables: Record<string, any[]> = {
    properties: [
      { id: "hotel-excella", name: "Hotel Excella", active: true, address: "Beach Road, Vizag", phone: "+919985908131", email: "info@hotelexcella.in" },
      { id: "hotel-the-sunrise-inn", name: "Hotel The Sunrise Inn", active: true, address: "MVP Colony, Vizag", phone: "+918888877777", email: "stay@thesunriseinn.in" },
    ],
    voice_agents: [
      { id: "ag-hex", property_id: "hotel-excella", name: "Excella AI", enabled: true, active_config_id: "cfg-hex" },
      { id: "ag-tsi", property_id: "hotel-the-sunrise-inn", name: "Sunrise AI", enabled: true, active_config_id: "cfg-tsi" },
    ],
    voice_agent_configs: [
      { id: "cfg-hex", property_id: "hotel-excella", agent_id: "ag-hex" },
      { id: "cfg-tsi", property_id: "hotel-the-sunrise-inn", agent_id: "ag-tsi" },
    ],
    voice_phone_numbers: [
      { id: "num-hex", property_id: "hotel-excella", agent_id: "ag-hex", did_e164: "+918912345001", provider_key: "exotel", active: true },
      { id: "num-tsi", property_id: "hotel-the-sunrise-inn", agent_id: "ag-tsi", did_e164: "+918912345002", provider_key: "exotel", active: true },
      { id: "num-disabled", property_id: "hotel-excella", agent_id: "ag-hex", did_e164: "+918912345099", provider_key: "exotel", active: false },
    ],
    voice_knowledge_sources: [
      { id: "kb-hex", property_id: "hotel-excella", title: "Parking", content: "Free valet parking at Excella.", language: "en-IN", status: "verified", updated_at: "2026-12-20T00:00:00Z" },
      { id: "kb-tsi", property_id: "hotel-the-sunrise-inn", title: "Breakfast", content: "Sunrise Inn serves complimentary South Indian breakfast.", language: "en-IN", status: "verified", updated_at: "2026-12-20T00:00:00Z" },
    ],
    voice_transfer_contacts: [
      { id: "tc-hex", property_id: "hotel-excella", label: "Excella Front Desk", destination_e164: "+919985908131", priority: 1, active: true, is_fallback: false },
      { id: "tc-tsi", property_id: "hotel-the-sunrise-inn", label: "Sunrise Reception", destination_e164: "+918888877777", priority: 1, active: true, is_fallback: false },
    ],
    voice_transfer_logs: [],
    voice_webhook_events: [],
    voice_calls: [],
    rooms: [
      { id: "r-hex-1", property_id: "hotel-excella", room_type: "Oak", active: true },
      { id: "r-tsi-1", property_id: "hotel-the-sunrise-inn", room_type: "Deluxe", active: true },
    ],
    room_rates: [
      { property_id: "hotel-excella", room_type: "Oak", default_rate: 3000, weekday_rate: 3000, weekend_rate: 3500 },
      { property_id: "hotel-the-sunrise-inn", room_type: "Deluxe", default_rate: 2200, weekday_rate: 2200, weekend_rate: 2600 },
    ],
    rate_overrides: [],
    app_settings: [],
    bookings: [],
    booking_items: [],
    room_maintenance: [],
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
      const matched = rows.filter((r) => filters.every((f) => f(r)));
      return { data: matched, error: null };
    };

    const api: any = {
      select: () => api,
      eq: (col: string, val: any) => {
        filters.push((r) => r?.[col] === val);
        return api;
      },
      in: (col: string, vals: any[]) => {
        filters.push((r) => vals.includes(r?.[col]));
        return api;
      },
      lt: (col: string, val: any) => {
        filters.push((r) => String(r?.[col] ?? "") < String(val));
        return api;
      },
      gte: (col: string, val: any) => {
        filters.push((r) => String(r?.[col] ?? "") >= String(val));
        return api;
      },
      gt: (col: string, val: any) => {
        filters.push((r) => String(r?.[col] ?? "") > String(val));
        return api;
      },
      order: () => api,
      insert: (payload: any) => {
        pendingInsert = payload;
        return api;
      },
      update: (payload: any) => {
        pendingUpdate = payload;
        return api;
      },
      maybeSingle: async () => {
        const res = execute();
        const first = Array.isArray(res.data) ? (res.data[0] ?? null) : res.data;
        return { data: first, error: res.error };
      },
      single: async () => {
        const res = execute();
        const first = Array.isArray(res.data) ? (res.data[0] ?? null) : res.data;
        return { data: first, error: res.error };
      },
      then: (resolve: any, reject: any) => Promise.resolve(execute()).then(resolve, reject),
    };
    return api;
  }

  return {
    tables,
    from: (name: string) => makeBuilder(name),
  };
}

describe("HEOS Voice AI Inbound Webhook & Read-Only Tools", () => {
  it("1. Excella Inbound Call creates voice_calls row locked to hotel-excella", async () => {
    const db = createMockDb();
    const res = await handleVoiceInboundWebhook(
      {
        provider_key: "exotel",
        provider_event_id: "evt-hex-1",
        CallSid: "call-hex-1",
        From: "+919876543210",
        To: "+918912345001",
      },
      db,
    );

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      ok: true,
      action: "accept",
      property_id: "hotel-excella",
      agent_id: "ag-hex",
    });
    expect(db.tables.voice_calls).toHaveLength(1);
    expect(db.tables.voice_calls[0].property_id).toBe("hotel-excella");
    expect(db.tables.voice_calls[0].caller_masked).toBe("+91••••3210");
  });

  it("2. Sunrise Inbound Call creates voice_calls row locked to hotel-the-sunrise-inn", async () => {
    const db = createMockDb();
    const res = await handleVoiceInboundWebhook(
      {
        provider_key: "exotel",
        provider_event_id: "evt-tsi-1",
        CallSid: "call-tsi-1",
        From: "+919876543210",
        To: "+918912345002",
      },
      db,
    );

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      ok: true,
      action: "accept",
      property_id: "hotel-the-sunrise-inn",
      agent_id: "ag-tsi",
    });
    expect(db.tables.voice_calls[0].property_id).toBe("hotel-the-sunrise-inn");
  });

  it("3. Unmapped DID fails closed with hangup and inserts zero active calls", async () => {
    const db = createMockDb();
    const res = await handleVoiceInboundWebhook(
      {
        provider_key: "exotel",
        provider_event_id: "evt-unknown-1",
        CallSid: "call-unknown-1",
        From: "+919876543210",
        To: "+919000000000",
      },
      db,
    );

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      ok: false,
      action: "hangup",
      code: "unmapped_number",
    });
    expect(db.tables.voice_calls).toHaveLength(0);
    expect(db.tables.voice_webhook_events[0].processing_error).toBe("unmapped_number");
  });

  it("4. Inactive / disabled DID fails closed with number_disabled", async () => {
    const db = createMockDb();
    const res = await handleVoiceInboundWebhook(
      {
        provider_key: "exotel",
        provider_event_id: "evt-disabled-1",
        CallSid: "call-disabled-1",
        From: "+919876543210",
        To: "+918912345099",
      },
      db,
    );

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      ok: false,
      action: "hangup",
      code: "number_disabled",
    });
    expect(db.tables.voice_calls).toHaveLength(0);
  });

  it("5. Read-only tools lock strictly to the call session's property with zero cross-property leakage", async () => {
    const db = createMockDb();
    const callRes = await handleVoiceInboundWebhook(
      {
        provider_key: "exotel",
        provider_event_id: "evt-tsi-tools",
        CallSid: "call-tsi-tools",
        From: "+919876543210",
        To: "+918912345002",
      },
      db,
    );
    const callId = (callRes.body as any).call_id as string;

    const info = await voiceToolGetPropertyInfo(callId, db);
    expect(info.propertyId).toBe("hotel-the-sunrise-inn");
    expect(info.knowledgeSources.every((k) => k.id === "kb-tsi")).toBe(true);

    const roomTypes = await voiceToolGetRoomTypes(callId, db);
    expect(roomTypes.propertyId).toBe("hotel-the-sunrise-inn");
    expect(roomTypes.roomTypes.map((r) => r.roomType)).toEqual(["Deluxe"]);

    const avail = await voiceToolCheckAvailabilityAndRates(
      callId,
      { checkIn: "2026-12-26", checkOut: "2026-12-27", adults: 2 },
      db,
    );
    expect(avail.propertyId).toBe("hotel-the-sunrise-inn");
    expect(avail.availableCategories.map((c) => c.roomType)).toEqual(["Deluxe Room"]);

    const transfer = await voiceToolGetTransferTarget(callId, { department: "reception" }, db);
    expect(transfer.propertyId).toBe("hotel-the-sunrise-inn");
    expect(transfer.destinationE164).toBe("+918888877777");
    expect(db.tables.voice_transfer_logs).toHaveLength(1);
    expect(db.tables.voice_transfer_logs[0].property_id).toBe("hotel-the-sunrise-inn");
  });

  it("6. Webhook deduplicates identical (provider_key, provider_event_id) replays and handles call_completed", async () => {
    const db = createMockDb();
    const first = await handleVoiceInboundWebhook(
      {
        provider_key: "exotel",
        provider_event_id: "evt-dup-1",
        CallSid: "call-dup-1",
        From: "+919876543210",
        To: "+918912345001",
      },
      db,
    );
    expect(first.body).toMatchObject({ ok: true, action: "accept" });

    const replay = await handleVoiceInboundWebhook(
      {
        provider_key: "exotel",
        provider_event_id: "evt-dup-1",
        CallSid: "call-dup-1",
        From: "+919876543210",
        To: "+918912345001",
      },
      db,
    );
    expect(replay.status).toBe(200);
    expect(replay.body).toMatchObject({ ok: true, deduplicated: true });
    expect(db.tables.voice_calls).toHaveLength(1);

    const endRes = await handleVoiceInboundWebhook(
      {
        provider_key: "exotel",
        provider_event_id: "evt-dup-end",
        event_type: "call_completed",
        CallSid: "call-dup-1",
        To: "+918912345001",
        duration_seconds: 95,
      },
      db,
    );
    expect(endRes.body).toMatchObject({ ok: true, action: "completed" });
    expect(db.tables.voice_calls[0].status).toBe("completed");
    expect(db.tables.voice_calls[0].duration_seconds).toBe(95);
  });
});
