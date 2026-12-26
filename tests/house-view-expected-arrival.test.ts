import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  arrivalIsoToISTTimeInput,
  buildISTExpectedArrivalIso,
  formatShortArrivalTimeIST,
  isExpectedArrivalEligible,
} from "@/lib/utils";
import { BookingChip, BookingPopover } from "../src/routes/_authenticated/house-view";

vi.mock("@tanstack/react-router", async () => {
  const actual = await vi.importActual<any>("@tanstack/react-router");
  return {
    ...actual,
    Link: ({ children, ...props }: any) => createElement("a", props, children),
    useNavigate: () => vi.fn(),
  };
});

describe("House View Expected Arrival chip & popover inline edit", () => {
  it("formats expected_arrival_at as short 12-hour IST time with '-' fallback and handles midnight/noon", () => {
    expect(formatShortArrivalTimeIST(null)).toBe("-");
    expect(formatShortArrivalTimeIST("")).toBe("-");
    expect(formatShortArrivalTimeIST("not-a-date")).toBe("-");

    // 20:30 IST = 15:00 UTC
    const iso830pm = buildISTExpectedArrivalIso("2026-12-26", "20:30");
    expect(iso830pm).toBe("2026-12-26T15:00:00.000Z");
    expect(arrivalIsoToISTTimeInput(iso830pm)).toBe("20:30");
    expect(formatShortArrivalTimeIST(iso830pm).toLowerCase()).toBe("8:30 pm");

    // 00:05 IST (midnight)
    const isoMidnight = buildISTExpectedArrivalIso("2026-12-26", "00:05");
    expect(arrivalIsoToISTTimeInput(isoMidnight)).toBe("00:05");
    expect(formatShortArrivalTimeIST(isoMidnight).toLowerCase()).toBe("12:05 am");

    // 12:00 IST (noon)
    const isoNoon = buildISTExpectedArrivalIso("2026-12-26", "12:00");
    expect(arrivalIsoToISTTimeInput(isoNoon)).toBe("12:00");
    expect(formatShortArrivalTimeIST(isoNoon).toLowerCase()).toBe("12:00 pm");
  });

  it("enforces eligibility only for upcoming/not-yet-checked-in stays", () => {
    for (const status of ["Confirmed", "Advance Paid", "Full Paid", "Pending", "Draft"]) {
      expect(isExpectedArrivalEligible(status)).toBe(true);
    }
    for (const status of ["Checked-In", "Checked-Out", "Stay Completed", "Cancelled", "No-Show", "", null, undefined]) {
      expect(isExpectedArrivalEligible(status)).toBe(false);
    }
  });

  it("renders short arrival time or '-' top-left on eligible BookingChips and omits on Checked-In/terminal stays", () => {
    const baseProps = {
      roomId: "r-101",
      span: 1,
      cellW: 100,
      hasBreakfast: false,
      hasPet: false,
      balanceDue: 0,
      moveEligible: true,
      moveReason: "",
      isMobile: false,
      highlight: false,
      continuesLeft: false,
      continuesRight: false,
      origCheckIn: "2026-12-26",
      origCheckOut: "2026-12-27",
      onSelect: vi.fn(),
      onLongPress: vi.fn(),
      onDragStartAvail: vi.fn(() => "{}"),
      onDragEnd: vi.fn(),
    };

    const withTimeHtml = renderToStaticMarkup(
      createElement(BookingChip, {
        ...baseProps,
        b: {
          id: "b-1",
          guest_name: "Ravi Kumar",
          status: "Confirmed",
          expected_arrival_at: "2026-12-26T15:00:00.000Z",
        },
      }),
    );
    expect(withTimeHtml).toContain('data-testid="chip-expected-arrival"');
    expect(withTimeHtml.toLowerCase()).toContain("8:30 pm");

    const missingTimeHtml = renderToStaticMarkup(
      createElement(BookingChip, {
        ...baseProps,
        b: {
          id: "b-2",
          guest_name: "Anita Rao",
          status: "Advance Paid",
          expected_arrival_at: null,
        },
      }),
    );
    expect(missingTimeHtml).toContain('data-testid="chip-expected-arrival"');
    expect(missingTimeHtml).toContain(">-<");
    expect(missingTimeHtml).toContain("Arrival: -");

    // Multi-room chip with effective _itemStatus = Checked-In must omit arrival time
    const checkedInItemHtml = renderToStaticMarkup(
      createElement(BookingChip, {
        ...baseProps,
        b: {
          id: "b-3",
          guest_name: "Suresh",
          status: "Confirmed",
          _itemStatus: "Checked-In",
          expected_arrival_at: "2026-12-26T15:00:00.000Z",
        },
      }),
    );
    expect(checkedInItemHtml).not.toContain('data-testid="chip-expected-arrival"');
  });

  it("renders Expected Arrival with '-' and Edit button in BookingPopover for upcoming stays, hides for Checked-In, and wires updateBooking + cache invalidation", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const upcomingHtml = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement(BookingPopover, {
          b: {
            id: "b-up",
            booking_reference: "HEXB-101",
            guest_name: "Ravi Kumar",
            status: "Confirmed",
            check_in: "2026-12-26",
            check_out: "2026-12-27",
            adults: 2,
            children: 0,
            amount: 3000,
            advance_paid: 0,
            expected_arrival_at: null,
          },
          onClose: vi.fn(),
          rooms: [{ id: "r-101", room_number: "101", room_type: "Oak Room" }],
          hasBreakfast: false,
          businessDate: "2026-12-26",
        }),
      ),
    );
    expect(upcomingHtml).toContain("Expected Arrival");
    expect(upcomingHtml).toContain(">-<");
    expect(upcomingHtml).toContain('aria-label="Edit expected arrival time"');

    const checkedInHtml = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement(BookingPopover, {
          b: {
            id: "b-ci",
            booking_reference: "HEXB-102",
            guest_name: "Suresh",
            status: "Checked-In",
            check_in: "2026-12-26",
            check_out: "2026-12-27",
            adults: 2,
            children: 0,
            amount: 3000,
            advance_paid: 3000,
            expected_arrival_at: "2026-12-26T15:00:00.000Z",
          },
          onClose: vi.fn(),
          rooms: [{ id: "r-102", room_number: "102", room_type: "Oak Room" }],
          hasBreakfast: false,
          businessDate: "2026-12-26",
        }),
      ),
    );
    expect(checkedInHtml).not.toContain("Expected Arrival");
    expect(checkedInHtml).not.toContain('aria-label="Edit expected arrival time"');

    const hvSrc = readFileSync(
      resolve(process.cwd(), "src/routes/_authenticated/house-view.tsx"),
      "utf8",
    );
    expect(hvSrc).toContain("await updateBooking(b.id, { expected_arrival_at: nextIso } as any);");
    expect(hvSrc).toContain('qc.invalidateQueries({ queryKey: ["bookings"] })');
    expect(hvSrc).toContain('qc.invalidateQueries({ queryKey: ["booking", b.id] })');
    expect(hvSrc).toContain('qc.invalidateQueries({ queryKey: ["booking-activities", b.id] })');
    expect(hvSrc).toContain('qc.invalidateQueries({ queryKey: ["house-view"] })');
    expect(hvSrc).toContain("logBookingActivity({");
    expect(hvSrc).toContain('source: "house_view_popover"');
    expect(hvSrc).toContain("saveExpectedArrival(null)");
    expect(hvSrc).toContain('toast.error(e?.message ?? "Failed to update expected arrival time")');
  });
});
