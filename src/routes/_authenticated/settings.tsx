import { createFileRoute, Outlet, useLocation } from "@tanstack/react-router";
import { Topbar } from "@/components/topbar";
import { AdminOnly } from "@/components/admin-only";
import { useUserRole } from "@/hooks/use-role";

export const Route = createFileRoute("/_authenticated/settings")({ component: SettingsLayout });

/**
 * Settings is a sidebar-driven layout. Non-admin front-desk staff (fo_staff /
 * reception) may access `/settings/general` for Push Notifications on their
 * device; every other settings sub-route remains guarded by `<AdminOnly>`.
 */
function SettingsLayout() {
  const { isAdmin, isFoStaff, isLoading } = useUserRole();
  const pathname = useLocation({ select: (s) => s.pathname });
  if (isLoading) return null;

  const allowFoStaff = isFoStaff && pathname === "/settings/general";
  if (!isAdmin && !allowFoStaff) {
    return <AdminOnly>{null}</AdminOnly>;
  }

  return (
    <>
      <Topbar
        title="Settings"
        subtitle={
          isAdmin
            ? "Configure your hotel, operations, branding, retention, integrations and recycle bin"
            : "Configure push notifications on this device"
        }
      />
      <div className="px-4 md:px-6 py-5 md:py-8 max-w-[1100px]">
        <Outlet />
      </div>
    </>
  );
}
