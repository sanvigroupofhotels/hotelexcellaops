import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { handleVoiceInboundWebhook } from "@/lib/voice-inbound-server";

// Opt-in database-backed integration test for real PostgreSQL UNIQUE(provider_key, provider_event_id) concurrency.
const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;

describe.skipIf(!url || !key)("Voice AI database-backed concurrent webhook idempotency", () => {
  it("processes exactly one webhook event when two identical requests arrive simultaneously", async () => {
    if (!url || !key) throw new Error("Missing Supabase test environment");
    const db = createClient(url, key, { auth: { persistSession: false } });
    const eventId = `test-concurrent-evt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const callId = `test-concurrent-call-${Date.now()}`;

    try {
      const payload = {
        provider_key: "exotel",
        provider_event_id: eventId,
        provider_call_id: callId,
        To: "+910000000000", // unmapped test DID — avoids mutating real voice_calls
        From: "+919876543210",
      };

      const [r1, r2] = await Promise.all([
        handleVoiceInboundWebhook(payload, db),
        handleVoiceInboundWebhook(payload, db),
      ]);

      const responses = [r1, r2];
      const deduplicated = responses.filter((r) => r.body.deduplicated === true);
      const processed = responses.filter((r) => !r.body.deduplicated);

      expect(deduplicated).toHaveLength(1);
      expect(processed).toHaveLength(1);

      const { data: rows, error } = await db
        .from("voice_webhook_events")
        .select("id,provider_key,provider_event_id")
        .eq("provider_key", "exotel")
        .eq("provider_event_id", eventId);

      expect(error).toBeNull();
      expect(rows).toHaveLength(1);
    } finally {
      await db
        .from("voice_webhook_events")
        .delete()
        .eq("provider_key", "exotel")
        .eq("provider_event_id", eventId);
    }
  }, 30000);
});
