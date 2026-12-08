import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ rpc: vi.fn().mockResolvedValue({ data: "activity-id", error: null }) }));
vi.mock("@/lib/db", () => ({ db: () => ({ rpc: mocks.rpc }) }));
vi.mock("@/context/property-context", () => ({
  getRawActivePropertyIdSnapshot: () => "hotel-the-sunrise-inn",
  resolveConcretePropertyId: (id: string) => id,
}));
import { logActivity } from "@/lib/activity-log";

describe("legacy activity RPC hotel scoping", () => {
  beforeEach(() => mocks.rpc.mockClear());

  it("logs Sunrise text identity without sending it to the UUID argument", async () => {
    await logActivity({ page: "Night Audit", action: "night_audit_completed", metadata: { totals: 2000 } });
    expect(mocks.rpc).toHaveBeenCalledWith("log_activity", expect.objectContaining({
      p_property_id: null,
      p_metadata: { totals: 2000, property_id: "hotel-the-sunrise-inn" },
    }));
  });

  it("preserves an explicit booking hotel in group administration instead of the active hotel", async () => {
    await logActivity({ page: "Bookings", action: "booking_updated", property_id: "hotel-excella", metadata: { property_id: "hotel-the-sunrise-inn" } });
    expect(mocks.rpc).toHaveBeenCalledWith("log_activity", expect.objectContaining({
      p_property_id: null,
      p_metadata: { property_id: "hotel-excella" },
    }));
  });
});