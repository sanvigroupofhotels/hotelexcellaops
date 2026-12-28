import { describe, expect, it, vi } from "vitest";
import {
  handleNotificationEmailDispatch,
  shouldSendNotificationEmail,
} from "@/routes/api/public/notification-email-dispatch";

const SECRET = "test-dispatch-secret-123456";

function makeReq(body: unknown, secret = SECRET) {
  return new Request("https://ops.hotelexcella.in/api/public/notification-email-dispatch", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(secret ? { "x-dispatch-secret": secret } : {}),
    },
    body: JSON.stringify(body),
  });
}

function makeMockDb(opts: {
  notification: any;
  settings: Record<string, unknown>;
  properties?: Record<string, { name: string }>;
  propertiesError?: { message: string } | null;
}) {
  return {
    from: (table: string) => {
      if (table === "notifications") {
        return {
          select: () => ({
            eq: (_col: string, id: string) => ({
              maybeSingle: async () => ({
                data: opts.notification?.id === id ? opts.notification : null,
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === "app_settings") {
        return {
          select: () => ({
            eq: (_col: string, key: string) => ({
              maybeSingle: async () => ({
                data: key in opts.settings ? { value: opts.settings[key] } : null,
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === "properties") {
        return {
          select: () => ({
            eq: (_col: string, id: string) => ({
              maybeSingle: async () => ({
                data: opts.propertiesError ? null : (opts.properties?.[id] ?? null),
                error: opts.propertiesError ?? null,
              }),
            }),
          }),
        };
      }
      throw new Error(`Unexpected table: ${table}`);
    },
  };
}

describe("Notification Email Dispatch — Gmail for Hotel Excella & Strict Isolation", () => {
  it("rejects unauthorized requests (401)", async () => {
    const res = await handleNotificationEmailDispatch(
      makeReq({ notification_id: "11111111-1111-4111-8111-111111111111" }, "wrong"),
      { env: { PUSH_DISPATCH_SECRET: SECRET } },
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ ok: false, error: "unauthorized" });
  });

  it("skips super_admin_only and missing_property_id notifications", async () => {
    const saId = "11111111-1111-4111-8111-111111111112";
    const dbSuper = makeMockDb({
      notification: {
        id: saId,
        property_id: "hotel-excella",
        audience_role: "super_admin",
        metadata: { super_admin_only: true },
      },
      settings: { notification_email_recipients: ["ops@excella.test"] },
    });
    const r1 = await handleNotificationEmailDispatch(makeReq({ notification_id: saId }), {
      supabaseAdmin: dbSuper,
      env: { PUSH_DISPATCH_SECRET: SECRET },
    });
    expect(await r1.json()).toEqual({ ok: true, skipped: "super_admin_only", sent: 0 });

    const npId = "11111111-1111-4111-8111-111111111113";
    const dbNoProp = makeMockDb({
      notification: { id: npId, property_id: "", audience_role: "operations", metadata: {} },
      settings: {},
    });
    const r2 = await handleNotificationEmailDispatch(makeReq({ notification_id: npId }), {
      supabaseAdmin: dbNoProp,
      env: { PUSH_DISPATCH_SECRET: SECRET },
    });
    expect(await r2.json()).toEqual({ ok: true, skipped: "missing_property_id", sent: 0 });
  });

  it("routes hotel-excella alerts via Gmail gateway when GOOGLE_MAIL_API_KEY + LOVABLE_API_KEY are set", async () => {
    const id = "11111111-1111-4111-8111-111111111114";
    const db = makeMockDb({
      notification: {
        id,
        property_id: "hotel-excella",
        type: "booking_created",
        priority: "normal",
        title: "New Booking",
        body: "Guest booked Oak Room",
        entity_type: "booking",
        entity_id: "bk-1",
        entity_reference: "HEXB-101",
        audience_role: "operations",
        metadata: { source: "Booking Engine" },
      },
      settings: {
        notification_email_recipients: ["ops@excella.test"],
      },
    });

    const gmailSendFn = vi.fn(async () => ({ id: "gmail-msg-1", threadId: "t-1" }));
    const fetchFn = vi.fn();

    const res = await handleNotificationEmailDispatch(makeReq({ notification_id: id }), {
      supabaseAdmin: db,
      env: {
        PUSH_DISPATCH_SECRET: SECRET,
        LOVABLE_API_KEY: "lovable-key",
        GOOGLE_MAIL_API_KEY: "gmail-key",
        RESEND_API_KEY: "resend-key",
      },
      gmailSendFn,
      fetchFn: fetchFn as any,
    });

    const json = await res.json();
    expect(json).toEqual({
      ok: true,
      sent: 1,
      provider: "gmail",
      recipients: ["ops@excella.test"],
      id: "gmail-msg-1",
    });
    expect(gmailSendFn).toHaveBeenCalledTimes(1);
    expect(fetchFn).not.toHaveBeenCalled();

    const rawB64Url = (gmailSendFn.mock.calls[0] as any[])[0] as string;
    const rawMime = Buffer.from(rawB64Url.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
    expect(rawMime).toContain("From: Hotel Excella <hotelexcellavizag@gmail.com>");
    expect(rawMime).toContain("To: ops@excella.test");
    expect(rawMime).not.toContain("Cc:");
    expect(rawMime).toContain("Content-Type: text/html; charset=UTF-8");
    expect(rawMime).toContain("Subject: =?UTF-8?B?");
  });

  it("uses Resend for hotel-excella when an explicit custom non-Gmail, non-onboarding sender is configured", async () => {
    const id = "11111111-1111-4111-8111-111111111115";
    const db = makeMockDb({
      notification: {
        id,
        property_id: "hotel-excella",
        type: "complaint_created",
        priority: "high",
        title: "Portal Complaint",
        body: "AC issue",
        entity_type: "complaint",
        entity_id: "cmp-1",
        entity_reference: "CMP-9",
        audience_role: "operations",
        metadata: {},
      },
      settings: {
        notification_email_recipients: ["ops@excella.test"],
        notification_email_from: "Hotel Excella <alerts@hotelexcella.in>",
      },
    });

    const gmailSendFn = vi.fn();
    const fetchFn = vi.fn(async () =>
      new Response(JSON.stringify({ id: "re_123" }), { status: 200 }),
    );

    const res = await handleNotificationEmailDispatch(makeReq({ notification_id: id }), {
      supabaseAdmin: db,
      env: {
        PUSH_DISPATCH_SECRET: SECRET,
        LOVABLE_API_KEY: "lovable-key",
        GOOGLE_MAIL_API_KEY: "gmail-key",
        RESEND_API_KEY: "resend-key",
      },
      gmailSendFn,
      fetchFn: fetchFn as any,
    });

    const json = await res.json();
    expect(json).toEqual({
      ok: true,
      sent: 1,
      provider: "resend",
      recipients: ["ops@excella.test"],
      id: "re_123",
    });
    expect(gmailSendFn).not.toHaveBeenCalled();
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const payload = JSON.parse((fetchFn.mock.calls[0] as any[])[1].body);
    expect(payload.from).toBe("Hotel Excella <alerts@hotelexcella.in>");
  });

  it("skips secondary property (hotel-the-sunrise-inn) with no_property_sender and never uses Hotel Excella Gmail", async () => {
    const id = "11111111-1111-4111-8111-111111111116";
    const db = makeMockDb({
      notification: {
        id,
        property_id: "hotel-the-sunrise-inn",
        type: "booking_created",
        priority: "normal",
        title: "New Booking",
        body: "Guest booked Deluxe",
        audience_role: "operations",
        metadata: { source: "Booking Engine" },
      },
      settings: {
        "notification_email_recipients:hotel-the-sunrise-inn": ["ops@sunrise.test"],
      },
    });

    const gmailSendFn = vi.fn();
    const fetchFn = vi.fn();

    const res = await handleNotificationEmailDispatch(makeReq({ notification_id: id }), {
      supabaseAdmin: db,
      env: {
        PUSH_DISPATCH_SECRET: SECRET,
        LOVABLE_API_KEY: "lovable-key",
        GOOGLE_MAIL_API_KEY: "gmail-key",
        RESEND_API_KEY: "resend-key",
      },
      gmailSendFn,
      fetchFn: fetchFn as any,
    });

    expect(await res.json()).toEqual({
      ok: true,
      skipped: "no_property_sender",
      property_id: "hotel-the-sunrise-inn",
      sent: 0,
    });
    expect(gmailSendFn).not.toHaveBeenCalled();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("keeps custom Resend senders off Gmail From header when RESEND_API_KEY is absent", async () => {
    const id = "11111111-1111-4111-8111-111111111117";
    const db = makeMockDb({
      notification: {
        id,
        property_id: "hotel-excella",
        type: "booking_created",
        priority: "normal",
        title: "New Booking",
        body: "Guest booked Executive",
        audience_role: "operations",
        metadata: { source: "Booking Engine" },
      },
      settings: {
        notification_email_recipients: ["ops@excella.test"],
        notification_email_from: "Hotel Excella <alerts@hotelexcella.in>",
      },
    });

    const gmailSendFn = vi.fn(async () => ({ id: "gm_fallback_1" }));
    const fetchFn = vi.fn();

    const res = await handleNotificationEmailDispatch(makeReq({ notification_id: id }), {
      supabaseAdmin: db,
      env: {
        PUSH_DISPATCH_SECRET: SECRET,
        LOVABLE_API_KEY: "lovable-key",
        GOOGLE_MAIL_API_KEY: "gmail-key",
      },
      gmailSendFn,
      fetchFn: fetchFn as any,
    });

    expect(await res.json()).toEqual({
      ok: true,
      sent: 1,
      provider: "gmail",
      recipients: ["ops@excella.test"],
      id: "gm_fallback_1",
    });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(gmailSendFn).toHaveBeenCalledTimes(1);
    const rawMime = Buffer.from(
      String((gmailSendFn.mock.calls[0] as any[])[0]).replace(/-/g, "+").replace(/_/g, "/"),
      "base64",
    ).toString("utf8");
    expect(rawMime).toContain("From: Hotel Excella <hotelexcellavizag@gmail.com>");
    expect(rawMime).not.toContain("alerts@hotelexcella.in");
  });

  it("uses saved properties.name in email subject and HTML for secondary properties", async () => {
    const id = "11111111-1111-4111-8111-111111111118";
    const db = makeMockDb({
      notification: {
        id,
        property_id: "hotel-the-sunrise-inn",
        type: "booking_created",
        priority: "normal",
        title: "New Booking · Booking Engine (HEXB-108)",
        body: "Guest booked Suite",
        audience_role: "operations",
        metadata: { source: "Booking Engine" },
      },
      properties: {
        "hotel-the-sunrise-inn": { name: "Sunrise Ocean Retreat" },
      },
      settings: {
        "notification_email_recipients:hotel-the-sunrise-inn": ["ops@sunrise.test"],
        "notification_email_from:hotel-the-sunrise-inn": "Sunrise <alerts@sunrise.test>",
      },
    });

    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ id: "re_sun_1" }), { status: 200 }));
    const res = await handleNotificationEmailDispatch(makeReq({ notification_id: id }), {
      supabaseAdmin: db,
      env: { PUSH_DISPATCH_SECRET: SECRET, LOVABLE_API_KEY: "lkey", RESEND_API_KEY: "rkey" },
      fetchFn: fetchFn as any,
    });
    expect(res.status).toBe(200);
    const payload = JSON.parse((fetchFn.mock.calls[0] as any[])[1].body);
    expect(payload.subject).toContain("[Sunrise Ocean Retreat]");
    expect(payload.html).toContain("Sunrise Ocean Retreat · Operations");
  });

  it("filters out internal PMS bookings and payments while allowing food orders, external bookings, complaints, and test alerts", async () => {
    expect(
      shouldSendNotificationEmail({
        type: "food_order_created",
        title: "New Food Order",
        metadata: {},
      }),
    ).toBe(true);
    expect(
      shouldSendNotificationEmail({
        type: "food_order_cancelled",
        title: "Food Order Cancelled",
        metadata: {},
      }),
    ).toBe(true);
    expect(
      shouldSendNotificationEmail({
        type: "complaint_created",
        title: "Guest Portal Complaint",
        metadata: {},
      }),
    ).toBe(true);
    expect(
      shouldSendNotificationEmail({
        type: "service_request_created",
        title: "Room Service Request",
        metadata: {},
      }),
    ).toBe(true);
    expect(
      shouldSendNotificationEmail({
        type: "safety_escalation",
        title: "Urgent Safety Escalation",
        metadata: {},
      }),
    ).toBe(true);
    expect(
      shouldSendNotificationEmail({
        type: "test",
        title: "Push test",
        metadata: {},
      }),
    ).toBe(true);
    expect(
      shouldSendNotificationEmail({
        type: "booking_created",
        title: "New Booking · Booking Engine (HEXB-101)",
        metadata: { source: "Booking Engine" },
      }),
    ).toBe(true);
    expect(
      shouldSendNotificationEmail({
        type: "booking_created",
        title: "New Booking · FabHotels (#FB123)",
        metadata: { source: "FabHotels", integration_id: "intg-1" },
      }),
    ).toBe(true);

    // Filtered out: PMS reception/owner bookings & payments
    expect(
      shouldSendNotificationEmail({
        type: "booking_created",
        title: "New Booking Created",
        metadata: { source: "Walk-In", origin: "pms" },
      }),
    ).toBe(false);
    expect(
      shouldSendNotificationEmail({
        type: "booking_created",
        title: "New Booking Created",
        metadata: { source: "Booking Engine" },
      }),
    ).toBe(false);
    expect(
      shouldSendNotificationEmail({
        type: "payment_received",
        title: "Payment Recorded",
        metadata: {},
      }),
    ).toBe(false);
    expect(
      shouldSendNotificationEmail({
        type: "booking_cancelled",
        title: "Booking Cancelled",
        metadata: {},
      }),
    ).toBe(false);

    const paymentId = "11111111-1111-4111-8111-111111111118";
    const dbPayment = makeMockDb({
      notification: {
        id: paymentId,
        property_id: "hotel-excella",
        type: "payment_received",
        title: "Payment Recorded",
        body: "₹1500 · UPI",
        audience_role: "operations",
        metadata: {},
      },
      settings: {
        notification_email_recipients: ["ops@excella.test"],
      },
    });
    const gmailSendFn = vi.fn();
    const fetchFn = vi.fn();
    const res = await handleNotificationEmailDispatch(makeReq({ notification_id: paymentId }), {
      supabaseAdmin: dbPayment,
      env: {
        PUSH_DISPATCH_SECRET: SECRET,
        LOVABLE_API_KEY: "lovable-key",
        GOOGLE_MAIL_API_KEY: "gmail-key",
      },
      gmailSendFn,
      fetchFn: fetchFn as any,
    });
    expect(await res.json()).toEqual({
      ok: true,
      skipped: "email_filtered_by_type",
      type: "payment_received",
      sent: 0,
    });
    expect(gmailSendFn).not.toHaveBeenCalled();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("uses renamed properties.name over static names and escapes HTML in property branding", async () => {
    const id = "11111111-1111-4111-8111-111111111119";
    const db = makeMockDb({
      notification: {
        id,
        property_id: "hotel-dynamic-renamed",
        type: "food_order_created",
        priority: "normal",
        title: "New Food Order",
        body: "Guest ordered tea",
        audience_role: "operations",
        metadata: {},
      },
      properties: {
        "hotel-dynamic-renamed": { name: 'Sunrise <script>alert(1)</script> & "Spa"' },
      },
      settings: {
        "notification_email_recipients:hotel-dynamic-renamed": ["ops@sunrise.test"],
        "notification_email_from:hotel-dynamic-renamed": "Sunrise <alerts@sunrise.test>",
        "branding:hotel-dynamic-renamed": { name: "Old Branding Name" },
      },
    });

    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ id: "re_ren_1" }), { status: 200 }));
    const res = await handleNotificationEmailDispatch(makeReq({ notification_id: id }), {
      supabaseAdmin: db,
      env: { PUSH_DISPATCH_SECRET: SECRET, LOVABLE_API_KEY: "lkey", RESEND_API_KEY: "rkey" },
      fetchFn: fetchFn as any,
    });
    expect(res.status).toBe(200);
    const payload = JSON.parse((fetchFn.mock.calls[0] as any[])[1].body);
    expect(payload.subject).toContain('[Sunrise <script>alert(1)</script> & "Spa"]');
    expect(payload.html).toContain("Sunrise &lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;Spa&quot; · Operations");
    expect(payload.html).not.toContain("<script>");
    expect(payload.html).not.toContain("Old Branding Name");
  });

  it("skips secondary property emails when both properties row and branding setting are missing", async () => {
    const id = "11111111-1111-4111-8111-111111111120";
    const db = makeMockDb({
      notification: {
        id,
        property_id: "hotel-the-sunrise-inn",
        type: "food_order_created",
        priority: "normal",
        title: "New Food Order",
        body: "Guest ordered coffee",
        audience_role: "operations",
        metadata: {},
      },
      properties: {},
      settings: {
        "notification_email_recipients:hotel-the-sunrise-inn": ["ops@sunrise.test"],
        "notification_email_from:hotel-the-sunrise-inn": "Sunrise <alerts@sunrise.test>",
      },
    });

    const fetchFn = vi.fn();
    const res = await handleNotificationEmailDispatch(makeReq({ notification_id: id }), {
      supabaseAdmin: db,
      env: { PUSH_DISPATCH_SECRET: SECRET, LOVABLE_API_KEY: "lkey", RESEND_API_KEY: "rkey" },
      fetchFn: fetchFn as any,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      skipped: "missing_property_branding",
      property_id: "hotel-the-sunrise-inn",
      sent: 0,
    });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("fails closed when properties lookup returns a database error", async () => {
    const id = "11111111-1111-4111-8111-111111111121";
    const db = makeMockDb({
      notification: {
        id,
        property_id: "hotel-the-sunrise-inn",
        type: "food_order_created",
        priority: "normal",
        title: "New Food Order",
        body: "Guest ordered coffee",
        audience_role: "operations",
        metadata: {},
      },
      propertiesError: { message: "properties_db_timeout" },
      settings: {
        "notification_email_recipients:hotel-the-sunrise-inn": ["ops@sunrise.test"],
        "notification_email_from:hotel-the-sunrise-inn": "Sunrise <alerts@sunrise.test>",
      },
    });

    const fetchFn = vi.fn();
    const res = await handleNotificationEmailDispatch(makeReq({ notification_id: id }), {
      supabaseAdmin: db,
      env: { PUSH_DISPATCH_SECRET: SECRET, LOVABLE_API_KEY: "lkey", RESEND_API_KEY: "rkey" },
      fetchFn: fetchFn as any,
    });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ ok: false, error: "properties_db_timeout" });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('sends an email for WhatsApp form bookings (type: "booking_created", metadata: { source: "WhatsApp" })', async () => {
    const waNotif = {
      id: "22222222-2222-4222-8222-222222222221",
      property_id: "hotel-excella",
      type: "booking_created",
      priority: "normal",
      title: "New WhatsApp Booking (HEXB-WA1)",
      body: "Guest booked Deluxe Room via WhatsApp form",
      entity_type: "booking",
      entity_id: "bk-wa-1",
      entity_reference: "HEXB-WA1",
      audience_role: "operations",
      metadata: { source: "WhatsApp" },
    };
    expect(shouldSendNotificationEmail(waNotif)).toBe(true);

    const dbWa = makeMockDb({
      notification: waNotif,
      settings: {
        notification_email_recipients: ["ops@excella.test"],
      },
    });
    const gmailSendFn = vi.fn(async () => ({ id: "gm-wa-1", threadId: "t-wa-1" }));
    const fetchFn = vi.fn();
    const res = await handleNotificationEmailDispatch(makeReq({ notification_id: waNotif.id }), {
      supabaseAdmin: dbWa,
      env: {
        PUSH_DISPATCH_SECRET: SECRET,
        LOVABLE_API_KEY: "lovable-key",
        GOOGLE_MAIL_API_KEY: "gmail-key",
      },
      gmailSendFn,
      fetchFn: fetchFn as any,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, sent: 1, provider: "gmail", id: "gm-wa-1" });
    expect(gmailSendFn).toHaveBeenCalledTimes(1);
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
