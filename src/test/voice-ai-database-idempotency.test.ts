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

  it("enforces atomic max 5 booking verification attempts across 8 simultaneous RPC calls", async () => {
    if (!url || !key) throw new Error("Missing Supabase test environment");
    const db = createClient(url, key, { auth: { persistSession: false } });
    const { data: agent } = await db
      .from("voice_agents")
      .select("id,property_id")
      .limit(1)
      .maybeSingle();
    if (!agent) return;

    const { data: callRow, error: callErr } = await db
      .from("voice_calls")
      .insert({
        property_id: agent.property_id,
        agent_id: agent.id,
        provider_key: "exotel",
        provider_call_id: `test-rl-call-${Date.now()}`,
        direction: "inbound",
        status: "in_progress",
      })
      .select("id,property_id")
      .single();
    if (callErr || !callRow) throw callErr ?? new Error("Could not create test call fixture");

    try {
      const results = await Promise.all(
        Array.from({ length: 8 }, () =>
          db.rpc("consume_voice_booking_verification_attempt", {
            p_call_id: callRow.id,
            p_property_id: callRow.property_id,
            p_window_minutes: 15,
            p_max_attempts: 5,
          }),
        ),
      );

      for (const r of results) expect(r.error).toBeNull();
      const allowed = results.filter((r) => (r.data as any)?.allowed === true);
      const blocked = results.filter((r) => (r.data as any)?.allowed === false);
      expect(allowed).toHaveLength(5);
      expect(blocked).toHaveLength(3);
    } finally {
      await db.from("voice_actions").delete().eq("call_id", callRow.id);
      await db.from("voice_calls").delete().eq("id", callRow.id);
    }
  }, 30000);
});
