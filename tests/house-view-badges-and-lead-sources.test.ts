import { describe, expect, it } from "vitest";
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
});
