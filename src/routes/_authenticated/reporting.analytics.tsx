import { createFileRoute, Navigate } from "@tanstack/react-router";
import { PermissionGate } from "@/components/permission-gate";

/**
 * Legacy route — redirects to the renamed CRM Analytics page so existing
 * bookmarks keep working.
 */
export const Route = createFileRoute("/_authenticated/reporting/analytics")({
  component: () => (
    <PermissionGate permission="reporting.analytics.view">
      <Navigate to="/reporting/crm-analytics" replace />
    </PermissionGate>
  ),
});
