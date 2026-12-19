import { createFileRoute } from "@tanstack/react-router";
import { handleOtaEmailSyncRequest } from "@/lib/ota-email-sync-runner";

// Legacy alias kept until pg_cron is updated to /api/public/ota-email-sync
export const Route = createFileRoute("/api/public/hotelzify-poll")({
  server: {
    handlers: {
      POST: async ({ request }) => handleOtaEmailSyncRequest(request),
    },
  },
});
