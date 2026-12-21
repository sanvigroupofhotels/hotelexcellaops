import { createFileRoute, redirect } from "@tanstack/react-router";
import { buildBookingEngineRedirectSearch } from "@/lib/booking-engine-catalog";

export const Route = createFileRoute("/booking-engine/checkout")({
  beforeLoad: ({ location }) => {
    const search = buildBookingEngineRedirectSearch((location.search ?? {}) as Record<string, unknown>);
    throw redirect({ to: "/whatsapp-booking", search: search as any, replace: true, statusCode: 301 });
  },
});
