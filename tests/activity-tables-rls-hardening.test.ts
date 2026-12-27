import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();

describe("Activity tables AS RESTRICTIVE RLS hardening (0100)", () => {
  it("keeps Drizzle 0100 and Supabase 20261227070000 migrations byte-for-byte identical and chained in metadata", () => {
    const drizzleSql = fs.readFileSync(
      path.join(root, "drizzle/migrations/0100_harden_activity_tables_rls.sql"),
      "utf8",
    );
    const supabaseSql = fs.readFileSync(
      path.join(root, "supabase/migrations/20261227070000_harden_activity_tables_rls.sql"),
      "utf8",
    );
    expect(drizzleSql).toBe(supabaseSql);

    const journal = JSON.parse(
      fs.readFileSync(path.join(root, "drizzle/migrations/meta/_journal.json"), "utf8"),
    );
    const entry = journal.entries.find((e: any) => e.tag === "0100_harden_activity_tables_rls");
    expect(entry).toMatchObject({ idx: 100, tag: "0100_harden_activity_tables_rls" });

    const prevSnapshot = JSON.parse(
      fs.readFileSync(path.join(root, "drizzle/migrations/meta/0099_snapshot.json"), "utf8"),
    );
    const currSnapshot = JSON.parse(
      fs.readFileSync(path.join(root, "drizzle/migrations/meta/0100_snapshot.json"), "utf8"),
    );
    expect(currSnapshot.prevId).toBe(prevSnapshot.id);
    expect(currSnapshot.id).not.toBe(prevSnapshot.id);
  });

  it("adds AS RESTRICTIVE property-access policies on cash_audit_activities and lead_activities", () => {
    const sql = fs.readFileSync(
      path.join(root, "drizzle/migrations/0100_harden_activity_tables_rls.sql"),
      "utf8",
    );

    expect(sql).toContain("ALTER TABLE public.cash_audit_activities ENABLE ROW LEVEL SECURITY;");
    expect(sql).toContain("ON public.cash_audit_activities");
    expect(sql).toContain("FROM public.cash_audit_closes c");
    expect(sql).toContain("c.id = cash_audit_activities.audit_close_id");
    expect(sql).toContain("public.has_property_access(c.property_id)");

    expect(sql).toContain("ALTER TABLE public.lead_activities ENABLE ROW LEVEL SECURITY;");
    expect(sql).toContain("ON public.lead_activities");
    expect(sql).toContain("FROM public.leads l");
    expect(sql).toContain("l.id = lead_activities.lead_id");
    expect(sql).toContain("public.has_property_access(l.property_id)");

    const restrictiveMatches = sql.match(/^\s*AS RESTRICTIVE$/gm) ?? [];
    expect(restrictiveMatches.length).toBe(2);
  });
});
