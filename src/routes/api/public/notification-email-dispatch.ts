/**
 * Notification Email Dispatcher
 *
 * Fired by the `notifications_dispatch_email_trg` trigger after every new
 * row in `public.notifications`. Sends an email to the operator inbox(es)
 * configured in `app_settings` (`notification_email_recipients` scoped by property).
 *
 * For Hotel Excella (`hotel-excella`), prefers the connected Gmail gateway
 * (`LOVABLE_API_KEY` + `GOOGLE_MAIL_API_KEY`) unless an explicit custom Resend
 * sender is configured via `notification_email_from`. Secondary properties
 * require their own explicit `notification_email_from` and use Resend.
 *
 * Email is ADDITIVE — failures here NEVER block in-app or push delivery.
 */
import { createFileRoute } from "@tanstack/react-router";
import { handleNotificationEmailDispatch } from "@/lib/notification-email-dispatch-server";

export const Route = createFileRoute("/api/public/notification-email-dispatch")({
  server: {
    handlers: {
      POST: async ({ request }) => handleNotificationEmailDispatch(request),
    },
  },
});
