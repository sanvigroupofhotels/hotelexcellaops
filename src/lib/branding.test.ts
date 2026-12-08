import { describe, expect, it } from "vitest";
import {
  derivePropertyMonogram,
  resolvePropertyBranding,
} from "@/lib/branding";
import {
  buildPropertyDomainConfig,
  getPropertyDisplayName,
  getPublicBookingUrl,
  isKnownPropertyId,
  registerDynamicProperties,
  resolvePropertyRequest,
  scopedSettingKey,
} from "@/lib/property-domain";

describe("Universal Property & Brand Parameterization", () => {
  it("resolves Hotel Excella branding with HEX monogram and defaults", () => {
    const branding = resolvePropertyBranding("hotel-excella", { gstin: "37EXCELLA123" }, undefined, {
      id: "hotel-excella",
      name: "Hotel Excella",
      code: "HEX",
    });

    expect(branding.id).toBe("hotel-excella");
    expect(branding.name).toBe("Hotel Excella");
    expect(branding.monogram).toBe("HEX");
    expect(branding.gstin).toBe("37EXCELLA123");
    expect(branding.portal_title).toBe("Welcome to Hotel Excella");
  });

  it("resolves Hotel The Sunrise Inn with TSI monogram and zero Excella field leakage", () => {
    const branding = resolvePropertyBranding(
      "hotel-the-sunrise-inn",
      {},
      { gstin: "37EXCELLAGST", legal_name: "Excella Enterprises", address: "Beach Road" },
      { id: "hotel-the-sunrise-inn", name: "Hotel The Sunrise Inn", code: "TSI" },
    );

    expect(branding.name).toBe("Hotel The Sunrise Inn");
    expect(branding.monogram).toBe("TSI");
    expect(branding.gstin).toBe("");
    expect(branding.legal_name).toBe("");
    expect(branding.address).toBe("");
    expect(branding.upi_vpa).toBe("");
    expect(branding.invoice_footer).toBe("Thank you for staying with Hotel The Sunrise Inn.");
  });

  it("supports a hypothetical 3rd property (hotel-sanvi-grand) with HSG monogram and zero code changes", () => {
    const propRow = {
      id: "hotel-sanvi-grand",
      name: "Hotel Sanvi Grand",
      code: "",
      booking_prefix: "HSGB-",
      invoice_prefix: "INV-HSG-",
      phone: "+91 9000011111",
    };

    registerDynamicProperties([
      { id: "hotel-excella", name: "Hotel Excella", code: "HEX" },
      { id: "hotel-the-sunrise-inn", name: "Hotel The Sunrise Inn", code: "TSI" },
      propRow,
    ]);

    expect(isKnownPropertyId("hotel-sanvi-grand")).toBe(true);
    expect(isKnownPropertyId("hotel-sunrise-inn")).toBe(false);

    const cfg = buildPropertyDomainConfig(propRow);
    expect(cfg.name).toBe("Hotel Sanvi Grand");
    expect(getPropertyDisplayName("hotel-sanvi-grand")).toBe("Hotel Sanvi Grand");
    expect(getPublicBookingUrl("hotel-sanvi-grand")).toBe(
      "https://book.hotelexcella.in/whatsapp-booking?property=hotel-sanvi-grand",
    );
    expect(resolvePropertyRequest("localhost", "hotel-sanvi-grand").propertyId).toBe("hotel-sanvi-grand");
    expect(scopedSettingKey("branding", "hotel-sanvi-grand")).toBe("branding:hotel-sanvi-grand");

    const branding = resolvePropertyBranding("hotel-sanvi-grand", {}, undefined, propRow);
    expect(branding.name).toBe("Hotel Sanvi Grand");
    expect(branding.monogram).toBe("HSG");
    expect(derivePropertyMonogram("Hotel Sanvi Grand")).toBe("HSG");
    expect(branding.gstin).toBe("");
    expect(branding.legal_name).toBe("");
  });
});
