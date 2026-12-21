import { createFileRoute, redirect } from "@tanstack/react-router";
import { buildBookingEngineRedirectSearch } from "@/lib/booking-engine-catalog";

// Backward-compat: /be/* → /whatsapp-booking (except /be/confirmation/* → /booking-engine/confirmation/*)
export const Route = createFileRoute("/be/$")({
  beforeLoad: ({ params, location }) => {
    const splat = String((params as any)._splat ?? "");
    if (splat.startsWith("confirmation/")) {
      throw redirect({
        href: `/booking-engine/${splat}${location.searchStr ?? ""}`,
        replace: true,
        statusCode: 301,
      });
    }
    const search = buildBookingEngineRedirectSearch((location.search ?? {}) as Record<string, unknown>);
    throw redirect({ to: "/whatsapp-booking", search: search as any, replace: true, statusCode: 301 });
  },
});
