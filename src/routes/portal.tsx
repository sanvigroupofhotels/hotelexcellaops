/**
 * /portal layout — host-routed for guest.hotelexcella.in.
 * Pathless wrapper so /portal (landing) and /portal/$token (existing) coexist.
 */
import { createFileRoute, Outlet } from "@tanstack/react-router";

export const Route = createFileRoute("/portal")({
  validateSearch: (search: Record<string, unknown>): {
    roomToken?: string;
    room?: string;
    property?: string;
  } => ({
    ...(typeof search.roomToken === "string" ? { roomToken: search.roomToken } : {}),
    ...(typeof search.room === "string" ? { room: search.room } : {}),
    ...(typeof search.property === "string" ? { property: search.property } : {}),
  }),
  component: () => <Outlet />,
});
