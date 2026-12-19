import { createFileRoute } from "@tanstack/react-router";
import { handleOtaEmailSyncRequest } from "@/lib/ota-email-sync-runner";

export const Route = createFileRoute("/api/public/ota-email-sync")({
  server: {
    handlers: {
      POST: async ({ request }) => handleOtaEmailSyncRequest(request),
    },
  },
});
