import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { sanitizeCopilotTimingDefaults } from "@/lib/copilot.functions";
import {
  dispatchConversionEventRow,
  withdrawAnalyticsConsentForBooking,
  type ConversionOutboxRow,
} from "@/lib/conversion-dispatcher.server";
import { assertBookingConsentWithdrawalAuthorized } from "@/lib/conversion-events.functions";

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

    // Hindi departure phrase -> preserves late_check_out, strips unrequested early_check_in
    const hiDeparture = sanitizeCopilotTimingDefaults(llmHallucinatedBoth as any, [
      { role: "user", text: "शाम 5 बजे निकलेंगे" },
    ]);
    expect(hiDeparture.late_check_out).toBe(true);
    expect(hiDeparture.early_check_in).toBe(false);

    // English departure phrase -> preserves late_check_out, strips unrequested early_check_in
    const enDeparture = sanitizeCopilotTimingDefaults(llmHallucinatedBoth as any, [
      { role: "user", text: "Checking out late at 4 pm" },
    ]);
    expect(enDeparture.late_check_out).toBe(true);
    expect(enDeparture.early_check_in).toBe(false);

    // Mixed-language arrival -> preserves early_check_in, strips unrequested late_check_out
    const mixedArrival = sanitizeCopilotTimingDefaults(llmHallucinatedBoth as any, [
      { role: "user", text: "Subah 8 am ko aayenge" },
    ]);
    expect(mixedArrival.early_check_in).toBe(true);
    expect(mixedArrival.late_check_out).toBe(false);

    // Time-only message without arrival/departure context -> strips both unrequested timings
    const timeOnly = sanitizeCopilotTimingDefaults(llmHallucinatedBoth as any, [
      { role: "user", text: "Tariff 2500, call back at 5 pm" },
    ]);
    expect(timeOnly.early_check_in).toBe(false);
    expect(timeOnly.expected_arrival_time).toBeNull();
    expect(timeOnly.late_check_out).toBe(false);
    expect(timeOnly.expected_departure_time).toBeNull();

    // Explicit arrival + departure -> preserves both
    const bothRequested = sanitizeCopilotTimingDefaults(llmHallucinatedBoth as any, [
      { role: "user", text: "Arriving early at 8 am and late checkout at 4 pm" },
    ]);
    expect(bothRequested.early_check_in).toBe(true);
    expect(bothRequested.late_check_out).toBe(true);

    // Question/inquiry ("Can I check out at 4 pm?") -> must NOT auto-authorize chargeable late check-out
    const questionOnly = sanitizeCopilotTimingDefaults(llmHallucinatedBoth as any, [
      { role: "user", text: "Can I check out at 4 pm?" },
    ]);
    expect(questionOnly.late_check_out).toBe(false);
    expect(questionOnly.late_check_out_slot).toBeNull();
    expect(questionOnly.expected_departure_time).toBeNull();
    expect(questionOnly.early_check_in).toBe(false);

    // Arrival inquiry must also clear the proposed timestamp, not just the flag.
    const arrivalQuestionOnly = sanitizeCopilotTimingDefaults(llmHallucinatedBoth as any, [
      { role: "user", text: "Can I check in at 8 am?" },
    ]);
    expect(arrivalQuestionOnly.early_check_in).toBe(false);
    expect(arrivalQuestionOnly.early_check_in_slot).toBeNull();
    expect(arrivalQuestionOnly.expected_arrival_time).toBeNull();

    // Mixed-intent: stated early arrival + checkout question -> preserves early_check_in, clears late_check_out
    const mixedIntent = sanitizeCopilotTimingDefaults(llmHallucinatedBoth as any, [
      { role: "user", text: "We're arriving early at 8 am. Can I check out at 4 pm?" },
    ]);
    expect(mixedIntent.early_check_in).toBe(true);
    expect(mixedIntent.expected_arrival_time).toBe("08:00");
    expect(mixedIntent.late_check_out).toBe(false);
    expect(mixedIntent.late_check_out_slot).toBeNull();
    expect(mixedIntent.expected_departure_time).toBeNull();

    // Single-sentence mixed intent: "Can I check out at 4 pm and book early check-in at 8?"
    const singleSentenceMix = sanitizeCopilotTimingDefaults(llmHallucinatedBoth as any, [
      { role: "user", text: "Can I check out at 4 pm and book early check-in at 8?" },
    ]);
    expect(singleSentenceMix.early_check_in).toBe(true);
    expect(singleSentenceMix.late_check_out).toBe(false);
    expect(singleSentenceMix.late_check_out_slot).toBeNull();
    expect(singleSentenceMix.expected_departure_time).toBeNull();

    // Single-sentence mixed intent: "Arriving early at 8 am and can I check out at 4 pm?"
    const arrivalThenQuestion = sanitizeCopilotTimingDefaults(llmHallucinatedBoth as any, [
      { role: "user", text: "Arriving early at 8 am and can I check out at 4 pm?" },
    ]);
    expect(arrivalThenQuestion.early_check_in).toBe(true);
    expect(arrivalThenQuestion.late_check_out).toBe(false);
    expect(arrivalThenQuestion.expected_departure_time).toBeNull();

    // A confirmed time must not authorize a different proposed time from a question.
    const confirmedThenArrivalQuestion = sanitizeCopilotTimingDefaults(
      { ...llmHallucinatedBoth, expected_arrival_time: "10:00" } as any,
      [{ role: "user", text: "We arrive at 08:00. Can I check in at 10:00 instead?" }],
    );
    expect(confirmedThenArrivalQuestion.early_check_in).toBe(false);
    expect(confirmedThenArrivalQuestion.early_check_in_slot).toBeNull();
    expect(confirmedThenArrivalQuestion.expected_arrival_time).toBeNull();

    // The equivalent departure case must also isolate the proposed time's clause.
    const confirmedThenDepartureQuestion = sanitizeCopilotTimingDefaults(
      { ...llmHallucinatedBoth, expected_departure_time: "16:00" } as any,
      [{ role: "user", text: "We are departing at 12:00. Can I check out at 4 pm instead?" }],
    );
    expect(confirmedThenDepartureQuestion.late_check_out).toBe(false);
    expect(confirmedThenDepartureQuestion.late_check_out_slot).toBeNull();
    expect(confirmedThenDepartureQuestion.expected_departure_time).toBeNull();

    // A time explicitly confirmed in its own clause remains authorized.
    const confirmedProposedTime = sanitizeCopilotTimingDefaults(
      { ...llmHallucinatedBoth, expected_arrival_time: "10:00" } as any,
      [{ role: "user", text: "We arrive at 10:00." }],
    );
    expect(confirmedProposedTime.expected_arrival_time).toBe("10:00");
    expect(confirmedProposedTime.early_check_in).toBe(true);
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

  it("#214 follow-up: fails closed on consent DB errors, missing booking, null consent, and lease loss", async () => {
    const fetchSpy = vi.fn();
    const baseRow: ConversionOutboxRow = {
      id: "ev-fc",
      property_id: "hotel-excella",
      booking_id: "bk-fc",
      booking_reference: "HEXB-FC",
      event_name: "purchase",
      channel: "ga4_mp",
      idempotency_key: "purchase:bk-fc",
      status: "processing",
      value_inr: 3000,
      currency: "INR",
      attribution: { consent_analytics: true, ga_client_id: "123.456" },
      payload: {
        client_id: "123.456",
        events: [{ name: "purchase", params: { transaction_id: "HEXB-FC", value: 3000, currency: "INR" } }],
      },
      attempts: 0,
      max_attempts: 5,
      next_retry_at: "2026-12-24T00:00:00Z",
      lease_token: "lease-fc",
      lease_expires_at: "2099-01-01T00:00:00Z",
      last_error: null,
      sent_at: null,
    };

    const makeDb = (
      bookingLookup: { data: any; error: any },
      fencedResult: { data: any; error: any } = { data: { id: "ev-fc" }, error: null },
    ): any => ({
      from: (table: string) => {
        if (table === "bookings") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => bookingLookup,
              }),
            }),
          };
        }
        return {
          update: () => ({
            eq: () => ({
              eq: () => ({
                eq: () => ({
                  select: () => ({
                    maybeSingle: async () => fencedResult,
                  }),
                }),
              }),
            }),
          }),
        };
      },
    });

    // 1. DB error -> never dispatches, schedules retry
    const errRes = await dispatchConversionEventRow({
      supabaseAdmin: makeDb({ data: null, error: { message: "connection timeout" } }),
      row: baseRow,
      fetchImpl: fetchSpy as any,
      ga4MeasurementId: "G-TEST",
      ga4ApiSecret: "secret",
      now: new Date("2026-12-24T00:00:00Z"),
    });
    expect(errRes).toEqual({ status: "failed", error: "consent_lookup_failed" });
    expect(fetchSpy).not.toHaveBeenCalled();

    // 2. Missing booking -> skipped, never dispatches
    const missingRes = await dispatchConversionEventRow({
      supabaseAdmin: makeDb({ data: null, error: null }),
      row: baseRow,
      fetchImpl: fetchSpy as any,
      ga4MeasurementId: "G-TEST",
      ga4ApiSecret: "secret",
      now: new Date("2026-12-24T00:00:00Z"),
    });
    expect(missingRes).toEqual({ status: "skipped", error: "consent_booking_missing" });
    expect(fetchSpy).not.toHaveBeenCalled();

    // 3. Null attribution -> skipped, never dispatches
    const nullAttrRes = await dispatchConversionEventRow({
      supabaseAdmin: makeDb({ data: { attribution: null }, error: null }),
      row: baseRow,
      fetchImpl: fetchSpy as any,
      ga4MeasurementId: "G-TEST",
      ga4ApiSecret: "secret",
      now: new Date("2026-12-24T00:00:00Z"),
    });
    expect(nullAttrRes).toEqual({ status: "skipped", error: "consent_not_granted" });
    expect(fetchSpy).not.toHaveBeenCalled();

    // 4. Concurrency lease-loss: withdrawal cleared lease_token while worker was in-flight
    const leaseLostRes = await dispatchConversionEventRow({
      supabaseAdmin: makeDb(
        { data: { attribution: { consent_analytics: true } }, error: null },
        { data: null, error: null },
      ),
      row: baseRow,
      fetchImpl: vi.fn().mockResolvedValue(new Response(null, { status: 204 })) as any,
      ga4MeasurementId: "G-TEST",
      ga4ApiSecret: "secret",
      now: new Date("2026-12-24T00:00:00Z"),
    });
    expect(leaseLostRes).toEqual({ status: "failed", error: "lease_lost" });

    // 5. Null booking_id -> fails closed (skipped), never dispatches
    const fetchNeverCalled = vi.fn();
    const nullBookingIdRes = await dispatchConversionEventRow({
      supabaseAdmin: makeDb({ data: { attribution: { consent_analytics: true } }, error: null }),
      row: { ...baseRow, booking_id: null },
      fetchImpl: fetchNeverCalled as any,
      ga4MeasurementId: "G-TEST",
      ga4ApiSecret: "secret",
      now: new Date("2026-12-24T00:00:00Z"),
    });
    expect(nullBookingIdRes).toEqual({ status: "skipped", error: "consent_booking_missing" });
    expect(fetchNeverCalled).not.toHaveBeenCalled();

    // 6. Missing bookings.select interface -> fails closed (skipped), never dispatches
    const noSelectDb: any = {
      from: (table: string) => {
        if (table === "bookings") return {};
        return {
          update: () => ({
            eq: () => ({
              eq: () => ({
                eq: () => ({
                  select: () => ({
                    maybeSingle: async () => ({ data: { id: "ev-fc" }, error: null }),
                  }),
                }),
              }),
            }),
          }),
        };
      },
    };
    const noSelectRes = await dispatchConversionEventRow({
      supabaseAdmin: noSelectDb,
      row: baseRow,
      fetchImpl: fetchNeverCalled as any,
      ga4MeasurementId: "G-TEST",
      ga4ApiSecret: "secret",
      now: new Date("2026-12-24T00:00:00Z"),
    });
    expect(noSelectRes).toEqual({ status: "skipped", error: "consent_lookup_unavailable" });
    expect(fetchNeverCalled).not.toHaveBeenCalled();
  });

  it("#214 follow-up: authorizes caller-scoped RLS and bookings.edit/admin before withdrawing consent", async () => {
    const makeCallerDb = (opts: { hasEdit: boolean; isAdmin: boolean; visibleId: string | null }): any => ({
      rpc: async (name: string) => {
        if (name === "has_permission") return { data: opts.hasEdit, error: null };
        if (name === "is_admin") return { data: opts.isAdmin, error: null };
        return { data: null, error: null };
      },
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: opts.visibleId ? { id: opts.visibleId } : null,
              error: null,
            }),
          }),
        }),
      }),
    });

    await expect(
      assertBookingConsentWithdrawalAuthorized(
        makeCallerDb({ hasEdit: false, isAdmin: false, visibleId: "bk-1" }),
        "user-1",
        "bk-1",
      ),
    ).rejects.toThrow(/Forbidden/i);

    await expect(
      assertBookingConsentWithdrawalAuthorized(
        makeCallerDb({ hasEdit: true, isAdmin: false, visibleId: null }),
        "user-1",
        "bk-other",
      ),
    ).rejects.toThrow(/Forbidden/i);

    await expect(
      assertBookingConsentWithdrawalAuthorized(
        makeCallerDb({ hasEdit: true, isAdmin: false, visibleId: "bk-1" }),
        "user-1",
        "bk-1",
      ),
    ).resolves.toBeUndefined();

    // Fails closed if has_permission RPC returns an error
    await expect(
      assertBookingConsentWithdrawalAuthorized(
        {
          rpc: async () => ({ data: null, error: new Error("has_permission RPC failed") }),
          from: () => ({
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: { id: "bk-1" }, error: null }),
              }),
            }),
          }),
        },
        "user-1",
        "bk-1",
      ),
    ).rejects.toThrow("has_permission RPC failed");

    // Honors explicit bookings.edit deny even when is_admin would be true
    await expect(
      assertBookingConsentWithdrawalAuthorized(
        {
          rpc: async (name: string) =>
            name === "has_permission"
              ? { data: false, error: null }
              : { data: true, error: null },
          from: () => ({
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: { id: "bk-1" }, error: null }),
              }),
            }),
          }),
        },
        "admin-with-deny",
        "bk-1",
      ),
    ).rejects.toThrow(/Forbidden/i);
  });

  it("#213: includes explicit ALTER TABLE migration replacing single-column conversion_events(booking_id) FK with ON DELETE SET NULL", () => {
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
    expect(drizzleSql).toContain("array_length(c.conkey, 1) = 1");
    expect(drizzleSql).toContain("public.bookings'::regclass");
    expect(drizzleSql).toContain("v_valid_count <> 1");
    expect(supaSql).toEqual(drizzleSql);
  });

  it("#213 follow-up: Drizzle 0088 snapshot chains cleanly from 0087 and drizzle/migrations has no duplicate prefixes", () => {
    const snap87 = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, "drizzle/migrations/meta/0087_snapshot.json"), "utf8"),
    );
    const snap88 = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, "drizzle/migrations/meta/0088_snapshot.json"), "utf8"),
    );
    expect(snap88.prevId).toBe(snap87.id);

    const collectSql = (dir: string): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((ent) => {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) return collectSql(full);
        return ent.name.endsWith(".sql") ? [ent.name] : [];
      });
    const sqlFiles = collectSql(path.join(REPO_ROOT, "drizzle/migrations"));
    const prefixes = sqlFiles.map((f) => f.slice(0, 4));
    expect(new Set(prefixes).size).toBe(prefixes.length);
  });
});
