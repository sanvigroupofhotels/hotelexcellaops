import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { assertIsolatedTestSupabaseEnv } from "@/test/helpers/test-db-preflight";

const PRODUCTION_PROJECT_REF = "zkvstlhjrzvdsllasvsx";

// Opt-in ONLY via explicit RUN_OTA_DB_TESTS=1 against an isolated test DB; never touch Production.
const runDbTests = process.env.RUN_OTA_DB_TESTS === "1";

describe.skipIf(!runDbTests)("OTA cancellation transaction", () => {
  it("offsets a 1890 prepaid receipt once, releases its room, and preserves a separate 100 staff payment", async () => {
    if (process.env.RUN_OTA_DB_TESTS !== "1") {
      throw new Error("Refusing to run OTA database test without RUN_OTA_DB_TESTS=1.");
    }
    const { url, serviceRoleKey, projectRef } = assertIsolatedTestSupabaseEnv();
    if (projectRef === PRODUCTION_PROJECT_REF || url.includes(PRODUCTION_PROJECT_REF)) {
      throw new Error(`Refusing to run OTA database test against Production project (${PRODUCTION_PROJECT_REF}).`);
    }

    const db = createClient(url, serviceRoleKey, { auth: { autoRefreshToken: false, persistSession: false } });
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const ref = `OTA-TEST-${suffix}`;

    let createdUserId: string | null = null;
    let createdPropertyId: string | null = null;
    let createdRoomId: string | null = null;
    let createdIntegrationId: string | null = null;
    let createdBookingId: string | null = null;

    try {
      let userId = process.env.OTA_TEST_USER_ID?.trim() || null;
      if (!userId) {
        const { data: createdUser, error: userErr } = await db.auth.admin.createUser({
          email: `qa_ota_db_${suffix}@example.test`,
          password: `QaOta!_${suffix}_99`,
          email_confirm: true,
        });
        if (userErr || !createdUser?.user) throw userErr ?? new Error("Could not create synthetic OTA auth user.");
        createdUserId = createdUser.user.id;
        userId = createdUserId;
      }

      const propId = `qa-ota-${suffix}`;
      const { error: propErr } = await db
        .from("properties")
        .insert({ id: propId, name: `QA_OTA_PROP_${suffix}`, code: `QO${suffix.slice(-6)}` });
      if (propErr) throw propErr;
      createdPropertyId = propId;

      if (createdUserId) {
        const { error: profErr } = await db
          .from("profiles")
          .upsert({ id: createdUserId, assigned_property_id: createdPropertyId });
        if (profErr) throw profErr;
      }

      const { data: createdRoom, error: roomErr } = await db
        .from("rooms")
        .insert({
          property_id: createdPropertyId,
          room_number: `QO-${suffix.slice(-5)}`,
          floor: 1,
          user_id: userId,
        })
        .select("id")
        .single();
      if (roomErr || !createdRoom) throw roomErr ?? new Error("Could not create synthetic OTA room fixture.");
      createdRoomId = createdRoom.id;

      let integrationId = process.env.OTA_TEST_INTEGRATION_ID?.trim() || null;
      if (!integrationId) {
        const { data: createdIntegration, error: intErr } = await db
          .from("integrations")
          .insert({
            name: `QA_OTA_INT_${suffix}`,
            provider: "Test OTA",
            type: "ota_email",
            status: "connected",
          })
          .select("id")
          .single();
        if (intErr || !createdIntegration) {
          throw intErr ?? new Error("Could not create synthetic OTA integration fixture.");
        }
        createdIntegrationId = createdIntegration.id;
        integrationId = createdIntegrationId;
      }

      const { data: booking, error } = await db
        .from("bookings")
        .insert({
          user_id: userId,
          property_id: createdPropertyId,
          guest_name: "Temporary OTA cancellation check",
          check_in: "2099-01-01",
          check_out: "2099-01-02",
          amount: 1990,
          integration_id: integrationId,
          external_ref: ref,
          status: "Confirmed",
        })
        .select("id")
        .single();
      if (error || !booking) throw error ?? new Error("No fixture");
      createdBookingId = booking.id;

      const { error: assignmentError } = await db.from("booking_room_assignments").insert({
        booking_id: booking.id,
        room_id: createdRoomId,
        user_id: userId,
        start_date: "2099-01-01",
        end_date: "2099-01-02",
      });
      if (assignmentError) throw assignmentError;

      const { error: creditError } = await db.rpc("record_ota_prepaid", {
        p_booking_id: booking.id,
        p_total: 1890,
        p_provider: "Test OTA",
        p_external_ref: ref,
      });
      if (creditError) throw creditError;

      const { error: staffError } = await db.from("booking_payments").insert({
        booking_id: booking.id,
        user_id: userId,
        amount: 100,
        payment_mode: "Bank Transfer",
        collected_by: "Test staff",
      });
      if (staffError) throw staffError;

      for (let replay = 0; replay < 2; replay++) {
        const { error: cancelError } = await db.rpc("process_ota_cancellation", {
          p_booking_id: booking.id,
          p_integration_id: integrationId,
          p_provider: "Test OTA",
          p_external_ref: ref,
        });
        if (cancelError) throw cancelError;
      }

      const { data: saved } = await db.from("bookings").select("status,advance_paid").eq("id", booking.id).single();
      expect(saved).toMatchObject({ status: "Cancelled", advance_paid: 100 });

      const { data: refunds } = await db
        .from("booking_payments")
        .select("amount,payment_mode")
        .eq("booking_id", booking.id)
        .eq("is_refund", true);
      expect(refunds).toEqual([{ amount: 1890, payment_mode: "OTA Refund" }]);

      const { count } = await db
        .from("booking_room_assignments")
        .select("id", { count: "exact", head: true })
        .eq("booking_id", booking.id);
      expect(count).toBe(0);

      const { count: alerts } = await db
        .from("notifications")
        .select("id", { count: "exact", head: true })
        .eq("entity_id", booking.id)
        .eq("type", "booking_cancelled");
      expect(alerts).toBe(1);
    } finally {
      if (createdBookingId) {
        await db.from("notifications").delete().eq("entity_id", createdBookingId);
        // Delete booking_payments before booking_payment_activities so the DELETE trigger's audit rows are also cleaned.
        await db.from("booking_payments").delete().eq("booking_id", createdBookingId);
        await db.from("booking_payment_activities").delete().eq("booking_id", createdBookingId);
        await db.from("booking_activities").delete().eq("booking_id", createdBookingId);
        await db.from("booking_room_assignments").delete().eq("booking_id", createdBookingId);
        await db.from("bookings").delete().eq("id", createdBookingId);
      }
      if (createdRoomId) await db.from("rooms").delete().eq("id", createdRoomId);
      if (createdIntegrationId) await db.from("integrations").delete().eq("id", createdIntegrationId);
      if (createdPropertyId) {
        await db.from("activity_log").delete().eq("property_key", createdPropertyId);
        await db.from("properties").delete().eq("id", createdPropertyId);
      }
      if (createdUserId) {
        await db.from("user_roles").delete().eq("user_id", createdUserId);
        await db.from("profiles").delete().eq("id", createdUserId);
        await db.auth.admin.deleteUser(createdUserId);
      }
    }
  }, 30000);
});
