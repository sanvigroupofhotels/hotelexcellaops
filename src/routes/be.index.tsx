import { createFileRoute, redirect } from "@tanstack/react-router";
import { buildBookingEngineRedirectSearch } from "@/lib/booking-engine-catalog";

// Backward-compat: /be → /whatsapp-booking (preserving query params)
export const Route = createFileRoute("/be/")({
  beforeLoad: ({ location }) => {
    const search = buildBookingEngineRedirectSearch((location.search ?? {}) as Record<string, unknown>);
    throw redirect({ to: "/whatsapp-booking", search: search as any, replace: true, statusCode: 301 });
  },
});
