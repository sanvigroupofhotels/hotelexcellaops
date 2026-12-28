import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_PROPERTY_ID, SUNRISE_INN_PROPERTY_ID, scopedSettingKey } from "@/lib/property-domain";

const root = resolve(process.cwd());

describe("Part D & Part C — Email Alerts Scoping, Portal Complaint Alerts & Insights Modal", () => {
  it("scopes notification_email_recipients per property without changing Hotel Excella default key", () => {
    expect(scopedSettingKey("notification_email_recipients", DEFAULT_PROPERTY_ID)).toBe(
      "notification_email_recipients",
    );
    expect(scopedSettingKey("notification_email_recipients", SUNRISE_INN_PROPERTY_ID)).toBe(
      "notification_email_recipients:hotel-the-sunrise-inn",
    );
  });

  it("wires property-scoped notification_email_recipients and notification_email_from in push-admin.functions.ts and settings.general.tsx", () => {
    const pushAdminSrc = readFileSync(resolve(root, "src/lib/push-admin.functions.ts"), "utf8");
    expect(pushAdminSrc).toContain('scopedSettingKey("notification_email_recipients", targetPropertyId)');
    expect(pushAdminSrc).toContain('scopedSettingKey("notification_email_from", targetPropertyId)');
    expect(pushAdminSrc).toContain("Please select a specific property before saving notification recipients.");
    expect(pushAdminSrc).toContain(
      "Please configure a sender email (From) for this secondary property before saving notification recipients.",
    );

    const settingsSrc = readFileSync(resolve(root, "src/routes/_authenticated/settings.general.tsx"), "utf8");
    expect(settingsSrc).toContain("const activePropertyId = useActivePropertyId();");
    expect(settingsSrc).toContain("cfg({ data: { propertyId: activePropertyId } })");
    expect(settingsSrc).toContain("propertyId: activePropertyId");
    expect(settingsSrc).toContain("Sender (From)");
    expect(settingsSrc).toContain("senderFrom:");
  });

  it("includes property_id in both resolvePortalRef booking projections and emits a property-scoped complaint_created notification", () => {
    const portalSrc = readFileSync(resolve(root, "src/lib/portal.functions.ts"), "utf8");
    const resolveSlice = portalSrc.slice(
      portalSrc.indexOf("async function resolvePortalRef"),
      portalSrc.indexOf("async function tokenToBooking"),
    );
    const selectMatches = resolveSlice.match(/\.from\("bookings"\)\s*\.select\("[^"]+"\)/g) ?? [];
    expect(selectMatches).toHaveLength(2);
    for (const m of selectMatches) {
      expect(m).toContain("property_id");
    }

    const fnSlice = portalSrc.slice(
      portalSrc.indexOf("export const submitPortalComplaint"),
      portalSrc.indexOf("export const listPortalComplaints"),
    );
    expect(fnSlice).toContain("property_id: propertyId");
    expect(fnSlice).toContain('.from("notifications" as any).insert(');
    expect(fnSlice).toContain('type: "complaint_created"');
    expect(fnSlice).toContain('source: "guest_portal"');
  });

  it("adds dialog role and Escape key dismissal to House Overview Insights modal", () => {
    const houseViewSrc = readFileSync(resolve(root, "src/routes/_authenticated/house-view.tsx"), "utf8");
    expect(houseViewSrc).toContain('if (e.key === "Escape") setStatsOpen(false);');
    expect(houseViewSrc).toContain('role="dialog"');
    expect(houseViewSrc).toContain('aria-modal="true"');
    expect(houseViewSrc).toContain('aria-label="House Overview"');
  });
});
