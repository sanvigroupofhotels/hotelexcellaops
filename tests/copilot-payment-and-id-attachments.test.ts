import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const mocks = vi.hoisted(() => ({
  booking: {
    id: "bk-204",
    booking_reference: "HEXB-204",
    guest_name: "Mohan Rao",
    phone: "9652577755",
    customer_id: "cust-204",
    property_id: "hotel-excella",
    status: "Checked-In",
    check_in: "2026-12-10",
    check_out: "2026-12-12",
    amount: 5000,
  },
  searchBookings: vi.fn(),
  validateCheckout: vi.fn().mockResolvedValue({ balance: 3000 }),
  createBookingPayment: vi.fn().mockResolvedValue({ id: "pay-1" }),
  replacePaymentAttachment: vi.fn().mockResolvedValue(undefined),
  attachGuestDocumentSide: vi.fn().mockResolvedValue({ id: "doc-1", doc_type: "Aadhaar" }),
  logBookingActivity: vi.fn().mockResolvedValue(undefined),
  refreshAfterBookingMutation: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: mocks.booking, error: null }),
          single: async () => ({ data: mocks.booking, error: null }),
          order: async () => ({ data: [], error: null }),
        }),
      }),
    }),
    auth: { getUser: async () => ({ data: { user: { id: "u-1" } } }) },
  },
}));

vi.mock("@/lib/booking-search", () => ({
  searchBookings: (...args: any[]) => mocks.searchBookings(...args),
}));

vi.mock("@/lib/bookings-api", () => ({
  getBooking: async () => mocks.booking,
  claimSecurityDepositIncidentals: vi.fn(),
  refundSecurityDeposit: vi.fn(),
  setBookingStatus: vi.fn(),
  updateBooking: vi.fn(),
}));

vi.mock("@/lib/booking-items-api", () => ({
  listBookingItems: async () => [],
  rowToLineItem: (r: any) => r,
}));

vi.mock("@/lib/checkout-validation", () => ({
  validateCheckout: (...args: any[]) => mocks.validateCheckout(...args),
}));

vi.mock("@/lib/booking-payments-api", () => ({
  PAYMENT_MODES: ["Cash", "UPI", "Card", "Bank Transfer", "Cheque", "OTA Virtual Card", "Complimentary", "Other"],
  createBookingPayment: (...args: any[]) => mocks.createBookingPayment(...args),
  replacePaymentAttachment: (...args: any[]) => mocks.replacePaymentAttachment(...args),
}));

vi.mock("@/lib/guest-documents-api", () => ({
  attachGuestDocumentSide: (...args: any[]) => mocks.attachGuestDocumentSide(...args),
}));

vi.mock("@/lib/booking-activities-api", () => ({
  logBookingActivity: (...args: any[]) => mocks.logBookingActivity(...args),
}));

vi.mock("@/lib/booking-pricing-sync", () => ({
  refreshAfterBookingMutation: (...args: any[]) => mocks.refreshAfterBookingMutation(...args),
}));

import { buildCopilotSystemPrompt, parseCopilotOpFromModel } from "@/lib/copilot.functions";
import { findCopilotMatches, normalizeCopilotTargetQuery } from "@/lib/copilot-update";
import { buildGuestIdPreview, buildPaymentPreview, executeStayOp } from "@/lib/copilot-stay-ops";
import { StayCard } from "@/components/copilot/copilot-drawer";

const SAMPLE_DATA_URL = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/";

describe("Copilot Payment & Guest ID Attachments", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("parses guest_id_doc and payment ops with doc_type, doc_number, side, and attached image_data", () => {
    const idOp = parseCopilotOpFromModel(
      "guest_id_doc",
      {
        target: "Room 204",
        doc_type: "Aadhaar",
        doc_number: "XXXX-XXXX-4321",
        guest_name: "Mohan Rao",
        address: "Dwaraka Nagar, Visakhapatnam",
        side: "back",
      },
      SAMPLE_DATA_URL,
    );
    expect(idOp).toEqual({
      kind: "guest_id_doc",
      target: "Room 204",
      doc_type: "Aadhaar",
      doc_number: "XXXX-XXXX-4321",
      guest_name: "Mohan Rao",
      address: "Dwaraka Nagar, Visakhapatnam",
      side: "back",
      image_data: SAMPLE_DATA_URL,
    });

    const payOp = parseCopilotOpFromModel(
      "payment",
      {
        target: "Mohan Rao",
        amount: 2500,
        mode: "GPay",
        utr: "431209876543",
      },
      SAMPLE_DATA_URL,
    );
    expect(payOp).toEqual({
      kind: "payment",
      target: "Mohan Rao",
      amount: 2500,
      mode: "UPI",
      utr: "431209876543",
      image_data: SAMPLE_DATA_URL,
    });

    const prompt = buildCopilotSystemPrompt({
      today: "2026-12-10",
      draft: null,
      active: null,
      property_id: "hotel-excella",
      property_name: "Hotel Excella",
      booking_prefix: "HEXB-",
      room_categories: ["Oak Room", "Mapple Room"],
    });
    expect(prompt).toContain("guest_id_doc");
    expect(prompt).toContain("Walk-In");
  });

  it("retains imageData on payment and guest ID action previews and uploads attachments on Confirm", async () => {
    const payPreview = await buildPaymentPreview("bk-204", 2500, "UPI", "UTR998877", SAMPLE_DATA_URL);
    expect(payPreview.kind).toBe("payment");
    if (payPreview.kind !== "payment") throw new Error("unexpected kind");
    expect(payPreview.imageData).toBe(SAMPLE_DATA_URL);

    const qc = { invalidateQueries: vi.fn() } as any;
    await executeStayOp(
      payPreview,
      { collectedBy: "Reception", amount: 2600, mode: "UPI", utr: "UTR-EDITED" },
      qc,
    );
    expect(mocks.createBookingPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        booking_id: "bk-204",
        amount: 2600,
        payment_mode: "UPI",
        utr: "UTR-EDITED",
      }),
    );
    expect(mocks.replacePaymentAttachment).toHaveBeenCalledWith("pay-1", "bk-204", expect.any(File));

    const docPreview = await buildGuestIdPreview("bk-204", {
      doc_type: "Driving License",
      doc_number: "AP31 20201234",
      guest_name: "Mohan Rao",
      address: "Vizag",
      side: "back",
      imageData: SAMPLE_DATA_URL,
    });
    expect(docPreview.kind).toBe("guest_id_doc");
    if (docPreview.kind !== "guest_id_doc") throw new Error("unexpected kind");
    expect(docPreview.bookingId).toBe("bk-204");
    expect(docPreview.customer_id).toBe("cust-204");
    expect(docPreview.side).toBe("back");

    await executeStayOp(
      docPreview,
      { collectedBy: "Reception", docType: "Aadhaar", docNumber: "XXXX-1234", side: "back" },
      qc,
    );
    expect(mocks.attachGuestDocumentSide).toHaveBeenCalledWith(
      expect.objectContaining({
        bookingId: "bk-204",
        customerId: "cust-204",
        docType: "Aadhaar",
        side: "back",
        file: expect.any(File),
        source: "copilot",
      }),
    );
    expect(mocks.logBookingActivity).toHaveBeenCalledWith(
      expect.objectContaining({ booking_id: "bk-204", action: "document_uploaded" }),
    );
  });

  it("normalizes room number targets like 'Room 204' or 'today\\'s check-in for room 204' when resolving bookings", async () => {
    expect(normalizeCopilotTargetQuery("Room 204")).toEqual({
      query: "204",
      roomQuery: "204",
      preferTodayCheckIn: false,
    });
    expect(normalizeCopilotTargetQuery("Attach to today's check-in for room 204")).toEqual({
      query: "204",
      roomQuery: "204",
      preferTodayCheckIn: true,
    });

    mocks.searchBookings.mockResolvedValueOnce([
      {
        id: "bk-1",
        booking_reference: "HEXB-1",
        guest_name: "Old Stay",
        phone: "9999999999",
        check_in: "2026-12-08",
        check_out: "2026-12-09",
        status: "Checked-Out",
        roomNumbers: ["204"],
      },
      {
        id: "bk-204",
        booking_reference: "HEXB-204",
        guest_name: "Mohan Rao",
        phone: "9652577755",
        check_in: "2026-12-10",
        check_out: "2026-12-12",
        status: "Confirmed",
        roomNumbers: ["204"],
      },
    ]);

    const hits = await findCopilotMatches("Attach to room 204", "hotel-excella");
    expect(mocks.searchBookings).toHaveBeenCalledWith("204", { limit: 8, propertyId: "hotel-excella" });
    expect(hits.map((h) => h.id)).toEqual(["bk-204"]);
  });

  it("renders editable Guest ID and Payment receipt StayCards cleanly", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const html = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement(StayCard, {
          m: {
            id: "msg-1",
            role: "assistant",
            text: "Attach Aadhaar",
            at: Date.now(),
            status: "pending",
            stay: {
              kind: "guest_id_doc",
              bookingId: "bk-204",
              label: "Mohan Rao (HEXB-204)",
              guest_name: "Mohan Rao",
              customer_id: "cust-204",
              doc_type: "Aadhaar",
              doc_number: "XXXX-XXXX-4321",
              address: "Vizag",
              side: "front",
              imageData: SAMPLE_DATA_URL,
            },
          },
          onConfirm: async () => {},
          onDismiss: () => {},
          onOpen: () => {},
        }),
      ),
    );

    expect(html).toContain("Attach Guest ID Document");
    expect(html).toContain("Attach to Booking");
    expect(html).toContain("front side");
    expect(html).toContain("back side");
    expect(html).toContain("Vizag");
  });
});
