export interface CashRowNavigateTarget {
  to: "/bookings/$id";
  params: { id: string };
}

export function getCashRowNavigationProps(
  bookingId: string | null | undefined,
  navigate: (opts: CashRowNavigateTarget) => void,
) {
  const cleanId = typeof bookingId === "string" ? bookingId.trim() : "";
  if (!cleanId) {
    return {};
  }

  const openBooking = () => {
    navigate({ to: "/bookings/$id", params: { id: cleanId } });
  };

  return {
    role: "link" as const,
    tabIndex: 0,
    title: "Open booking",
    onClick: openBooking,
    onKeyDown: (e: { key: string; preventDefault: () => void }) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openBooking();
      }
    },
  };
}
