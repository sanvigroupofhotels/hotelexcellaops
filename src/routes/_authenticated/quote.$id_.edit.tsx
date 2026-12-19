import { createFileRoute, Navigate } from "@tanstack/react-router";
import { PermissionGate } from "@/components/permission-gate";

export const Route = createFileRoute("/_authenticated/quote/$id_/edit")({
  component: () => (
    <PermissionGate anyOf={["quotes.edit", "bookings.edit"]} redirectTo="/house-view">
      <Navigate to="/bookings" replace />
    </PermissionGate>
  ),
});
