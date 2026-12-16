import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  user: null as { id: string; email: string } | null,
  insertedRows: [] as any[],
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getUser: async () => ({ data: { user: state.user }, error: null }),
    },
    from: () => ({
      insert: async (row: any) => {
        state.insertedRows.push(row);
        return { error: null };
      },
    }),
  },
}));

import { emitNotification } from "@/lib/notification-engine";
import { isNotificationVisibleToUser } from "@/lib/notifications-api";

describe("Super Admin notification isolation", () => {
  beforeEach(() => {
    state.user = null;
    state.insertedRows.length = 0;
  });

  it("scopes notifications emitted by Super Admin (shobhan.india@gmail.com) strictly to Super Admin", async () => {
    state.user = { id: "sa-uuid-1", email: "shobhan.india@gmail.com" };

    await emitNotification({
      type: "booking_created",
      title: "New Booking Created",
      body: "Test",
      audience_role: "operations",
      propertyId: "hotel-excella",
    });

    expect(state.insertedRows).toHaveLength(1);
    expect(state.insertedRows[0].audience_role).toBe("super_admin");
    expect(state.insertedRows[0].user_id).toBe("sa-uuid-1");
    expect(state.insertedRows[0].metadata.super_admin_only).toBe(true);
  });

  it("keeps normal operations audience for non-Super-Admin users", async () => {
    state.user = { id: "staff-uuid-2", email: "dileep@hotelexcella.in" };

    await emitNotification({
      type: "booking_created",
      title: "New Booking Created",
      body: "Test",
      audience_role: "operations",
      propertyId: "hotel-excella",
    });

    expect(state.insertedRows).toHaveLength(1);
    expect(state.insertedRows[0].audience_role).toBe("operations");
    expect(state.insertedRows[0].user_id).toBeNull();
    expect(state.insertedRows[0].metadata.super_admin_only).toBeUndefined();
  });

  it("hides super_admin_only notifications from all other users while showing them to Super Admin", () => {
    const saNotif = {
      audience_role: "super_admin",
      user_id: "sa-uuid-1",
      metadata: { super_admin_only: true },
    };
    expect(isNotificationVisibleToUser(saNotif, "shobhan.india@gmail.com", "sa-uuid-1")).toBe(true);
    expect(isNotificationVisibleToUser(saNotif, "dileep@hotelexcella.in", "staff-uuid-2")).toBe(false);
    expect(isNotificationVisibleToUser(saNotif, "reception@hotelexcella.in", "rec-uuid-3")).toBe(false);

    const normalNotif = {
      audience_role: "operations",
      user_id: null,
      metadata: {},
    };
    expect(isNotificationVisibleToUser(normalNotif, "dileep@hotelexcella.in", "staff-uuid-2")).toBe(true);
  });
});
