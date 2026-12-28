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
    const drizzleSql = readFileSync(
      resolve(process.cwd(), "drizzle/migrations/0106_harden_night_audit_runs_and_crm_outbound_rls.sql"),
      "utf8",
    );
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
