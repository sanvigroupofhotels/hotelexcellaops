import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const MIGRATION_PATH = resolve(
  process.cwd(),
  "supabase/migrations/20270102120000_phase2b_booking_payments_rls_and_atomic_audit.sql",
);
const FORWARD_FIX_PATH = resolve(
  process.cwd(),
  "supabase/migrations/20270102140000_phase2b_fix_atomic_rpc_uuid_and_owner_role.sql",
);

describe("Phase 2B — Migration SQL & Atomic Audit Verification", () => {
  const sql = readFileSync(MIGRATION_PATH, "utf8");

  it("hardens booking_payments RLS: removes creator self-update and tightens SELECT/INSERT/UPDATE/DELETE", () => {
    expect(sql).toContain('DROP POLICY IF EXISTS "bp_update_admin_or_owner" ON public.booking_payments');
    expect(sql).toContain('CREATE POLICY "bp_update_admin_or_owner_role"');
    expect(sql).not.toMatch(/bp_update_admin_or_owner_role[\s\S]*auth\.uid\(\)\s*=\s*user_id/);

    expect(sql).toContain('DROP POLICY IF EXISTS "bp_select_all" ON public.booking_payments');
    expect(sql).toContain('CREATE POLICY "bp_select_property_scoped"');
    expect(sql).toContain("public.can_access_booking_payment(booking_id)");
    expect(sql).toContain('CREATE POLICY "bp_delete_admin"');
  });

  it("protects booking_payments.user_id and booking_id via BEFORE UPDATE trigger", () => {
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.prevent_booking_payment_ownership_change()");
    expect(sql).toContain("IF NEW.user_id IS DISTINCT FROM OLD.user_id THEN");
    expect(sql).toContain("IF NEW.booking_id IS DISTINCT FROM OLD.booking_id THEN");
    expect(sql).toContain("CREATE TRIGGER trg_booking_payments_immutable_owner");
  });

  it("hardens related audit tables booking_activities and booking_payment_activities with RESTRICTIVE property isolation", () => {
    expect(sql).toContain('CREATE POLICY "Restrict booking_activities to assigned property"');
    expect(sql).toContain("AS RESTRICTIVE");
    expect(sql).toContain('CREATE POLICY "Restrict booking_payment_activities to assigned property"');
    expect(sql).toContain('CREATE POLICY "bpa_insert_admin_or_trigger"');
  });

  it("hardens SECURITY DEFINER search_path to public, pg_temp and revokes PUBLIC execute on helpers/RPCs", () => {
    expect(sql).toContain("SET search_path = public, pg_temp");
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.can_access_booking_payment(uuid) FROM PUBLIC");
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.update_booking_payment_atomic(uuid, jsonb, text) FROM PUBLIC");
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.delete_booking_payment_atomic(uuid, text) FROM PUBLIC");
  });

  it("extends booking_payments_audit() with UTR & Paid To diffs and defines atomic update/delete RPCs", () => {
    expect(sql).toContain("IF COALESCE(OLD.utr, '') IS DISTINCT FROM COALESCE(NEW.utr, '') THEN");
    expect(sql).toContain("IF COALESCE(OLD.paid_to, '') IS DISTINCT FROM COALESCE(NEW.paid_to, '') THEN");
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.update_booking_payment_atomic(");
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.delete_booking_payment_atomic(");
    expect(sql).toContain("PERFORM public.log_activity(");
    expect(sql).toContain("INSERT INTO public.booking_activities(");
  });

  it("routes payment-mutations.functions.ts exclusively through atomic RPCs (no non-atomic fallback)", () => {
    const src = readFileSync(resolve(process.cwd(), "src/lib/payment-mutations.functions.ts"), "utf8");
    expect(src).toContain('supabase.rpc("update_booking_payment_atomic"');
    expect(src).toContain('supabase.rpc("delete_booking_payment_atomic"');
    expect(src).not.toContain('.from("activity_log"');
    expect(src).not.toContain('.from("booking_activities"');
  });

  it("forward migration 20270102140000 passes raw uuid to log_activity and explicitly allows Admin & Owner roles", () => {
    const fixSql = readFileSync(FORWARD_FIX_PATH, "utf8");
    expect(fixSql).toContain("p_entity_id := v_new.id,");
    expect(fixSql).toContain("p_entity_id := v_old.id,");
    expect(fixSql).not.toContain("v_new.id::text");
    expect(fixSql).not.toContain("v_old.id::text");
    expect(fixSql).toContain("public.is_admin() OR public.has_role(auth.uid(), 'owner'::public.app_role)");
  });
});
