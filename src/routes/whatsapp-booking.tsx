import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/whatsapp-booking")({
  beforeLoad: ({ location }) => {
    throw redirect({
      to: "/booknow",
      search: location.search as any,
      replace: true,
      statusCode: 301,
    });
  },
});
