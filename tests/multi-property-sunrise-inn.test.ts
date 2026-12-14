import { describe, expect, it } from "vitest";
import { resolveBranding } from "@/lib/branding";
import { loadInvoiceData, mergePropertyBranding } from "@/lib/invoice-data";
import { buildInvoiceDocument, formatInvoiceNumber } from "@/lib/invoice-document";
import {
  formatPhoneForTel,
  formatPhoneForWa,
  getGuestPortalUrl,
  getPublicBookingUrl,
  resolvePropertyFromHost,
  resolvePropertyRequest,
} from "@/lib/property-domain";
import {
  checkInWelcomeMessage,
  checkOutThankYouMessage,
  confirmationMessage,
  paymentLinkMessage,
  paymentReminderMessage,
} from "@/lib/booking-messages";
import { buildPitch } from "@/lib/whatsapp-pitch";
import { listCashTx } from "@/lib/cash-api";
import { getPendingForAudit } from "@/lib/night-audit-api";

describe("Task 5: property hostname resolution & domain link helpers", () => {
  it("resolves explicit allowlisted domains and host/query precedence without substring matching", () => {
    expect(resolvePropertyFromHost("book.hotelexcella.in", "hotel-the-sunrise-inn")).toBe("hotel-the-sunrise-inn");
    expect(resolvePropertyFromHost("book.thesunriseinn.in", "hotel-excella")).toBe("hotel-the-sunrise-inn");
    expect(resolvePropertyFromHost("book.thesunriseinn.in", null)).toBe("hotel-the-sunrise-inn");
    expect(resolvePropertyFromHost("ops.sunriseinn.in")).toBe("hotel-excella");
    expect(resolvePropertyFromHost("book.hotelexcella.in")).toBe("hotel-excella");
    expect(resolvePropertyFromHost("localhost")).toBe("hotel-excella");
    expect(resolvePropertyRequest("book.hotelexcella.in", "hotel-sunrise-inn").propertyId).toBeNull();
  });

  it("generates property-specific public booking and guest portal URLs", () => {
    expect(getPublicBookingUrl("hotel-excella")).toBe("https://book.hotelexcella.in/whatsapp-booking");
    expect(getPublicBookingUrl("hotel-the-sunrise-inn")).toBe(
      "https://book.hotelexcella.in/whatsapp-booking?property=hotel-the-sunrise-inn",
    );
    expect(getPublicBookingUrl("hotel-the-sunrise-inn", { useCustomDomain: true })).toBe(
      "https://book.thesunriseinn.in/whatsapp-booking",
    );
    expect(getGuestPortalUrl("hotel-excella", "HEXB-123456")).toBe(
      "https://guest.hotelexcella.in/portal/HEXB-123456",
    );
    expect(getGuestPortalUrl("hotel-the-sunrise-inn", "TSIB-998877")).toBe(
      "https://guest.hotelexcella.in/portal/TSIB-998877",
    );
    expect(getGuestPortalUrl("hotel-the-sunrise-inn", "TSIB-998877", { useCustomDomain: true })).toBe(
      "https://guest.thesunriseinn.in/portal/TSIB-998877",
    );
  });

  it("formats phone numbers cleanly for tel and WhatsApp links with default fallback", () => {
    expect(formatPhoneForTel("+91 98480 12345")).toBe("+919848012345");
    expect(formatPhoneForWa("9848012345")).toBe("919848012345");
    expect(formatPhoneForTel("")).toBe("+919985908131");
    expect(formatPhoneForWa(null)).toBe("919985908131");
  });

  it("brands WhatsApp confirmation, reminder, welcome, checkout, portal and pitch messages by property", () => {
    const sunriseBooking = {
      id: "b1",
      property_id: "hotel-the-sunrise-inn",
      booking_reference: "TSIB-445566",
      guest_name: "Arjun Rao",
      phone: "+919848012345",
      check_in: "2026-12-10",
      check_out: "2026-12-12",
      nights: 2,
      adults: 2,
      children: 0,
      guests: 2,
      room_details: "Deluxe Double",
      amount: 5250,
      advance_paid: 1000,
      subtotal: 5000,
      taxes: 250,
      tax_rate: 0.05,
      discount: 0,
    } as any;

    const conf = confirmationMessage(sunriseBooking);
    expect(conf).toContain("Greetings from Hotel The Sunrise Inn");
    expect(conf).toContain("https://guest.hotelexcella.in/portal/TSIB-445566");
    expect(conf).not.toContain("Hotel Excella");

    const portalUrl = getGuestPortalUrl("hotel-the-sunrise-inn", sunriseBooking.booking_reference);
    const payLink = paymentLinkMessage(sunriseBooking, portalUrl);
    expect(payLink).toContain("Thank you for choosing Hotel The Sunrise Inn.");
    expect(payLink).toContain("TSIB-445566");
    expect(payLink).not.toContain("Hotel Excella");

    expect(paymentReminderMessage(sunriseBooking)).toContain("Hotel The Sunrise Inn Reservations Team");
    expect(checkInWelcomeMessage(sunriseBooking)).toContain("Welcome to Hotel The Sunrise Inn.");
    expect(checkOutThankYouMessage(sunriseBooking)).toContain("Hotel The Sunrise Inn");

    const pitch = buildPitch("reception@thesunriseinn.in", {
      propertyId: "hotel-the-sunrise-inn",
      propertyName: "Hotel The Sunrise Inn",
    });
    expect(pitch).toContain("I am Manager, Hotel The Sunrise Inn, Vizag");
    expect(pitch).toContain("https://book.hotelexcella.in/whatsapp-booking?property=hotel-the-sunrise-inn");
    expect(pitch).not.toContain("Oak room Tour");
  });
});

describe("Task 1: property-scoped invoicing & branding", () => {
  const excellaBranding = resolveBranding({
    name: "Hotel Excella",
    legal_name: "SANVI GROUP OF HOTELS",
    address: "Vishalakshi Nagar, Visakhapatnam",
    phone: "+91 9985908131",
    email: "stay@hotelexcella.in",
    gstin: "37AEQFS5192B1ZO",
    logo_url: "https://example.com/excella-logo.png",
    signature_url: "data:image/png;base64,EXCELLASIG",
    invoice_footer: "Thank you for staying with Hotel Excella.",
    signatory_designation: "Authorised Signatory",
  });

  it("merges Sunrise Inn property fields into branding with group signature fallback while keeping Excella legal/contact fields isolated", () => {
    const merged = mergePropertyBranding(
      excellaBranding,
      {
        id: "hotel-the-sunrise-inn",
        name: "Hotel The Sunrise Inn",
        legal_name: "SUNRISE HOSPITALITY",
        address: "Beach Road, Visakhapatnam",
        phone: "+91 9000011111",
        email: "",
        gstin: "37SUNRI0000A1Z5",
        booking_prefix: "TSIB-",
        invoice_prefix: "INV-TSI-",
      },
      "hotel-the-sunrise-inn",
    );

    expect(merged.name).toBe("Hotel The Sunrise Inn");
    expect(merged.legal_name).toBe("SUNRISE HOSPITALITY");
    expect(merged.address).toBe("Beach Road, Visakhapatnam");
    expect(merged.phone).toBe("+91 9000011111");
    expect(merged.gstin).toBe("37SUNRI0000A1Z5");
    expect(merged.email).toBe("");
    expect(merged.logo_url).toBe("");
    expect(merged.signature_url).toBe("data:image/png;base64,EXCELLASIG");
    expect(merged.invoice_footer).toBe("Thank you for staying with Hotel The Sunrise Inn.");
  });

  it("preserves app_settings branding untouched for hotel-excella", () => {
    const merged = mergePropertyBranding(
      excellaBranding,
      {
        id: "hotel-excella",
        name: "Hotel Excella",
        address: "Fallback Address",
        phone: "+91 0000000000",
      },
      "hotel-excella",
    );
    expect(merged).toEqual(excellaBranding);
  });

  it("formats invoice numbers using property invoice_prefix while preserving Excella format", () => {
    expect(formatInvoiceNumber("HEXB-ABC123", true, "INV-", "HEXB-")).toBe("INV-HEXB-ABC123");
    expect(formatInvoiceNumber("HEXB-ABC123", false, "INV-", "HEXB-")).toBe("PI-HEXB-ABC123");
    expect(formatInvoiceNumber("TSIB-102030", true, "INV-TSI-", "TSIB-")).toBe("INV-TSI-102030");
    expect(formatInvoiceNumber("TSIB-102030", false, "INV-TSI-", "TSIB-")).toBe("PI-TSI-102030");
    expect(formatInvoiceNumber("TSIB-102030", true)).toBe("INV-TSIB-102030");
  });

  it("loads Sunrise Inn property branding via loadInvoiceData and builds canonical invoice document", async () => {
    const queries: { table: string; filters: [string, unknown][] }[] = [];
    const mockClient: any = {
      from(table: string) {
        const q = { table, filters: [] as [string, unknown][] };
        queries.push(q);
        const chain: any = {
          select() { return chain; },
          eq(k: string, v: unknown) { q.filters.push([k, v]); return chain; },
          in() { return chain; },
          order() { return chain; },
          maybeSingle() {
            if (table === "bookings") {
              return Promise.resolve({
                data: {
                  id: "bk-tsi-1",
                  property_id: "hotel-the-sunrise-inn",
                  customer_id: null,
                  booking_reference: "TSIB-778899",
                  guest_name: "Meera Nair",
                  phone: "+919848099999",
                  email: "meera@example.com",
                  status: "Checked-Out",
                  check_in: "2026-12-01",
                  check_out: "2026-12-03",
                  nights: 2,
                  adults: 2,
                  children: 0,
                  guests: 2,
                  amount: 5250,
                  advance_paid: 5250,
                  subtotal: 5000,
                  taxes: 250,
                  tax_rate: 0.05,
                  taxes_included: false,
                  discount: 0,
                  room_details: "Deluxe Double",
                },
                error: null,
              });
            }
            if (table === "properties") {
              return Promise.resolve({
                data: {
                  id: "hotel-the-sunrise-inn",
                  name: "Hotel The Sunrise Inn",
                  legal_name: "Hotel The Sunrise Inn",
                  address: "Lawsons Bay, Visakhapatnam",
                  phone: "+91 9123456789",
                  email: "frontdesk@thesunriseinn.in",
                  gstin: "37TSINN1234A1Z1",
                  booking_prefix: "TSIB-",
                  invoice_prefix: "INV-TSI-",
                },
                error: null,
              });
            }
            return Promise.resolve({ data: null, error: null });
          },
          then(resolve: (res: { data: unknown[]; error: null }) => unknown) {
            if (table === "app_settings") {
              return Promise.resolve({
                data: [
                  { key: "branding", value: { name: "Hotel Excella", gstin: "37AEQFS5192B1ZO" } },
                  { key: "ops", value: { check_in_time: "13:00", check_out_time: "11:00" } },
                ],
                error: null,
              }).then(resolve);
            }
            if (table === "booking_items") {
              return Promise.resolve({
                data: [
                  {
                    id: "it-1",
                    booking_id: "bk-tsi-1",
                    position: 0,
                    room_type: "Deluxe Double",
                    rooms: 1,
                    adults: 2,
                    children: 0,
                    check_in: "2026-12-01",
                    check_out: "2026-12-03",
                    nights: 2,
                    rate: 2500,
                    subtotal: 5000,
                    assigned_room_id: null,
                  },
                ],
                error: null,
              }).then(resolve);
            }
            return Promise.resolve({ data: [], error: null }).then(resolve);
          },
        };
        return chain;
      },
    };

    const data = await loadInvoiceData(mockClient, "bk-tsi-1");
    expect(queries.find((q) => q.table === "properties")?.filters).toContainEqual([
      "id",
      "hotel-the-sunrise-inn",
    ]);
    expect(data.branding.name).toBe("Hotel The Sunrise Inn");
    expect(data.branding.address).toBe("Lawsons Bay, Visakhapatnam");
    expect(data.branding.gstin).toBe("37TSINN1234A1Z1");
    expect(data.invoicePrefix).toBe("INV-TSI-");

    const doc = buildInvoiceDocument(data);
    expect(doc.number).toBe("INV-TSI-778899");
    expect(doc.hotel.name).toBe("Hotel The Sunrise Inn");
    expect(doc.hotel.address).toBe("Lawsons Bay, Visakhapatnam");
    expect(doc.hotel.gstin).toBe("37TSINN1234A1Z1");
    expect(doc.taxLines).toEqual([
      { label: "CGST", rate: 2.5, amount: 125 },
      { label: "SGST", rate: 2.5, amount: 125 },
    ]);
    expect(doc.totals.total).toBe(5250);
    expect(doc.totals.balance).toBe(0);
  });
});

describe("Task 4: cash register & night audit property isolation", () => {
  it("scopes listCashTx queries by property_id", async () => {
    const filters: [string, unknown][] = [];
    const mockClient: any = {
      from(table: string) {
        expect(table).toBe("cash_transactions");
        const chain: any = {
          select() { return chain; },
          eq(k: string, v: unknown) { filters.push([k, v]); return chain; },
          gte() { return chain; },
          lte() { return chain; },
          order() { return chain; },
          limit() { return Promise.resolve({ data: [], error: null }); },
          range() { return Promise.resolve({ data: [], error: null }); },
        };
        return chain;
      },
    };

    await listCashTx({ propertyId: "hotel-the-sunrise-inn" }, mockClient);
    expect(filters).toContainEqual(["active", true]);
    expect(filters).toContainEqual(["property_id", "hotel-the-sunrise-inn"]);
  });

  it("scopes getPendingForAudit arrivals, overdue departures and rooms by property_id", async () => {
    const reads: { table: string; filters: [string, unknown][] }[] = [];
    const mockClient: any = {
      from(table: string) {
        const read = { table, filters: [] as [string, unknown][] };
        reads.push(read);
        const chain: any = {
          select() { return chain; },
          eq(k: string, v: unknown) { read.filters.push([k, v]); return chain; },
          lte() { return chain; },
          lt() { return chain; },
          not() { return chain; },
          in() { return chain; },
          order() { return Promise.resolve({ data: [], error: null }); },
          then(resolve: (res: { data: unknown[]; error: null }) => unknown) {
            return Promise.resolve({ data: [], error: null }).then(resolve);
          },
        };
        return chain;
      },
    };

    const res = await getPendingForAudit("2026-12-06", mockClient, "hotel-the-sunrise-inn");
    expect(res.businessDate).toBe("2026-12-06");
    const bookingReads = reads.filter((r) => r.table === "bookings");
    expect(bookingReads).toHaveLength(2);
    for (const r of bookingReads) {
      expect(r.filters).toContainEqual(["property_id", "hotel-the-sunrise-inn"]);
    }
    const roomRead = reads.find((r) => r.table === "rooms");
    expect(roomRead?.filters).toContainEqual(["property_id", "hotel-the-sunrise-inn"]);
  });
});
