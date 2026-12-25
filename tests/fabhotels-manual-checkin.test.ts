import { describe, expect, it, vi } from "vitest";
import {
  FABHOTELS_MANUAL_CHECKIN_CC,
  FABHOTELS_MANUAL_CHECKIN_FROM,
  FABHOTELS_MANUAL_CHECKIN_TO,
  buildFabHotelsManualCheckinEmail,
  buildFabHotelsMobileRequestEmail,
  buildMimeMessage,
  buildMimeMessageWithAttachment,
  canRequestFabHotelsMobileNumber,
  defaultSideForDocument,
  isFabHotelsBooking,
  isGuestDocumentUsableForManualCheckin,
  sanitizeHeaderValue,
} from "@/lib/fabhotels-manual-checkin";
import {
  executeSendFabHotelsManualCheckinEmail,
  executeSendFabHotelsMobileRequestEmail,
} from "@/lib/fabhotels-manual-checkin-server";

function createFabHotelsTestHarness(opts?: {
  canFrontdesk?: boolean;
  hasEdit?: boolean;
  booking?: any;
  doc?: any;
  downloadBytes?: Uint8Array;
}) {
  const activities: any[] = [];
  let seq = 1;

  const booking =
    opts && "booking" in opts
      ? opts.booking
      : {
          id: "11111111-1111-4111-8111-111111111111",
          property_id: "hotel-excella",
          customer_id: "cust-1",
          booking_reference: "HEXB-9911AA",
          external_ref: "JUY1FG",
          guest_name: "Rahul Sharma",
          lead_source: "FabHotels",
          status: "Confirmed",
        };

  const doc =
    opts && "doc" in opts
      ? opts.doc
      : {
          id: "22222222-2222-4222-8222-222222222222",
          booking_id: "11111111-1111-4111-8111-111111111111",
          customer_id: "cust-1",
          doc_type: "Aadhaar",
          front_path: "11111111-1111-4111-8111-111111111111/doc/front.jpg",
          back_path: "11111111-1111-4111-8111-111111111111/doc/back.jpg",
          selfie_path: "11111111-1111-4111-8111-111111111111/doc/selfie.jpg",
          deleted_at: null,
          expires_at: null,
        };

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
        if (
          tableName === "booking_activities" &&
          item.action === "fabhotels_manual_checkin_email" &&
          rows.some(
            (r) =>
              r.booking_id === item.booking_id &&
              r.action === item.action &&
              !r.deleted_at &&
              r.metadata?.idempotency_key === item.metadata?.idempotency_key,
          )
        ) {
          return { data: null, error: { code: "23505", message: "duplicate key" } };
        }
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
      if (tableName === "bookings") return makeTableBuilder("bookings", booking ? [booking] : []);
      if (tableName === "guest_documents") return makeTableBuilder("guest_documents", doc ? [doc] : []);
      if (tableName === "profiles") {
        return makeTableBuilder("profiles", [{ id: "staff-1", display_name: "Shobhan", email: "shobhan@hotelexcella.in" }]);
      }
      if (tableName === "user_roles") {
        return makeTableBuilder("user_roles", [{ user_id: "staff-1", role: "owner" }]);
      }
      return makeTableBuilder(tableName, []);
    },
    storage: {
      from: () => ({
        download: vi.fn(async () => ({
          data: new Blob([opts?.downloadBytes ?? new Uint8Array([0xff, 0xd8, 0xff])], {
            type: "image/jpeg",
          }),
          error: null,
        })),
      }),
    },
  };

  const adminDb = {
    from: (tableName: string) => {
      if (tableName === "booking_activities") return makeTableBuilder("booking_activities", activities);
      return makeTableBuilder(tableName, []);
    },
  };

  return { callerSupabase, adminDb, activities, booking };
}

describe("FabHotels manual check-in email helpers", () => {
  it("matches only canonical FabHotels lead_source (ignores notes)", () => {
    expect(isFabHotelsBooking({ lead_source: "FabHotels" })).toBe(true);
    expect(isFabHotelsBooking({ lead_source: " fabhotels " })).toBe(true);
    expect(isFabHotelsBooking({ lead_source: "Walk-In" })).toBe(false);
    expect(isFabHotelsBooking({ lead_source: "Hotelzify" })).toBe(false);
    expect(isFabHotelsBooking({ lead_source: null })).toBe(false);
  });

  it("validates usable non-deleted, non-expired IDs and excludes selfie-only docs", () => {
    const now = new Date("2026-12-22T00:00:00Z");
    expect(
      isGuestDocumentUsableForManualCheckin(
        { deleted_at: null, expires_at: null, front_path: "a/front.jpg", back_path: null },
        now,
      ),
    ).toBe(true);
    expect(
      isGuestDocumentUsableForManualCheckin(
        { deleted_at: null, expires_at: null, front_path: null, back_path: null },
        now,
      ),
    ).toBe(false);
    expect(
      isGuestDocumentUsableForManualCheckin(
        { deleted_at: "2026-12-21T00:00:00Z", expires_at: null, front_path: "a/front.jpg", back_path: null },
        now,
      ),
    ).toBe(false);
    expect(
      isGuestDocumentUsableForManualCheckin(
        { deleted_at: null, expires_at: "2026-12-21T00:00:00Z", front_path: "a/front.jpg", back_path: null },
        now,
      ),
    ).toBe(false);

    expect(defaultSideForDocument({ front_path: "f.jpg", back_path: "b.jpg" })).toBe("front");
    expect(defaultSideForDocument({ front_path: null, back_path: "b.jpg" })).toBe("back");
  });

  it("builds exact email template, MIME attachment, and rejects CR/LF header injection", () => {
    const email = buildFabHotelsManualCheckinEmail("JUY1FG", "Rahul Sharma");
    expect(email.from).toBe(FABHOTELS_MANUAL_CHECKIN_FROM);
    expect(email.to).toBe("inventory@fabhotels.com");
    expect(email.cc).toEqual(["pratibha.tiwari@fabhotels.com"]);
    expect(email.cc).not.toContain("hotelexcellavizag@gmail.com");
    expect(email.subject).toBe("Please provide checkin - JUY1FG (Rahul Sharma)");
    expect(email.text).toContain("Booking ID: JUY1FG\nGuest Name: Rahul Sharma");
    expect(email.text).toContain("Shobhan\nHotel Excella\nVisakhapatnam");
    expect(email.html).toContain("<strong>Booking ID:</strong> JUY1FG<br/><strong>Guest Name:</strong> Rahul Sharma");

    const mime = buildMimeMessageWithAttachment({
      from: email.from,
      to: email.to,
      cc: email.cc,
      subject: email.subject,
      text: email.text,
      html: email.html,
      attachment: {
        filename: "fabhotels-JUY1FG-Aadhaar-front.jpg",
        contentType: "image/jpeg",
        bytes: new Uint8Array([1, 2, 3, 4]),
      },
    });
    expect(mime.rawMime).toContain("To: inventory@fabhotels.com");
    expect(mime.rawMime).toContain("Cc: pratibha.tiwari@fabhotels.com");
    expect(mime.rawMime).toContain("Subject: Please provide checkin - JUY1FG (Rahul Sharma)");
    expect(mime.rawMime).toContain('filename="fabhotels-JUY1FG-Aadhaar-front.jpg"');
    expect(() => sanitizeHeaderValue("JUY1FG\r\nBcc: evil@example.com")).toThrow(/CR\/LF/);
    expect(() => buildFabHotelsManualCheckinEmail("JUY1FG", "Rahul\r\nBcc: evil@example.com")).toThrow(/CR\/LF/);
  });
});

describe("executeSendFabHotelsManualCheckinEmail server enforcement", () => {
  const baseInput = {
    booking_id: "11111111-1111-4111-8111-111111111111",
    document_id: "22222222-2222-4222-8222-222222222222",
    side: "front" as const,
    idempotency_key: "idem-key-12345678",
  };

  it("blocks callers without bookings.edit or frontdesk access, and blocks missing external_ref", async () => {
    const noEdit = createFabHotelsTestHarness({ hasEdit: false });
    await expect(
      executeSendFabHotelsManualCheckinEmail({
        data: baseInput,
        context: { supabase: noEdit.callerSupabase, userId: "staff-1" },
        gmailSendFn: vi.fn(),
        adminDb: noEdit.adminDb,
      }),
    ).rejects.toThrow(/bookings\.edit/);

    const noFd = createFabHotelsTestHarness({ canFrontdesk: false });
    await expect(
      executeSendFabHotelsManualCheckinEmail({
        data: baseInput,
        context: { supabase: noFd.callerSupabase, userId: "staff-1" },
        gmailSendFn: vi.fn(),
        adminDb: noFd.adminDb,
      }),
    ).rejects.toThrow(/bookings\.edit/);

    const noRef = createFabHotelsTestHarness({
      booking: {
        id: "11111111-1111-4111-8111-111111111111",
        property_id: "hotel-excella",
        customer_id: "cust-1",
        lead_source: "FabHotels",
        external_ref: " ",
        status: "Confirmed",
      },
    });
    await expect(
      executeSendFabHotelsManualCheckinEmail({
        data: baseInput,
        context: { supabase: noRef.callerSupabase, userId: "staff-1" },
        gmailSendFn: vi.fn(),
        adminDb: noRef.adminDb,
      }),
    ).rejects.toThrow(/external_ref/);
  });

  it("sends once per idempotency_key, logs audit metadata without storage paths, and leaves booking status unchanged", async () => {
    const h = createFabHotelsTestHarness();
    const gmailMock = vi.fn(async () => ({ id: "gmail-msg-1", threadId: "gmail-thread-1" }));

    const res1 = await executeSendFabHotelsManualCheckinEmail({
      data: baseInput,
      context: { supabase: h.callerSupabase, userId: "staff-1" },
      gmailSendFn: gmailMock,
      adminDb: h.adminDb,
    });
    expect(res1).toMatchObject({
      ok: true,
      deduplicated: false,
      providerMessageId: "gmail-msg-1",
      providerThreadId: "gmail-thread-1",
      externalRef: "JUY1FG",
      subject: "Please provide checkin - JUY1FG (Rahul Sharma)",
    });
    expect(gmailMock).toHaveBeenCalledTimes(1);
    expect(h.booking.status).toBe("Confirmed");
    expect(h.activities).toHaveLength(1);
    expect(h.activities[0].metadata).toMatchObject({
      status: "sent",
      external_ref: "JUY1FG",
      provider_message_id: "gmail-msg-1",
      provider_thread_id: "gmail-thread-1",
      side: "front",
    });
    expect(JSON.stringify(h.activities[0].metadata)).not.toContain("front.jpg");

    // Repeated call with same idempotency_key returns existing attempt without another Gmail send.
    const res2 = await executeSendFabHotelsManualCheckinEmail({
      data: baseInput,
      context: { supabase: h.callerSupabase, userId: "staff-1" },
      gmailSendFn: gmailMock,
      adminDb: h.adminDb,
    });
    expect(res2.deduplicated).toBe(true);
    expect(gmailMock).toHaveBeenCalledTimes(1);

    // Intentional resend with new idempotency_key and resend_of_activity_id creates linked history.
    const res3 = await executeSendFabHotelsManualCheckinEmail({
      data: {
        ...baseInput,
        idempotency_key: "idem-key-resend-9999",
        resend_of_activity_id: res1.activityId,
      },
      context: { supabase: h.callerSupabase, userId: "staff-1" },
      gmailSendFn: gmailMock,
      adminDb: h.adminDb,
    });
    expect(res3.deduplicated).toBe(false);
    expect(gmailMock).toHaveBeenCalledTimes(2);
    expect(h.activities).toHaveLength(2);
    expect(h.activities[1].metadata.resend_of_activity_id).toBe(res1.activityId);
  });

  it("records failed audit entry on Gmail error and leaves booking status untouched", async () => {
    const h = createFabHotelsTestHarness();
    const failingGmail = vi.fn(async () => {
      throw new Error("Gmail 502 Bad Gateway");
    });

    await expect(
      executeSendFabHotelsManualCheckinEmail({
        data: baseInput,
        context: { supabase: h.callerSupabase, userId: "staff-1" },
        gmailSendFn: failingGmail,
        adminDb: h.adminDb,
      }),
    ).rejects.toThrow(/Gmail 502/);

    expect(h.booking.status).toBe("Confirmed");
    expect(h.activities).toHaveLength(1);
    expect(h.activities[0].metadata).toMatchObject({
      status: "failed",
      external_ref: "JUY1FG",
    });

    // Retrying with the same idempotency_key after a "failed" attempt should re-dispatch instead of deduplicating.
    const retryGmail = vi.fn(async () => ({ id: "gmail-msg-retry", threadId: "gmail-thread-retry" }));
    const retryRes = await executeSendFabHotelsManualCheckinEmail({
      data: baseInput,
      context: { supabase: h.callerSupabase, userId: "staff-1" },
      gmailSendFn: retryGmail,
      adminDb: h.adminDb,
    });
    expect(retryRes).toMatchObject({
      ok: true,
      deduplicated: false,
      providerMessageId: "gmail-msg-retry",
      providerThreadId: "gmail-thread-retry",
    });
    expect(retryGmail).toHaveBeenCalledTimes(1);
    expect(h.activities).toHaveLength(1);
    expect(h.activities[0].metadata).toMatchObject({
      status: "sent",
      provider_message_id: "gmail-msg-retry",
    });
  });
});

describe("FabHotels mobile number request email (pre-check-in only)", () => {
  it("allows mobile number request only for pre-check-in FabHotels bookings", () => {
    for (const status of ["Pending", "Confirmed", "Advance Paid", "Full Paid"]) {
      expect(canRequestFabHotelsMobileNumber({ lead_source: "FabHotels", status })).toBe(true);
    }
    for (const status of ["Checked-In", "Checked-Out", "Stay Completed", "Cancelled", "No-Show", "Draft"]) {
      expect(canRequestFabHotelsMobileNumber({ lead_source: "FabHotels", status })).toBe(false);
    }
    expect(canRequestFabHotelsMobileNumber({ lead_source: "Walk-In", status: "Confirmed" })).toBe(false);
  });

  it("builds exact mobile request email template and MIME payload without attachment", () => {
    const email = buildFabHotelsMobileRequestEmail("JUY1FG", "Rahul Sharma");
    expect(email.from).toBe(FABHOTELS_MANUAL_CHECKIN_FROM);
    expect(email.to).toBe(FABHOTELS_MANUAL_CHECKIN_TO);
    expect(email.cc).toEqual([...FABHOTELS_MANUAL_CHECKIN_CC]);
    expect(email.subject).toBe("Request for guest mobile number (JUY1FG) (Rahul Sharma)");
    expect(email.text).toContain("Please provide the guest mobile number for the following booking.");
    expect(email.text).toContain("Booking ID: JUY1FG\nGuest Name: Rahul Sharma");
    expect(email.html).toContain("<strong>Booking ID:</strong> JUY1FG<br/><strong>Guest Name:</strong> Rahul Sharma");

    const mime = buildMimeMessage({
      from: email.from,
      to: email.to,
      cc: email.cc,
      subject: email.subject,
      text: email.text,
      html: email.html,
    });
    expect(mime.rawMime).toContain("Subject: Request for guest mobile number (JUY1FG) (Rahul Sharma)");
    expect(mime.rawMime).toContain('Content-Type: multipart/alternative');
    expect(mime.rawMime).not.toContain("Content-Disposition: attachment");
    expect(() => buildFabHotelsMobileRequestEmail("JUY1FG", "Rahul\r\nBcc: evil@example.com")).toThrow(/CR\/LF/);
  });

  it("sends pre-check-in mobile request, deduplicates by idempotency key, and blocks Checked-In bookings", async () => {
    const h = createFabHotelsTestHarness();
    const gmailSendFn = vi.fn(async () => ({ id: "gmail-mob-1", threadId: "thread-mob-1" }));

    const res1 = await executeSendFabHotelsMobileRequestEmail({
      data: {
        booking_id: "11111111-1111-4111-8111-111111111111",
        idempotency_key: "mob-idem-key-1234",
      },
      context: { supabase: h.callerSupabase, userId: "staff-1" },
      gmailSendFn,
      adminDb: h.adminDb,
    });
    expect(res1).toMatchObject({
      ok: true,
      deduplicated: false,
      providerMessageId: "gmail-mob-1",
      externalRef: "JUY1FG",
      subject: "Request for guest mobile number (JUY1FG) (Rahul Sharma)",
    });
    expect(gmailSendFn).toHaveBeenCalledTimes(1);
    expect(h.activities[0].action).toBe("fabhotels_mobile_request_email");
    expect(h.activities[0].metadata.status).toBe("sent");

    const res2 = await executeSendFabHotelsMobileRequestEmail({
      data: {
        booking_id: "11111111-1111-4111-8111-111111111111",
        idempotency_key: "mob-idem-key-1234",
      },
      context: { supabase: h.callerSupabase, userId: "staff-1" },
      gmailSendFn,
      adminDb: h.adminDb,
    });
    expect(res2.deduplicated).toBe(true);
    expect(gmailSendFn).toHaveBeenCalledTimes(1);

    const checkedInHarness = createFabHotelsTestHarness({
      booking: {
        id: "11111111-1111-4111-8111-111111111111",
        property_id: "hotel-excella",
        booking_reference: "HEXB-9911AA",
        external_ref: "JUY1FG",
        guest_name: "Rahul Sharma",
        lead_source: "FabHotels",
        status: "Checked-In",
      },
    });
    await expect(
      executeSendFabHotelsMobileRequestEmail({
        data: {
          booking_id: "11111111-1111-4111-8111-111111111111",
          idempotency_key: "mob-idem-key-5678",
        },
        context: { supabase: checkedInHarness.callerSupabase, userId: "staff-1" },
        gmailSendFn,
        adminDb: checkedInHarness.adminDb,
      }),
    ).rejects.toThrow(/prior to check-in/i);
  });
});
