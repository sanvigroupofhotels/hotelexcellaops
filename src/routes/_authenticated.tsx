import { createFileRoute, Outlet, useLocation, useNavigate } from "@tanstack/react-router";
import { useAuth } from "@/lib/auth";
import { AppSidebar } from "@/components/app-sidebar";
import { Loader2 } from "lucide-react";
import { Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { lazyWithRetry } from "@/lib/lazy-retry";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { usePushNotifications } from "@/hooks/use-push-notifications";
import { useUserRole } from "@/hooks/use-role";
import { canAccessFrontdeskData } from "@/lib/access-policy";
import { PropertyProvider } from "@/context/property-context";

const CopilotDrawer = lazyWithRetry(() =>
  import("@/components/copilot/copilot-drawer").then((m) => ({ default: m.CopilotDrawer })),
);
const WhatsAppPitchDialog = lazyWithRetry(() =>
  import("@/components/whatsapp-pitch").then((m) => ({ default: m.WhatsAppPitchDialog })),
);

function DeferredPushRegistration() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const w = window as any;
    if (typeof w.requestIdleCallback === "function") {
      const id = w.requestIdleCallback(() => setReady(true), { timeout: 4000 });
      return () => w.cancelIdleCallback?.(id);
    }
    const timer = window.setTimeout(() => setReady(true), 3500);
    return () => window.clearTimeout(timer);
  }, []);
  return ready ? <PushAutoRegistrar /> : null;
}

function PushAutoRegistrar() {
  usePushNotifications({ autoRegister: true });
  return null;
}

function RedirectOnce({ to, replace = true }: { to: "/login" | "/kitchen"; replace?: boolean }) {
  const navigate = useNavigate();
  const firedRef = useRef<string | null>(null);
  useEffect(() => {
    if (firedRef.current === to) return;
    firedRef.current = to;
    void navigate({ to, replace });
  }, [navigate, to, replace]);
  return (
    <div className="min-h-screen flex items-center justify-center bg-background">
      <Loader2 className="h-6 w-6 animate-spin text-gold" />
    </div>
  );
}

const ALLOWED_KITCHEN_PATHS = ["/kitchen", "/menu"] as const;

function KitchenRouteGuard({ children }: { children: ReactNode }) {
  const location = useLocation();
  const onAllowedPath = ALLOWED_KITCHEN_PATHS.some(
    (p) => location.pathname === p || location.pathname.startsWith(`${p}/`),
  );
  if (!onAllowedPath) {
    return <RedirectOnce to="/kitchen" replace />;
  }
  return <>{children}</>;
}

export const Route = createFileRoute("/_authenticated")({
  component: AuthenticatedLayout,
});

function AuthenticatedLayout() {
  const { user, loading } = useAuth();
  const { role, isLoading: roleLoading } = useUserRole();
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
  if (!user) return <RedirectOnce to="/login" replace />;

  const layout = (
    <PropertyProvider>
      <div className="min-h-screen bg-background grain">
        <AppSidebar />
        <main className="md:pl-64 min-h-screen">
          <Outlet />
        </main>
        <DeferredPushRegistration />
        {role !== "kitchen" && role !== "housekeeping" && (
          <Suspense fallback={null}>
            <CopilotDrawer />
            <WhatsAppPitchDialog />
          </Suspense>
        )}
      </div>
    </PropertyProvider>
  );

  if (!roleLoading && role === "kitchen") {
    return <KitchenRouteGuard>{layout}</KitchenRouteGuard>;
  }

  return layout;
}
