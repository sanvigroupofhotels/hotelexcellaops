import { createFileRoute } from "@tanstack/react-router";
import { Topbar } from "@/components/topbar";
import { PermissionGate } from "@/components/permission-gate";
import { BulkMobileRequestPanel } from "@/components/bookings/bulk-mobile-request-panel";

export const Route = createFileRoute("/_authenticated/utilities/fabhotels-mobile-requests")({
  head: () => ({
    meta: [
      { title: "FabHotels Mobile Requests — HEOS" },
      {
        name: "description",
        content: "Send one combined email to FabHotels requesting guest mobile numbers for upcoming pre-check-in bookings.",
      },
    ],
  }),
  component: () => (
    <PermissionGate permission="bookings.edit" redirectTo="/house-view">
      <FabHotelsBulkMobileRequestsPage />
    </PermissionGate>
  ),
});

function FabHotelsBulkMobileRequestsPage() {
  return (
    <>
      <Topbar
        title="FabHotels Mobile Requests"
        subtitle="Request guest mobile numbers in bulk for upcoming pre-check-in bookings"
      />
      <div className="px-4 md:px-8 py-6 md:py-8 max-w-4xl">
        <BulkMobileRequestPanel />
      </div>
    </>
  );
}
