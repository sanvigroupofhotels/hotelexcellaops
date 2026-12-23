import { describe, expect, it, vi, beforeEach } from "vitest";

const updateEqMock = vi.fn();
const updateMock = vi.fn(() => ({ eq: updateEqMock }));
const fromMock = vi.fn((_table: string) => ({ update: updateMock }));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => fromMock(table),
  },
}));
vi.mock("@/lib/booking-items-api", () => ({ listBookingItems: vi.fn().mockResolvedValue([]) }));
vi.mock("@/lib/expected-time-charges", () => ({ syncExpectedTimes: vi.fn().mockResolvedValue({}) }));

import {
  applyEarlyLateCheckDecision,
  buildEarlyLateApprovalTicketDescription,
  parseEarlyLateApprovalTicket,
} from "./early-late-approval";

describe("early-late-approval", () => {
  beforeEach(() => {
    updateEqMock.mockReset().mockResolvedValue({ error: null });
    updateMock.mockClear();
    fromMock.mockClear();
  });

  it("uses valid complaint_status enum 'Resolved' when declining a request", async () => {
    const built = buildEarlyLateApprovalTicketDescription({
      kind: "early_check_in",
      bookingId: "b-1",
      bookingReference: "HEXB-1001",
      guestName: "Ravi",
      roomNumber: "201",
      expectedIso: "2026-12-24T04:00:00.000Z",
      standardFee: 1000,
    });
    const parsed = parseEarlyLateApprovalTicket(built.description);
    expect(parsed?.roomNumber).toBe("201");

    await applyEarlyLateCheckDecision({
      ticketId: "t-1",
      meta: parsed!,
      decision: "decline",
      declineReason: "Room not ready",
      actorName: "Front Office",
    });

    expect(fromMock).toHaveBeenCalledWith("complaints");
    expect(updateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "Resolved",
        resolution_notes: "Declined by Front Office: Room not ready",
        resolved_by_name: "Front Office",
      }),
    );
    expect(updateEqMock).toHaveBeenCalledWith("id", "t-1");
  });
});
