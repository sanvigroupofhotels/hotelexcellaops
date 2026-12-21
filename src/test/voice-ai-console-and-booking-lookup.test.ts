import { beforeEach, describe, expect, it, vi } from "vitest";
import { voiceToolSearchGuestBooking } from "@/lib/voice-ai-tools";

function createMockDb(seed?: Partial<Record<string, any[]>>) {
  const tables: Record<string, any[]> = {
    properties: [
      { id: "hotel-excella", name: "Hotel Excella", active: true },
      { id: "hotel-the-sunrise-inn", name: "Hotel The Sunrise Inn", active: true },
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
    ],
    voice_calls: [
      {
        id: "11111111-1111-4111-8111-111111111111",
        property_id: "hotel-excella",
        agent_id: "ag-hex",
        config_id: "cfg-hex",
        provider_key: "exotel",
        provider_call_id: "call-hex-1",
        direction: "inbound",
        caller_masked: "+91****3210",
        status: "in_progress",
        duration_seconds: 32,
        resolution: null,
        started_at: "2026-12-21T10:00:00Z",
      },
      {
        id: "22222222-2222-4222-8222-222222222222",
        property_id: "hotel-the-sunrise-inn",
        agent_id: "ag-tsi",
        config_id: "cfg-tsi",
        provider_key: "exotel",
        provider_call_id: "call-tsi-1",
        direction: "inbound",
        caller_masked: "+91****9999",
        status: "completed",
        duration_seconds: 75,
        resolution: "simulated_completed",
        started_at: "2026-12-21T11:00:00Z",
      },
    ],
    voice_webhook_events: [],
    voice_transfer_logs: [
      {
        id: "tl-1",
        call_id: "11111111-1111-4111-8111-111111111111",
        property_id: "hotel-excella",
        status: "initiated",
        created_at: "2026-12-21T10:01:00Z",
      },
    ],
    voice_actions: [
      {
        id: "act-1",
        call_id: "11111111-1111-4111-8111-111111111111",
        property_id: "hotel-excella",
        action_type: "get_property_info",
        status: "simulated",
        payload: {},
        created_at: "2026-12-21T10:00:30Z",
      },
    ],
    bookings: [
      {
        id: "bk-hex-1",
        property_id: "hotel-excella",
        booking_reference: "HEXB-1010AA",
        guest_name: "Anand Thite",
        phone: "+91 9833311075",
        check_in: "2026-12-24",
        check_out: "2026-12-26",
        room_details: "Oak Room × 1",
        status: "Advance Paid",
        amount: 9000,
        advance_paid: 3000,
        deleted_at: null,
        created_at: "2026-12-20T10:00:00Z",
      },
      {
        id: "bk-tsi-1",
        property_id: "hotel-the-sunrise-inn",
        booking_reference: "TSI-2020BB",
        guest_name: "Rama Rao",
        phone: "+91 9885827725",
        check_in: "2026-12-24",
        check_out: "2026-12-25",
        room_details: "Deluxe × 1",
        status: "Confirmed",
        amount: 4500,
        advance_paid: 0,
        deleted_at: null,
        created_at: "2026-12-20T11:00:00Z",
      },
      {
        id: "bk-hex-deleted",
        property_id: "hotel-excella",
        booking_reference: "HEXB-DEL999",
        guest_name: "Deleted Guest",
        phone: "9999988888",
        check_in: "2026-12-25",
        check_out: "2026-12-26",
        room_details: "Maple × 1",
        status: "Confirmed",
        amount: 5000,
        advance_paid: 0,
        deleted_at: "2026-12-20T12:00:00Z",
      },
    ],
    booking_charges: [],
    ...seed,
  };

  let seq = 100;

  function makeBuilder(tableName: string) {
    const filters: Array<(row: any) => boolean> = [];
    let pendingInsert: any = null;
    let pendingUpdate: any = null;
    let limitCount: number | null = null;
    let orderCol: string | null = null;
    let orderAsc = true;

    function execute() {
      const rows = tables[tableName] ?? [];
      if (pendingInsert !== null) {
        const items = (Array.isArray(pendingInsert) ? pendingInsert : [pendingInsert]).map((r) => ({
          id: r.id ?? `${tableName}-${++seq}`,
          created_at: r.created_at ?? new Date().toISOString(),
          ...r,
        }));
        tables[tableName] = [...rows, ...items];
        return { data: items, error: null };
      }
      if (pendingUpdate !== null) {
        const updated: any[] = [];
        tables[tableName] = rows.map((row) => {
          if (filters.every((fn) => fn(row))) {
            const next = { ...row, ...pendingUpdate };
            updated.push(next);
            return next;
          }
          return row;
        });
        return { data: updated, error: null };
      }
      let matched = rows.filter((row) => filters.every((fn) => fn(row)));
      if (orderCol) {
        matched = [...matched].sort((a, b) => {
          const av = a[orderCol!];
          const bv = b[orderCol!];
          if (av === bv) return 0;
          return (av < bv ? -1 : 1) * (orderAsc ? 1 : -1);
        });
      }
      if (limitCount !== null) matched = matched.slice(0, limitCount);
      return { data: matched, error: null };
    }

    const builder: any = {
      select: () => builder,
      insert: (payload: any) => {
        pendingInsert = payload;
        return builder;
      },
      update: (payload: any) => {
        pendingUpdate = payload;
        return builder;
      },
      eq: (col: string, val: any) => {
        filters.push((r) => r[col] === val);
        return builder;
      },
      gte: (col: string, val: any) => {
        filters.push((r) => String(r[col] ?? "") >= String(val));
        return builder;
      },
      is: (col: string, val: any) => {
        filters.push((r) => r[col] === val);
        return builder;
      },
      ilike: (col: string, val: string) => {
        const needle = val.toLowerCase();
        filters.push((r) => String(r[col] ?? "").toLowerCase() === needle);
        return builder;
      },
      order: (col: string, opts?: { ascending?: boolean }) => {
        orderCol = col;
        orderAsc = opts?.ascending !== false;
        return builder;
      },
      limit: (n: number) => {
        limitCount = n;
        return builder;
      },
      maybeSingle: () => {
        const res = execute();
        return Promise.resolve({ data: res.data[0] ?? null, error: res.error });
      },
      single: () => {
        const res = execute();
        return Promise.resolve({ data: res.data[0] ?? null, error: res.error });
      },
      then: (resolve: any, reject: any) => Promise.resolve(execute()).then(resolve, reject),
    };
    return builder;
  }

  return {
    from: (tableName: string) => makeBuilder(tableName),
    rpc: async (fnName: string, args: Record<string, any>) => {
      if (fnName === "consume_voice_booking_verification_attempt") {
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
          return { data: { allowed: false, attempts: count, max_attempts: maxAttempts }, error: null };
        }
        const id = `va-${++seq}`;
        actions.push({
          id,
          call_id: args.p_call_id,
          property_id: args.p_property_id,
          action_type: "booking_verification_attempt",
          status: "failed",
          created_at: new Date().toISOString(),
        });
        return { data: { allowed: true, attempts: count + 1, max_attempts: maxAttempts, action_id: id }, error: null };
      }
      return { data: null, error: null };
    },
    tables,
  };
}

describe("voiceToolSearchGuestBooking", () => {
  it("returns minimal disclosure for a verified bookingRef + full phone in the call session property", async () => {
    const db = createMockDb();
    const res = await voiceToolSearchGuestBooking(
      "11111111-1111-4111-8111-111111111111",
      { bookingRef: "hexb-1010aa", guestPhone: "9833311075" },
      db,
    );

    expect(res).toEqual({
      verified: true,
      bookingReference: "HEXB-1010AA",
      guestFirstName: "Anand",
      checkIn: "2026-12-24",
      checkOut: "2026-12-26",
      roomType: "Oak Room × 1",
      status: "Advance Paid",
      balanceDue: 6000,
    });
    expect((res as any).id).toBeUndefined();
    expect((res as any).phone).toBeUndefined();
    expect((res as any).guest_name).toBeUndefined();
  });

  it("enforces strict property isolation and rejects bookings from another property", async () => {
    const db = createMockDb();
    const res = await voiceToolSearchGuestBooking(
      "11111111-1111-4111-8111-111111111111",
      { bookingRef: "TSI-2020BB", guestPhone: "9885827725" },
      db,
    );

    expect(res).toEqual({
      verified: false,
      message: "No verified reservation found matching the provided details.",
    });
  });

  it("verifies by full 10-digit phone AND checkInDate, but rejects partial phone or missing checkInDate", async () => {
    const db = createMockDb();
    const withoutDate = await voiceToolSearchGuestBooking(
      "11111111-1111-4111-8111-111111111111",
      { guestPhone: "9833311075" },
      db,
    );
    expect(withoutDate.verified).toBe(false);

    const partialPhone = await voiceToolSearchGuestBooking(
      "11111111-1111-4111-8111-111111111111",
      { guestPhone: "1075", checkInDate: "2026-12-24" },
      db,
    );
    expect(partialPhone.verified).toBe(false);

    const withDate = await voiceToolSearchGuestBooking(
      "11111111-1111-4111-8111-111111111111",
      { guestPhone: "9833311075", checkInDate: "2026-12-24" },
      db,
    );
    expect(withDate).toMatchObject({
      verified: true,
      bookingReference: "HEXB-1010AA",
      guestFirstName: "Anand",
    });
  });

  it("ignores soft-deleted bookings", async () => {
    const db = createMockDb();
    const res = await voiceToolSearchGuestBooking(
      "11111111-1111-4111-8111-111111111111",
      { bookingRef: "HEXB-DEL999", guestPhone: "9999988888" },
      db,
    );
    expect(res.verified).toBe(false);
  });
});

let mockDb = createMockDb();
let mockContext = {
  supabase: {
    rpc: vi.fn(async (fnName: string): Promise<{ data: any; error: null }> => {
      if (fnName === "is_admin") return { data: true, error: null };
      if (fnName === "current_assigned_property_id") return { data: null, error: null };
      return { data: null, error: null };
    }),
  },
};

vi.mock("@/integrations/supabase/auth-middleware", () => ({
  requireSupabaseAuth: {},
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return mockDb;
  },
}));

describe("Phase 1.5 Voice AI server functions", () => {
  beforeEach(() => {
    mockDb = createMockDb();
    mockContext = {
      supabase: {
        rpc: vi.fn(async (fnName: string): Promise<{ data: any; error: null }> => {
          if (fnName === "is_admin") return { data: true, error: null };
          if (fnName === "current_assigned_property_id") return { data: null, error: null };
          return { data: null, error: null };
        }),
      },
    };
  });

  it("simulateVoiceInboundCall creates a call session for a valid DID and fails closed for unknown DIDs", async () => {
    const {
      executeSimulateVoiceInboundCall,
      simulateVoiceInboundCallInputSchema,
    } = await import("@/lib/voice-ai.functions");

    const okRes = await executeSimulateVoiceInboundCall({
      data: simulateVoiceInboundCallInputSchema.parse({
        did_e164: "+918912345001",
        from_phone: "+919876543210",
        provider_key: "exotel",
      }),
      context: mockContext as any,
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.callId).toBeTruthy();
    expect((okRes.route as any)?.propertyId).toBe("hotel-excella");

    const failRes = await executeSimulateVoiceInboundCall({
      data: simulateVoiceInboundCallInputSchema.parse({
        did_e164: "+910000000000",
        from_phone: "+919876543210",
        provider_key: "exotel",
      }),
      context: mockContext as any,
    });
    expect(failRes.ok).toBe(false);
    expect(failRes.code).toBe("unmapped_number");
  });

  it("getVoiceCallDetails enforces property access for non-admin staff", async () => {
    const {
      executeGetVoiceCallDetails,
      getVoiceCallDetailsInputSchema,
    } = await import("@/lib/voice-ai.functions");

    const adminView = await executeGetVoiceCallDetails({
      data: getVoiceCallDetailsInputSchema.parse({ call_id: "11111111-1111-4111-8111-111111111111" }),
      context: mockContext as any,
    });
    expect(adminView.propertyName).toBe("Hotel Excella");
    expect(adminView.transferLogs).toHaveLength(1);
    expect(adminView.actions).toHaveLength(1);

    mockContext.supabase.rpc = vi.fn(async (fnName: string) => {
      if (fnName === "is_admin") return { data: false, error: null };
      if (fnName === "current_assigned_property_id") return { data: "hotel-the-sunrise-inn", error: null };
      return { data: null, error: null };
    });

    await expect(
      executeGetVoiceCallDetails({
        data: getVoiceCallDetailsInputSchema.parse({ call_id: "11111111-1111-4111-8111-111111111111" }),
        context: mockContext as any,
      }),
    ).rejects.toThrow("You do not have access to this property's voice call details.");
  });

  it("saveVoiceAgentConfig persists create_guest_service_request only when explicitly enabled", async () => {
    const {
      executeSaveVoiceAgentConfig,
      saveVoiceAgentConfigInputSchema,
    } = await import("@/lib/voice-ai.functions");
    (mockContext.supabase as any).from = (tableName: string) => mockDb.from(tableName);
    const agentUuid = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    mockDb.tables.voice_agents.push({
      id: agentUuid,
      property_id: "hotel-excella",
      name: "Test Config Agent",
      enabled: true,
      active_config_id: null,
    });

    const disabledRes = await executeSaveVoiceAgentConfig({
      data: saveVoiceAgentConfigInputSchema.parse({
        agent_id: agentUuid,
        property_id: "hotel-excella",
        version: 1,
        languages: ["en-IN"],
        fallback_language: "en-IN",
        enable_guest_service_requests: false,
      }),
      context: mockContext as any,
    });
    expect(disabledRes.enabled_tools).not.toContain("create_guest_service_request");

    const enabledRes = await executeSaveVoiceAgentConfig({
      data: saveVoiceAgentConfigInputSchema.parse({
        agent_id: agentUuid,
        property_id: "hotel-excella",
        version: 2,
        languages: ["en-IN"],
        fallback_language: "en-IN",
        enable_guest_service_requests: true,
      }),
      context: mockContext as any,
    });
    expect(enabledRes.enabled_tools).toContain("create_guest_service_request");
  });
});
