import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const mockDb = vi.hoisted(() => {
  const insertedNotifications: any[] = [];
  const recordedQueries: Array<{ table: string; op: string; filters: Array<[string, unknown]> }> = [];
  let rows: any[] = [];

  const buildChain = (table: string) => {
    const filters: Array<[string, unknown]> = [];
    let op = "select";
    let statusFilter: { eq?: string; neq?: string } = {};
    const chain: any = {
      select: () => { op = "select"; return chain; },
      insert: (row: any) => {
        op = "insert";
        if (table === "notifications") insertedNotifications.push(row);
        return Promise.resolve({ data: row, error: null });
      },
      update: () => { op = "update"; return chain; },
      eq: (col: string, val: unknown) => {
        filters.push([col, val]);
        if (col === "status") statusFilter.eq = String(val);
        return chain;
      },
      neq: (col: string, val: unknown) => {
        filters.push([`${col}!`, val]);
        if (col === "status") statusFilter.neq = String(val);
        return chain;
      },
      in: () => chain,
      or: () => chain,
      order: () => chain,
      limit: () => chain,
      maybeSingle: async () => ({ data: null, error: null }),
      then: (resolveFn: (value: any) => void) => {
        recordedQueries.push({ table, op, filters: [...filters] });
        const propFilter = filters.find(([col]) => col === "property_id")?.[1];
        const filtered = rows.filter((r) => {
          if (propFilter && r.property_id !== propFilter) return false;
          if (statusFilter.eq && r.status !== statusFilter.eq) return false;
          if (statusFilter.neq && r.status === statusFilter.neq) return false;
          return true;
        });
        return Promise.resolve({
          data: filtered,
          count: filtered.length,
          error: null,
        }).then(resolveFn);
      },
    };
    return chain;
  };

  return {
    insertedNotifications,
    recordedQueries,
    setRows: (next: any[]) => { rows = next; },
    reset: () => {
      insertedNotifications.length = 0;
      recordedQueries.length = 0;
      rows = [];
    },
    client: {
      from: (table: string) => buildChain(table),
    },
  };
});

vi.mock("@/integrations/supabase/client", () => ({
  supabase: mockDb.client,
}));

import {
  emitNotification,
  emitBookingCreated,
  emitBookingCancelled,
  emitPaymentReceived,
  emitComplaintCreated,
  emitReviewReceived,
} from "@/lib/notification-engine";
import {
  listNotifications,
  unreadNotificationCount,
  listAllNotifications,
  markAllNotificationsRead,
  dismissAllVisibleNotifications,
} from "@/lib/notifications-api";
import {
  BookingPropertyGuard,
  resolveBookingPropertyAccess,
} from "@/components/booking-property-guard";

describe("Strict Multi-Property Data & Notification Segregation", () => {
  beforeEach(() => {
    mockDb.reset();
    mockDb.setRows([
      {
        id: "n-excella-1",
        type: "booking_created",
        title: "New Excella Booking",
        body: "Guest at Hotel Excella",
        status: "unread",
        priority: "normal",
        property_id: "hotel-excella",
        entity_type: "booking",
        entity_id: "bk-excella-1",
        entity_reference: "HEXB-1001",
        audience_role: "operations",
        user_id: null,
        metadata: { property_id: "hotel-excella" },
        read_at: null,
        created_at: "2026-12-08T10:00:00Z",
        updated_at: "2026-12-08T10:00:00Z",
      },
      {
        id: "n-sunrise-1",
        type: "booking_created",
        title: "New Sunrise Booking",
        body: "Guest at Hotel The Sunrise Inn",
        status: "unread",
        priority: "normal",
        property_id: "hotel-the-sunrise-inn",
        entity_type: "booking",
        entity_id: "bk-sunrise-1",
        entity_reference: "TSIB-2001",
        audience_role: "operations",
        user_id: null,
        metadata: { property_id: "hotel-the-sunrise-inn" },
        read_at: null,
        created_at: "2026-12-08T10:05:00Z",
        updated_at: "2026-12-08T10:05:00Z",
      },
    ]);
  });

  it("excludes Hotel Excella notifications when listing or counting for Hotel The Sunrise Inn", async () => {
    const sunriseList = await listNotifications(50, "hotel-the-sunrise-inn", mockDb.client as any);
    expect(sunriseList).toHaveLength(1);
    expect(sunriseList[0].id).toBe("n-sunrise-1");
    expect(sunriseList[0].property_id).toBe("hotel-the-sunrise-inn");

    const sunriseUnread = await unreadNotificationCount("hotel-the-sunrise-inn", mockDb.client as any);
    expect(sunriseUnread).toBe(1);

    const sunriseCenter = await listAllNotifications(
      { status: "active", propertyId: "hotel-the-sunrise-inn" },
      mockDb.client as any,
    );
    expect(sunriseCenter.map((n) => n.id)).toEqual(["n-sunrise-1"]);

    await markAllNotificationsRead("hotel-the-sunrise-inn", mockDb.client as any);
    await dismissAllVisibleNotifications("hotel-the-sunrise-inn", mockDb.client as any);

    const updateQueries = mockDb.recordedQueries.filter((q) => q.op === "update");
    expect(updateQueries).toHaveLength(2);
    for (const q of updateQueries) {
      expect(q.filters).toContainEqual(["property_id", "hotel-the-sunrise-inn"]);
    }
  });

  it("always stamps property_id on notifications emitted by notification-engine helpers", async () => {
    await emitNotification({
      type: "test",
      title: "Explicit prop",
      body: "Body",
      propertyId: "hotel-the-sunrise-inn",
    });
    await emitNotification({
      type: "test",
      title: "Metadata fallback",
      body: "Body",
      metadata: { property_id: "hotel-the-sunrise-inn" },
    });
    await emitNotification({
      type: "test",
      title: "Default fallback",
      body: "Body",
    });
    await emitBookingCreated({ id: "b1", property_id: "hotel-the-sunrise-inn", guest_name: "Asha" });
    await emitBookingCancelled({ id: "b2", property_id: "hotel-the-sunrise-inn", guest_name: "Ravi" });
    await emitPaymentReceived({
      payment_id: "p1",
      booking_id: "b1",
      property_id: "hotel-the-sunrise-inn",
      amount: 2500,
      payment_mode: "UPI",
      collected_by: "Desk",
    });
    await emitComplaintCreated({
      id: "c1",
      priority: "High",
      description: "AC cooling issue",
      property_id: "hotel-the-sunrise-inn",
    });
    await emitReviewReceived({
      booking_id: "b1",
      rating: 5,
      property_id: "hotel-the-sunrise-inn",
    });

    expect(mockDb.insertedNotifications.map((n) => n.property_id)).toEqual([
      "hotel-the-sunrise-inn",
      "hotel-the-sunrise-inn",
      "hotel-excella",
      "hotel-the-sunrise-inn",
      "hotel-the-sunrise-inn",
      "hotel-the-sunrise-inn",
      "hotel-the-sunrise-inn",
      "hotel-the-sunrise-inn",
    ]);
  });

  it("shows Property Mismatch screen (without leaking folio data) when an Admin opens an Excella booking while switched to Sunrise Inn", () => {
    const excellaBooking = {
      id: "bk-excella-1",
      booking_reference: "HEXB-1001",
      property_id: "hotel-excella",
    };

    const access = resolveBookingPropertyAccess({
      booking: excellaBooking,
      activePropertyId: "hotel-the-sunrise-inn",
      isAdminOrOwner: true,
    });

    expect(access).toEqual({
      allowed: false,
      reason: "property_mismatch",
      bookingPropertyId: "hotel-excella",
      bookingReference: "HEXB-1001",
    });

    if (access.allowed) throw new Error("expected property mismatch");
    const html = renderToStaticMarkup(
      createElement(BookingPropertyGuard, {
        access,
        activePropertyId: "hotel-the-sunrise-inn",
        propertyNamesById: {
          "hotel-excella": "Hotel Excella",
          "hotel-the-sunrise-inn": "Hotel The Sunrise Inn",
        },
        onSwitchProperty: vi.fn(),
      }),
    );

    expect(html).toContain("Property Mismatch");
    expect(html).toContain("Booking");
    expect(html).toContain("HEXB-1001");
    expect(html).toContain("belongs to");
    expect(html).toContain("Hotel Excella");
    expect(html).toContain("Hotel The Sunrise Inn");
    expect(html).toContain("Switch to Hotel Excella and view booking");

    // Once activePropertyId switches to hotel-excella, viewing is permitted.
    const matchedAccess = resolveBookingPropertyAccess({
      booking: excellaBooking,
      activePropertyId: "hotel-excella",
      isAdminOrOwner: true,
    });
    expect(matchedAccess).toEqual({ allowed: true });
  });

  it("shows Access Denied for non-admin Sunrise Inn staff attempting to open an Excella booking (loaded or withheld by RLS)", () => {
    const directMismatch = resolveBookingPropertyAccess({
      booking: {
        id: "bk-excella-1",
        booking_reference: "HEXB-1001",
        property_id: "hotel-excella",
      },
      activePropertyId: "hotel-the-sunrise-inn",
      isAdminOrOwner: false,
    });
    expect(directMismatch).toEqual({ allowed: false, reason: "access_denied" });

    // When Supabase RLS returns null for cross-property SELECT by non-admin staff:
    const rlsWithheld = resolveBookingPropertyAccess({
      booking: null,
      activePropertyId: "hotel-the-sunrise-inn",
      isAdminOrOwner: false,
    });
    expect(rlsWithheld).toEqual({ allowed: false, reason: "access_denied" });

    if (directMismatch.allowed) throw new Error("expected access denied");
    const html = renderToStaticMarkup(
      createElement(BookingPropertyGuard, {
        access: directMismatch,
        activePropertyId: "hotel-the-sunrise-inn",
      }),
    );

    expect(html).toContain("Access Denied");
    expect(html).toContain("You do not have permission to view bookings for this property.");
    expect(html).not.toContain("Switch to");
  });

  it("enforces strict non-null notification RLS in SQL 0034 and property scoping across UI/route sources", () => {
    const sql34 = readFileSync(
      resolve(process.cwd(), "drizzle/migrations/0034_strict_notification_property_segregation.sql"),
      "utf8",
    );
    const bellSrc = readFileSync(resolve(process.cwd(), "src/components/notification-bell.tsx"), "utf8");
    const centerSrc = readFileSync(resolve(process.cwd(), "src/routes/_authenticated/notifications.tsx"), "utf8");
    const detailSrc = readFileSync(resolve(process.cwd(), "src/routes/_authenticated/bookings_.$id.tsx"), "utf8");
    const editSrc = readFileSync(resolve(process.cwd(), "src/routes/_authenticated/bookings_.$id_.edit.tsx"), "utf8");

    expect(sql34).toContain("ALTER COLUMN property_id SET NOT NULL");
    expect(sql34).toContain("AS RESTRICTIVE");
    expect(sql34).toContain("property_id = public.current_assigned_property_id()");
    expect(sql34).not.toContain("property_id IS NULL OR public.has_property_access");
    expect(sql34).toContain("notify_lead_abandoned");
    expect(sql34).toContain("process_ota_cancellation");

    expect(bellSrc).toContain('["notifications", "unread-count", activePropertyId]');
    expect(bellSrc).toContain('["notifications", "list", activePropertyId]');
    expect(bellSrc).toContain("listNotifications(50, activePropertyId)");

    expect(centerSrc).toContain('["notifications", "center", activePropertyId');
    expect(centerSrc).toContain("propertyId: activePropertyId");

    expect(detailSrc).toContain("useActivePropertyId");
    expect(detailSrc).toContain("BookingPropertyGuard");
    expect(detailSrc).toContain("!propertyMismatch");

    expect(editSrc).toContain("useActivePropertyId");
    expect(editSrc).toContain("BookingPropertyGuard");
  });
});
