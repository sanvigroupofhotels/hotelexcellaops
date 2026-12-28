import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { handleNotificationEmailDispatch } from "@/lib/notification-email-dispatch-server";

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
      throw new Error(`Unexpected table: ${table}`);
    },
  };
}

describe("Notification Email Dispatch — Gmail for Hotel Excella & Strict Isolation", () => {
  it("rejects unauthorized requests (401)", async () => {
    const res = await handleNotificationEmailDispatch(makeReq({ notification_id: "n-1" }, "wrong"), {
      env: { PUSH_DISPATCH_SECRET: SECRET },
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ ok: false, error: "unauthorized" });
  });

  it("skips super_admin_only and missing_property_id notifications", async () => {
    const dbSuper = makeMockDb({
      notification: {
        id: "n-sa",
        property_id: "hotel-excella",
        audience_role: "super_admin",
        metadata: { super_admin_only: true },
      },
      settings: { notification_email_recipients: ["ops@excella.test"] },
    });
    const r1 = await handleNotificationEmailDispatch(makeReq({ notification_id: "n-sa" }), {
      supabaseAdmin: dbSuper,
      env: { PUSH_DISPATCH_SECRET: SECRET },
    });
    expect(await r1.json()).toEqual({ ok: true, skipped: "super_admin_only", sent: 0 });

    const dbNoProp = makeMockDb({
      notification: { id: "n-np", property_id: "", audience_role: "operations", metadata: {} },
      settings: {},
    });
    const r2 = await handleNotificationEmailDispatch(makeReq({ notification_id: "n-np" }), {
      supabaseAdmin: dbNoProp,
      env: { PUSH_DISPATCH_SECRET: SECRET },
    });
    expect(await r2.json()).toEqual({ ok: true, skipped: "missing_property_id", sent: 0 });
  });

  it("routes hotel-excella alerts via Gmail gateway when GOOGLE_MAIL_API_KEY + LOVABLE_API_KEY are set", async () => {
    const db = makeMockDb({
      notification: {
        id: "n-hex",
        property_id: "hotel-excella",
        type: "booking_created",
        priority: "normal",
        title: "New Booking",
        body: "Guest booked Oak Room",
        entity_type: "booking",
        entity_id: "bk-1",
        entity_reference: "HEXB-101",
        audience_role: "operations",
        metadata: {},
      },
      settings: {
        notification_email_recipients: ["ops@excella.test"],
      },
    });

    const gmailSendFn = vi.fn(async () => ({ id: "gmail-msg-1", threadId: "t-1" }));
    const fetchFn = vi.fn();

    const res = await handleNotificationEmailDispatch(makeReq({ notification_id: "n-hex" }), {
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
    const db = makeMockDb({
      notification: {
        id: "n-hex-resend",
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

    const res = await handleNotificationEmailDispatch(makeReq({ notification_id: "n-hex-resend" }), {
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
    const db = makeMockDb({
      notification: {
        id: "n-tsi",
        property_id: "hotel-the-sunrise-inn",
        type: "booking_created",
        priority: "normal",
        title: "New Booking",
        body: "Guest booked Deluxe",
        audience_role: "operations",
        metadata: {},
      },
      settings: {
        "notification_email_recipients:hotel-the-sunrise-inn": ["ops@sunrise.test"],
      },
    });

    const gmailSendFn = vi.fn();
    const fetchFn = vi.fn();

    const res = await handleNotificationEmailDispatch(makeReq({ notification_id: "n-tsi" }), {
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

  it("keeps assisted-review-writer 5-star CTA responsive with shrink-0 icons at 360x800", () => {
    const src = readFileSync(
      resolve(process.cwd(), "src/components/portal/assisted-review-writer.tsx"),
      "utf8",
    );
    expect(src).toContain("min-h-12 h-auto py-2.5 px-3 sm:px-4 whitespace-normal text-center");
    expect(src).toContain('<Copy className="h-4 w-4 mr-2 shrink-0" />');
    expect(src).toContain('<ExternalLink className="h-4 w-4 ml-2 shrink-0" />');
  });
});
