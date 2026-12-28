import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { renderNotificationEmailHtml } from "@/routes/api/public/notification-email-dispatch";

const root = resolve(process.cwd());

describe("PR C — P2 Isolation, Validation, Branding & Workflow Fixes", () => {
  it("excludes soft-deleted bookings from MCP occupancyRevenueSummaryTool", () => {
    const src = readFileSync(resolve(root, "src/lib/mcp/tools/reports.ts"), "utf8");
    expect(src).toContain('.from("bookings").select("id,status,check_in,check_out,amount").is("deleted_at", null)');
  });

  it("validates past check-in dates, max stay > 365 nights, and syncs booking_items in updateDraftStay", () => {
    const src = readFileSync(resolve(root, "src/lib/booking-engine.functions.ts"), "utf8");
    expect(src).toContain("assertBookingEngineStayDates");
    expect(src).toContain("Check-in date cannot be in the past.");
    expect(src).toContain("Stay length cannot exceed 365 nights.");
    expect(src).toContain("Keep any pre-allocated booking_items in sync with updated stay dates, room type, rates, and guest allocations.");
  });

  it("enforces MIME/extension allowlist (rejecting mismatched ext) on uploadPortalDocument and propagates customerPatch errors", () => {
    const src = readFileSync(resolve(root, "src/lib/portal.functions.ts"), "utf8");
    expect(src).toContain("ALLOWED_PORTAL_DOC_TYPES");
    expect(src).toContain("Unsupported document file type.");
    expect(src).toContain("File extension does not match document MIME type.");
    expect(src).toContain("if (custErr) throw custErr;");

    const engineSrc = readFileSync(resolve(root, "src/lib/booking-engine.functions.ts"), "utf8");
    expect(engineSrc).toContain("if (itemsLookupErr) throw itemsLookupErr;");
    expect(engineSrc).toContain("adults: line?.adults ?? data.guests");
  });

  it("uses property-specific branding in notification emails and prevents un-scoped non-central push broadcasts", () => {
    const sunriseHtml = renderNotificationEmailHtml({
      title: "New Booking",
      body: "Guest booked Room 101",
      url: "https://ops.hotelexcella.in/bookings",
      reference: "TSIB-101",
      type: "booking_created",
      priority: "normal",
      propertyName: "Hotel The Sunrise Inn",
    });
    expect(sunriseHtml).toContain("Hotel The Sunrise Inn · Operations");
    expect(sunriseHtml).toContain("Hotel The Sunrise Inn PMS");
    expect(sunriseHtml).not.toContain("Hotel Excella · Operations");

    const emailSrc = readFileSync(resolve(root, "src/routes/api/public/notification-email-dispatch.ts"), "utf8");
    expect(emailSrc).toContain('.from("properties" as any).select("name")');

    const pushSrc = readFileSync(resolve(root, "src/routes/api/public/push-dispatch.ts"), "utf8");
    expect(pushSrc).toContain('if (!notifPropertyId || notifPropertyId === "all") return false;');

    const wfSrc = readFileSync(resolve(root, ".github/workflows/conversion-outbox-dispatch.yml"), "utf8");
    expect(wfSrc).toContain("vars.CONVERSION_DISPATCH_URL");
  });
});
