import { describe, it, expect, vi } from "vitest";

const dupMock = vi.fn();
vi.mock("@/lib/booking-duplicates-api", () => ({ checkBookingDuplicates: (i: unknown) => dupMock(i) }));
vi.mock("@/lib/rates-api", () => ({
  listRoomRates: async () => [
    { room_type: "Oak Room", default_rate: 2500, weekday_rate: null, weekend_rate: null, updated_at: "2026-01-01T00:00:00.000Z" },
    { room_type: "Mapple Room", default_rate: 3000, weekday_rate: null, weekend_rate: null, updated_at: "2026-01-01T00:00:00.000Z" },
  ],
  listRateOverrides: async () => [],
}));
vi.mock("@/lib/room-inventory", () => ({ getRoomTypeAvailability: async () => ({}), maxSelectableRooms: () => ({ available: 10 }) }));
vi.mock("@/lib/booking-create", () => ({ submitNewBooking: vi.fn() }));
vi.mock("@/lib/app-settings-api", () => ({
  getPaymentSettings: vi.fn(),
  DEFAULT_PAYMENT_SETTINGS: {},
  getPropertyTaxRate: async () => ({ percent: 5, rate: 0.05 }),
}));

import { buildCopilotPreview, parseBookingText } from "./copilot-booking";

const draft = { guest_name: "Raju", phone: "9876543210", check_in: "2026-11-20", check_out: "2026-11-22", adults: 2, rooms: 1, room_type: "Oak Room" } as any;

describe("Copilot duplicate safeguard", () => {
  it("checks the guest's phone and stay dates and attaches matches", async () => {
    dupMock.mockResolvedValueOnce([{ id: "b1", booking_reference: "EXC-1", check_in: "2026-11-21", check_out: "2026-11-23", rooms: [] }]);
    const p = await buildCopilotPreview(draft);
    expect(dupMock).toHaveBeenCalledWith({ phone: "9876543210", checkIn: "2026-11-20", checkOut: "2026-11-22", propertyId: "hotel-excella" });
    expect(p.duplicates.map((d) => d.id)).toEqual(["b1"]);
  });
  it("still builds the preview when the duplicate lookup fails", async () => {
    dupMock.mockRejectedValueOnce(new Error("offline"));
    const p = await buildCopilotPreview(draft);
    expect(p.duplicates).toEqual([]);
  });
  it("uses one full-day tariff and a one-day agreed override for same-day bookings", async () => {
    dupMock.mockResolvedValue([]);
    const p = await buildCopilotPreview({ ...draft, check_out: draft.check_in, agreed_rate: 1000 });
    expect(p.rate).toBe(2500);
    expect(p.nights).toBe(1);
    expect(p.totalOverride).toBe(1000);
    expect(p.total).toBe(1000);
    expect(p.draft.expected_departure_time).toBe("18:00");
  });

  it("parses and previews multi-leg group bookings with per-room extra adults, deposit, and advance", async () => {
    dupMock.mockResolvedValue([]);
    const draftParsed = parseBookingText(
      "Rama 9876543210 Dec 13-14 8 Deluxe for 3 people, Dec 14-15 6 Deluxe and 4 Executive for 3 people, 10k deposit, 33k advance PhonePe",
      { today: "2026-12-07" },
    );
    expect(draftParsed.guest_name).toBe("Rama");
    expect(draftParsed.phone).toBe("9876543210");
    expect(draftParsed.legs).toHaveLength(3);
    expect(draftParsed.security_deposit).toBe(10000);
    expect(draftParsed.advance_paid).toBe(33000);
    expect(draftParsed.advance_mode).toBe("UPI");

    const preview = await buildCopilotPreview(draftParsed);
    expect(preview.draft.check_in).toBe("2026-12-13");
    expect(preview.draft.check_out).toBe("2026-12-15");
    expect(preview.nights).toBe(2);
    expect(preview.total).toBe(56000);
    expect(preview.securityDeposit).toBe(10000);
    expect(preview.grandTotal).toBe(66000);
    expect(preview.advancePaid).toBe(33000);
    expect(preview.balanceDue).toBe(33000);
    expect(preview.shortage).toBe(false);
  });

  it("shows three guests per room when the parser supplies one extra adult per room", async () => {
    dupMock.mockResolvedValue([]);
    const preview = await buildCopilotPreview({
      ...draft,
      legs: [{ check_in: "2026-12-13", check_out: "2026-12-14", room_type: "Oak Room", rooms: 8, adults_per_room: null, extra_adults_per_room: 1 }],
    });
    expect(preview.legChecks[0]?.adults_per_room).toBe(3);
    expect(preview.draft.adults).toBe(24);
    expect(preview.items[0]?.adults).toBe(24);
    expect(preview.total).toBe(24000);
  });

  it("forwards breakfast_included: true from CopilotDraft onto generated line items", async () => {
    dupMock.mockResolvedValue([]);
    const preview = await buildCopilotPreview({
      ...draft,
      breakfast_included: true,
      agreed_rate: 3000,
    });
    expect(preview.items[0]?.breakfast_included).toBe(true);
  });

  it("uses standard timings with early_check_in false for overnight today-to-tomorrow bookings", async () => {
    dupMock.mockResolvedValue([]);
    const parsed = parseBookingText(
      "Name: Ravi\nPhone: 9876543210\nCheck-in: 2026-12-23\nCheck-out: 2026-12-24\nRoom Type: Oak Room\nTariff: 2500",
      { today: "2026-12-23" },
    );
    expect(parsed.early_check_in).toBe(false);
    expect(parsed.expected_arrival_time).toBeNull();

    const preview = await buildCopilotPreview(parsed);
    expect(preview.draft.expected_arrival_time).toBe("");
    expect(preview.draft.expected_departure_time).toBe("");
    expect(preview.items[0]?.early_check_in).toBe(false);
    expect(preview.items[0]?.early_check_in_slot).toBeNull();
  });

  it("keeps early_check_in false when arrival time is standard 13:00 and enables it for 09:30", async () => {
    dupMock.mockResolvedValue([]);
    const standardPreview = await buildCopilotPreview({
      ...draft,
      expected_arrival_time: "13:00",
      early_check_in: true,
    });
    expect(standardPreview.items[0]?.early_check_in).toBe(false);
    expect(standardPreview.items[0]?.early_check_in_slot).toBeNull();

    const earlyPreview = await buildCopilotPreview({
      ...draft,
      expected_arrival_time: "09:30",
      early_check_in: null,
    });
    expect(earlyPreview.items[0]?.early_check_in).toBe(true);
    expect(earlyPreview.items[0]?.early_check_in_slot).toBe("8-10");
  });
});
