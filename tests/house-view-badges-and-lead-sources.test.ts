import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  defaultLeadSourceForCreator,
  resolveBookingLeadSource,
} from "@/lib/booking-create";
import {
  isFabHotelsBooking,
  isHotelzifyBooking,
  isDilipBooking,
  isShobhanBooking,
  isFrontOfficeBooking,
  resolveHouseViewBadge,
} from "../src/routes/_authenticated/house-view";

describe("House View Circled Badges & Auto Lead Source Attribution", () => {
  it("1. defaultLeadSourceForCreator maps Shobhan, Dileep, and fo_staff to canonical lead sources", () => {
    expect(defaultLeadSourceForCreator({ email: "shobhan.india@gmail.com" })).toBe("Shobhan");
    expect(defaultLeadSourceForCreator({ username: "shobhan.india" })).toBe("Shobhan");
    expect(defaultLeadSourceForCreator({ email: "killamsetti.kumar@gmail.com" })).toBe("Dileep");
    expect(defaultLeadSourceForCreator({ username: "dileep" })).toBe("Dileep");
    expect(defaultLeadSourceForCreator({ username: "dilip" })).toBe("Dileep");
    expect(defaultLeadSourceForCreator({ role: "fo_staff" })).toBe("Walk-In");
    expect(defaultLeadSourceForCreator({ roles: ["fo_staff"] })).toBe("Walk-In");
    expect(defaultLeadSourceForCreator({ email: "housekeeping@hotelexcella.in", role: "housekeeping" })).toBeNull();
  });

  it("2. resolveBookingLeadSource prioritizes OTA metadata and falls back to creator attribution", () => {
    expect(
      resolveBookingLeadSource({ ota_provider: "FabHotels", lead_source: "Direct" }),
    ).toBe("FabHotels");
    expect(
      resolveBookingLeadSource({ notes: "Imported from Hotelzify #900611", lead_source: "Direct" }),
    ).toBe("Hotelzify");
    expect(
      resolveBookingLeadSource(
        { lead_source: "Direct" },
        { email: "fo@hotelexcella.in", role: "fo_staff" },
      ),
    ).toBe("Walk-In");
    expect(
      resolveBookingLeadSource(
        { lead_source: "" },
        { email: "killamsetti.kumar@gmail.com", role: "owner" },
      ),
    ).toBe("Dileep");
    expect(
      resolveBookingLeadSource({ lead_source: "WhatsApp" }, { role: "fo_staff" }),
    ).toBe("WhatsApp");
  });

  it("3. House View badge helpers detect all 5 badge types (F, H, D, S, W)", () => {
    expect(isFabHotelsBooking({ lead_source: "FabHotels" })).toBe(true);
    expect(isFabHotelsBooking({ source_channel: "ota:fab" })).toBe(true);

    expect(isHotelzifyBooking({ lead_source: "Hotelzify" })).toBe(true);
    expect(isHotelzifyBooking({ notes: "Imported from Hotelzify · #900611" })).toBe(true);

    const dilipIds = new Set(["u-dilip"]);
    expect(isDilipBooking({ lead_source: "Dileep" })).toBe(true);
    expect(isDilipBooking({ user_id: "u-dilip" }, dilipIds)).toBe(true);

    const shobhanIds = new Set(["u-shobhan"]);
    expect(isShobhanBooking({ lead_source: "Shobhan" })).toBe(true);
    expect(isShobhanBooking({ user_id: "u-shobhan" }, shobhanIds)).toBe(true);

    const foIds = new Set(["u-fo"]);
    expect(isFrontOfficeBooking({ lead_source: "Walk-In" })).toBe(true);
    expect(isFrontOfficeBooking({ lead_source: "Walk-in" })).toBe(true);
    expect(isFrontOfficeBooking({ user_id: "u-fo", lead_source: "Direct" }, foIds)).toBe(true);
    expect(isFrontOfficeBooking({ user_id: "u-other", lead_source: "Direct" }, foIds)).toBe(false);
  });

  it("4. resolveHouseViewBadge returns at most one badge synced strictly to lead_source", () => {
    const sets = {
      dilipUserIds: new Set(["u-dilip"]),
      shobhanUserIds: new Set(["u-shobhan"]),
      foUserIds: new Set(["u-fo"]),
    };

    // FabHotels booking touched/updated by Shobhan must show ONLY FH (never FH + S)
    expect(
      resolveHouseViewBadge(
        { lead_source: "FabHotels", user_id: "u-shobhan", notes: "Updated by Shobhan" },
        sets,
      )?.code,
    ).toBe("FH");

    // Changing lead_source from Shobhan -> FabHotels switches badge from S -> FH
    expect(resolveHouseViewBadge({ lead_source: "Shobhan", user_id: "u-shobhan" }, sets)?.code).toBe("S");
    expect(resolveHouseViewBadge({ lead_source: "FabHotels", user_id: "u-shobhan" }, sets)?.code).toBe("FH");

    // Hotelzify, Dileep, and Walk-In resolve to H, D, W
    expect(resolveHouseViewBadge({ lead_source: "Hotelzify", user_id: "u-shobhan" }, sets)?.code).toBe("H");
    expect(resolveHouseViewBadge({ lead_source: "Dileep", user_id: "u-shobhan" }, sets)?.code).toBe("D");
    expect(resolveHouseViewBadge({ lead_source: "Walk-In", user_id: "u-shobhan" }, sets)?.code).toBe("W");

    // Explicit Direct or other named channels (WhatsApp / Booking Engine) return null (never fall back to S/D/W)
    expect(resolveHouseViewBadge({ lead_source: "Direct", user_id: "u-shobhan" }, sets)).toBeNull();
    expect(resolveHouseViewBadge({ lead_source: "WhatsApp", user_id: "u-shobhan" }, sets)).toBeNull();
    expect(resolveHouseViewBadge({ lead_source: "Booking Engine", user_id: "u-dilip" }, sets)).toBeNull();

    // Null / empty lead_source falls back to creator attribution
    expect(resolveHouseViewBadge({ lead_source: null, user_id: "u-shobhan" }, sets)?.code).toBe("S");
    expect(resolveHouseViewBadge({ lead_source: "", user_id: "u-shobhan" }, sets)?.code).toBe("S");

    // Created by Dileep + explicit Hotelzify -> H (not D)
    expect(resolveHouseViewBadge({ lead_source: "Hotelzify", user_id: "u-dilip" }, sets)?.code).toBe("H");

    // Case / spelling variants
    expect(resolveHouseViewBadge({ lead_source: "Hotelsify", user_id: "u-shobhan" }, sets)?.code).toBe("H");
    expect(resolveHouseViewBadge({ lead_source: "Fab Hotels", user_id: "u-shobhan" }, sets)?.code).toBe("FH");
    expect(resolveHouseViewBadge({ lead_source: "Dilip", user_id: "u-shobhan" }, sets)?.code).toBe("D");

    // Mutating lead_source on a booking object immediately updates resolved badge
    const mutable = { lead_source: "Shobhan", user_id: "u-shobhan" };
    expect(resolveHouseViewBadge(mutable, sets)?.code).toBe("S");
    mutable.lead_source = "Direct";
    expect(resolveHouseViewBadge(mutable, sets)).toBeNull();
  });

  it("5. Edit Booking loads, logs, saves, and invalidates House View for lead_source", () => {
    const editSrc = readFileSync(
      resolve(process.cwd(), "src/routes/_authenticated/bookings_.$id_.edit.tsx"),
      "utf8",
    );
    expect(editSrc).toContain('lead_source: (b as any).lead_source ?? "Direct"');
    expect(editSrc).toContain('["lead_source", (b as any).lead_source, stay.lead_source || "Direct"]');
    expect(editSrc).toContain('lead_source: stay.lead_source || "Direct"');
    expect(editSrc).toContain('qc.invalidateQueries({ queryKey: ["bookings"] })');
    expect(editSrc).toContain('qc.invalidateQueries({ queryKey: ["house-view"] })');
  });
});
