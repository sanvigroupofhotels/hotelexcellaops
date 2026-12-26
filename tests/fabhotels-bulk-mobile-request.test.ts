import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  FABHOTELS_MANUAL_CHECKIN_CC,
  FABHOTELS_MANUAL_CHECKIN_FROM,
  FABHOTELS_MANUAL_CHECKIN_TO,
  buildFabHotelsBulkMobileRequestEmail,
  classifyBulkMobileRequestCandidates,
} from "@/lib/fabhotels-manual-checkin";
import { executeSendFabHotelsBulkMobileRequestEmail } from "@/lib/fabhotels-manual-checkin-server";
import { canSubmitBulkMobileRequest } from "@/components/bookings/bulk-mobile-request-panel";

function createBulkTestHarness(opts?: {
  canFrontdesk?: boolean;
  hasEdit?: boolean;
  bookings?: any[];
}) {
  const activities: any[] = [];
  let seq = 1;

  const bookings = opts?.bookings ?? [
    {
      id: "11111111-1111-4111-8111-111111111111",
      property_id: "hotel-excella",
      booking_reference: "HEXB-1001",
      external_ref: "FAB-200",
      guest_name: "Ravi Kumar",
      lead_source: "FabHotels",
      status: "Confirmed",
      check_in: "2026-12-29",
      deleted_at: null,
    },
    {
      id: "22222222-2222-4222-8222-222222222222",
      property_id: "hotel-excella",
      booking_reference: "HEXB-1002",
      external_ref: "FAB-100",
      guest_name: "Anita Rao",
      lead_source: "FabHotels",
      status: "Pending",
      check_in: "2026-12-28",
      deleted_at: null,
    },
  ];

  function makeTableBuilder(tableName: string, rows: any[]) {
    const filters: Array<(r: any) => boolean> = [];
    let pendingInsert: any = null;
    let pendingUpdate: any = null;

    const run = () => {
      if (pendingInsert) {
        const item = {
          id: pendingInsert.id ?? `act-${seq++}`,
          created_at: new Date().toISOString(),
          deleted_at: null,
          ...pendingInsert,
        };
        rows.push(item);
        return { data: item, error: null };
      }
      if (pendingUpdate) {
        const updated: any[] = [];
        for (let i = 0; i < rows.length; i++) {
          if (filters.every((f) => f(rows[i]))) {
            rows[i] = { ...rows[i], ...pendingUpdate };
            updated.push(rows[i]);
          }
        }
        return { data: updated, error: null };
      }
      return { data: rows.filter((r) => filters.every((f) => f(r))), error: null };
    };

    const chain: any = {
      select: () => chain,
      eq: (col: string, val: any) => {
        filters.push((r) => r[col] === val);
        return chain;
      },
      in: (col: string, vals: any[]) => {
        filters.push((r) => vals.includes(r[col]));
        return chain;
      },
      is: (col: string, val: any) => {
        filters.push((r) => (r[col] ?? null) === val);
        return chain;
      },
      order: () => chain,
      limit: () => chain,
      insert: (payload: any) => {
        pendingInsert = payload;
        return chain;
      },
      update: (payload: any) => {
        pendingUpdate = payload;
        return chain;
      },
      maybeSingle: async () => {
        const res = run();
        if (res.error) return res;
        return { data: Array.isArray(res.data) ? (res.data[0] ?? null) : res.data, error: null };
      },
      single: async () => {
        const res = run();
        if (res.error) return res;
        const row = Array.isArray(res.data) ? res.data[0] : res.data;
        return row ? { data: row, error: null } : { data: null, error: { message: "not found" } };
      },
      then: (resolve: any) => resolve(run()),
    };
    return chain;
  }

  const callerSupabase = {
    rpc: vi.fn(async (fnName: string) => {
      if (fnName === "can_access_frontdesk_data") {
        return { data: opts?.canFrontdesk ?? true, error: null };
      }
      if (fnName === "has_permission") {
        return { data: opts?.hasEdit ?? true, error: null };
      }
      return { data: null, error: null };
    }),
    from: (tableName: string) => {
      if (tableName === "bookings") return makeTableBuilder("bookings", bookings);
      if (tableName === "profiles") {
        return makeTableBuilder("profiles", [{ id: "staff-1", display_name: "Shobhan", email: "shobhan@hotelexcella.in" }]);
      }
      if (tableName === "user_roles") {
        return makeTableBuilder("user_roles", [{ user_id: "staff-1", role: "owner" }]);
      }
      return makeTableBuilder(tableName, []);
    },
  };

  const adminDb = {
    from: (tableName: string) => {
      if (tableName === "booking_activities") return makeTableBuilder("booking_activities", activities);
      return makeTableBuilder(tableName, []);
    },
  };

  return { callerSupabase, adminDb, activities, bookings };
}

describe("FabHotels Bulk Mobile Number Request", () => {
  it("builds bulk email with sorted lines, arrival-time reason, HTML escaping, and safe headers", () => {
    const email = buildFabHotelsBulkMobileRequestEmail([
      { externalRef: "XYZ999", guestName: "Bala <script>", checkIn: "2026-12-30" },
      { externalRef: "ABC123", guestName: "Guest Name", checkIn: "2026-12-28" },
      { externalRef: "AAA111", guestName: "", checkIn: "2026-12-28" },
    ]);

    expect(email.from).toBe(FABHOTELS_MANUAL_CHECKIN_FROM);
    expect(email.to).toBe(FABHOTELS_MANUAL_CHECKIN_TO);
    expect(email.cc).toEqual([...FABHOTELS_MANUAL_CHECKIN_CC]);
    expect(email.cc).not.toContain("hotelexcellavizag@gmail.com");
    expect(email.subject).toBe("Request for guest mobile numbers (3 upcoming bookings)");
    expect(email.lines).toEqual([
      "AAA111 - Guest (Check-in: 28 Dec 2026)",
      "ABC123 - Guest Name (Check-in: 28 Dec 2026)",
      "XYZ999 - Bala <script> (Check-in: 30 Dec 2026)",
    ]);
    expect(email.text).toContain("confirm their arrival time");
    expect(email.html).toContain("&lt;script&gt;");
    expect(email.html).not.toContain("<script>");

    expect(() =>
      buildFabHotelsBulkMobileRequestEmail([
        { externalRef: "ABC123\r\nBcc: evil@example.com", guestName: "Guest", checkIn: "2026-12-28" },
      ]),
    ).toThrow(/CR\/LF/);
  });

  it("classifies candidates and pre-selects only missing-phone, not-sent bookings with external_ref", () => {
    const prior = new Map<string, string>([["b-sent", "2026-12-25T10:00:00Z"]]);
    const bookings = [
      { id: "b-rec", external_ref: "FAB1", guest_name: "Rec", phone: null, check_in: "2026-12-28", status: "Confirmed", lead_source: "FabHotels" },
      { id: "b-phone", external_ref: "FAB2", guest_name: "HasPhone", phone: "9876543210", check_in: "2026-12-27", status: "Confirmed", lead_source: "FabHotels" },
      { id: "b-sent", external_ref: "FAB3", guest_name: "Sent", phone: "", check_in: "2026-12-26", status: "Pending", lead_source: "FabHotels" },
      { id: "b-noref", external_ref: "", guest_name: "NoRef", phone: null, check_in: "2026-12-26", status: "Confirmed", lead_source: "FabHotels" },
      { id: "b-ci", external_ref: "FAB4", guest_name: "CheckedIn", phone: null, check_in: "2026-12-26", status: "Checked-In", lead_source: "FabHotels" },
      { id: "b-walk", external_ref: "W1", guest_name: "WalkIn", phone: null, check_in: "2026-12-26", status: "Confirmed", lead_source: "Walk-In" },
    ];

    const { candidates, recommendedIds } = classifyBulkMobileRequestCandidates(bookings, prior, {
      fromDate: "2026-12-26",
      toDate: "2026-12-29",
    });

    expect(candidates.map((c) => c.booking.id)).toEqual(["b-noref", "b-sent", "b-phone", "b-rec"]);
    expect(recommendedIds).toEqual(["b-rec"]);
    expect(candidates.find((c) => c.booking.id === "b-noref")?.selectable).toBe(false);
    expect(candidates.find((c) => c.booking.id === "b-phone")?.selectable).toBe(true);
    expect(candidates.find((c) => c.booking.id === "b-sent")?.priorSentAt).toBe("2026-12-25T10:00:00Z");
  });

  it("enforces auth, sends one Gmail email for multiple bookings, logs per booking, deduplicates, and handles failure", async () => {
    const noPerm = createBulkTestHarness({ hasEdit: false });
    await expect(
      executeSendFabHotelsBulkMobileRequestEmail({
        data: {
          booking_ids: ["11111111-1111-4111-8111-111111111111"],
          idempotency_key: "bulk-idem-key-0001",
        },
        context: { supabase: noPerm.callerSupabase, userId: "staff-1" },
        gmailSendFn: vi.fn(),
        adminDb: noPerm.adminDb,
      }),
    ).rejects.toThrow(/bookings\.edit/i);

    const invalidHarness = createBulkTestHarness({
      bookings: [
        {
          id: "33333333-3333-4333-8333-333333333333",
          booking_reference: "HEXB-BAD",
          external_ref: "FAB-999",
          guest_name: "Checked In",
          lead_source: "FabHotels",
          status: "Checked-In",
          check_in: "2026-12-26",
        },
      ],
    });
    await expect(
      executeSendFabHotelsBulkMobileRequestEmail({
        data: {
          booking_ids: ["33333333-3333-4333-8333-333333333333"],
          idempotency_key: "bulk-idem-key-0002",
        },
        context: { supabase: invalidHarness.callerSupabase, userId: "staff-1" },
        gmailSendFn: vi.fn(),
        adminDb: invalidHarness.adminDb,
      }),
    ).rejects.toThrow(/pre-check-in/i);

    // Success: 2 bookings -> 1 Gmail send, 2 activity rows
    const h = createBulkTestHarness();
    const gmailSendFn = vi.fn(async () => ({ id: "gmail-bulk-1", threadId: "thread-bulk-1" }));
    const res1 = await executeSendFabHotelsBulkMobileRequestEmail({
      data: {
        booking_ids: [
          "11111111-1111-4111-8111-111111111111",
          "22222222-2222-4222-8222-222222222222",
        ],
        idempotency_key: "bulk-idem-key-0003",
      },
      context: { supabase: h.callerSupabase, userId: "staff-1" },
      gmailSendFn,
      adminDb: h.adminDb,
    });

    expect(gmailSendFn).toHaveBeenCalledTimes(1);
    expect(res1).toMatchObject({
      ok: true,
      deduplicated: false,
      count: 2,
      providerMessageId: "gmail-bulk-1",
    });
    expect(h.activities).toHaveLength(2);
    for (const act of h.activities) {
      expect(act.action).toBe("fabhotels_mobile_request_email");
      expect(act.metadata).toMatchObject({
        status: "sent",
        bulk: true,
        batch_size: 2,
        provider_message_id: "gmail-bulk-1",
        idempotency_key: "bulk-idem-key-0003",
      });
    }

    // Retry with same idempotency_key deduplicates without calling Gmail again
    const res2 = await executeSendFabHotelsBulkMobileRequestEmail({
      data: {
        booking_ids: [
          "11111111-1111-4111-8111-111111111111",
          "22222222-2222-4222-8222-222222222222",
        ],
        idempotency_key: "bulk-idem-key-0003",
      },
      context: { supabase: h.callerSupabase, userId: "staff-1" },
      gmailSendFn,
      adminDb: h.adminDb,
    });
    expect(res2.deduplicated).toBe(true);
    expect(gmailSendFn).toHaveBeenCalledTimes(1);

    // Gmail failure marks all rows failed
    const failH = createBulkTestHarness();
    const failGmail = vi.fn(async () => {
      throw new Error("Gmail 503");
    });
    await expect(
      executeSendFabHotelsBulkMobileRequestEmail({
        data: {
          booking_ids: [
            "11111111-1111-4111-8111-111111111111",
            "22222222-2222-4222-8222-222222222222",
          ],
          idempotency_key: "bulk-idem-key-0004",
        },
        context: { supabase: failH.callerSupabase, userId: "staff-1" },
        gmailSendFn: failGmail,
        adminDb: failH.adminDb,
      }),
    ).rejects.toThrow(/Gmail 503/);
    expect(failH.activities).toHaveLength(2);
    expect(failH.activities.every((a) => a.metadata.status === "failed")).toBe(true);
  });

  it("enforces resend confirmation gate and wires Bookings toolbar, Utilities route, and sidebar", () => {
    expect(
      canSubmitBulkMobileRequest({
        selectedCount: 0,
        hasPriorSentSelected: false,
        resendConfirmed: false,
        isPending: false,
      }),
    ).toBe(false);

    expect(
      canSubmitBulkMobileRequest({
        selectedCount: 2,
        hasPriorSentSelected: true,
        resendConfirmed: false,
        isPending: false,
      }),
    ).toBe(false);

    expect(
      canSubmitBulkMobileRequest({
        selectedCount: 2,
        hasPriorSentSelected: true,
        resendConfirmed: true,
        isPending: false,
      }),
    ).toBe(true);

    const bookingsSrc = readFileSync(resolve(process.cwd(), "src/routes/_authenticated/bookings.tsx"), "utf8");
    expect(bookingsSrc).toContain("FabHotels Mobile Requests");
    expect(bookingsSrc).toContain("FabHotelsBulkMobileRequestDialog");

    const sidebarSrc = readFileSync(resolve(process.cwd(), "src/components/app-sidebar.tsx"), "utf8");
    expect(sidebarSrc).toContain("/utilities/fabhotels-mobile-requests");
    expect(sidebarSrc).toContain('permission: "bookings.edit"');

    const utilSrc = readFileSync(
      resolve(process.cwd(), "src/routes/_authenticated/utilities.fabhotels-mobile-requests.tsx"),
      "utf8",
    );
    expect(utilSrc).toContain('PermissionGate permission="bookings.edit"');
    expect(utilSrc).toContain("BulkMobileRequestPanel");

    const panelSrc = readFileSync(
      resolve(process.cwd(), "src/components/bookings/bulk-mobile-request-panel.tsx"),
      "utf8",
    );
    expect(panelSrc).toContain("overflow-x-hidden");
    expect(panelSrc).toContain("space-y-4 min-w-0 max-w-full");
  });
});
