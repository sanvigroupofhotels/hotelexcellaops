import { createFileRoute, Outlet, redirect, useLocation, useNavigate } from "@tanstack/react-router";
import { createIsomorphicFn } from "@tanstack/react-start";
import { buildBookingEngineRedirectSearch } from "@/lib/booking-engine-catalog";
import { isBookingHost, isFoodMenuHost } from "@/lib/property-domain";
import { useAuth } from "@/lib/auth";
import { AppSidebar } from "@/components/app-sidebar";
import { Loader2 } from "lucide-react";
import { Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { lazyWithRetry } from "@/lib/lazy-retry";
import { usePushNotifications } from "@/hooks/use-push-notifications";
import { useUserRole } from "@/hooks/use-role";
import { isHousekeepingAllowedPath } from "@/lib/access-policy";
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

function RedirectOnce({ to, replace = true }: { to: "/login" | "/kitchen" | "/housekeeping"; replace?: boolean }) {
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

function HousekeepingRouteGuard({ children }: { children: ReactNode }) {
  const location = useLocation();
  if (!isHousekeepingAllowedPath(location.pathname)) {
    return <RedirectOnce to="/housekeeping" replace />;
  }
  return <>{children}</>;
}

const requestHostname = createIsomorphicFn()
  .server(async () => {
    const { getRequestUrl } = await import("@tanstack/react-start/server");
    return getRequestUrl().hostname;
  })
  .client(async () => window.location.hostname);

export const Route = createFileRoute("/_authenticated")({
  beforeLoad: async ({ location }) => {
    if (location.pathname !== "/" && location.pathname !== "") return;
    const hostname = await requestHostname().catch(() => "");
    if (isBookingHost(hostname)) {
      const search = buildBookingEngineRedirectSearch((location.search ?? {}) as Record<string, unknown>);
      throw redirect({ to: "/whatsapp-booking", search: search as any, replace: true });
    }
    if (isFoodMenuHost(hostname)) {
      const raw = (location.search ?? {}) as Record<string, unknown>;
      const search: Record<string, string> = {};
      for (const k of ["property", "room", "rooms", "ref", "name", "mobile", "source", "token"]) {
        if (typeof raw[k] === "string" && raw[k].trim()) search[k] = raw[k].trim();
      }
      throw redirect({ to: "/order-food", search: search as any, replace: true });
    }
  },
  component: AuthenticatedLayout,
});

function AuthenticatedLayout() {
  const { user, loading } = useAuth();
  const { role, isLoading: roleLoading } = useUserRole();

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
  if (!roleLoading && role === "housekeeping") {
    return <HousekeepingRouteGuard>{layout}</HousekeepingRouteGuard>;
  }

  return layout;
}
