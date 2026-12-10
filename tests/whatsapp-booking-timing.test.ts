import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  bookingTimingFields,
  bookingTimingLabels,
  buildEngineRoomLines,
  shouldShowExactTimePicker,
} from "@/lib/whatsapp-booking-timing";
import { resolveEarlyCheckInWindow, resolveLateCheckOutWindow } from "@/lib/expected-times";

const stay = { room_type: "Oak Room", rooms: 1, guests: 2, check_in: "2026-11-15", check_out: "2026-11-16", rate: 3000 };
describe("WhatsApp booking timings", () => {
  it("charges the 8–10 AM arrival window ₹750 for a 9 AM arrival", () => {
    const early = resolveEarlyCheckInWindow("09:00")?.slot;
    expect(buildEngineRoomLines({ ...stay, early })[0].subtotal).toBe(3750);
  });
  it("charges the up-to-2 PM departure window ₹500 at 2 PM", () => {
    const late = resolveLateCheckOutWindow("14:00")?.slot;
    expect(buildEngineRoomLines({ ...stay, late })[0].subtotal).toBe(3500);
  });
  it("charges each selected room once and keeps slots on each room", () => {
    const lines = buildEngineRoomLines({ ...stay, rooms: 2, early: "8-10", late: "upto-2pm" });
    expect(lines).toHaveLength(2);
    expect(lines.reduce((sum, line) => sum + line.subtotal, 0)).toBe(8500);
    expect(lines.map((line) => line.early_check_in_slot)).toEqual(["8-10", "8-10"]);
  });
  it("standard slots add no timing charge", () => {
    expect(bookingTimingFields()).toEqual({ early_check_in: false, early_check_in_slot: null, late_check_out: false, late_check_out_slot: null });
    expect(buildEngineRoomLines(stay)[0].subtotal).toBe(3000);
  });
  it("full-day slots use the selected room's rate", () => {
    expect(buildEngineRoomLines({ ...stay, early: "before-6", late: "after-4pm" })[0].subtotal).toBe(9000);
  });
  it("formats bracketed exact arrival/departure times ONLY for before-6 and after-4pm slots", () => {
    expect(bookingTimingLabels("before-6", "after-4pm", "04:30", "19:00")).toEqual({
      checkIn: "Before 6:00 AM (4:30 AM)",
      checkOut: "After 4:00 PM (7:00 PM)",
    });
    expect(bookingTimingLabels("10-13", "2-4pm", "04:30", "19:00")).toEqual({
      checkIn: "10:00 AM – 1:00 PM",
      checkOut: "2:00 PM – 4:00 PM",
    });
    expect(bookingTimingLabels(null, null, "04:30", "19:00")).toEqual({
      checkIn: "Standard (1:00 PM onwards)",
      checkOut: "Standard (by 11:00 AM)",
    });
  });
  it("shows exact time pickers conditionally only for before-6 and after-4pm", () => {
    expect(shouldShowExactTimePicker("early", "before-6")).toBe(true);
    expect(shouldShowExactTimePicker("early", "10-13")).toBe(false);
    expect(shouldShowExactTimePicker("early", "8-10")).toBe(false);
    expect(shouldShowExactTimePicker("early", "6-8")).toBe(false);
    expect(shouldShowExactTimePicker("early", null)).toBe(false);

    expect(shouldShowExactTimePicker("late", "after-4pm")).toBe(true);
    expect(shouldShowExactTimePicker("late", "upto-2pm")).toBe(false);
    expect(shouldShowExactTimePicker("late", "2-4pm")).toBe(false);
    expect(shouldShowExactTimePicker("late", null)).toBe(false);
  });
  it("accepts both 10-1 and 10-13 in createWhatsAppDraft validator", () => {
    const fnSrc = readFileSync(resolve(process.cwd(), "src/lib/booking-engine.functions.ts"), "utf8");
    expect(fnSrc).toContain('"10-1", "10-13"');
  });
});