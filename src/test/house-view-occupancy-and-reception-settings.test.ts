import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { computeDailyOccupancyMap } from "@/routes/_authenticated/house-view";
import { computeDailyOccupancyInfoMap } from "@/lib/room-counts";
import { getVisibleGroupItems, settingsChildren } from "@/components/app-sidebar";
import { defaultLeadSourceForCreator, resolveBookingLeadSource } from "@/lib/booking-create";
import { LEAD_SOURCES } from "@/lib/mock-data";

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), "utf8");
}

describe("House View daily occupancy percentage header", () => {
  it("computes rounded occupancy percentages per day using countOccupiedRoomsOnDate", () => {
    const rooms = Array.from({ length: 24 }, (_, idx) => ({
      id: `room-${idx + 1}`,
      room_number: String(101 + idx),
      room_type: "Deluxe",
      active: true,
    }));

    // 12 active bookings with assigned rooms occupying 2026-12-17
    const bookings = Array.from({ length: 12 }, (_, idx) => ({
      id: `b-${idx + 1}`,
      status: idx < 6 ? "Checked-In" : "Advance Paid",
      check_in: "2026-12-16",
      check_out: "2026-12-19",
      room_id: `room-${idx + 1}`,
      deleted_at: null,
    }));
    // Add a Cancelled and Checked-Out booking that should NOT count toward occupancy
    bookings.push(
      {
        id: "b-cancel",
        status: "Cancelled",
        check_in: "2026-12-16",
        check_out: "2026-12-19",
        room_id: "room-20",
        deleted_at: null,
      },
      {
        id: "b-out",
        status: "Checked-Out",
        check_in: "2026-12-15",
        check_out: "2026-12-17",
        room_id: "room-21",
        deleted_at: null,
      },
    );

    const itemsByBooking = new Map<string, any[]>();
    const assignmentsByBooking = new Map<string, any[]>();
    for (const b of bookings) {
      itemsByBooking.set(b.id, [
        {
          id: `item-${b.id}`,
          booking_id: b.id,
          room_type: "Deluxe",
          check_in: b.check_in,
          check_out: b.check_out,
          item_status: b.status === "Checked-In" ? "Checked-In" : b.status === "Cancelled" ? "Cancelled" : b.status === "Checked-Out" ? "Checked-Out" : "Confirmed",
          removed_at: null,
        },
      ]);
      assignmentsByBooking.set(b.id, [
        {
          id: `asg-${b.id}`,
          booking_id: b.id,
          item_id: `item-${b.id}`,
          room_id: b.room_id,
          start_date: b.check_in,
          end_date: b.check_out,
        },
      ]);
    }

    const occ = computeDailyOccupancyMap(
      bookings,
      itemsByBooking,
      assignmentsByBooking,
      rooms,
      ["2026-12-17", "2026-12-19", "2026-12-20"],
    );

    expect(occ.get("2026-12-17")).toBe(50); // 12 / 24 = 50%
    expect(occ.get("2026-12-19")).toBe(0);  // checkout date exclusive
    expect(occ.get("2026-12-20")).toBe(0);

    // Unassigned Confirmed / Advance Paid future bookings also contribute to committed daily %
    const futureBookings = [
      {
        id: "b-unassigned",
        status: "Confirmed",
        check_in: "2026-12-23",
        check_out: "2026-12-25",
        room_id: null,
        deleted_at: null,
      },
    ];
    const futureItems = new Map([
      ["b-unassigned", [{ id: "it-u", booking_id: "b-unassigned", room_type: "Deluxe", rooms: 6, check_in: "2026-12-23", check_out: "2026-12-25" }]],
    ]);
    const futureRes = computeDailyOccupancyMap(futureBookings, futureItems, new Map(), rooms, ["2026-12-23"]);
    expect(futureRes.get("2026-12-23")).toBe(25);
  });

  it("returns 0% for every day when total active rooms is 0", () => {
    const occ = computeDailyOccupancyMap([], new Map(), new Map(), [], ["2026-12-17"]);
    expect(occ.get("2026-12-17")).toBe(0);
  });

  it("renders occupancy percentage in House View date headers with synchronized sticky DATE_HEADER_H", () => {
    const src = readRepoFile("src/routes/_authenticated/house-view.tsx");
    expect(src).toContain("DATE_HEADER_H = 46");
    expect(src).toContain("computeDailyOccupancyMap");
    expect(src).toContain("{info.pct}% ({info.paidConfirmed ?? info.confirmed}/{info.totalBooked ?? info.total})");
    expect(src).toContain("top: DATE_HEADER_H");
  });
});

describe("Reception Push Notifications settings access", () => {
  it("shows ONLY Settings -> General to fo_staff in the sidebar and hides sensitive settings", () => {
    const receptionVisible = getVisibleGroupItems(settingsChildren, {
      isAdmin: false,
      isLoading: false,
      has: () => false,
      hasAny: () => false,
      role: "fo_staff",
    });
    expect(receptionVisible.map((item) => item.to)).toEqual(["/settings/general"]);

    const hkVisible = getVisibleGroupItems(settingsChildren, {
      isAdmin: false,
      isLoading: false,
      has: () => false,
      hasAny: () => false,
      role: "housekeeping",
    });
    expect(hkVisible).toEqual([]);

    const adminVisible = getVisibleGroupItems(settingsChildren, {
      isAdmin: true,
      isLoading: false,
      has: () => true,
      hasAny: () => true,
      role: "admin",
    });
    expect(adminVisible).toHaveLength(settingsChildren.length);
  });

  it("removes root AdminOnly from settings.tsx and gates every non-general sub-route with AdminOnly", () => {
    const layoutSrc = readRepoFile("src/routes/_authenticated/settings.tsx");
    expect(layoutSrc).not.toContain("<AdminOnly>");
    expect(layoutSrc).toContain("Notification and device alert settings");

    for (const rel of [
      "src/routes/_authenticated/settings.operations.tsx",
      "src/routes/_authenticated/settings.branding.tsx",
      "src/routes/_authenticated/settings.crm.tsx",
      "src/routes/_authenticated/settings.documents.tsx",
      "src/routes/_authenticated/settings.payment-settings.tsx",
      "src/routes/_authenticated/settings.integrations.tsx",
      "src/routes/_authenticated/settings_.integrations.$id.tsx",
      "src/routes/_authenticated/settings.recycle-bin.tsx",
    ]) {
      const src = readRepoFile(rel);
      expect(src, `${rel} must guard access with AdminOnly`).toContain("<AdminOnly>");
    }

    const generalSrc = readRepoFile("src/routes/_authenticated/settings.general.tsx");
    expect(generalSrc).toContain("<PushNotificationCard />");
    expect(generalSrc).toContain("if (!isAdmin) return null;");
  });
});

describe("Copilot booking attribution and creator lead source auto-defaulting", () => {
  it("persists source_channel = 'Copilot' and formats audit logs as Booking created by Copilot", () => {
    const copilotSrc = readRepoFile("src/lib/copilot-booking.ts");
    expect(copilotSrc).toContain('source_channel: "Copilot"');

    const createSrc = readRepoFile("src/lib/booking-create.ts");
    expect(createSrc).toContain('source_channel = (input.booking as any).source_channel ?? "PMS"'.replace("source_channel = ", ""));
    expect(createSrc).toContain('sourceChannel = (input.booking as any).source_channel ?? "PMS"');
    expect(createSrc).toContain("Booking created by Copilot");
    expect(createSrc).toContain('actor_name: isCopilotSource ? "Copilot" : undefined');

    const detailSrc = readRepoFile("src/routes/_authenticated/bookings_.$id.tsx");
    expect(detailSrc).toContain('return "Booking created by Copilot"');

    const bookingsApiSrc = readRepoFile("src/lib/bookings-api.ts");
    expect(bookingsApiSrc).toContain('source_channel: input.source_channel ?? "PMS"');
    expect(bookingsApiSrc).toContain("Booking created by Copilot");
  });

  it("auto-defaults lead_source to Shobhan and Dilip for their accounts/usernames while preserving explicit channels", () => {
    expect(defaultLeadSourceForCreator({ email: "shobhan.india@gmail.com" })).toBe("Shobhan");
    expect(defaultLeadSourceForCreator({ username: "shobhan.india" })).toBe("Shobhan");
    expect(defaultLeadSourceForCreator({ email: "killamsetti.kumar@gmail.com" })).toBe("Dileep");
    expect(defaultLeadSourceForCreator({ username: "dileep" })).toBe("Dileep");
    expect(defaultLeadSourceForCreator({ email: "reception@hotelexcella.in" })).toBeNull();

    // Creator defaults apply when lead_source is missing or Direct
    expect(resolveBookingLeadSource({ lead_source: "Direct" }, { email: "shobhan.india@gmail.com" })).toBe("Shobhan");
    expect(resolveBookingLeadSource({ lead_source: null }, { email: "killamsetti.kumar@gmail.com" })).toBe("Dileep");
    expect(resolveBookingLeadSource({ lead_source: "Direct" }, { email: "reception@hotelexcella.in" })).toBe("Direct");

    // Explicit non-Direct lead sources and FabHotels OTA detection still take priority
    expect(resolveBookingLeadSource({ lead_source: "Booking.com" }, { email: "shobhan.india@gmail.com" })).toBe("Booking.com");
    expect(resolveBookingLeadSource({ lead_source: "Direct", ota_provider: "FabHotels" }, { email: "shobhan.india@gmail.com" })).toBe("FabHotels");

    // Shobhan & Dilip appear in active lead source list & master data hook
    expect(LEAD_SOURCES).toContain("Shobhan");
    expect(LEAD_SOURCES).toContain("Dilip");
    const masterHookSrc = readRepoFile("src/hooks/use-master-data.ts");
    expect(masterHookSrc).toContain('"Shobhan"');
    expect(masterHookSrc).toContain('"Dilip"');
  });

  it("wires creator lead source pre-selection across Quick Booking, New Booking, and Copilot", () => {
    const quickSrc = readRepoFile("src/routes/_authenticated/bookings_.quick.tsx");
    expect(quickSrc).toContain("defaultLeadSourceForCreator");
    expect(quickSrc).toContain('source_channel: "PMS"');

    const newSrc = readRepoFile("src/routes/_authenticated/bookings_.new.tsx");
    expect(newSrc).toContain("defaultLeadSourceForCreator");
    expect(newSrc).toContain('source_channel: "PMS"');

    const chatSrc = readRepoFile("src/hooks/use-copilot-chat.ts");
    expect(chatSrc).toContain("creatorUsername");
  });

  it("computes paidConfirmed/totalBooked ratio, hotel occupancy pct, and extraAdults in computeDailyOccupancyInfoMap", () => {
    const rooms = Array.from({ length: 24 }, (_, idx) => ({
      id: `room-${idx + 1}`,
      room_number: String(101 + idx),
      room_type: "Oak Room",
      active: true,
    }));
    const bookings = [
      { id: "b1", status: "Checked-In", check_in: "2026-12-18", check_out: "2026-12-20", advance_paid: 1000, deleted_at: null },
      { id: "b2", status: "Advance Paid", check_in: "2026-12-18", check_out: "2026-12-20", advance_paid: 500, deleted_at: null },
      { id: "b3", status: "Full Paid", check_in: "2026-12-18", check_out: "2026-12-20", advance_paid: 3000, deleted_at: null },
      { id: "b4", status: "Confirmed", check_in: "2026-12-18", check_out: "2026-12-20", advance_paid: 0, deleted_at: null },
    ];
    const itemsByBooking = new Map<string, any[]>([
      ["b1", [{ id: "i1", booking_id: "b1", room_type: "Oak Room", check_in: "2026-12-18", check_out: "2026-12-20", rooms: 1, extra_adults: 1 }]],
      ["b2", [{ id: "i2", booking_id: "b2", room_type: "Oak Room", check_in: "2026-12-18", check_out: "2026-12-20", rooms: 1, extra_adults: 0 }]],
      ["b3", [{ id: "i3", booking_id: "b3", room_type: "Oak Room", check_in: "2026-12-18", check_out: "2026-12-20", rooms: 1, extra_adults: 2 }]],
      ["b4", [{ id: "i4", booking_id: "b4", room_type: "Oak Room", check_in: "2026-12-18", check_out: "2026-12-20", rooms: 2, extra_adults: 0 }]],
    ]);
    const infoMap = computeDailyOccupancyInfoMap(bookings as any[], itemsByBooking, rooms as any[], [
      "2026-12-18",
      "2026-12-21",
    ]);
    expect(infoMap.get("2026-12-18")).toEqual({
      pct: 21, // Math.round(5 / 24 * 100)
      paidConfirmed: 3,
      totalBooked: 5,
      extraAdults: 3,
      breakfastCount: 0,
      confirmed: 3,
      total: 5,
    });
    expect(infoMap.get("2026-12-21")).toEqual({
      pct: 0,
      paidConfirmed: 0,
      totalBooked: 0,
      extraAdults: 0,
      breakfastCount: 0,
      confirmed: 0,
      total: 0,
    });

    const hv = readRepoFile("src/routes/_authenticated/house-view.tsx");
    expect(hv).toContain("{info.pct}% ({info.paidConfirmed ?? info.confirmed}/{info.totalBooked ?? info.total})");
    expect(hv).toContain("(info.extraAdults ?? 0) > 0");
    expect(hv).toContain("{info.extraAdults} Extra");
    expect(hv).toContain('label="Extra Beds Today"');
  });

  it("does not double-count extra_adults when item.adults already represents total adults (HEXB-A42961)", async () => {
    const { expandStaySlots } = await import("@/lib/stay-segments");
    const slots = expandStaySlots(
      { id: "hexb-a42961", check_in: "2026-12-20", check_out: "2026-12-21", adults: 3, children: 0 },
      [{ id: "it-1", booking_id: "hexb-a42961", room_type: "Mapple Room", rooms: 1, adults: 3, extra_adults: 1, children: 0 }],
    );
    expect(slots).toHaveLength(1);
    expect(slots[0].adults).toBe(3);
    expect(slots[0].children).toBe(0);
  });
});
