import { describe, expect, it } from "vitest";
import { hasAdministratorAccess, canAccessFrontdeskData } from "@/lib/access-policy";
import { resolveBranding, resolvePropertyBranding, emptySecondaryBranding } from "@/lib/branding";
import { validateCheckout } from "@/lib/checkout-validation";
import { billableStayDays, DAY_USE_DEPARTURE_TIME, isDayUse } from "@/lib/day-use";
import { getInvoiceIdentityIssues, mergePropertyBranding } from "@/lib/invoice-data";
import { buildInvoiceDocument } from "@/lib/invoice-document";
import {
  DEFAULT_PROPERTY_ID,
  SUNRISE_INN_PROPERTY_ID,
  formatPhoneForTel,
  formatPhoneForWa,
  getGuestPortalUrl,
  getPublicBookingUrl,
  getWrongHostCanonicalPortalUrl,
  isKnownPropertyId,
  resolvePropertyFromHost,
  resolvePropertyRequest,
  scopedSettingKey,
} from "@/lib/property-domain";
import {
  buildGstBreakdownText,
  buildQuoteEstimateSummary,
  buildQuoteShareText,
  buildStandalonePaymentLinkShareText,
  DEFAULT_EXCELLA_UPI_VPA,
  resolveCounterUpiConfig,
} from "@/lib/utilities-helpers";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

describe("Sunrise Inn launch hardening & multi-property isolation", () => {
  describe("1. Approved 15-room inventory & categories", () => {
    it("retains exact 15 Sunrise rooms (13 Deluxe Double + 2 Deluxe Single, no Floor 4) in foundation SQL", () => {
      const sql = readFileSync(
        resolve(process.cwd(), "drizzle/migrations/0025_enable_multi_property_foundation.sql"),
        "utf8",
      );
      const expectedDouble = ["101", "103", "104", "201", "203", "204", "205", "206", "301", "303", "304", "305", "306"];
      const expectedSingle = ["202", "302"];
      for (const rm of expectedDouble) expect(sql).toContain(`'${rm}'`);
      for (const rm of expectedSingle) expect(sql).toContain(`'${rm}'`);
      expect(sql).toContain("2250");
      expect(sql).toContain("2500");
      expect(sql).not.toContain("'401'");
    });
  });

  describe("2. Authoritative per-property settings & zero cross-hotel leakage", () => {
    const excellaBranding = resolveBranding({
      name: "Hotel Excella",
      legal_name: "SANVI GROUP OF HOTELS",
      address: "386 Vishalakshi Nagar, Visakhapatnam",
      phone: "+91 9985908131",
      email: "stay@hotelexcella.in",
      website: "https://hotelexcella.in",
      gstin: "37AEQFS5192B1ZO",
      upi_vpa: DEFAULT_EXCELLA_UPI_VPA,
      upi_payee_name: "Hotel Excella",
      logo_url: "https://example.com/excella-logo.png",
      signature_url: "data:image/png;base64,EXCELLASIG",
      invoice_footer: "Thank you for staying with Hotel Excella.",
      signatory_designation: "Excella Signatory",
    });

    it("namespaces app_settings keys for secondary properties while preserving Excella keys", () => {
      expect(scopedSettingKey("branding", DEFAULT_PROPERTY_ID)).toBe("branding");
      expect(scopedSettingKey("ops", DEFAULT_PROPERTY_ID)).toBe("ops");
      expect(scopedSettingKey("payment_settings", DEFAULT_PROPERTY_ID)).toBe("payment_settings");
      expect(scopedSettingKey("branding", SUNRISE_INN_PROPERTY_ID)).toBe("branding:hotel-the-sunrise-inn");
      expect(scopedSettingKey("ops", SUNRISE_INN_PROPERTY_ID)).toBe("ops:hotel-the-sunrise-inn");
      expect(scopedSettingKey("payment_settings", SUNRISE_INN_PROPERTY_ID)).toBe("payment_settings:hotel-the-sunrise-inn");
    });

    it("never leaks Excella GSTIN, legal_name, address, phone, email, website, logo, or UPI into Sunrise branding while inheriting group signature", () => {
      const merged = mergePropertyBranding(
        excellaBranding,
        { id: SUNRISE_INN_PROPERTY_ID, name: "Hotel The Sunrise Inn" },
        SUNRISE_INN_PROPERTY_ID,
      );
      expect(merged.name).toBe("Hotel The Sunrise Inn");
      expect(merged.legal_name).toBe("");
      expect(merged.gstin).toBe("");
      expect(merged.address).toBe("");
      expect(merged.phone).toBe("");
      expect(merged.email).toBe("");
      expect(merged.website).toBe("");
      expect(merged.logo_url).toBe("");
      expect(merged.signature_url).toBe("data:image/png;base64,EXCELLASIG");
      expect(merged.upi_vpa).toBe("");
      expect(merged.invoice_footer).toBe("Thank you for staying with Hotel The Sunrise Inn.");

      // When Sunrise Inn configures its own signature (or copies/edits it), it overrides fallback.
      const withSunriseSig = mergePropertyBranding(
        excellaBranding,
        { id: SUNRISE_INN_PROPERTY_ID, name: "Hotel The Sunrise Inn" },
        SUNRISE_INN_PROPERTY_ID,
        { signature_url: "data:image/png;base64,SUNRISESIG", signatory_designation: "Authorised Signatory · Hotel The Sunrise Inn" },
      );
      expect(withSunriseSig.signature_url).toBe("data:image/png;base64,SUNRISESIG");
      expect(withSunriseSig.signatory_designation).toBe("Authorised Signatory · Hotel The Sunrise Inn");

      const secondaryResolved = resolvePropertyBranding(SUNRISE_INN_PROPERTY_ID, {});
      expect(secondaryResolved.gstin).toBe("");
      expect(secondaryResolved.address).toBe("");
      expect(emptySecondaryBranding("", SUNRISE_INN_PROPERTY_ID).name).toBe("Hotel The Sunrise Inn");
    });

    it("gates final Sunrise Tax Invoice generation when required identity fields are missing", () => {
      const incomplete = emptySecondaryBranding("Hotel The Sunrise Inn", SUNRISE_INN_PROPERTY_ID);
      expect(getInvoiceIdentityIssues(incomplete, { propertyId: SUNRISE_INN_PROPERTY_ID, isFinal: true, hasTaxes: true }))
        .toEqual(["Legal Entity Name", "Official Address", "GSTIN"]);

      const complete = { ...incomplete, legal_name: "Sunrise Hospitality", address: "Beach Road, Vizag", gstin: "37SUNRI1234A1Z1" };
      expect(getInvoiceIdentityIssues(complete, { propertyId: SUNRISE_INN_PROPERTY_ID, isFinal: true, hasTaxes: true })).toEqual([]);
      expect(getInvoiceIdentityIssues(incomplete, { propertyId: DEFAULT_PROPERTY_ID, isFinal: true, hasTaxes: true })).toEqual([]);
    });

    it("preserves historical invoice tax rate and totals on saved bookings even if settings later change", () => {
      const savedBooking = {
        id: "bk-hist",
        property_id: SUNRISE_INN_PROPERTY_ID,
        booking_reference: "TSIB-100001",
        guest_name: "Kiranmai",
        status: "Checked-Out",
        check_in: "2026-11-01",
        check_out: "2026-11-03",
        nights: 2,
        adults: 2,
        children: 0,
        amount: 5250,
        subtotal: 5000,
        taxes: 250,
        tax_rate: 0.05,
        taxes_included: false,
        discount: 0,
        advance_paid: 5250,
      } as any;
      const doc = buildInvoiceDocument({
        booking: savedBooking,
        invoicePrefix: "INV-TSI-",
        bookingPrefix: "TSIB-",
        branding: { name: "Hotel The Sunrise Inn", legal_name: "Sunrise Hospitality", address: "Vizag" },
      });
      expect(doc.number).toBe("INV-TSI-100001");
      expect(doc.totals.taxRate).toBe(0.05);
      expect(doc.totals.taxes).toBe(250);
      expect(doc.totals.total).toBe(5250);
      expect(doc.hotel.name).toBe("Hotel The Sunrise Inn");
      expect(doc.hotel.gstin).toBe("");
    });
  });

  describe("3. Property-aware utilities (Counter UPI, Quote Estimator, GST Calculator, Payment Links)", () => {
    it("never leaks Excella BharatPe VPA to Sunrise Counter UPI and flags unconfigured VPA", () => {
      const excellaUpi = resolveCounterUpiConfig(DEFAULT_PROPERTY_ID, {});
      expect(excellaUpi.vpa).toBe(DEFAULT_EXCELLA_UPI_VPA);
      expect(excellaUpi.configured).toBe(true);

      const sunriseUnset = resolveCounterUpiConfig(SUNRISE_INN_PROPERTY_ID, {});
      expect(sunriseUnset.vpa).toBe("");
      expect(sunriseUnset.payee).toBe("Hotel The Sunrise Inn");
      expect(sunriseUnset.configured).toBe(false);

      const sunriseSet = resolveCounterUpiConfig(SUNRISE_INN_PROPERTY_ID, {
        upi_vpa: "sunriseinn@icici",
        upi_payee_name: "Hotel The Sunrise Inn",
      });
      expect(sunriseSet.vpa).toBe("sunriseinn@icici");
      expect(sunriseSet.configured).toBe(true);
    });

    it("computes and brands Quote Estimator, GST Calculator, and Payment Link copy for active property", () => {
      const summary = buildQuoteEstimateSummary({
        rooms: [
          { name: "Deluxe Single", count: 1, rate: 2250 },
          { name: "Deluxe Double", count: 1, rate: 2500 },
        ],
        nights: 2,
        extraAdults: 0,
        early: false,
        late: false,
        taxRatePercent: 5,
        checkIn: "2026-12-15",
        checkOut: "2026-12-17",
      });
      expect(summary.roomRent).toBe(9500);
      expect(summary.gst).toBe(475);
      expect(summary.total).toBe(9975);

      const quoteCopy = buildQuoteShareText({
        propertyId: SUNRISE_INN_PROPERTY_ID,
        propertyName: "Hotel The Sunrise Inn",
        phone: "",
        checkInDisplay: "15 Dec 2026",
        checkOutDisplay: "17 Dec 2026",
        nights: 2,
        rooms: [{ name: "Deluxe Double", count: 1, rate: 2500 }],
        summary,
        childrenCount: 0,
      });
      expect(quoteCopy).toContain("HOTEL THE SUNRISE INN — STAY QUOTE");
      expect(quoteCopy).not.toContain("9985908131");
      expect(quoteCopy).not.toContain("HOTEL EXCELLA");

      const gstCopy = buildGstBreakdownText({
        propertyName: "Hotel The Sunrise Inn",
        base: 2500,
        tax: 125,
        half: 62.5,
        total: 2625,
        rate: 5,
        supply: "intra",
        mode: "forward",
      });
      expect(gstCopy).toContain("Hotel The Sunrise Inn - Tariff Breakdown");
      expect(gstCopy).not.toContain("Hotel Excella");

      const payMsg = buildStandalonePaymentLinkShareText({
        guestName: "Sita Devi",
        amount: 2500,
        purpose: "Room Advance",
        shortUrl: "https://rzp.io/i/test",
        propertyName: "Hotel The Sunrise Inn",
      });
      expect(payMsg).toContain("at Hotel The Sunrise Inn");
      expect(payMsg).not.toContain("Hotel Excella");
    });
  });

  describe("4. Domain routing allowlist, activation flags & host/query precedence", () => {
    it("rejects arbitrary hostname substrings and unknown property query parameters", () => {
      expect(isKnownPropertyId("hotel-excella")).toBe(true);
      expect(isKnownPropertyId("hotel-the-sunrise-inn")).toBe(true);
      expect(isKnownPropertyId("hotel-sunrise-inn")).toBe(false);

      expect(resolvePropertyFromHost("sunriseinn.attacker.example")).toBe(DEFAULT_PROPERTY_ID);
      expect(resolvePropertyFromHost("book.thesunriseinn.in:443")).toBe(SUNRISE_INN_PROPERTY_ID);
      expect(resolvePropertyFromHost("book.thesunriseinn.in", "hotel-excella")).toBe(SUNRISE_INN_PROPERTY_ID);
      expect(resolvePropertyFromHost("book.hotelexcella.in", "hotel-the-sunrise-inn")).toBe(SUNRISE_INN_PROPERTY_ID);
      expect(resolvePropertyRequest("book.hotelexcella.in", "hotel-sunrise-inn").error).toBeTruthy();
    });

    it("uses fallback Excella URLs while Sunrise custom domains are inactive, and switches when active", () => {
      expect(getPublicBookingUrl(SUNRISE_INN_PROPERTY_ID)).toBe(
        "https://book.hotelexcella.in/whatsapp-booking?property=hotel-the-sunrise-inn",
      );
      expect(getPublicBookingUrl(SUNRISE_INN_PROPERTY_ID, { useCustomDomain: true })).toBe(
        "https://book.thesunriseinn.in/whatsapp-booking",
      );
      expect(getGuestPortalUrl(SUNRISE_INN_PROPERTY_ID, "TSIB-112233")).toBe(
        "https://guest.hotelexcella.in/portal/TSIB-112233",
      );
      expect(getGuestPortalUrl(SUNRISE_INN_PROPERTY_ID, "TSIB-112233", { useCustomDomain: true })).toBe(
        "https://guest.thesunriseinn.in/portal/TSIB-112233",
      );
      // Incompatible dedicated custom host detects mismatch cleanly
      expect(getWrongHostCanonicalPortalUrl("guest.thesunriseinn.in", DEFAULT_PROPERTY_ID, "HEXB-123"))
        .toBe("https://guest.hotelexcella.in/portal/HEXB-123");
      // Shared fallback guest host stays valid for Sunrise while Sunrise custom domain is inactive
      expect(getWrongHostCanonicalPortalUrl("guest.hotelexcella.in", SUNRISE_INN_PROPERTY_ID, "TSIB-123"))
        .toBeNull();

      // Secondary property phone helper supports empty fallback cleanly
      expect(formatPhoneForTel("", "")).toBe("");
      expect(formatPhoneForWa("", "")).toBe("");
    });
  });

  describe("5. Staff isolation, day-use policy, checkout dues gate & proposed DB RLS", () => {
    it("grants multi-property switching only to owner/admin roles", () => {
      expect(hasAdministratorAccess(["owner"])).toBe(true);
      expect(hasAdministratorAccess(["admin"])).toBe(true);
      expect(hasAdministratorAccess(["fo_staff"])).toBe(false);
      expect(hasAdministratorAccess(["housekeeping"])).toBe(false);
      expect(canAccessFrontdeskData(["fo_staff"])).toBe(true);
    });

    it("supports staff day-use with 18:00 default departure and 1 billable day", () => {
      expect(isDayUse("2026-12-10", "2026-12-10")).toBe(true);
      expect(billableStayDays("2026-12-10", "2026-12-10")).toBe(1);
      expect(DAY_USE_DEPARTURE_TIME).toBe("18:00");
    });

    it("blocks checkout with unpaid dues unless Owner/Admin supplies override", async () => {
      const mockClient: any = {
        from(table: string) {
          return {
            select() { return this; },
            eq() { return this; },
            maybeSingle() {
              if (table === "bookings") {
                return Promise.resolve({
                  data: { id: "bk-1", amount: 5000, advance_paid: 2000, status: "Checked-In" },
                  error: null,
                });
              }
              return Promise.resolve({ data: null, error: null });
            },
            then(resolve: any) {
              return Promise.resolve({ data: [], error: null }).then(resolve);
            },
          };
        },
      };
      const res = await validateCheckout("bk-1", mockClient);
      expect(res.ok).toBe(false);
      expect(res.balance).toBe(3000);
      expect(res.blockers[0]?.code).toBe("balance_due");
    });

    it("documents restrictive RLS, profile tampering protection, and idempotent signature copy in proposed 0029 SQL without touching 0027/0028", () => {
      const sql29 = readFileSync(
        resolve(process.cwd(), "drizzle/proposed/0029_multi_property_security_and_scoping.sql"),
        "utf8",
      );
      expect(sql29).toContain("has_property_access");
      expect(sql29).toContain("trg_profiles_guard_assigned_property");
      expect(sql29).toContain("AS RESTRICTIVE");
      expect(sql29).toContain("rate_overrides_property_room_type_date_key");
      expect(sql29).toContain("branding:hotel-the-sunrise-inn");
      expect(sql29).toContain("signature_url");
    });
  });
});
