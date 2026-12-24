import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_OPS } from "@/lib/app-settings-api";
import {
  planExpectedTimeSync,
  resolveEarlyCheckInWindow,
  resolveLateCheckOutWindow,
} from "@/lib/expected-times";
import {
  buildEarlyLateApprovalTicketDescription,
  parseEarlyLateApprovalTicket,
} from "@/lib/early-late-approval";
import { normalizeCopilotRoomType } from "@/lib/copilot.functions";

describe("Configurable Early/Late Rates, Approval Workflow, Flagged Audit & Copilot Oak Room Default", () => {
  it("resolves early/late fees from configured OpsSettings and falls back to DEFAULT_OPS", () => {
    const defEarly = resolveEarlyCheckInWindow("09:00", DEFAULT_OPS.check_in_time, DEFAULT_OPS.early_check_in_rates);
    expect(defEarly?.fee).toBe(750);

    const customEarly = resolveEarlyCheckInWindow("09:00", "13:00", { "8-10": 900 });
    expect(customEarly?.fee).toBe(900);

    const customLate = resolveLateCheckOutWindow("15:00", "11:00", { "2-4pm": 1200 });
    expect(customLate?.fee).toBe(1200);

    const plan = planExpectedTimeSync({
      items: [{ id: "item-1", rate: 3000, check_in: "2026-12-20", check_out: "2026-12-21" }],
      charges: [],
      expectedArrival: "09:00",
      expectedDeparture: "15:00",
      earlyRates: { "8-10": 900 },
      lateRates: { "2-4pm": 1200 },
    });
    expect(plan.chargeCreates).toHaveLength(0);
    expect(plan.itemUpdates).toHaveLength(1);
    expect(plan.itemUpdates[0].patch).toMatchObject({
      early_check_in: true,
      early_check_in_slot: "8-10",
      late_check_out: true,
      late_check_out_slot: "2-4pm",
    });
  });

  it("decouples guest portal time updates from automatic booking_charges and encodes approval ticket metadata", () => {
    const portalSrc = fs.readFileSync(path.resolve(process.cwd(), "src/lib/portal.functions.ts"), "utf8");
    expect(portalSrc).not.toContain("syncExpectedTimesAdmin");
    expect(portalSrc).toContain("buildEarlyLateApprovalTicketDescription");
    expect(portalSrc).toContain('request_source: "guest_portal"');

    const built = buildEarlyLateApprovalTicketDescription({
      kind: "early_check_in",
      bookingId: "b-123",
      bookingReference: "HEXB-1001",
      guestName: "Ramesh",
      roomNumber: "204",
      expectedIso: "2026-12-20T09:00:00+05:30",
      standardFee: 750,
    });
    expect(built.category).toBe("Early Check-in");
    const parsed = parseEarlyLateApprovalTicket(built.description);
    expect(parsed).toMatchObject({
      kind: "early_check_in",
      bookingId: "b-123",
      bookingReference: "HEXB-1001",
      guestName: "Ramesh",
      roomNumber: "204",
      standardFee: 750,
    });
  });

  it("wires Standard, Custom, Waived (₹0), and Decline actions on Service Desk & approval helper", () => {
    const approvalSrc = fs.readFileSync(path.resolve(process.cwd(), "src/lib/early-late-approval.ts"), "utf8");
    expect(approvalSrc).toContain('decision === "approve_waived"');
    expect(approvalSrc).toContain('decision === "approve_custom"');
    expect(approvalSrc).toContain('decision === "decline"');
    expect(approvalSrc).toContain("syncExpectedTimes(meta.bookingId");

    const sdSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/_authenticated/operations.service-desk.tsx"),
      "utf8",
    );
    expect(sdSrc).toContain("approve_standard");
    expect(sdSrc).toContain("approve_custom");
    expect(sdSrc).toContain("approve_waived");
    expect(sdSrc).toContain("Confirm Decline");
  });

  it("bypasses date clamping on /payments-reports when flaggedOnly is active and shows Audit Flagged badge on booking detail", () => {
    const reportSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/_authenticated/payments-reports.tsx"),
      "utf8",
    );
    expect(reportSrc).toContain("if (!flaggedOnly)");

    const bookingSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/_authenticated/bookings_.$id.tsx"),
      "utf8",
    );
    expect(bookingSrc).toContain("isPaymentAuditFlagged");
    expect(bookingSrc).toContain("Audit Flagged");
    expect(bookingSrc).toContain("clearPaymentAuditFlag");
  });

  it("defaults Copilot single-room draft to Oak Room even when categories start alphabetically with Mapple Room", () => {
    expect(normalizeCopilotRoomType(null, ["Mapple Room", "Oak Room"])).toBe("Oak Room");
    expect(normalizeCopilotRoomType(undefined, ["Mapple Room", "Oak Room"])).toBe("Oak Room");
    const cbSrc = fs.readFileSync(path.resolve(process.cwd(), "src/lib/copilot-booking.ts"), "utf8");
    expect(cbSrc).toContain("normalizeCopilotRoomType(d.room_type, cats)");
    expect(cbSrc).not.toContain("d.room_type ?? cats?.[0]");
  });

  it("includes migration 0077_copilot_interactions and Super Admin Copilot Audit Log route", () => {
    expect(
      fs.existsSync(path.resolve(process.cwd(), "drizzle/migrations/0077_copilot_interactions.sql")),
    ).toBe(true);
    expect(
      fs.existsSync(path.resolve(process.cwd(), "src/routes/_authenticated/operations.copilot-log.tsx")),
    ).toBe(true);
  });
});
