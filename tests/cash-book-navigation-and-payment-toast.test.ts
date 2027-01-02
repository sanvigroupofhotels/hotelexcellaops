import { describe, expect, it, vi } from "vitest";
import { getCashRowNavigationProps } from "@/lib/cash-book-navigation";
import { classifyRealtimeNotificationToast } from "@/lib/notifications-api";

describe("Cash Book Row Navigation & Payment Realtime Toast", () => {
  it("navigates to /bookings/$id on click and Enter/Space for booking-linked cash rows", () => {
    const navigate = vi.fn();
    const props = getCashRowNavigationProps("bk-123", navigate);

    expect(props.tabIndex).toBe(0);
    expect(props.title).toBe("Open booking");
    expect(typeof props.onClick).toBe("function");
    expect(typeof props.onKeyDown).toBe("function");

    props.onClick?.();
    expect(navigate).toHaveBeenCalledWith({
      to: "/bookings/$id",
      params: { id: "bk-123" },
    });

    const preventDefault = vi.fn();
    props.onKeyDown?.({ key: "Enter", preventDefault });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledTimes(2);

    props.onKeyDown?.({ key: " ", preventDefault });
    expect(preventDefault).toHaveBeenCalledTimes(2);
    expect(navigate).toHaveBeenCalledTimes(3);

    props.onKeyDown?.({ key: "Escape", preventDefault });
    expect(navigate).toHaveBeenCalledTimes(3);
  });

  it("returns empty props for unlinked cash rows (no click or tabIndex)", () => {
    const navigate = vi.fn();
    expect(getCashRowNavigationProps(null, navigate)).toEqual({});
    expect(getCashRowNavigationProps(undefined, navigate)).toEqual({});
    expect(getCashRowNavigationProps("   ", navigate)).toEqual({});
    expect(navigate).not.toHaveBeenCalled();
  });

  it("shows live toast without chime for payment_received and with chime for food_order", () => {
    const payToast = classifyRealtimeNotificationToast(
      {
        type: "payment_received",
        entity_type: "booking",
        property_id: "hotel-excella",
        title: "Payment Recorded",
        body: "₹2500 · Cash · by Shobhan",
      },
      "hotel-excella",
      false,
    );
    expect(payToast).toEqual({
      kind: "payment_received",
      title: "Payment Recorded",
      description: "₹2500 · Cash · by Shobhan",
      playChime: false,
    });

    const foodToast = classifyRealtimeNotificationToast(
      {
        type: "food_order_placed",
        entity_type: "food_order",
        property_id: "hotel-excella",
        title: "New Food Order Received",
        body: "Room 104",
      },
      "hotel-excella",
      false,
    );
    expect(foodToast).toEqual({
      kind: "food_order",
      title: "New Food Order Received",
      description: "Room 104",
      playChime: true,
    });
  });

  it("suppresses realtime toast for mismatched property or housekeeping users", () => {
    expect(
      classifyRealtimeNotificationToast(
        {
          type: "payment_received",
          property_id: "hotel-the-sunrise-inn",
          title: "Payment Recorded",
        },
        "hotel-excella",
        false,
      ),
    ).toBeNull();

    expect(
      classifyRealtimeNotificationToast(
        {
          type: "payment_received",
          property_id: "hotel-excella",
          title: "Payment Recorded",
        },
        "hotel-excella",
        true,
      ),
    ).toBeNull();
  });
});
