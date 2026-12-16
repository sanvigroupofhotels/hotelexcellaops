import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveBookingLeadSource } from "@/lib/booking-create";
import { isNotificationVisibleToUser } from "@/lib/notifications-api";

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), "utf8");
}

describe("FabHotels lead_source & Super Admin notification isolation", () => {
  it("resolves FabHotels lead_source when booking metadata indicates FabHotels", () => {
    expect(resolveBookingLeadSource({ lead_source: "Direct", ota_provider: "fabhotels" })).toBe("FabHotels");
    expect(resolveBookingLeadSource({ lead_source: null, source_channel: "FabHotels" })).toBe("FabHotels");
    expect(resolveBookingLeadSource({ lead_source: "Direct", external_ref: "FAB-12345" })).toBe("FabHotels");
    expect(resolveBookingLeadSource({ lead_source: "Direct", notes: "Imported from FabHotels" })).toBe("FabHotels");
    expect(resolveBookingLeadSource({ lead_source: "Hotelzify", notes: "anything" })).toBe("Hotelzify");
    expect(resolveBookingLeadSource({ lead_source: "Direct" })).toBe("Direct");
  });

  it("normalizes FabHotels integration lead_source in hotelzify-poll.ts", () => {
    const src = readRepoFile("src/routes/api/public/hotelzify-poll.ts");
    expect(src).toContain('provider === "fabhotels"');
    expect(src).toContain('"FabHotels"');
    expect(src).toContain("(contactRepairPayload as any).lead_source = \"FabHotels\"");
  });

  it("hides super_admin and super_admin_only notifications from Admin and Reception", () => {
    const saOnly = { audience_role: "super_admin", user_id: null, metadata: { super_admin_only: true } };
    const saRoleNoUser = { audience_role: "super_admin", user_id: null, metadata: {} };

    expect(isNotificationVisibleToUser(saOnly, "shobhan.india@gmail.com", "sa-1")).toBe(true);
    expect(isNotificationVisibleToUser(saOnly, "dileep@hotelexcella.in", "admin-1")).toBe(false);
    expect(isNotificationVisibleToUser(saOnly, "reception@hotelexcella.in", "fo-1")).toBe(false);
    expect(isNotificationVisibleToUser(saRoleNoUser, "dileep@hotelexcella.in", "admin-1")).toBe(false);
    expect(isNotificationVisibleToUser(saRoleNoUser, "reception@hotelexcella.in", "fo-1")).toBe(false);

    const apiSrc = readRepoFile("src/lib/notifications-api.ts");
    const listAllBlock = apiSrc.slice(apiSrc.indexOf("export async function listAllNotifications"));
    expect(listAllBlock).toContain("isNotificationVisibleToUser");
  });

  it("blocks super_admin_only notifications in push-dispatch and email-dispatch", () => {
    const pushSrc = readRepoFile("src/routes/api/public/push-dispatch.ts");
    expect(pushSrc).toContain("isSuperAdminOnly");
    expect(pushSrc).toContain("super_admin_only_no_target");

    const emailSrc = readRepoFile("src/routes/api/public/notification-email-dispatch.ts");
    expect(emailSrc).toContain("super_admin_only");
    expect(emailSrc).toContain('skipped: "super_admin_only"');
  });
});
