import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { sanitizeCopilotTimingDefaults } from "@/lib/copilot.functions";
import {
  dispatchConversionEventRow,
  withdrawAnalyticsConsentForBooking,
  type ConversionOutboxRow,
} from "@/lib/conversion-dispatcher.server";

const REPO_ROOT = path.resolve(__dirname, "../..");

describe("PR #213–#221 Remediation Batch", () => {
  it("#221: Service Desk prioritizes ticket-embedded room number over booking-level assignment", () => {
    const src = fs.readFileSync(
      path.join(REPO_ROOT, "src/routes/_authenticated/operations.service-desk.tsx"),
      "utf8",
    );
    expect(src).toContain('roomNumber: metaRoom || rmMatch?.[1] || checkedInRoom || "—"');
  });

  it("#220: separates arrival vs departure timing evidence and supports Hindi/Telugu phrases", () => {
    const llmHallucinatedBoth = {
      check_in: "2026-12-25",
      check_out: "2026-12-26",
      expected_arrival_time: "08:00",
      early_check_in: true,
      early_check_in_slot: "8-10",
      expected_departure_time: "16:00",
      late_check_out: true,
      late_check_out_slot: "2-4pm",
    };

    // English arrival only -> strips unrequested late check-out
    const engArrival = sanitizeCopilotTimingDefaults(llmHallucinatedBoth as any, [
      { role: "user", text: "Guest arriving at 8 am tomorrow" },
    ]);
    expect(engArrival.early_check_in).toBe(true);
    expect(engArrival.expected_arrival_time).toBe("08:00");
    expect(engArrival.late_check_out).toBe(false);
    expect(engArrival.expected_departure_time).toBeNull();

    // Telugu arrival phrase -> preserves early_check_in, strips unrequested late_check_out
    const teArrival = sanitizeCopilotTimingDefaults(llmHallucinatedBoth as any, [
      { role: "user", text: "ఉదయం 8 గంటలకు వస్తున్నాము" },
    ]);
    expect(teArrival.early_check_in).toBe(true);
    expect(teArrival.late_check_out).toBe(false);

    // Hindi arrival phrase -> preserves early_check_in, strips unrequested late_check_out
    const hiArrival = sanitizeCopilotTimingDefaults(llmHallucinatedBoth as any, [
      { role: "user", text: "सुबह 8 बजे आएंगे" },
    ]);
    expect(hiArrival.early_check_in).toBe(true);
    expect(hiArrival.late_check_out).toBe(false);

    // Telugu departure phrase -> preserves late_check_out, strips unrequested early_check_in
    const teDeparture = sanitizeCopilotTimingDefaults(llmHallucinatedBoth as any, [
      { role: "user", text: "సాయంత్రం 5 గంటలకు వెళ్తాము" },
    ]);
    expect(teDeparture.late_check_out).toBe(true);
    expect(teDeparture.early_check_in).toBe(false);
  });

  it("#217: conversion-outbox-dispatch workflow fails when worker responds with skipped: true", () => {
    const yml = fs.readFileSync(
      path.join(REPO_ROOT, ".github/workflows/conversion-outbox-dispatch.yml"),
      "utf8",
    );
    expect(yml).toContain(".skipped == true");
    expect(yml).toContain("(.skipped != true)");
  });

  it("#214: verifies refund payment record server-side and honors consent withdrawal", async () => {
    const fnSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src/lib/conversion-events.functions.ts"),
      "utf8",
    );
    expect(fnSrc).toContain('.from("booking_payments")');
    expect(fnSrc).toContain('.eq("is_refund", true)');
    expect(fnSrc).toContain("refund_payment_not_found");
    expect(fnSrc).toContain("withdrawBookingAnalyticsConsent");

    // Test withdrawAnalyticsConsentForBooking updates booking & skips queued events
    const bookingUpdate = vi.fn().mockReturnValue({
      eq: vi.fn().mockResolvedValue({ error: null }),
    });
    const eventsUpdate = vi.fn().mockReturnValue({
      eq: vi.fn().mockReturnValue({
        in: vi.fn().mockReturnValue({
          select: vi.fn().mockResolvedValue({ data: [{ id: "ev-1" }], error: null }),
        }),
      }),
    });
    const supabaseMock: any = {
      from: (table: string) => {
        if (table === "bookings") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { id: "bk-1", phone: "9999999999", attribution: { consent_analytics: true } },
                  error: null,
                }),
              }),
            }),
            update: bookingUpdate,
          };
        }
        if (table === "conversion_events") {
          return { update: eventsUpdate };
        }
        return {};
      },
    };

    const res = await withdrawAnalyticsConsentForBooking({
      supabaseAdmin: supabaseMock,
      bookingId: "bk-1",
      now: new Date("2026-12-24T00:00:00Z"),
    });
    expect(res).toEqual({ ok: true, bookingId: "bk-1", skippedEvents: 1 });
    expect(bookingUpdate).toHaveBeenCalledWith({
      attribution: {
        consent_analytics: false,
        consent_withdrawn_at: "2026-12-24T00:00:00.000Z",
      },
    });

    // Test dispatchConversionEventRow skips if live booking has consent_analytics === false
    const rowUpdateMock = vi.fn().mockReturnValue({
      eq: vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            select: vi.fn().mockReturnValue({
              maybeSingle: vi.fn().mockResolvedValue({ data: { id: "ev-2" }, error: null }),
            }),
          }),
        }),
      }),
    });
    const dispatchDb: any = {
      from: (table: string) => {
        if (table === "bookings") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { attribution: { consent_analytics: false } },
                  error: null,
                }),
              }),
            }),
          };
        }
        return { update: rowUpdateMock };
      },
    };
    const row: ConversionOutboxRow = {
      id: "ev-2",
      property_id: "hotel-excella",
      booking_id: "bk-1",
      booking_reference: "HEXB-1",
      event_name: "purchase",
      channel: "ga4_mp",
      idempotency_key: "purchase:bk-1",
      status: "processing",
      value_inr: 3000,
      currency: "INR",
      attribution: { consent_analytics: true, ga_client_id: "123.456" },
      payload: { client_id: "123.456", events: [{ name: "purchase", params: { transaction_id: "HEXB-1", value: 3000, currency: "INR" } }] },
      attempts: 0,
      max_attempts: 5,
      next_retry_at: "2026-12-24T00:00:00Z",
      lease_token: "lease-1",
      lease_expires_at: "2099-01-01T00:00:00Z",
      last_error: null,
      sent_at: null,
    };
    const dispatchRes = await dispatchConversionEventRow({
      supabaseAdmin: dispatchDb,
      row,
      now: new Date("2026-12-24T00:00:00Z"),
    });
    expect(dispatchRes).toEqual({ status: "skipped", error: "consent_withdrawn" });
  });

  it("#213: includes explicit ALTER TABLE migration replacing conversion_events(booking_id) FK with ON DELETE SET NULL", () => {
    const drizzleSql = fs.readFileSync(
      path.join(REPO_ROOT, "drizzle/migrations/0088_conversion_events_fk_set_null.sql"),
      "utf8",
    );
    const supaSql = fs.readFileSync(
      path.join(REPO_ROOT, "supabase/migrations/20261224013000_conversion_events_fk_set_null.sql"),
      "utf8",
    );
    expect(drizzleSql).toContain("DROP CONSTRAINT");
    expect(drizzleSql).toContain("ON DELETE SET NULL");
    expect(supaSql).toEqual(drizzleSql);
  });
});
