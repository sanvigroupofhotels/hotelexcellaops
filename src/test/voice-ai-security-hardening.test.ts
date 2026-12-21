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
      { id: "hotel-the-sunrise-inn", name: "Hotel The Sunrise Inn", active: true, address: "MVP", phone: "+918888877777", email: "stay@thesunriseinn.in" },
    ],
    app_settings: [],
    voice_knowledge_sources: [],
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
    ],
    voice_transfer_contacts: [
      { id: "tc-hex", property_id: "hotel-excella", label: "Excella Front Desk", destination_e164: "+919985908131", priority: 1, active: true, is_fallback: false },
    ],
    voice_transfer_logs: [],
    voice_actions: [],
    voice_webhook_events: [],
    voice_calls: [
      {
        id: "call-active",
        property_id: "hotel-excella",
        agent_id: "ag-hex",
        config_id: "cfg-hex",
        number_id: "num-hex",
        provider_key: "exotel",
        provider_call_id: "call-hex-live",
        status: "in_progress",
        ended_at: null,
      },
      {
        id: "call-active-2",
        property_id: "hotel-excella",
        agent_id: "ag-hex",
        config_id: "cfg-hex",
        number_id: "num-hex",
        provider_key: "exotel",
        provider_call_id: "call-hex-live-2",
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
      {
        id: "call-missing-agent",
        property_id: "hotel-excella",
        agent_id: null,
        config_id: "cfg-hex",
        status: "in_progress",
        ended_at: null,
      },
      {
        id: "call-wrong-config",
        property_id: "hotel-excella",
        agent_id: "ag-hex",
        config_id: "cfg-tsi",
        status: "in_progress",
        ended_at: null,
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
        security_deposit_amount: 1000,
        security_deposit_status: "held",
        deleted_at: null,
      },
      {
        id: "bk-cancelled",
        property_id: "hotel-excella",
        booking_reference: "HEXB-CANC01",
        guest_name: "Sita Devi",
        phone: "9848012345",
        check_in: "2026-12-24",
        check_out: "2026-12-25",
        room_details: "Maple × 1",
        status: "Cancelled",
        amount: 5000,
        advance_paid: 1000,
        deleted_at: null,
      },
      {
        id: "bk-settled",
        property_id: "hotel-excella",
        booking_reference: "HEXB-PAID01",
        guest_name: "Kiran Kumar",
        phone: "9848099999",
        check_in: "2026-12-25",
        check_out: "2026-12-26",
        room_details: "Oak × 1",
        status: "Full Paid",
        amount: 4500,
        advance_paid: 4500,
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
          const row = {
            id: item.id ?? `${tableName}-${seq++}`,
            created_at: item.created_at ?? new Date().toISOString(),
            ...item,
          };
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
      gte: (col: string, val: any) => {
        filters.push((r) => String(r?.[col] ?? "") >= String(val));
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
        await new Promise((r) => setTimeout(r, 2));
        const res = execute();
        return { data: Array.isArray(res.data) ? (res.data[0] ?? null) : res.data, error: res.error };
      },
      single: async () => {
        await new Promise((r) => setTimeout(r, 2));
        const res = execute();
        return { data: Array.isArray(res.data) ? (res.data[0] ?? null) : res.data, error: res.error };
      },
      then: (resolve: any, reject: any) =>
        new Promise((r) => setTimeout(r, 2)).then(() => execute()).then(resolve, reject),
    };
    return api;
  }

  return {
    from: (t: string) => makeBuilder(t),
    rpc: async (fnName: string, args: Record<string, any>) => {
      if (fnName === "consume_voice_booking_verification_attempt") {
        // Atomic synchronous check + insert before yielding, matching Postgres pg_advisory_xact_lock serialization.
        const actions = (tables.voice_actions ??= []);
        const windowMins = Number(args.p_window_minutes ?? 15);
        const maxAttempts = Number(args.p_max_attempts ?? 5);
        const windowStart = new Date(Date.now() - windowMins * 60 * 1000).toISOString();
        const count = actions.filter(
          (a) =>
            a.call_id === args.p_call_id &&
            a.property_id === args.p_property_id &&
            a.action_type === "booking_verification_attempt" &&
            String(a.created_at ?? "") >= windowStart,
        ).length;
        if (count >= maxAttempts) {
          await new Promise((r) => setTimeout(r, 2));
          return { data: { allowed: false, attempts: count, max_attempts: maxAttempts }, error: null };
        }
        const id = `va-${seq++}`;
        actions.push({
          id,
          call_id: args.p_call_id,
          property_id: args.p_property_id,
          action_type: "booking_verification_attempt",
          status: "failed",
          created_at: new Date().toISOString(),
        });
        await new Promise((r) => setTimeout(r, 2));
        return { data: { allowed: true, attempts: count + 1, max_attempts: maxAttempts, action_id: id }, error: null };
      }
      return { data: null, error: null };
    },
    tables,
  };
}

describe("HEOS Voice AI Phase 1.6 Security & Financial Hardening", () => {
  it("1. loadVerifiedCallSession rejects completed, ended, missing-agent, and mismatched-config sessions", async () => {
    const db = createSecurityMockDb();

    await expect(voiceToolGetPropertyInfo("call-completed", db)).rejects.toThrow(
      "Call session is closed or inactive.",
    );
    await expect(voiceToolGetPropertyInfo("call-ended-ts", db)).rejects.toThrow(
      "Call session is closed or inactive.",
    );
    await expect(voiceToolGetPropertyInfo("call-missing-agent", db)).rejects.toThrow(
      "Call session is closed or inactive.",
    );
    await expect(voiceToolGetPropertyInfo("call-wrong-config", db)).rejects.toThrow(
      "Call session is closed or inactive.",
    );
  });

  it("2. voiceToolSearchGuestBooking rejects bookingRef alone, bookingRef + 4 digits, and invalid calendar dates", async () => {
    const db = createSecurityMockDb();

    const refOnly = await voiceToolSearchGuestBooking("call-active", { bookingRef: "HEXB-5555AA" }, db);
    expect(refOnly.verified).toBe(false);

    const fourDigits = await voiceToolSearchGuestBooking(
      "call-active",
      { bookingRef: "HEXB-5555AA", guestPhone: "1075" },
      db,
    );
    expect(fourDigits.verified).toBe(false);

    const invalidCalendarDate = await voiceToolSearchGuestBooking(
      "call-active",
      { guestPhone: "9833311075", checkInDate: "2026-02-30" },
      db,
    );
    expect(invalidCalendarDate.verified).toBe(false);
  });

  it("3. voiceToolSearchGuestBooking reuses canonical HEOS balance (charges, held deposit, cancelled, full paid)", async () => {
    const db = createSecurityMockDb();

    const active = await voiceToolSearchGuestBooking(
      "call-active",
      { bookingRef: "HEXB-5555AA", guestPhone: "9833311075" },
      db,
    );
    expect(active).toEqual({
      verified: true,
      bookingReference: "HEXB-5555AA",
      guestFirstName: "Anand",
      checkIn: "2026-12-24",
      checkOut: "2026-12-26",
      roomType: "Oak Room × 1",
      status: "Checked-In",
      balanceDue: 7099, // 8000 + (599 + 500 charges) + 1000 held deposit - 3000 advance_paid
    });

    const cancelled = await voiceToolSearchGuestBooking(
      "call-active",
      { bookingRef: "HEXB-CANC01", guestPhone: "9848012345" },
      db,
    );
    expect(cancelled).toMatchObject({ verified: true, balanceDue: 0 });

    const settled = await voiceToolSearchGuestBooking(
      "call-active",
      { bookingRef: "HEXB-PAID01", guestPhone: "9848099999" },
      db,
    );
    expect(settled).toMatchObject({ verified: true, balanceDue: 0 });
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

  it("5. Webhook rejects provider mismatch, forged completion, and missing genuine provider_event_id", async () => {
    const db = createSecurityMockDb();

    const missingEventId = await handleVoiceInboundWebhook(
      {
        provider_key: "exotel",
        provider_call_id: "call-no-evt",
        To: "+918912345001",
      },
      db,
    );
    expect(missingEventId.status).toBe(400);
    expect(missingEventId.body.code).toBe("missing_call_identifiers");

    const mismatch = await handleVoiceInboundWebhook(
      {
        provider_key: "openai_sip",
        provider_event_id: "evt-mismatch-1",
        provider_call_id: "call-mismatch-1",
        To: "+918912345001",
        From: "+919876543210",
      },
      db,
    );
    expect(mismatch.status).toBe(403);
    expect(mismatch.body.code).toBe("provider_mismatch");

    const crossPropertyComplete = await handleVoiceInboundWebhook(
      {
        provider_key: "exotel",
        provider_event_id: "evt-forged-complete",
        event_type: "call_completed",
        provider_call_id: "call-hex-live",
        To: "+918912345002", // Sunrise DID trying to complete Excella call!
      },
      db,
    );
    expect(crossPropertyComplete.status).toBe(403);
    expect(crossPropertyComplete.body.code).toBe("call_identity_mismatch");
    expect(db.tables.voice_calls.find((c) => c.id === "call-active")?.status).toBe("in_progress");
  });

  it("6. Concurrent duplicate webhook delivery processes exactly one call and deduplicates the other", async () => {
    const db = createSecurityMockDb();

    const [r1, r2] = await Promise.all([
      handleVoiceInboundWebhook(
        {
          provider_key: "exotel",
          provider_event_id: "evt-concurrent-1",
          provider_call_id: "call-concurrent-1",
          To: "+918912345001",
          From: "+919876543210",
        },
        db,
      ),
      handleVoiceInboundWebhook(
        {
          provider_key: "exotel",
          provider_event_id: "evt-concurrent-1",
          provider_call_id: "call-concurrent-1",
          To: "+918912345001",
          From: "+919876543210",
        },
        db,
      ),
    ]);

    const accepted = [r1, r2].filter((r) => r.body.action === "accept");
    const deduped = [r1, r2].filter((r) => r.body.deduplicated === true);
    expect(accepted).toHaveLength(1);
    expect(deduped).toHaveLength(1);
    expect(db.tables.voice_webhook_events).toHaveLength(1);
    expect(db.tables.voice_webhook_events[0].payload.From).toBeUndefined();
  });

  it("7. Public webhook rejects unauthenticated requests even when simulation flags or sim_ IDs are supplied", () => {
    const reqWithSecret = new Request("https://example.com/api/public/voice-inbound", {
      method: "POST",
      headers: { "x-voice-webhook-secret": "top-secret" },
    });
    const reqWithoutSecret = new Request("https://example.com/api/public/voice-inbound", {
      method: "POST",
    });

    expect(verifyVoiceWebhookRequest(reqWithSecret, {}, "top-secret")).toBe(true);
    expect(verifyVoiceWebhookRequest(reqWithoutSecret, {}, "top-secret")).toBe(false);
    expect(
      verifyVoiceWebhookRequest(reqWithoutSecret, { simulation: true, provider_call_id: "sim_123" }, ""),
    ).toBe(false);
  });

  it("8. Atomic RPC rate limiter caps 8 simultaneous failed attempts at 5, expires after 15m, isolates sessions, and fails closed on DB error", async () => {
    const expiredAt = new Date(Date.now() - 20 * 60 * 1000).toISOString();
    const db = createSecurityMockDb({
      voice_actions: Array.from({ length: 5 }, (_, i) => ({
        id: `old-fail-${i}`,
        call_id: "call-active",
        property_id: "hotel-excella",
        action_type: "booking_verification_attempt",
        status: "failed",
        created_at: expiredAt,
      })),
    });

    const concurrent8 = await Promise.all(
      Array.from({ length: 8 }, () =>
        voiceToolSearchGuestBooking(
          "call-active",
          { bookingRef: "HEXB-5555AA", guestPhone: "9000000000" },
          db,
        ),
      ),
    );
    const rateLimitedCount = concurrent8.filter((r) => (r as any).rateLimited === true).length;
    const allowedCount = concurrent8.filter((r) => (r as any).rateLimited !== true).length;
    expect(allowedCount).toBe(5);
    expect(rateLimitedCount).toBe(3);

    // Different call session remains completely isolated and can verify immediately.
    const otherSession = await voiceToolSearchGuestBooking(
      "call-active-2",
      { bookingRef: "HEXB-5555AA", guestPhone: "9833311075" },
      db,
    );
    expect(otherSession.verified).toBe(true);

    // Fail closed if rate-limit RPC returns a database error.
    const failingDb = {
      ...db,
      rpc: async () => ({ data: null, error: new Error("rate_limit_rpc_unavailable") }),
    };
    await expect(
      voiceToolSearchGuestBooking(
        "call-active-2",
        { bookingRef: "HEXB-5555AA", guestPhone: "9833311075" },
        failingDb,
      ),
    ).rejects.toThrow("rate_limit_rpc_unavailable");
  });

  it("9. voiceToolGetPropertyInfo returns null check-in/check-out times when absent in app_settings", async () => {
    const db = createSecurityMockDb();
    const info = await voiceToolGetPropertyInfo("call-active", db);
    expect(info.checkInTime).toBeNull();
    expect(info.checkOutTime).toBeNull();
  });
});
