import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  sendFn: vi.fn(async () => ({ ok: true, simulated: false })),
}));

vi.mock("@tanstack/react-start", () => ({
  useServerFn: vi.fn(() => mocks.sendFn),
}));

vi.mock("@/lib/fabhotels-price-adjustment-server", () => ({
  sendFabHotelsPriceAdjustmentEmail: vi.fn(),
  resolveFabHotelsPriceAdjustment: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ open, children }: any) => (open ? createElement("div", { "data-dialog": "open" }, children) : null),
  DialogContent: ({ children }: any) => createElement("div", null, children),
  DialogHeader: ({ children }: any) => createElement("div", null, children),
  DialogTitle: ({ children }: any) => createElement("h2", null, children),
  DialogDescription: ({ children }: any) => createElement("p", null, children),
  DialogFooter: ({ children }: any) => createElement("div", null, children),
}));

import {
  canSendPriceAdjustmentEmail,
  FabHotelsPriceAdjustmentDialog,
  findLatestPriceAdjustmentEmail,
} from "@/components/bookings/fabhotels-price-adjustment-dialog";
import type { FabHotelsDiscrepancyResult } from "@/lib/fabhotels-rates";

const sampleBooking = {
  id: "bk-100",
  external_ref: "FAB-12345",
  booking_reference: "HEXB-100",
  guest_name: "Rohan Sharma",
  check_in: "2026-12-24",
  check_out: "2026-12-26",
};

const sampleDiscrepancy: FabHotelsDiscrepancyResult = {
  hasDiscrepancy: true,
  isResolved: false,
  bookedRateInclGst: 2500,
  agreedRateInclGst: 3360,
  shortfallPerNight: 860,
  totalShortfallInclGst: 1720,
  nights: 2,
  rooms: 1,
  occupancyLabel: "Single",
  roomType: "Oak Room",
  rule: null,
};

function renderDialogHtml(
  activities: Array<{ action?: string | null; created_at?: string | null; metadata?: Record<string, any> | null }> = [],
) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: qc },
      createElement(FabHotelsPriceAdjustmentDialog, {
        open: true,
        onClose: () => {},
        booking: sampleBooking,
        discrepancy: sampleDiscrepancy,
        activities,
      }),
    ),
  );
}

describe("findLatestPriceAdjustmentEmail", () => {
  it("returns null when no price adjustment email activity exists", () => {
    expect(findLatestPriceAdjustmentEmail([])).toBeNull();
    expect(
      findLatestPriceAdjustmentEmail([
        { action: "fabhotels_manual_checkin_email", created_at: "2026-12-22T10:00:00Z" },
      ]),
    ).toBeNull();
  });

  it("picks the most recent fabhotels_price_adjustment_email entry with recipient details", () => {
    const latest = findLatestPriceAdjustmentEmail([
      {
        action: "fabhotels_price_adjustment_email",
        created_at: "2026-12-21T09:00:00Z",
        metadata: { to: "old@fabhotels.com", subject: "Old" },
      },
      {
        action: "fabhotels_price_adjustment_email",
        created_at: "2026-12-22T11:30:00Z",
        metadata: { to: "inventory@fabhotels.com", subject: "New" },
      },
    ]);
    expect(latest).toEqual({
      created_at: "2026-12-22T11:30:00Z",
      to: "inventory@fabhotels.com",
      subject: "New",
    });
  });
});

describe("canSendPriceAdjustmentEmail", () => {
  const prior = {
    created_at: "2026-12-22T10:00:00Z",
    to: "inventory@fabhotels.com",
    subject: "Shortfall",
  };

  it("allows initial send without resend confirmation", () => {
    expect(
      canSendPriceAdjustmentEmail({
        subject: "Subject",
        body: "Body",
        priorSent: null,
        resendConfirmed: false,
        isPending: false,
      }),
    ).toBe(true);
  });

  it("blocks resend until resendConfirmed is checked", () => {
    expect(
      canSendPriceAdjustmentEmail({
        subject: "Subject",
        body: "Body",
        priorSent: prior,
        resendConfirmed: false,
        isPending: false,
      }),
    ).toBe(false);

    expect(
      canSendPriceAdjustmentEmail({
        subject: "Subject",
        body: "Body",
        priorSent: prior,
        resendConfirmed: true,
        isPending: false,
      }),
    ).toBe(true);
  });
});

describe("FabHotelsPriceAdjustmentDialog markup & resend gate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("initial send: renders no resend warning or checkbox and enables Send Price Adjustment Email", () => {
    const html = renderDialogHtml([]);
    expect(html).not.toMatch(/already sent on/i);
    expect(html).not.toContain('type="checkbox"');
    expect(html).toContain("Send Price Adjustment Email");
    expect(html).not.toContain("Resend Price Adjustment Email");
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>.*Send Price Adjustment Email/);
  });

  it("subsequent resend: renders amber alert, checkbox, and disabled Resend Price Adjustment Email button", () => {
    const html = renderDialogHtml([
      {
        action: "fabhotels_price_adjustment_email",
        created_at: "2026-12-22T10:00:00Z",
        metadata: { to: "inventory@fabhotels.com" },
      },
    ]);
    expect(html).toContain("A price adjustment email was already sent on");
    expect(html).toContain("to inventory@fabhotels.com");
    expect(html).toContain('type="checkbox"');
    expect(html).toContain("Resend Price Adjustment Email");
    expect(html).toMatch(/disabled=""[^>]*>.*Resend Price Adjustment Email/);
  });
});
