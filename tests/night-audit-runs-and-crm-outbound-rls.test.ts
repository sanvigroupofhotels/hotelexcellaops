import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SUNRISE_INN_PROPERTY_ID } from "@/lib/property-domain";

const crmInserts: Array<Record<string, unknown>> = [];
let mockExistingLead: Record<string, unknown> | null = null;

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (table: string) => {
      if (table === "leads") {
        const eqChain = (): any => ({
          eq: eqChain,
          maybeSingle: async () => ({ data: mockExistingLead, error: null }),
          single: async () => ({ data: mockExistingLead, error: null }),
        });
        return {
          select: () => ({
            eq: eqChain,
            in: () => ({
              eq: () => ({
                order: () => ({
                  limit: () => ({
                    maybeSingle: async () => ({ data: mockExistingLead, error: null }),
                  }),
                }),
              }),
            }),
          }),
          insert: (payload: Record<string, unknown>) => ({
            select: () => ({
              single: async () => ({
                data: { id: "lead-new-1", ...payload },
                error: null,
              }),
            }),
          }),
          update: () => ({
            eq: async () => ({ error: null }),
          }),
        };
      }
      if (table === "user_roles") {
        return {
          select: () => ({
            eq: () => ({
              limit: () => ({
                maybeSingle: async () => ({ data: { user_id: "admin-1" }, error: null }),
              }),
            }),
          }),
        };
      }
      if (table === "app_settings") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: { value: {} }, error: null }),
            }),
          }),
        };
      }
      if (table === "crm_outbound_emails") {
        return {
          insert: async (row: Record<string, unknown>) => {
            crmInserts.push(row);
            return { error: null };
          },
        };
      }
      if (table === "notifications") {
        return {
          insert: async () => ({ error: null }),
        };
      }
      return {
        select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
      };
    },
  },
}));

describe("night_audit_runs property scoping & crm_outbound_emails RLS (0106)", () => {
  beforeEach(() => {
    crmInserts.length = 0;
    mockExistingLead = null;
  });

  it("keeps Drizzle 0106 and Supabase 20261228120000 migrations in exact parity with explicit policy replacements", () => {
    const retiredDrizzleSql = readFileSync(
      resolve(process.cwd(), "drizzle/migrations/0106_harden_night_audit_runs_and_crm_outbound_rls.sql"),
      "utf8",
    );
    // The original failed on seven unlinked emails; the supported workflow
    // retains every statement as comments and applies its corrected successor.
    const drizzleSql = retiredDrizzleSql
      .split("\n")
      .slice(2)
      .filter((line, index, lines) => index < lines.length - 1)
      .map((line) => line.replace(/^-- /, ""))
      .join("\n") + "\n";
    const supaSql = readFileSync(
      resolve(process.cwd(), "supabase/migrations/20261228120000_harden_night_audit_runs_and_crm_outbound_rls.sql"),
      "utf8",
    );
    expect(supaSql).toBe(drizzleSql);
    expect(drizzleSql).toContain("UNIQUE (property_id, previous_business_date)");
    expect(drizzleSql).toContain("RAISE EXCEPTION");
    expect(drizzleSql).not.toContain("SET property_id = 'hotel-excella'");
    expect(drizzleSql).not.toContain("SET DEFAULT 'hotel-excella'");
    expect(drizzleSql).toContain('DROP POLICY IF EXISTS "crm_emails_select"');
    expect(drizzleSql).toContain('DROP POLICY IF EXISTS "crm_emails_modify"');
    expect(drizzleSql).not.toContain("FOR pol IN");
    expect(drizzleSql).toContain("Restrict crm_outbound_emails to accessible properties");
    expect(drizzleSql).toContain("AS RESTRICTIVE");
    expect(drizzleSql).toContain("public.has_property_access(property_id)");
    expect(drizzleSql).toContain("crm_emails_insert_admin");
    expect(drizzleSql).toContain("crm_emails_update_admin");

    const nightAuditCreateSql = readFileSync(
      resolve(process.cwd(), "supabase/migrations/20260618001340_1f2b7a10-1256-4a01-bcf6-56392f51c4f7.sql"),
      "utf8",
    );
    expect(nightAuditCreateSql).toContain("ON public.night_audit_runs FOR SELECT");
    expect(nightAuditCreateSql).toContain("ON public.night_audit_runs FOR INSERT");
  });

  it("preserves 0106 protections and assigns only the seven approved unsent Nov 19 rows in its successor", () => {
    const sql = readFileSync(
      resolve(process.cwd(), "drizzle/migrations/0108_apply_0106_with_approved_email_ownership.sql"),
      "utf8",
    );
    const original = readFileSync(
      resolve(process.cwd(), "supabase/migrations/20261228120000_harden_night_audit_runs_and_crm_outbound_rls.sql"),
      "utf8",
    );
    const start = sql.indexOf("-- Owner-approved Dec 28 2026:");
    const end = sql.indexOf("DO $$\nDECLARE\n  unresolved_count integer;", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const backfill = sql.slice(start, end);
    const approvedIds = [
      "20f49a37-1000-4a4b-89aa-60fdcd41cf7d",
      "24f35ba1-b321-420f-9548-f2b3e1f1c636",
      "d79832ea-2c04-40ed-b075-7e0311d35893",
      "c5f90652-1700-41db-bb5b-c6016f68a6e5",
      "bbe8276c-8754-41bd-bbba-7ca854a5b0cd",
      "a23fb8d0-5a3d-4adf-98b2-a0a7eb950bfd",
      "5cd69655-f251-40c4-926e-ea651acec1e2",
    ];
    expect([...backfill.matchAll(/'([0-9a-f-]{36})'::uuid/g)].map((match) => match[1])).toEqual(approvedIds);
    expect(backfill).toContain("WHERE property_id IS NULL AND lead_id IS NULL");
    expect(backfill).toContain("status = 'queued' AND sent_at IS NULL AND event = 'lead_created'");
    expect(backfill).toContain("created_at >= '2026-11-19 00:00:00+00'::timestamptz");
    expect(backfill).toContain("created_at < '2026-11-20 00:00:00+00'::timestamptz");
    expect(backfill).toContain("SET property_id = 'hotel-excella'");
    expect(sql.slice(0, start) + sql.slice(end)).toBe(original);
  });

  it("includes idx 106 in _journal.json and links 0106_snapshot.json to 0105 (matching blank-schema v7 stub format)", () => {
    const schemaSrc = readFileSync(resolve(process.cwd(), "drizzle/schema.ts"), "utf8");
    expect(schemaSrc).toContain("intentionally left blank");

    const journal = JSON.parse(
      readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
    );
    const entry = journal.entries.find((e: any) => e.idx === 106);
    expect(entry?.tag).toBe("0106_harden_night_audit_runs_and_crm_outbound_rls");

    const snap105 = JSON.parse(
      readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/0105_snapshot.json"), "utf8"),
    );
    const snap106 = JSON.parse(
      readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/0106_snapshot.json"), "utf8"),
    );
    expect(snap106.prevId).toBe(snap105.id);
    expect(snap106.version).toBe(snap105.version);
  });

  it("persists secondary-property property_id on crm_outbound_emails for lead creation and reopening, and in recordRun/markLeadLost", async () => {
    const { upsertPublicLeadServer } = await import("@/lib/leads.functions");

    // 1. Secondary-property lead creation
    await upsertPublicLeadServer({
      guest_name: "Sunrise Guest",
      phone: "9876543210",
      property_id: SUNRISE_INN_PROPERTY_ID,
      source_channel: "Website",
    });
    expect(crmInserts).toHaveLength(1);
    expect(crmInserts[0].event).toBe("lead_created");
    expect(crmInserts[0].property_id).toBe(SUNRISE_INN_PROPERTY_ID);

    // 2. Reopening a Lost secondary-property lead
    crmInserts.length = 0;
    mockExistingLead = {
      id: "lead-lost-1",
      property_id: SUNRISE_INN_PROPERTY_ID,
      status: "Lost",
      guest_name: "Sunrise Guest",
      phone: "9876543210",
    };
    await upsertPublicLeadServer({
      guest_name: "Sunrise Guest",
      phone: "9876543210",
      property_id: SUNRISE_INN_PROPERTY_ID,
      source_channel: "Website",
    });
    expect(crmInserts).toHaveLength(1);
    expect(crmInserts[0].event).toBe("lead_reopened");
    expect(crmInserts[0].property_id).toBe(SUNRISE_INN_PROPERTY_ID);

    // 3. Fail-safe: dispatchCrmEmail refuses to fall back to DEFAULT_PROPERTY_ID when leadId cannot resolve
    crmInserts.length = 0;
    mockExistingLead = null;
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { dispatchCrmEmail } = await import("@/lib/leads.functions");
    await expect(
      dispatchCrmEmail({
        leadId: "missing-lead-uuid",
        event: "lead_lost",
        subject: "Lead marked Lost — Secret Guest",
        bodyText: "PII body",
      }),
    ).rejects.toThrow(/Unable to resolve property_id/);
    expect(crmInserts).toHaveLength(0);
    expect(errSpy).toHaveBeenCalledWith(
      "[dispatchCrmEmail] Refusing to enqueue CRM email without resolved property_id",
      expect.objectContaining({ leadId: "missing-lead-uuid", event: "lead_lost" }),
    );
    expect(JSON.stringify(errSpy.mock.calls)).not.toContain("Secret Guest");
    errSpy.mockRestore();

    // 4. Static verification of recordRun() & markLeadLost()
    const schedSrc = readFileSync(resolve(process.cwd(), "src/lib/night-audit-scheduler.ts"), "utf8");
    const recordRunBlock = schedSrc.slice(schedSrc.indexOf("async function recordRun"));
    expect(recordRunBlock).toContain("property_id: input.propertyId");

    const leadsSrc = readFileSync(resolve(process.cwd(), "src/lib/leads.functions.ts"), "utf8");
    expect(leadsSrc).toContain("propertyId: (lead as any)?.property_id ?? null");
  });
});
