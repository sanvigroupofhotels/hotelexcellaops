import { describe, expect, it } from "vitest";
import {
  createPropertyScopedServiceTicket,
  isAssignmentActiveOnBusinessDate,
  listActiveRoomAssignmentsForBusinessDate,
} from "@/lib/guest-service-desk-server";
import { toLocalYMD } from "@/lib/utils";
import { voiceToolCreateGuestServiceRequest } from "@/lib/voice-ai-tools";

function addDaysYmd(ymd: string, days: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function createGuestServiceMockDb(seed?: Partial<Record<string, any[]>>, opts?: {
  failAuditUpdate?: boolean;
  failTicketInsert?: boolean;
  failSafetyNotification?: boolean;
  simulate42703?: boolean;
  failClaimLookup?: boolean;
  onFirstLeaseCheck?: () => Promise<void>;
  onBeforeFencedInsert?: () => Promise<void>;
}) {
  const tables: Record<string, any[]> = {
    properties: [
      { id: "hotel-excella", name: "Hotel Excella", active: true },
      { id: "hotel-the-sunrise-inn", name: "Hotel The Sunrise Inn", active: true },
    ],
    voice_agents: [
      { id: "ag-hex", property_id: "hotel-excella", name: "Excella AI", enabled: true, active_config_id: "cfg-hex" },
      { id: "ag-hex-no-tool", property_id: "hotel-excella", name: "Excella Info Only", enabled: true, active_config_id: "cfg-hex-no-tool" },
    ],
    voice_agent_configs: [
      {
        id: "cfg-hex",
        property_id: "hotel-excella",
        agent_id: "ag-hex",
        enabled_tools: ["create_guest_service_request"],
      },
      {
        id: "cfg-hex-no-tool",
        property_id: "hotel-excella",
        agent_id: "ag-hex-no-tool",
        enabled_tools: ["get_property_info"],
      },
    ],
    voice_calls: [
      {
        id: "call-hex-1",
        property_id: "hotel-excella",
        agent_id: "ag-hex",
        config_id: "cfg-hex",
        status: "in_progress",
        ended_at: null,
      },
      {
        id: "call-hex-no-tool",
        property_id: "hotel-excella",
        agent_id: "ag-hex-no-tool",
        config_id: "cfg-hex-no-tool",
        status: "in_progress",
        ended_at: null,
      },
    ],
    voice_transfer_contacts: [
      {
        id: "tc-hex",
        property_id: "hotel-excella",
        label: "Excella Front Desk",
        destination_e164: "+919985908131",
        priority: 1,
        active: true,
        is_fallback: false,
      },
    ],
    voice_transfer_logs: [],
    voice_actions: [],
    rooms: [
      { id: "rm-hex-201", property_id: "hotel-excella", room_number: "201", active: true },
      { id: "rm-hex-202", property_id: "hotel-excella", room_number: "202", active: true },
      { id: "rm-tsi-101", property_id: "hotel-the-sunrise-inn", room_number: "101", active: true },
    ],
    bookings: [
      {
        id: "bk-hex-201",
        property_id: "hotel-excella",
        user_id: "staff-1",
        customer_id: "cust-1",
        booking_reference: "HEXB-201AA",
        guest_name: "Anand Thite",
        phone: "+91 9833311075",
        status: "Checked-In",
      },
      {
        id: "bk-hex-202",
        property_id: "hotel-excella",
        user_id: "staff-1",
        customer_id: "cust-2",
        booking_reference: "HEXB-202BB",
        guest_name: "Checked Out Guest",
        phone: "+91 9848000000",
        status: "Checked-Out",
      },
      {
        id: "bk-tsi-101",
        property_id: "hotel-the-sunrise-inn",
        user_id: "staff-2",
        customer_id: "cust-3",
        booking_reference: "TSI-101CC",
        guest_name: "Sunrise Guest",
        phone: "+91 9885827725",
        status: "Checked-In",
      },
    ],
    booking_room_assignments: [
      {
        id: "bra-1",
        room_id: "rm-hex-201",
        booking_id: "bk-hex-201",
        start_date: toLocalYMD(),
        end_date: addDaysYmd(toLocalYMD(), 2),
        ended_reason: null,
      },
      {
        id: "bra-2",
        room_id: "rm-hex-202",
        booking_id: "bk-hex-202",
        start_date: toLocalYMD(),
        end_date: addDaysYmd(toLocalYMD(), 2),
        ended_reason: null,
      },
      {
        id: "bra-3",
        room_id: "rm-tsi-101",
        booking_id: "bk-tsi-101",
        start_date: toLocalYMD(),
        end_date: addDaysYmd(toLocalYMD(), 2),
        ended_reason: null,
      },
    ],
    user_roles: [{ user_id: "staff-1", role: "admin" }],
    hk_restock_requests: [],
    housekeeping_tasks: [],
    complaints: [],
    notifications: [],
    ...seed,
  };

  let seq = 1;
  let leaseChecksSeen = 0;
  let fencedCallsSeen = 0;

  function makeBuilder(tableName: string) {
    const filters: Array<(r: any) => boolean> = [];
    let pendingInsert: any = null;
    let pendingUpdate: any = null;

    const executeSync = () => {
      const rows = tables[tableName] ?? (tables[tableName] = []);
      if (pendingInsert !== null) {
        if (opts?.failSafetyNotification && tableName === "notifications") {
          return { data: null, error: new Error("simulated_notification_failure") };
        }
        if (
          opts?.failTicketInsert &&
          (tableName === "hk_restock_requests" ||
            tableName === "housekeeping_tasks" ||
            tableName === "complaints")
        ) {
          return { data: null, error: new Error("simulated_ticket_insert_failure") };
        }
        const items = Array.isArray(pendingInsert) ? pendingInsert : [pendingInsert];
        if (
          opts?.simulate42703 &&
          (tableName === "hk_restock_requests" ||
            tableName === "housekeeping_tasks" ||
            tableName === "complaints") &&
          items.some((i) => "request_source" in i)
        ) {
          return { data: null, error: { code: "42703", message: 'column "request_source" does not exist' } };
        }
        if (tableName === "voice_actions") {
          for (const item of items) {
            if (item.idempotency_key && rows.some((r) => r.idempotency_key === item.idempotency_key)) {
              return { data: null, error: { code: "23505", message: "duplicate key value violates unique constraint" } };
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
        if (opts?.failAuditUpdate && tableName === "voice_actions" && pendingUpdate.entity_id != null) {
          return { data: null, error: new Error("simulated_audit_update_failure") };
        }
        const updated: any[] = [];
        for (const r of rows) {
          if (filters.every((f) => f(r))) {
            Object.assign(r, pendingUpdate);
            updated.push(r);
          }
        }
        return { data: updated, error: null };
      }

      if (
        opts?.failClaimLookup &&
        (tableName === "hk_restock_requests" ||
          tableName === "housekeeping_tasks" ||
          tableName === "complaints") &&
        pendingInsert === null &&
        pendingUpdate === null
      ) {
        return { data: null, error: new Error("simulated_claim_lookup_failure") };
      }

      let matched = rows.filter((r) => filters.every((f) => f(r)));
      if (tableName === "booking_room_assignments") {
        matched = matched.map((a) => ({
          ...a,
          bookings: (tables.bookings ?? []).find((b) => b.id === a.booking_id) ?? null,
        }));
      }
      return { data: matched, error: null };
    };

    const api: any = {
      select: () => api,
      insert: (p: any) => {
        pendingInsert = p;
        return api;
      },
      update: (p: any) => {
        pendingUpdate = p;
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
      lte: (col: string, val: any) => {
        filters.push((r) => String(r?.[col] ?? "") <= String(val));
        return api;
      },
      gt: (col: string, val: any) => {
        filters.push((r) => String(r?.[col] ?? "") > String(val));
        return api;
      },
      ilike: (col: string, pattern: string) => {
        const needle = pattern.replace(/^%|%$/g, "").toLowerCase();
        filters.push((r) => String(r?.[col] ?? "").toLowerCase().includes(needle));
        return api;
      },
      order: () => api,
      limit: () => api,
      maybeSingle: async () => {
        if (
          opts?.onFirstLeaseCheck &&
          tableName === "voice_actions" &&
          pendingInsert === null &&
          pendingUpdate === null &&
          filters.length === 3 &&
          leaseChecksSeen === 0
        ) {
          leaseChecksSeen += 1;
          await opts.onFirstLeaseCheck();
        }
        await new Promise((r) => setTimeout(r, 1));
        const res = executeSync();
        return { data: Array.isArray(res.data) ? (res.data[0] ?? null) : res.data, error: res.error };
      },
      single: async () => {
        await new Promise((r) => setTimeout(r, 1));
        const res = executeSync();
        return { data: Array.isArray(res.data) ? (res.data[0] ?? null) : res.data, error: res.error };
      },
      then: (resolve: any, reject: any) =>
        new Promise((r) => setTimeout(r, 1)).then(() => executeSync()).then(resolve, reject),
    };
    return api;
  }

  return {
    from: (t: string) => makeBuilder(t),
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
        const id = `va-rl-${seq++}`;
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
      if (fnName === "create_fenced_voice_service_ticket") {
        if (opts?.onBeforeFencedInsert && fencedCallsSeen === 0) {
          fencedCallsSeen += 1;
          await opts.onBeforeFencedInsert();
        }
        if (opts?.failTicketInsert) {
          return { data: null, error: new Error("simulated_ticket_insert_failure") };
        }
        const actions = (tables.voice_actions ??= []);
        const claim = actions.find(
          (a) =>
            a.id === args.p_claim_id &&
            a.call_id === args.p_call_id &&
            a.property_id === args.p_property_id &&
            a.status === "pending" &&
            a.error_code === args.p_lease_token,
        );
        if (!claim) {
          return { data: { ok: false, lease_lost: true }, error: null };
        }
        const tbl = String(args.p_service_table);
        const rows = (tables[tbl] ??= []);
        const ticketId = `${tbl}-${seq++}`;
        const row: Record<string, any> =
          tbl === "hk_restock_requests"
            ? {
                id: ticketId,
                property_id: args.p_property_id,
                room_id: args.p_room_id,
                item_name: args.p_item_name,
                quantity: args.p_quantity,
                priority: "normal",
                status: "pending",
                requested_by_name: args.p_requested_by_name,
                notes: args.p_description,
                ...(opts?.simulate42703
                  ? {}
                  : { sla_minutes: args.p_sla_minutes, sla_due_at: args.p_sla_due_at, request_source: args.p_request_source }),
              }
            : tbl === "housekeeping_tasks"
              ? {
                  id: ticketId,
                  room_id: args.p_room_id,
                  booking_id: args.p_booking_id,
                  business_date: args.p_business_date,
                  type: "continue_service",
                  state: "open",
                  remarks: args.p_description,
                  ...(opts?.simulate42703
                    ? {}
                    : { sla_minutes: args.p_sla_minutes, sla_due_at: args.p_sla_due_at, request_source: args.p_request_source }),
                }
              : (() => {
                  const priorityKey = String(args.p_priority ?? "normal").trim().toLowerCase() || "normal";
                  const complaintPriorityMap: Record<string, string> = {
                    urgent: "Critical",
                    critical: "Critical",
                    high: "High",
                    medium: "Medium",
                    normal: "Medium",
                    low: "Low",
                  };
                  const mappedPriority = complaintPriorityMap[priorityKey];
                  if (!mappedPriority) {
                    throw new Error(`Invalid complaint priority: ${args.p_priority}`);
                  }
                  return {
                    id: ticketId,
                    user_id: args.p_owner_user_id,
                    property_id: args.p_property_id,
                    complaint_type: "General",
                    booking_id: args.p_booking_id,
                    customer_id: args.p_customer_id,
                    category: args.p_category,
                    priority: mappedPriority,
                    status: "Open",
                    entered_by_name: args.p_requested_by_name,
                    description: args.p_description,
                    ...(opts?.simulate42703
                      ? {}
                      : { sla_minutes: args.p_sla_minutes, sla_due_at: args.p_sla_due_at, request_source: args.p_request_source }),
                  };
                })();
        rows.push(row);
        claim.status = "succeeded";
        claim.entity_type = tbl;
        claim.entity_id = ticketId;
        claim.error_code = null;
        return { data: { ok: true, ticket_id: ticketId, service_table: tbl }, error: null };
      }
      return { data: null, error: null };
    },
    tables,
  };
}

describe("Item A — Voice AI In-Stay Guest Service Desk Tool", () => {
  it("1. creates restock, cleaning, and maintenance tickets in canonical HEOS tables for verified Checked-In stays", async () => {
    const db = createGuestServiceMockDb();

    const towels = await voiceToolCreateGuestServiceRequest(
      "call-hex-1",
      { roomNumber: "201", guestPhone: "9833311075", itemKey: "extra_towels", quantity: 2 },
      db,
    );
    expect(towels).toMatchObject({
      created: true,
      serviceTable: "hk_restock_requests",
      label: "2 × Extra Towels",
      department: "Housekeeping",
    });
    expect(db.tables.hk_restock_requests).toHaveLength(1);
    expect(db.tables.notifications).toHaveLength(1);

    const cleaning = await voiceToolCreateGuestServiceRequest(
      "call-hex-1",
      { roomNumber: "201", guestPhone: "9833311075", bookingRef: "HEXB-201AA", itemKey: "room_cleaning" },
      db,
    );
    expect(cleaning).toMatchObject({ created: true, serviceTable: "housekeeping_tasks" });
    expect(db.tables.housekeeping_tasks).toHaveLength(1);

    const ac = await voiceToolCreateGuestServiceRequest(
      "call-hex-1",
      { roomNumber: "201", guestPhone: "9833311075", itemKey: "ac_issue", notes: "AC not cooling" },
      db,
    );
    expect(ac).toMatchObject({ created: true, serviceTable: "complaints", department: "Maintenance" });
    expect(db.tables.complaints).toHaveLength(1);
  });

  it("2. rejects room-number-only, surname-only, wrong credentials, checked-out rooms, and cross-property access", async () => {
    const db = createGuestServiceMockDb();

    const roomOnly = await voiceToolCreateGuestServiceRequest(
      "call-hex-1",
      { roomNumber: "201", itemKey: "water_bottles" },
      db,
    );
    expect(roomOnly).toMatchObject({ created: false, verified: false, escalateToReception: true });

    const roomPlusSurnameOnly = await voiceToolCreateGuestServiceRequest(
      "call-hex-1",
      { roomNumber: "201", guestPhone: "Thite", itemKey: "water_bottles" },
      db,
    );
    expect(roomPlusSurnameOnly).toMatchObject({ created: false, verified: false });

    const bookingRefOnly = await voiceToolCreateGuestServiceRequest(
      "call-hex-1",
      { roomNumber: "201", bookingRef: "HEXB-201AA", itemKey: "water_bottles" },
      db,
    );
    expect(bookingRefOnly).toMatchObject({ created: false, verified: false, escalateToReception: true });

    const wrongPhone = await voiceToolCreateGuestServiceRequest(
      "call-hex-1",
      { roomNumber: "201", guestPhone: "9000000000", itemKey: "water_bottles" },
      db,
    );
    expect(wrongPhone).toMatchObject({ created: false, verified: false });

    const checkedOutRoom = await voiceToolCreateGuestServiceRequest(
      "call-hex-1",
      { roomNumber: "202", guestPhone: "9848000000", itemKey: "water_bottles" },
      db,
    );
    expect(checkedOutRoom).toMatchObject({ created: false, verified: false });

    const crossProperty = await voiceToolCreateGuestServiceRequest(
      "call-hex-1",
      { roomNumber: "101", guestPhone: "9885827725", itemKey: "water_bottles" },
      db,
    );
    expect(crossProperty).toMatchObject({ created: false, verified: false });
    expect(db.tables.hk_restock_requests).toHaveLength(0);
  });

  it("3. enforces enabled_tools permission gating in voice_agent_configs", async () => {
    const db = createGuestServiceMockDb();
    await expect(
      voiceToolCreateGuestServiceRequest(
        "call-hex-no-tool",
        { roomNumber: "201", guestPhone: "9833311075", itemKey: "water_bottles" },
        db,
      ),
    ).rejects.toThrow("Guest service request tool is not enabled for this agent configuration.");
  });

  it("4. enforces atomic idempotency across concurrent duplicate requests and sequential retries", async () => {
    const db = createGuestServiceMockDb();

    const [r1, r2] = await Promise.all([
      voiceToolCreateGuestServiceRequest(
        "call-hex-1",
        { roomNumber: "201", guestPhone: "9833311075", itemKey: "water_bottles" },
        db,
      ),
      voiceToolCreateGuestServiceRequest(
        "call-hex-1",
        { roomNumber: "201", guestPhone: "9833311075", itemKey: "water_bottles" },
        db,
      ),
    ]);

    expect(db.tables.hk_restock_requests).toHaveLength(1);
    const createdOrInProgress = [r1, r2].filter((r) => r.created || (r as any).inProgress);
    expect(createdOrInProgress).toHaveLength(2);

    const retry = await voiceToolCreateGuestServiceRequest(
      "call-hex-1",
      { roomNumber: "201", guestPhone: "9833311075", itemKey: "water_bottles" },
      db,
    );
    expect(retry).toMatchObject({
      created: true,
      deduplicated: true,
      ticketId: db.tables.hk_restock_requests[0].id,
    });
    expect(db.tables.hk_restock_requests).toHaveLength(1);
  });

  it("5. handles ticket creation failure cleanly and fences failure updates against newer leases", async () => {
    const dbTicketFail = createGuestServiceMockDb(undefined, { failTicketInsert: true });
    const failRes = await voiceToolCreateGuestServiceRequest(
      "call-hex-1",
      { roomNumber: "201", guestPhone: "9833311075", itemKey: "extra_towels" },
      dbTicketFail,
    );
    expect(failRes).toMatchObject({ created: false, error: true, escalateToReception: true });
    expect(dbTicketFail.tables.hk_restock_requests).toHaveLength(0);
    expect(dbTicketFail.tables.voice_actions.some((a) => a.status === "failed")).toBe(true);

    // Pre-existing pending claim with a pre-created ticket recovers cleanly via [Claim:<id>] under 42703.
    const dbRecover = createGuestServiceMockDb({
      voice_actions: [
        {
          id: "va-recover-1",
          call_id: "call-hex-1",
          property_id: "hotel-excella",
          action_type: "create_guest_service_request",
          status: "pending",
          idempotency_key: "svc_call-hex-1_rm-hex-201_extra_towels",
          created_at: new Date().toISOString(),
        },
      ],
      hk_restock_requests: [
        {
          id: "hk-existing-1",
          property_id: "hotel-excella",
          room_id: "rm-hex-201",
          item_name: "Extra Towels",
          notes: "[Guest Voice · 15m SLA] Extra Towels [Claim:va-recover-1]",
        },
      ],
    });
    const recovered = await voiceToolCreateGuestServiceRequest(
      "call-hex-1",
      { roomNumber: "201", guestPhone: "9833311075", itemKey: "extra_towels" },
      dbRecover,
    );
    expect(recovered).toMatchObject({
      created: true,
      deduplicated: true,
      recovered: true,
      ticketId: "hk-existing-1",
    });
    expect(dbRecover.tables.hk_restock_requests).toHaveLength(1);
  });

  it("6. bypasses ticket creation for medical/safety emergencies, sends urgent staff alert, and falls back honestly if alert fails", async () => {
    const db = createGuestServiceMockDb();
    const res = await voiceToolCreateGuestServiceRequest(
      "call-hex-1",
      {
        roomNumber: "201",
        itemKey: "service_recovery",
        notes: "Guest has chest pain and needs a doctor urgently",
      },
      db,
    );

    expect(res).toMatchObject({
      created: false,
      escalated: true,
      staffAlertSent: true,
      reason: "safety_or_medical_escalation",
      transferStatus: "target_identified",
    });
    expect(db.tables.complaints).toHaveLength(0);
    expect(db.tables.hk_restock_requests).toHaveLength(0);
    expect(db.tables.notifications).toHaveLength(1);
    expect(db.tables.notifications[0].priority).toBe("urgent");
    expect(db.tables.voice_transfer_logs[0].status).toBe("target_identified");
    expect(db.tables.voice_actions.some((a) => a.action_type === "safety_escalation")).toBe(true);

    // If staff notification fails, must NOT claim staff were notified.
    const dbAlertFail = createGuestServiceMockDb(undefined, { failSafetyNotification: true });
    const alertFailRes = await voiceToolCreateGuestServiceRequest(
      "call-hex-1",
      {
        roomNumber: "201",
        itemKey: "service_recovery",
        notes: "Fire and smoke in room",
      },
      dbAlertFail,
    );
    expect(alertFailRes).toMatchObject({
      created: false,
      escalated: true,
      staffAlertSent: false,
    });
    expect(alertFailRes.message).toContain("could not send an automated alert");
    expect(dbAlertFail.tables.complaints).toHaveLength(0);
  });

  it("7. preserves canonical portal behavior via createPropertyScopedServiceTicket (regression)", async () => {
    const db = createGuestServiceMockDb();
    const res = await createPropertyScopedServiceTicket(db, {
      propertyId: "hotel-excella",
      roomId: "rm-hex-201",
      roomNumber: "201",
      booking: { id: "bk-hex-201", user_id: "staff-1", customer_id: "cust-1" },
      itemKey: "water_bottles",
      quantity: 2,
      requestSource: "guest_qr",
    });

    expect(res).toMatchObject({
      ok: true,
      serviceTable: "hk_restock_requests",
      label: "2 × Extra Water Bottles",
      department: "Housekeeping",
      slaMinutes: 15,
    });
    expect(db.tables.hk_restock_requests[0].request_source).toBe("guest_qr");
    expect(db.tables.notifications).toHaveLength(1);
  });

  it("8. dry-run simulation validates stay & safety without writing tickets, alerts, or notifications", async () => {
    const db = createGuestServiceMockDb();
    const dryRes = await voiceToolCreateGuestServiceRequest(
      "call-hex-1",
      { roomNumber: "201", guestPhone: "9833311075", itemKey: "extra_towels", quantity: 2 },
      db,
      { dryRun: true },
    );
    expect(dryRes).toMatchObject({
      dryRun: true,
      created: false,
      simulatedCreated: true,
      serviceTable: "hk_restock_requests",
    });

    const drySafety = await voiceToolCreateGuestServiceRequest(
      "call-hex-1",
      { roomNumber: "201", itemKey: "service_recovery", notes: "Smoke in room" },
      db,
      { dryRun: true },
    );
    expect(drySafety).toMatchObject({
      dryRun: true,
      created: false,
      escalated: true,
      staffAlertSent: false,
      transferStatus: "simulated_target_identified",
    });

    expect(db.tables.hk_restock_requests).toHaveLength(0);
    expect(db.tables.housekeeping_tasks).toHaveLength(0);
    expect(db.tables.complaints).toHaveLength(0);
    expect(db.tables.notifications).toHaveLength(0);
    expect(db.tables.voice_transfer_logs).toHaveLength(0);
    expect(db.tables.voice_actions).toHaveLength(0);
  });

  it("9. reclaims failed claims atomically across concurrent retries and recovers under 42703 fallback", async () => {
    const opts = { failTicketInsert: true, failAuditUpdate: false, simulate42703: true };
    const db = createGuestServiceMockDb(undefined, opts);

    // First attempt fails at ticket creation -> claim is marked status='failed'.
    const first = await voiceToolCreateGuestServiceRequest(
      "call-hex-1",
      { roomNumber: "201", guestPhone: "9833311075", itemKey: "water_bottles" },
      db,
    );
    expect(first).toMatchObject({ created: false, error: true });
    expect(db.tables.hk_restock_requests).toHaveLength(0);
    expect(db.tables.voice_actions.some((a) => a.status === "failed")).toBe(true);

    // Ticket insert now succeeds under 42703 fallback.
    opts.failTicketInsert = false;

    const [retry1, retry2] = await Promise.all([
      voiceToolCreateGuestServiceRequest(
        "call-hex-1",
        { roomNumber: "201", guestPhone: "9833311075", itemKey: "water_bottles" },
        db,
      ),
      voiceToolCreateGuestServiceRequest(
        "call-hex-1",
        { roomNumber: "201", guestPhone: "9833311075", itemKey: "water_bottles" },
        db,
      ),
    ]);

    // Exactly one ticket created despite two concurrent retries.
    expect(db.tables.hk_restock_requests).toHaveLength(1);
    expect(db.tables.hk_restock_requests[0].request_source).toBeUndefined();
    expect([retry1, retry2].filter((r) => r.created)).toHaveLength(1);
    expect([retry1, retry2].filter((r) => (r as any).inProgress)).toHaveLength(1);

    // Subsequent retry returns the deduplicated ticket.
    const recovered = await voiceToolCreateGuestServiceRequest(
      "call-hex-1",
      { roomNumber: "201", guestPhone: "9833311075", itemKey: "water_bottles" },
      db,
    );
    expect(recovered).toMatchObject({
      created: true,
      deduplicated: true,
      ticketId: db.tables.hk_restock_requests[0].id,
    });
    expect(db.tables.hk_restock_requests).toHaveLength(1);
  });

  it("10. blocks fresh pending claims as inProgress and atomically reclaims stale (>30s) pending claims across concurrent retries", async () => {
    const freshAt = new Date(Date.now() - 2_000).toISOString();
    const dbFresh = createGuestServiceMockDb({
      voice_actions: [
        {
          id: "va-fresh-1",
          call_id: "call-hex-1",
          property_id: "hotel-excella",
          action_type: "create_guest_service_request",
          status: "pending",
          idempotency_key: "svc_call-hex-1_rm-hex-201_water_bottles",
          created_at: freshAt,
        },
      ],
    });

    const freshRes = await voiceToolCreateGuestServiceRequest(
      "call-hex-1",
      { roomNumber: "201", guestPhone: "9833311075", itemKey: "water_bottles" },
      dbFresh,
    );
    expect(freshRes).toMatchObject({ created: false, inProgress: true });
    expect(dbFresh.tables.hk_restock_requests).toHaveLength(0);

    // Stale pending claim (60s old, no ticket created due to prior crash)
    const staleAt = new Date(Date.now() - 60_000).toISOString();
    const dbStale = createGuestServiceMockDb({
      voice_actions: [
        {
          id: "va-stale-1",
          call_id: "call-hex-1",
          property_id: "hotel-excella",
          action_type: "create_guest_service_request",
          status: "pending",
          idempotency_key: "svc_call-hex-1_rm-hex-201_water_bottles",
          created_at: staleAt,
        },
      ],
    });

    const [r1, r2] = await Promise.all([
      voiceToolCreateGuestServiceRequest(
        "call-hex-1",
        { roomNumber: "201", guestPhone: "9833311075", itemKey: "water_bottles" },
        dbStale,
      ),
      voiceToolCreateGuestServiceRequest(
        "call-hex-1",
        { roomNumber: "201", guestPhone: "9833311075", itemKey: "water_bottles" },
        dbStale,
      ),
    ]);

    expect(dbStale.tables.hk_restock_requests).toHaveLength(1);
    expect([r1, r2].filter((r) => r.created)).toHaveLength(1);
    expect([r1, r2].filter((r) => (r as any).inProgress)).toHaveLength(1);
  });

  it("11. fences off a slow original worker paused AFTER its pre-insert lease check so only one ticket is created", async () => {
    let releaseWorkerA!: () => void;
    const workerAGate = new Promise<void>((resolve) => {
      releaseWorkerA = resolve;
    });
    let workerAEnteredInsert!: () => void;
    const workerAReadyToInsert = new Promise<void>((resolve) => {
      workerAEnteredInsert = resolve;
    });

    const db = createGuestServiceMockDb(undefined, {
      onBeforeFencedInsert: async () => {
        workerAEnteredInsert();
        await workerAGate;
      },
    });

    // Start Worker A; it passes the pre-insert lease check and pauses immediately before ticket insert.
    const workerAPromise = voiceToolCreateGuestServiceRequest(
      "call-hex-1",
      { roomNumber: "201", guestPhone: "9833311075", itemKey: "water_bottles" },
      db,
    );
    await workerAReadyToInsert;

    // Age Worker A's pending claim past 30s to simulate Worker A stalling right before insert.
    const claimRow = db.tables.voice_actions.find((a) => a.action_type === "create_guest_service_request");
    claimRow.created_at = new Date(Date.now() - 60_000).toISOString();

    // Worker B reclaims the stale claim with a new lease token and creates the ticket.
    const workerBRes = await voiceToolCreateGuestServiceRequest(
      "call-hex-1",
      { roomNumber: "201", guestPhone: "9833311075", itemKey: "water_bottles" },
      db,
    );
    expect(workerBRes).toMatchObject({ created: true });

    // Resume Worker A: the atomic fenced RPC rejects Worker A's stale lease,
    // leaving exactly 1 ticket and Worker B's succeeded claim intact.
    releaseWorkerA();
    const workerARes = await workerAPromise;
    expect(workerARes).toMatchObject({ created: false, inProgress: true, leaseLost: true });
    expect(db.tables.hk_restock_requests).toHaveLength(1);
    expect(claimRow.status).toBe("succeeded");
  });

  it("12. fails closed on [Claim:<id>] lookup database errors without reclaiming or creating a ticket", async () => {
    const staleAt = new Date(Date.now() - 60_000).toISOString();
    const db = createGuestServiceMockDb(
      {
        voice_actions: [
          {
            id: "va-stale-lookup-err",
            call_id: "call-hex-1",
            property_id: "hotel-excella",
            action_type: "create_guest_service_request",
            status: "pending",
            idempotency_key: "svc_call-hex-1_rm-hex-201_water_bottles",
            created_at: staleAt,
          },
        ],
      },
      { failClaimLookup: true },
    );

    const res = await voiceToolCreateGuestServiceRequest(
      "call-hex-1",
      { roomNumber: "201", guestPhone: "9833311075", itemKey: "water_bottles" },
      db,
    );
    expect(res).toMatchObject({ created: false, inProgress: true, lookupError: true });
    expect(db.tables.hk_restock_requests).toHaveLength(0);
    expect(db.tables.voice_actions[0].status).toBe("pending");
  });

  it("13. recovers from PostgreSQL 42703 undefined_column error by retrying with legacy columns", async () => {
    const baseDb = createGuestServiceMockDb();
    let insertCalls = 0;
    const db = {
      ...baseDb,
      from(tableName: string) {
        if (tableName !== "hk_restock_requests") {
          return baseDb.from(tableName);
        }
        const origChain = baseDb.from(tableName);
        return {
          ...origChain,
          insert(payload: Record<string, any>) {
            insertCalls += 1;
            if ("sla_minutes" in payload || "sla_due_at" in payload || "request_source" in payload) {
              const errResult = {
                data: null,
                error: {
                  code: "42703",
                  message: 'column "sla_minutes" of relation "hk_restock_requests" does not exist',
                },
              };
              return {
                select: () => ({ single: async () => errResult }),
              };
            }
            return origChain.insert(payload);
          },
        };
      },
    };

    const res = await createPropertyScopedServiceTicket(db as any, {
      propertyId: "hotel-excella",
      roomId: "rm-hex-201",
      roomNumber: "201",
      booking: { id: "bk-hex-201", user_id: "staff-1", customer_id: "cust-1" },
      itemKey: "water_bottles",
      quantity: 2,
      requestSource: "guest_voice",
    });

    expect(res).toMatchObject({
      ok: true,
      serviceTable: "hk_restock_requests",
      label: "2 × Extra Water Bottles",
      department: "Housekeeping",
    });
    expect(res.ok && res.id).toBeTruthy();
    expect(insertCalls).toBe(2);
    expect(baseDb.tables.hk_restock_requests).toHaveLength(1);
    expect(baseDb.tables.hk_restock_requests[0]).not.toHaveProperty("sla_minutes");
    expect(baseDb.tables.hk_restock_requests[0]).not.toHaveProperty("sla_due_at");
    expect(baseDb.tables.hk_restock_requests[0]).not.toHaveProperty("request_source");
    expect(baseDb.tables.hk_restock_requests[0]).toMatchObject({
      property_id: "hotel-excella",
      room_id: "rm-hex-201",
      item_name: "Extra Water Bottles",
      quantity: 2,
      status: "pending",
    });
  });

  it("14. uses ended_reason IS NULL and business-date bounds (never released_at) across voice-ai-tools, guest-concierge, portal, and guest-service-desk-server (DEF-MOD09-001)", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const serverSrc = readFileSync(resolve(process.cwd(), "src/lib/guest-service-desk-server.ts"), "utf8");
    expect(serverSrc).not.toContain("released_at");
    expect(serverSrc).toContain('.is("ended_reason", null)');
    expect(serverSrc).toContain('.lte("start_date", businessDate)');
    expect(serverSrc).toContain('.gt("end_date", businessDate)');

    for (const rel of [
      "src/lib/voice-ai-tools.ts",
      "src/lib/guest-concierge.functions.ts",
      "src/lib/portal.functions.ts",
    ]) {
      const src = readFileSync(resolve(process.cwd(), rel), "utf8");
      expect(src).not.toContain("released_at");
      expect(src).toContain("listActiveRoomAssignmentsForBusinessDate");
    }
  });

  it("15. accepts a current room assignment covering the property business date (start_date <= business_date < end_date)", async () => {
    const db = createGuestServiceMockDb({
      app_settings: [{ key: "business_date", value: { date: "2026-06-10" } }],
      booking_room_assignments: [
        {
          id: "bra-current",
          room_id: "rm-hex-201",
          booking_id: "bk-hex-201",
          start_date: "2026-06-10",
          end_date: "2026-06-11",
          ended_reason: null,
        },
      ],
    });

    const res = await voiceToolCreateGuestServiceRequest(
      "call-hex-1",
      {
        roomNumber: "201",
        guestPhone: "9833311075",
        itemKey: "water_bottles",
        quantity: 1,
        idempotencyKey: "date-current-1",
      },
      db as any,
    );

    expect(res.created).toBe(true);

    const shared = await listActiveRoomAssignmentsForBusinessDate(db as any, {
      roomId: "rm-hex-201",
      propertyId: "hotel-excella",
      select: "booking_id, start_date, end_date, ended_reason",
    });
    expect(shared.businessDate).toBe("2026-06-10");
    expect(shared.assignments).toHaveLength(1);
  });

  it("16. rejects a future-dated room assignment (start_date > business_date)", async () => {
    const db = createGuestServiceMockDb({
      app_settings: [{ key: "business_date", value: { date: "2026-06-10" } }],
      booking_room_assignments: [
        {
          id: "bra-future",
          room_id: "rm-hex-201",
          booking_id: "bk-hex-201",
          start_date: "2026-06-11",
          end_date: "2026-06-13",
          ended_reason: null,
        },
      ],
    });

    const res = await voiceToolCreateGuestServiceRequest(
      "call-hex-1",
      {
        roomNumber: "201",
        guestPhone: "9833311075",
        itemKey: "water_bottles",
        quantity: 1,
        idempotencyKey: "date-future-1",
      },
      db as any,
    );

    expect(res.created).toBe(false);
    expect(res.verified).toBe(false);
    expect(res.escalateToReception).toBe(true);
    expect(db.tables.hk_restock_requests).toHaveLength(0);

    const shared = await listActiveRoomAssignmentsForBusinessDate(db as any, {
      roomId: "rm-hex-201",
      propertyId: "hotel-excella",
      select: "booking_id, start_date, end_date, ended_reason",
    });
    expect(shared.assignments).toHaveLength(0);
  });

  it("17. rejects ended (ended_reason != null) or expired (end_date <= business_date) room assignments", async () => {
    expect(
      isAssignmentActiveOnBusinessDate(
        { start_date: "2026-06-08", end_date: "2026-06-10", ended_reason: null },
        "2026-06-10",
      ),
    ).toBe(false);
    expect(
      isAssignmentActiveOnBusinessDate(
        { start_date: "2026-06-08", end_date: "2026-06-12", ended_reason: "room_move" },
        "2026-06-10",
      ),
    ).toBe(false);

    const db = createGuestServiceMockDb({
      app_settings: [{ key: "business_date", value: { date: "2026-06-10" } }],
      booking_room_assignments: [
        {
          id: "bra-expired",
          room_id: "rm-hex-201",
          booking_id: "bk-hex-201",
          start_date: "2026-06-08",
          end_date: "2026-06-10",
          ended_reason: null,
        },
        {
          id: "bra-ended",
          room_id: "rm-hex-201",
          booking_id: "bk-hex-201",
          start_date: "2026-06-09",
          end_date: "2026-06-12",
          ended_reason: "room_move",
        },
      ],
    });

    const res = await voiceToolCreateGuestServiceRequest(
      "call-hex-1",
      {
        roomNumber: "201",
        guestPhone: "9833311075",
        itemKey: "water_bottles",
        quantity: 1,
        idempotencyKey: "date-expired-1",
      },
      db as any,
    );

    expect(res.created).toBe(false);
    expect(res.verified).toBe(false);
    expect(db.tables.hk_restock_requests).toHaveLength(0);
  });

  it("18. accepts a valid room reassignment only on its applicable business date", async () => {
    const rooms = [
      { id: "rm-hex-201", property_id: "hotel-excella", room_number: "201", active: true },
      { id: "rm-hex-203", property_id: "hotel-excella", room_number: "203", active: true },
    ];
    const assignments = [
      {
        id: "bra-seg-1",
        room_id: "rm-hex-201",
        booking_id: "bk-hex-201",
        start_date: "2026-06-10",
        end_date: "2026-06-11",
        ended_reason: null,
      },
      {
        id: "bra-seg-2",
        room_id: "rm-hex-203",
        booking_id: "bk-hex-201",
        start_date: "2026-06-11",
        end_date: "2026-06-13",
        ended_reason: null,
      },
    ];

    // On 2026-06-10: room 201 is active, room 203 (future reassignment) is rejected
    const dbDay1 = createGuestServiceMockDb({
      app_settings: [{ key: "business_date", value: { date: "2026-06-10" } }],
      rooms,
      booking_room_assignments: assignments,
    });
    const day1OldRoom = await voiceToolCreateGuestServiceRequest(
      "call-hex-1",
      {
        roomNumber: "201",
        guestPhone: "9833311075",
        itemKey: "water_bottles",
        idempotencyKey: "reassign-d1-201",
      },
      dbDay1 as any,
    );
    const day1NewRoom = await voiceToolCreateGuestServiceRequest(
      "call-hex-1",
      {
        roomNumber: "203",
        guestPhone: "9833311075",
        itemKey: "water_bottles",
        idempotencyKey: "reassign-d1-203",
      },
      dbDay1 as any,
    );
    expect(day1OldRoom.created).toBe(true);
    expect(day1NewRoom.created).toBe(false);

    // On 2026-06-11: room 201 has expired, room 203 is active
    const dbDay2 = createGuestServiceMockDb({
      app_settings: [{ key: "business_date", value: { date: "2026-06-11" } }],
      rooms,
      booking_room_assignments: assignments,
    });
    const day2OldRoom = await voiceToolCreateGuestServiceRequest(
      "call-hex-1",
      {
        roomNumber: "201",
        guestPhone: "9833311075",
        itemKey: "water_bottles",
        idempotencyKey: "reassign-d2-201",
      },
      dbDay2 as any,
    );
    const day2NewRoom = await voiceToolCreateGuestServiceRequest(
      "call-hex-1",
      {
        roomNumber: "203",
        guestPhone: "9833311075",
        itemKey: "water_bottles",
        idempotencyKey: "reassign-d2-203",
      },
      dbDay2 as any,
    );
    expect(day2OldRoom.created).toBe(false);
    expect(day2NewRoom.created).toBe(true);
  });

  it("19. enforces complaint_priority enum casting and urgent -> Critical mapping in migration 0092 (DEF-MOD09-002)", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const sql = readFileSync(
      resolve(process.cwd(), "drizzle/migrations/0092_fix_voice_fenced_complaint_priority.sql"),
      "utf8",
    );

    const supabaseSql = readFileSync(
      resolve(process.cwd(), "supabase/migrations/20261226080000_fix_voice_fenced_complaint_priority.sql"),
      "utf8",
    );
    expect(supabaseSql.replace(/\r\n/g, "\n")).toBe(sql.replace(/\r\n/g, "\n"));

    expect(sql).toContain("v_complaint_priority public.complaint_priority;");
    expect(sql).toContain("WHEN 'urgent' THEN 'Critical'::public.complaint_priority");
    expect(sql).toContain("WHEN 'critical' THEN 'Critical'::public.complaint_priority");
    expect(sql).toContain("WHEN 'high' THEN 'High'::public.complaint_priority");
    expect(sql).toContain("WHEN 'medium' THEN 'Medium'::public.complaint_priority");
    expect(sql).toContain("WHEN 'normal' THEN 'Medium'::public.complaint_priority");
    expect(sql).toContain("WHEN 'low' THEN 'Low'::public.complaint_priority");
    expect(sql).toContain("RAISE EXCEPTION 'Invalid complaint priority: %', p_priority;");
    expect(sql).toContain("PERFORM pg_advisory_xact_lock");
    expect(sql).toContain("GRANT EXECUTE ON FUNCTION public.create_fenced_voice_service_ticket");

    const db = createGuestServiceMockDb();
    for (const [inputPriority, expectedEnum] of [
      ["normal", "Medium"],
      ["high", "High"],
      ["urgent", "Critical"],
    ] as const) {
      const claimId = `claim-${inputPriority}`;
      const leaseToken = `lease-${inputPriority}`;
      db.tables.voice_actions.push({
        id: claimId,
        call_id: "call-hex-1",
        property_id: "hotel-excella",
        action_type: "create_guest_service_request",
        status: "pending",
        error_code: leaseToken,
      });
      const res = await createPropertyScopedServiceTicket(db as any, {
        propertyId: "hotel-excella",
        roomId: "rm-hex-201",
        roomNumber: "201",
        booking: { id: "bk-hex-201", user_id: "staff-1", customer_id: "cust-1" },
        itemKey: "ac_issue",
        priority: inputPriority,
        requestSource: "guest_voice",
        fencedClaim: { claimId, callId: "call-hex-1", leaseToken },
      });
      expect(res.ok).toBe(true);
      const saved = db.tables.complaints.at(-1);
      expect(saved.priority).toBe(expectedEnum);
    }

    db.tables.voice_actions.push({
      id: "claim-invalid",
      call_id: "call-hex-1",
      property_id: "hotel-excella",
      action_type: "create_guest_service_request",
      status: "pending",
      error_code: "lease-invalid",
    });
    await expect(
      createPropertyScopedServiceTicket(db as any, {
        propertyId: "hotel-excella",
        roomId: "rm-hex-201",
        roomNumber: "201",
        booking: { id: "bk-hex-201", user_id: "staff-1", customer_id: "cust-1" },
        itemKey: "ac_issue",
        priority: "bogus" as any,
        requestSource: "guest_voice",
        fencedClaim: { claimId: "claim-invalid", callId: "call-hex-1", leaseToken: "lease-invalid" },
      }),
    ).rejects.toThrow("Invalid complaint priority");
  });
});
