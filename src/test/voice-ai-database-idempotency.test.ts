import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { assertIsolatedTestSupabaseEnv } from "@/test/helpers/test-db-preflight";
import { handleVoiceInboundWebhook } from "@/lib/voice-inbound-server";

// Opt-in database-backed integration tests.
// Requires RUN_VOICE_AI_DB_TESTS=1 plus explicit isolated test Supabase env vars.
const runDbTests = process.env.RUN_VOICE_AI_DB_TESTS === "1";

function getIsolatedTestDb() {
  const { url, serviceRoleKey } = assertIsolatedTestSupabaseEnv();
  return createClient(url, serviceRoleKey, { auth: { persistSession: false } });
}

describe.skipIf(!runDbTests)("Voice AI database-backed concurrent webhook idempotency", () => {
  it("processes exactly one webhook event when two identical requests arrive simultaneously", async () => {
    const db = getIsolatedTestDb();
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
    const db = getIsolatedTestDb();

    const suffix = `${Date.now()}${Math.floor(Math.random() * 1000).toString().padStart(3, "0")}`;
    let propertyId: string | null = null;
    let agentId: string | null = null;
    let configId: string | null = null;
    let numberId: string | null = null;
    let callId: string | null = null;

    try {
      const propId = `qa-voice-rl-${suffix}`;
      const { error: propErr } = await db
        .from("properties")
        .insert({ id: propId, name: `QA_VOICE_RL_${suffix}`, code: `QR${suffix.slice(-6)}` });
      if (propErr) throw propErr;
      propertyId = propId;
      const property = { id: propertyId };
      const { data: agent, error: agentErr } = await db
        .from("voice_agents")
        .insert({
          property_id: property.id,
          name: `Test RL Agent ${suffix}`,
          enabled: true,
          provider_key: "exotel",
        })
        .select("id")
        .single();
      if (agentErr || !agent) throw agentErr ?? new Error("Could not create voice_agents test fixture.");
      agentId = agent.id;

      const { data: config, error: cfgErr } = await db
        .from("voice_agent_configs")
        .insert({
          agent_id: agentId,
          property_id: property.id,
          version: 1,
        })
        .select("id")
        .single();
      if (cfgErr || !config) throw cfgErr ?? new Error("Could not create voice_agent_configs test fixture.");
      configId = config.id;

      const { data: number, error: numErr } = await db
        .from("voice_phone_numbers")
        .insert({
          property_id: property.id,
          agent_id: agentId,
          did_e164: `+91999${suffix.slice(-7)}`,
          provider_key: "exotel",
          active: false,
        })
        .select("id")
        .single();
      if (numErr || !number) throw numErr ?? new Error("Could not create voice_phone_numbers test fixture.");
      numberId = number.id;

      const { data: callRow, error: callErr } = await db
        .from("voice_calls")
        .insert({
          property_id: property.id,
          agent_id: agentId,
          config_id: configId,
          number_id: numberId,
          provider_key: "exotel",
          provider_call_id: `test-rl-call-${suffix}`,
          direction: "inbound",
          status: "in_progress",
        })
        .select("id,property_id")
        .single();
      if (callErr || !callRow) throw callErr ?? new Error("Could not create voice_calls test fixture.");
      callId = callRow.id;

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
      if (callId) {
        await db.from("voice_actions").delete().eq("call_id", callId);
        await db.from("voice_calls").delete().eq("id", callId);
      }
      if (numberId) await db.from("voice_phone_numbers").delete().eq("id", numberId);
      if (configId) await db.from("voice_agent_configs").delete().eq("id", configId);
      if (agentId) await db.from("voice_agents").delete().eq("id", agentId);
      if (propertyId) {
        await db.from("activity_log").delete().eq("property_key", propertyId);
        await db.from("properties").delete().eq("id", propertyId);
      }
    }
  }, 30000);

  it("enforces UNIQUE(idempotency_key) on voice_actions under simultaneous service-request claims", async () => {
    const db = getIsolatedTestDb();
    const suffix = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
    let userId: string | null = null;
    let propertyId: string | null = null;
    let roomId: string | null = null;
    let agentId: string | null = null;
    let configId: string | null = null;
    let numberId: string | null = null;
    let callId: string | null = null;

    try {
      const { data: createdUser, error: userErr } = await db.auth.admin.createUser({
        email: `qa_voice_db_${suffix}@example.test`,
        password: `QaVoice!_${suffix}_99`,
        email_confirm: true,
      });
      if (userErr || !createdUser?.user) throw userErr ?? new Error("Could not create synthetic auth user.");
      userId = createdUser.user.id;

      const propId = `qa-voice-${suffix}`;
      const { error: propErr } = await db
        .from("properties")
        .insert({ id: propId, name: `QA_VOICE_PROP_${suffix}`, code: `QV${suffix.slice(-6)}` });
      if (propErr) throw propErr;
      propertyId = propId;

      const { error: profErr } = await db
        .from("profiles")
        .upsert({ id: userId, assigned_property_id: propertyId });
      if (profErr) throw profErr;

      const { data: createdRoom, error: roomErr } = await db
        .from("rooms")
        .insert({
          property_id: propertyId,
          room_number: `QA-${suffix.slice(-5)}`,
          floor: 1,
          user_id: userId,
        })
        .select("id")
        .single();
      if (roomErr || !createdRoom) throw roomErr ?? new Error("Could not create synthetic room fixture.");
      roomId = createdRoom.id;

      const property = { id: propertyId };
      const roomRow = { id: roomId };

      const { data: agent, error: agentErr } = await db
        .from("voice_agents")
        .insert({ property_id: property.id, name: `Test SVC Agent ${suffix}`, enabled: true, provider_key: "exotel" })
        .select("id")
        .single();
      if (agentErr || !agent) throw agentErr ?? new Error("Could not create voice_agents fixture.");
      agentId = agent.id;

      const { data: config, error: cfgErr } = await db
        .from("voice_agent_configs")
        .insert({ agent_id: agentId, property_id: property.id, version: 1 })
        .select("id")
        .single();
      if (cfgErr || !config) throw cfgErr ?? new Error("Could not create voice_agent_configs fixture.");
      configId = config.id;

      const { data: number, error: numErr } = await db
        .from("voice_phone_numbers")
        .insert({ property_id: property.id, agent_id: agentId, did_e164: `+91998${suffix.slice(-7)}`, provider_key: "exotel", active: false })
        .select("id")
        .single();
      if (numErr || !number) throw numErr ?? new Error("Could not create voice_phone_numbers fixture.");
      numberId = number.id;

      const { data: callRow, error: callErr } = await db
        .from("voice_calls")
        .insert({
          property_id: property.id,
          agent_id: agentId,
          config_id: configId,
          number_id: numberId,
          provider_key: "exotel",
          provider_call_id: `test-svc-call-${suffix}`,
          direction: "inbound",
          status: "in_progress",
        })
        .select("id,property_id")
        .single();
      if (callErr || !callRow) throw callErr ?? new Error("Could not create voice_calls fixture.");
      callId = callRow.id;

      const idemKey = `svc_test_${callId}_${suffix}`;
      const [c1, c2] = await Promise.all([
        db.from("voice_actions").insert({
          call_id: callId,
          property_id: property.id,
          action_type: "create_guest_service_request",
          status: "pending",
          idempotency_key: idemKey,
        }).select("id").single(),
        db.from("voice_actions").insert({
          call_id: callId,
          property_id: property.id,
          action_type: "create_guest_service_request",
          status: "pending",
          idempotency_key: idemKey,
        }).select("id").single(),
      ]);

      const successes = [c1, c2].filter((r) => !r.error && r.data?.id);
      const dupErrors = [c1, c2].filter((r) => (r.error as any)?.code === "23505");
      expect(successes).toHaveLength(1);
      expect(dupErrors).toHaveLength(1);

      // Verify transactional fencing via create_fenced_voice_service_ticket RPC:
      // 1. Claim with lease:A, then reclaim with lease:B.
      // 2. Stale Worker A (lease:A) must get lease_lost=true and insert 0 tickets.
      // 3. Valid Worker B (lease:B) must insert exactly 1 ticket and mark claim succeeded.
      const leaseA = `lease:A_${suffix}`;
      const leaseB = `lease:B_${suffix}`;
      const fencedKey = `fenced_test_${callId}_${suffix}`;
      const { data: claimRow, error: claimErr } = await db
        .from("voice_actions")
        .insert({
          call_id: callId,
          property_id: property.id,
          action_type: "create_guest_service_request",
          status: "pending",
          error_code: leaseA,
          idempotency_key: fencedKey,
        })
        .select("id")
        .single();
      if (claimErr || !claimRow) throw claimErr ?? new Error("Could not create fenced claim fixture.");

      await db
        .from("voice_actions")
        .update({ error_code: leaseB })
        .eq("id", claimRow.id)
        .eq("error_code", leaseA);

      const staleAttempt = await db.rpc("create_fenced_voice_service_ticket", {
        p_claim_id: claimRow.id,
        p_call_id: callId,
        p_property_id: property.id,
        p_lease_token: leaseA,
        p_service_table: "hk_restock_requests",
        p_room_id: roomRow.id,
        p_item_name: "Extra Water Bottles",
        p_quantity: 1,
        p_requested_by_name: "Test Fenced Voice",
        p_description: `[Guest Voice] [Claim:${claimRow.id}]`,
      });
      expect(staleAttempt.error).toBeNull();
      expect(staleAttempt.data).toMatchObject({ ok: false, lease_lost: true });

      const [validAttemptA, validAttemptB] = await Promise.all([
        db.rpc("create_fenced_voice_service_ticket", {
          p_claim_id: claimRow.id,
          p_call_id: callId,
          p_property_id: property.id,
          p_lease_token: leaseB,
          p_service_table: "hk_restock_requests",
          p_room_id: roomRow.id,
          p_item_name: "Extra Water Bottles",
          p_quantity: 1,
          p_requested_by_name: "Test Fenced Voice",
          p_description: `[Guest Voice] [Claim:${claimRow.id}]`,
        }),
        db.rpc("create_fenced_voice_service_ticket", {
          p_claim_id: claimRow.id,
          p_call_id: callId,
          p_property_id: property.id,
          p_lease_token: leaseB,
          p_service_table: "hk_restock_requests",
          p_room_id: roomRow.id,
          p_item_name: "Extra Water Bottles",
          p_quantity: 1,
          p_requested_by_name: "Test Fenced Voice",
          p_description: `[Guest Voice] [Claim:${claimRow.id}]`,
        }),
      ]);
      expect(validAttemptA.error).toBeNull();
      expect(validAttemptB.error).toBeNull();

      const validResults = [validAttemptA.data as any, validAttemptB.data as any];
      const winners = validResults.filter((r) => r?.ok === true);
      const losers = validResults.filter((r) => r?.ok === false && r?.lease_lost === true);
      expect(winners).toHaveLength(1);
      expect(losers).toHaveLength(1);
      expect(winners[0]).toMatchObject({ ok: true, service_table: "hk_restock_requests" });
      const createdTicketId = winners[0].ticket_id as string;
      expect(typeof createdTicketId).toBe("string");

      const { data: createdTickets, error: ticketsErr } = await db
        .from("hk_restock_requests")
        .select("id")
        .eq("property_id", property.id)
        .ilike("notes", `%[Claim:${claimRow.id}]%`);
      expect(ticketsErr).toBeNull();
      expect(createdTickets).toHaveLength(1);
      expect(createdTickets?.[0]?.id).toBe(createdTicketId);

      const { data: finalClaim, error: finalClaimErr } = await db
        .from("voice_actions")
        .select("status,entity_type,entity_id,error_code")
        .eq("id", claimRow.id)
        .single();
      expect(finalClaimErr).toBeNull();
      expect(finalClaim).toEqual({
        status: "succeeded",
        entity_type: "hk_restock_requests",
        entity_id: createdTicketId,
        error_code: null,
      });

      if (createdTicketId) {
        await db.from("hk_restock_requests").delete().eq("id", createdTicketId);
      }
    } finally {
      if (callId) {
        await db.from("voice_actions").delete().eq("call_id", callId);
        await db.from("voice_calls").delete().eq("id", callId);
      }
      if (numberId) await db.from("voice_phone_numbers").delete().eq("id", numberId);
      if (configId) await db.from("voice_agent_configs").delete().eq("id", configId);
      if (agentId) await db.from("voice_agents").delete().eq("id", agentId);
      if (roomId) await db.from("rooms").delete().eq("id", roomId);
      // profiles.assigned_property_id references properties; remove the profile first.
      if (userId) {
        await db.from("user_roles").delete().eq("user_id", userId);
        await db.from("profiles").delete().eq("id", userId);
        await db.auth.admin.deleteUser(userId);
      }
      if (propertyId) {
        await db.from("activity_log").delete().eq("property_key", propertyId);
        await db.from("properties").delete().eq("id", propertyId);
      }
    }
  }, 30000);

  it.skipIf(process.env.VOICE_AI_TEST_LEGACY_SCHEMA !== "1")(
    "exercises create_fenced_voice_service_ticket 42703 fallback when optional columns are genuinely absent",
    async () => {
      const db = getIsolatedTestDb();
      const { error: colCheckErr } = await db.from("hk_restock_requests").select("sla_minutes").limit(0);
      expect(colCheckErr?.code).toBe("42703");

      const suffix = `${Date.now()}${Math.floor(Math.random() * 1000).toString().padStart(3, "0")}`;
      let userId: string | null = null;
      let propertyId: string | null = null;
      let roomId: string | null = null;
      let agentId: string | null = null;
      let configId: string | null = null;
      let numberId: string | null = null;
      let callId: string | null = null;
      let createdTicketId: string | null = null;

      try {
        const { data: createdUser, error: userErr } = await db.auth.admin.createUser({
          email: `qa_voice_legacy_${suffix}@example.test`,
          password: `QaVoice!_${suffix}_99`,
          email_confirm: true,
        });
        if (userErr || !createdUser?.user) throw userErr ?? new Error("Could not create synthetic auth user.");
        userId = createdUser.user.id;

        const propId = `qa-voice-leg-${suffix}`;
        const { error: propErr } = await db
          .from("properties")
          .insert({ id: propId, name: `QA_VOICE_LEG_${suffix}`, code: `QL${suffix.slice(-6)}` });
        if (propErr) throw propErr;
        propertyId = propId;

        const { error: profErr } = await db
          .from("profiles")
          .upsert({ id: userId, assigned_property_id: propertyId });
        if (profErr) throw profErr;

        const { data: createdRoom, error: roomErr } = await db
          .from("rooms")
          .insert({
            property_id: propertyId,
            room_number: `QL-${suffix.slice(-5)}`,
            floor: 1,
            user_id: userId,
          })
          .select("id")
          .single();
        if (roomErr || !createdRoom) throw roomErr ?? new Error("Could not create synthetic room fixture.");
        roomId = createdRoom.id;

        const property = { id: propertyId };
        const roomRow = { id: roomId };

        const { data: agent, error: agentErr } = await db
          .from("voice_agents")
          .insert({ property_id: property.id, name: `Test Legacy Agent ${suffix}`, enabled: true, provider_key: "exotel" })
          .select("id")
          .single();
        if (agentErr || !agent) throw agentErr ?? new Error("Could not create voice_agents fixture.");
        agentId = agent.id;

        const { data: config, error: cfgErr } = await db
          .from("voice_agent_configs")
          .insert({ agent_id: agentId, property_id: property.id, version: 1 })
          .select("id")
          .single();
        if (cfgErr || !config) throw cfgErr ?? new Error("Could not create voice_agent_configs fixture.");
        configId = config.id;

        const { data: number, error: numErr } = await db
          .from("voice_phone_numbers")
          .insert({ property_id: property.id, agent_id: agentId, did_e164: `+91997${suffix.slice(-7)}`, provider_key: "exotel", active: false })
          .select("id")
          .single();
        if (numErr || !number) throw numErr ?? new Error("Could not create voice_phone_numbers fixture.");
        numberId = number.id;

        const { data: callRow, error: callErr } = await db
          .from("voice_calls")
          .insert({
            property_id: property.id,
            agent_id: agentId,
            config_id: configId,
            number_id: numberId,
            provider_key: "exotel",
            provider_call_id: `test-legacy-call-${suffix}`,
            direction: "inbound",
            status: "in_progress",
          })
          .select("id")
          .single();
        if (callErr || !callRow) throw callErr ?? new Error("Could not create voice_calls fixture.");
        callId = callRow.id;

        const lease = `lease:legacy_${suffix}`;
        const { data: claimRow, error: claimErr } = await db
          .from("voice_actions")
          .insert({
            call_id: callId,
            property_id: property.id,
            action_type: "create_guest_service_request",
            status: "pending",
            error_code: lease,
            idempotency_key: `legacy_fenced_${callId}_${suffix}`,
          })
          .select("id")
          .single();
        if (claimErr || !claimRow) throw claimErr ?? new Error("Could not create fenced claim fixture.");

        const rpcRes = await db.rpc("create_fenced_voice_service_ticket", {
          p_claim_id: claimRow.id,
          p_call_id: callId,
          p_property_id: property.id,
          p_lease_token: lease,
          p_service_table: "hk_restock_requests",
          p_room_id: roomRow.id,
          p_item_name: "Extra Water Bottles",
          p_quantity: 1,
          p_requested_by_name: "Test Legacy Voice",
          p_description: `[Guest Voice] [Claim:${claimRow.id}]`,
          p_sla_minutes: 15,
          p_sla_due_at: new Date().toISOString(),
          p_request_source: "guest_voice",
        });
        expect(rpcRes.error).toBeNull();
        expect(rpcRes.data).toMatchObject({ ok: true, service_table: "hk_restock_requests" });
        createdTicketId = (rpcRes.data as any).ticket_id as string;
        expect(typeof createdTicketId).toBe("string");

        const { data: finalClaim, error: finalClaimErr } = await db
          .from("voice_actions")
          .select("status,entity_type,entity_id,error_code")
          .eq("id", claimRow.id)
          .single();
        expect(finalClaimErr).toBeNull();
        expect(finalClaim).toEqual({
          status: "succeeded",
          entity_type: "hk_restock_requests",
          entity_id: createdTicketId,
          error_code: null,
        });
      } finally {
        if (createdTicketId) await db.from("hk_restock_requests").delete().eq("id", createdTicketId);
        if (callId) {
          await db.from("voice_actions").delete().eq("call_id", callId);
          await db.from("voice_calls").delete().eq("id", callId);
        }
        if (numberId) await db.from("voice_phone_numbers").delete().eq("id", numberId);
        if (configId) await db.from("voice_agent_configs").delete().eq("id", configId);
        if (agentId) await db.from("voice_agents").delete().eq("id", agentId);
        if (roomId) await db.from("rooms").delete().eq("id", roomId);
        // profiles.assigned_property_id references properties; remove the profile first.
        if (userId) {
          await db.from("user_roles").delete().eq("user_id", userId);
          await db.from("profiles").delete().eq("id", userId);
          await db.auth.admin.deleteUser(userId);
        }
        if (propertyId) {
          await db.from("activity_log").delete().eq("property_key", propertyId);
          await db.from("properties").delete().eq("id", propertyId);
        }
      }
    },
    30000,
  );
});
