import { createFileRoute, Outlet, Navigate, useLocation } from "@tanstack/react-router";
import { useAuth } from "@/lib/auth";
import { AppSidebar } from "@/components/app-sidebar";
import { Loader2 } from "lucide-react";
import { CopilotDrawer } from "@/components/copilot/copilot-drawer";
import { WhatsAppPitchDialog } from "@/components/whatsapp-pitch";
import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { usePushNotifications } from "@/hooks/use-push-notifications";
import { useUserRole } from "@/hooks/use-role";
import { canAccessFrontdeskData } from "@/lib/access-policy";
import { PropertyProvider } from "@/context/property-context";

export const Route = createFileRoute("/_authenticated")({
  component: AuthenticatedLayout,
});

function AuthenticatedLayout() {
  const { user, loading } = useAuth();
  const { role, isLoading: roleLoading } = useUserRole();
  const location = useLocation();
  // Auto-refresh push subscription on every authenticated mount. If permission
  // is not yet granted, this is a no-op — users opt in from Settings.
  usePushNotifications({ autoRegister: true });
  const queryClient = useQueryClient();
  // Stay sweep runs only once signed in, so the login screen never waits on it.
  useEffect(() => {
    if (!user || !canAccessFrontdeskData([role]) || (window as any).__excella_swept) return;
    (window as any).__excella_swept = true;
    supabase.rpc("sweep_stay_completed" as any).then(() => queryClient.invalidateQueries({ queryKey: ["bookings"] }));
  }, [user, role, queryClient]);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <Loader2 className="h-6 w-6 animate-spin text-gold" />
      </div>
    );
  }
  if (!user) return <Navigate to="/login" />;
  if (!roleLoading && role === "kitchen") {
    const allowedKitchenPaths = ["/kitchen", "/menu"];
    const onAllowedPath = allowedKitchenPaths.some(
      (p) => location.pathname === p || location.pathname.startsWith(`${p}/`),
    );
    if (!onAllowedPath) {
      return <Navigate to="/kitchen" replace />;
    }
  }

  return (
    <PropertyProvider>
      <div className="min-h-screen bg-background grain">
        <AppSidebar />
        <main className="md:pl-64 min-h-screen">
          <Outlet />
        </main>
        {role !== "kitchen" && role !== "housekeeping" && (
          <>
            <CopilotDrawer />
            <WhatsAppPitchDialog />
          </>
        )}
      </div>
    </PropertyProvider>
  );
}
