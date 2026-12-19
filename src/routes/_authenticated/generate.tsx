import { createFileRoute, Navigate } from "@tanstack/react-router";
import { PermissionGate } from "@/components/permission-gate";

/** Legacy quote-generation surface — replaced by direct Booking flow. */
export const Route = createFileRoute("/_authenticated/generate")({
  component: () => (
    <PermissionGate anyOf={["quotes.create", "bookings.create"]} redirectTo="/house-view">
      <Navigate to="/bookings/new" replace />
    </PermissionGate>
  ),
});
