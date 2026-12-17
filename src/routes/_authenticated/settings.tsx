import { createFileRoute, Navigate, Outlet } from "@tanstack/react-router";
import { Loader2 } from "lucide-react";
import { Topbar } from "@/components/topbar";
import { useUserRole } from "@/hooks/use-role";

export const Route = createFileRoute("/_authenticated/settings")({ component: SettingsLayout });

/**
 * Settings is a sidebar-driven layout. The expandable sidebar group already
 * exposes each sub-page (General, Operations, Branding, Documents Retention,
 * Integrations) as an independent route — there is no horizontal tab strip
 * here on purpose. One Settings navigation model across the PMS.
 *
 * Reception (`fo_staff`) can enter Settings to manage device Push Notifications
 * under `/settings/general`; all other sub-pages are guarded individually by AdminOnly.
 */
function SettingsLayout() {
  const { isAdmin, isFoStaff, isLoading } = useUserRole();
  if (isLoading) {
    return <div className="p-20 flex justify-center"><Loader2 className="h-6 w-6 animate-spin text-gold" /></div>;
  }
  if (!isAdmin && !isFoStaff) {
    return <Navigate to="/house-view" />;
  }
  return (
    <>
      <Topbar
        title="Settings"
        subtitle={
          isAdmin
            ? "Configure your hotel, operations, branding, retention, integrations and recycle bin"
            : "Notification and device alert settings"
        }
      />
      <div className="px-4 md:px-6 py-5 md:py-8 max-w-[1100px]">
        <Outlet />
      </div>
    </>
  );
}
