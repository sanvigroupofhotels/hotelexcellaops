import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { planExpectedTimeSync } from "@/lib/expected-times";
import { applyScheduleChange, emptyStayValue } from "@/components/shared/stay-form-sections";

describe("Mid-stay room split, property isolation, sweep removal, and early/late extras sync", () => {
  it("scopes MoveBookingDialog & drag availability to property_id and includes Historical correction checkbox for all users", () => {
    const hv = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/_authenticated/house-view.tsx"),
      "utf8",
    );
    expect(hv).toContain("property_id: state.propertyId");
    expect(hv).toContain("historical-correction");
    expect(hv).toContain("Historical correction (reassign entire stay to new room instead of mid-stay split)");
    expect(hv).toContain("historicalCorrection: isHistoricalCorrection");

    const stay = fs.readFileSync(path.resolve(process.cwd(), "src/lib/booking-stay.ts"), "utf8");
    expect(stay).toContain("if (input.historical_correction)");
    expect(stay).toContain("Room reassigned (historical correction)");
    expect(stay).toContain("shouldExpandOnExtension");
  });

  it("includes migration 0080 fixing split_room_assignment, disabling sweep_stay_completed, and repairing HEXB-7B51C7", () => {
    const sql = fs.readFileSync(
      path.resolve(process.cwd(), "drizzle/migrations/0080_room_move_split_fix_and_hexb_7b51c7_repair.sql"),
      "utf8",
    );
    expect(sql).toContain("v_new_end := GREATEST(COALESCE(v_old.end_date, v_booking.check_out), v_booking.check_out)");
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.sweep_stay_completed()");
    expect(sql).toContain("RETURN 0;");
    expect(sql).toContain("a32fbd20-0081-46be-a7fe-419b48f654b9");

    const auth = fs.readFileSync(path.resolve(process.cwd(), "src/routes/_authenticated.tsx"), "utf8");
    expect(auth).not.toContain("sweep_stay_completed");
  });

  it("preserves explicit early/late extras when form times are at standard defaults and syncs slot selection to expected times", () => {
    const plan = planExpectedTimeSync({
      items: [
        {
          id: "item-1",
          rate: 3000,
          check_in: "2026-12-20",
          check_out: "2026-12-22",
          early_check_in: true,
          early_check_in_slot: "8-10",
          late_check_out: true,
          late_check_out_slot: "upto-2pm",
        },
      ],
      charges: [],
      expectedArrival: "13:00",
      expectedDeparture: "11:00",
      standardCheckIn: "13:00",
      standardCheckOut: "11:00",
    });
    expect(plan.itemUpdates).toHaveLength(0);

    const base = { ...emptyStayValue(), check_in: "2026-12-20", check_out: "2026-12-22" };
    const { nextValue } = applyScheduleChange(
      base,
      3000,
      [
        {
          room_type: "Oak Room",
          rooms: 1,
          adults: 2,
          children: 0,
          check_in: "2026-12-20",
          check_out: "2026-12-22",
          breakfast_included: false,
          extra_bed: 0,
          rate: 3000,
          early_check_in: true,
          early_check_in_slot: "8-10",
          late_check_out: true,
          late_check_out_slot: "upto-2pm",
          pet_size: "none",
          extra_adults: 0,
          drivers: 0,
        },
      ],
      "booking",
    );
    expect(nextValue.expected_arrival_time).toBe("08:00");
    expect(nextValue.expected_departure_time).toBe("14:00");
  });

  it("displays early check-in and late check-out lines on single-room Stay Details card", () => {
    const bd = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/_authenticated/bookings_.$id.tsx"),
      "utf8",
    );
    expect(bd).toContain("Early Check-in:");
    expect(bd).toContain("Late Check-out:");
  });
});
