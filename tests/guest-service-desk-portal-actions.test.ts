import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { EMPTY_ROOM_GUIDE, getGuestServiceItem } from "@/lib/guest-service-desk";
import { fallbackParseGuestIntent } from "@/lib/guest-concierge.functions";

describe("Guest Service Desk & Portal Enhancements", () => {
  it("includes bellboy, laundry, ready-to-checkout, and late-checkout items in catalog", () => {
    expect(getGuestServiceItem("bellboy_luggage")).toMatchObject({
      slaMinutes: 15,
      department: "Housekeeping",
    });
    expect(getGuestServiceItem("laundry_collection")).toMatchObject({
      slaMinutes: 30,
      department: "Housekeeping",
    });
    expect(getGuestServiceItem("ready_to_checkout")).toMatchObject({
      slaMinutes: 15,
      department: "Front Desk",
    });
    expect(getGuestServiceItem("late_checkout_request")).toMatchObject({
      slaMinutes: 15,
      department: "Front Desk",
    });
  });

  it("parses multilingual food menu, luggage, laundry, and checkout intents", () => {
    expect(fallbackParseGuestIntent("I want to order food", EMPTY_ROOM_GUIDE).intent).toBe("food_menu");
    expect(fallbackParseGuestIntent("కాఫీ కావాలి", EMPTY_ROOM_GUIDE).intent).toBe("food_menu");
    expect(fallbackParseGuestIntent("चाय और नाश्ता चाहिए", EMPTY_ROOM_GUIDE).intent).toBe("food_menu");

    expect(fallbackParseGuestIntent("Need bellboy for luggage", EMPTY_ROOM_GUIDE)).toMatchObject({
      intent: "service_request",
      itemKey: "bellboy_luggage",
    });
    expect(fallbackParseGuestIntent("Please collect laundry for ironing", EMPTY_ROOM_GUIDE)).toMatchObject({
      intent: "service_request",
      itemKey: "laundry_collection",
    });
    expect(fallbackParseGuestIntent("Can I get a late checkout until 2 PM?", EMPTY_ROOM_GUIDE)).toMatchObject({
      intent: "service_request",
      itemKey: "late_checkout_request",
    });
    expect(fallbackParseGuestIntent("We are ready to check out now", EMPTY_ROOM_GUIDE)).toMatchObject({
      intent: "service_request",
      itemKey: "ready_to_checkout",
    });
  });

  it("preserves legacy ?room= search param on /portal layout and restricts lookup to ref/phone/token", () => {
    const portalLayout = fs.readFileSync(path.resolve(process.cwd(), "src/routes/portal.tsx"), "utf8");
    expect(portalLayout).toContain("validateSearch");
    expect(portalLayout).toContain("roomToken");
    expect(portalLayout).toContain("room:");

    const portalFns = fs.readFileSync(path.resolve(process.cwd(), "src/lib/portal.functions.ts"), "utf8");
    expect(portalFns).not.toContain('.ilike("guest_name"');
    expect(portalFns).toContain("PORTAL_LOOKUP_ALLOWED_STATUSES");
  });

  it("wires In-Room Food Menu bridge, Ready to Check Out, and Inform Late Check-out in InRoomServiceDesk", () => {
    const desk = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/portal/in-room-service-desk.tsx"),
      "utf8",
    );
    expect(desk).toContain("source=room_qr");
    expect(desk).toContain("Open Food Menu (Room {roomNumber})");
    expect(desk).toContain("Ready to Check Out");
    expect(desk).toContain("Inform Late Check-out");
    expect(desk).toContain("ready_to_checkout");
    expect(desk).toContain("late_checkout_request");
  });
});
