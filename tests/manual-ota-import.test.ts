import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { isReceptionPhone } from "@/lib/ota-email-parser";
import {
  applyManualOtaPhoneOverride,
  buildOtaGmailQuery,
  buildOtaImport,
  sanitizeOtaItemForDb,
} from "@/lib/ota-import-rules";

describe("Manual OTA Booking Import by ID", () => {
  it("constructs an exact Gmail search query bypassing newer_than lookback when booking_id is given", () => {
    const targeted = buildOtaGmailQuery({
      targetBookingId: "WJMJOB",
      sender: "bookings@fabhotels.com",
      days: 7,
    });
    expect(targeted).toBe('from:bookings@fabhotels.com "WJMJOB"');
    expect(targeted).not.toContain("newer_than:");

    expect(buildOtaGmailQuery({ targetBookingId: "WJMJOB" })).toBe('"WJMJOB"');

    const regular = buildOtaGmailQuery({
      sender: "bookings@fabhotels.com",
      days: 7,
    });
    expect(regular).toBe("from:bookings@fabhotels.com newer_than:7d");
  });

  it("injects and normalizes overridePhone when parsed email omits guest mobile or uses reception phone", () => {
    const withoutPhone = applyManualOtaPhoneOverride(
      { external_ref: "WJMJOB", phone: null as string | null },
      "9677356605",
      isReceptionPhone,
    );
    expect(withoutPhone.phone).toBe("+919677356605");

    const keptGuestPhone = applyManualOtaPhoneOverride(
      { external_ref: "WJMJOB", phone: "+919848011223" },
      "9677356605",
      isReceptionPhone,
    );
    expect(keptGuestPhone.phone).toBe("+919848011223");
  });

  it("maps Deluxe Room to Oak Room, preserves WJMJOB Prepaid amount, and strips helper keys for DB insert", () => {
    const plan = buildOtaImport(
      {
        room_details: "1 Deluxe Room",
        guests: 2,
        check_in: "2026-12-06",
        check_out: "2026-12-12",
        total_amount: 11682,
        payment_mode: "Prepaid",
      },
      0.05,
    );

    expect(plan.room.room_type).toBe("Oak Room");
    expect(plan.room.rooms).toBe(1);
    expect(plan.pricing.total).toBe(11682);
    expect(plan.advance).toBe(11682);
    expect(plan.items).toHaveLength(1);

    const sanitized = plan.items.map(sanitizeOtaItemForDb);
    expect(sanitized[0]).not.toHaveProperty("adults_per_room");
    expect(sanitized[0]).not.toHaveProperty("extra_adults_per_room");
    expect(sanitized[0]).toHaveProperty("room_type", "Oak Room");
  });

  it("wires targetBookingId, phone override, force_resync, and UI Manual Booking Import card", () => {
    const apiSrc = readFileSync(resolve(process.cwd(), "src/routes/api/public/hotelzify-poll.ts"), "utf8");
    expect(apiSrc).toContain('url.searchParams.get("booking_id")');
    expect(apiSrc).toContain('url.searchParams.get("phone")');
    expect(apiSrc).toContain('url.searchParams.get("force_resync")');
    expect(apiSrc).toContain("target_booking_pms_id");
    expect(apiSrc).toContain("already_in_pms");

    const uiSrc = readFileSync(
      resolve(process.cwd(), "src/routes/_authenticated/settings_.integrations.$id.tsx"),
      "utf8",
    );
    expect(uiSrc).toContain("Manual Booking Import");
    expect(uiSrc).toContain("Allow re-sync if booking already exists in PMS");
    expect(uiSrc).toContain("Preview (Dry-Run)");
    expect(uiSrc).toContain("Import Booking (Live)");
  });
});
