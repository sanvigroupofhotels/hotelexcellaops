import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("night_audit_runs property scoping & crm_outbound_emails RLS (0106)", () => {
  it("keeps Drizzle 0106 and Supabase 20261228120000 migrations in exact parity", () => {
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
    expect(drizzleSql).toContain("Restrict crm_outbound_emails to accessible properties");
    expect(drizzleSql).toContain("AS RESTRICTIVE");
    expect(drizzleSql).toContain("public.has_property_access(property_id)");
  });

  it("includes idx 106 in _journal.json and links 0106_snapshot.json to 0105", () => {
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
  });

  it("passes property_id in recordRun() and dispatchCrmEmail()", () => {
    const schedSrc = readFileSync(resolve(process.cwd(), "src/lib/night-audit-scheduler.ts"), "utf8");
    const recordRunBlock = schedSrc.slice(schedSrc.indexOf("async function recordRun"));
    expect(recordRunBlock).toContain("property_id: input.propertyId");

    const leadsSrc = readFileSync(resolve(process.cwd(), "src/lib/leads.functions.ts"), "utf8");
    const crmBlock = leadsSrc.slice(
      leadsSrc.indexOf("async function dispatchCrmEmail"),
      leadsSrc.indexOf("function resolveLeadPropertyId"),
    );
    expect(crmBlock).toContain("property_id: resolvedPropertyId");
    expect(crmBlock).toContain('.from("leads")');
    expect(leadsSrc).toContain('propertyId: (lead as any)?.property_id ?? propertyId');
    expect(leadsSrc).toContain('propertyId: (created as any)?.property_id ?? propertyId');
    expect(leadsSrc).toContain('propertyId: (lead as any)?.property_id ?? null');
  });
});
