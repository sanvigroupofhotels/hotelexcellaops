import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = process.cwd();

describe("DEF-SEC-002 & DEF-SEC-003 — Migration 0102 Storage & Guest Document RLS", () => {
  const drizzlePath = path.join(
    REPO_ROOT,
    "drizzle/migrations/0102_harden_storage_and_guest_document_rls.sql",
  );
  const supabasePath = path.join(
    REPO_ROOT,
    "supabase/migrations/20261227100000_harden_storage_and_guest_document_rls.sql",
  );

  it("maintains byte-for-byte parity between Drizzle 0102 and Supabase mirror + journal entry", () => {
    const dSql = readFileSync(drizzlePath, "utf8");
    const sSql = readFileSync(supabasePath, "utf8");
    expect(dSql).toBe(sSql);

    const journal = JSON.parse(
      readFileSync(path.join(REPO_ROOT, "drizzle/migrations/meta/_journal.json"), "utf8"),
    );
    const last = journal.entries[journal.entries.length - 1];
    expect(last.idx).toBe(102);
    expect(last.tag).toBe("0102_harden_storage_and_guest_document_rls");
  });

  it("enforces AS RESTRICTIVE has_property_access policies on booking_tokens and guest_documents", () => {
    const sql = readFileSync(drizzlePath, "utf8");
    expect(sql).toContain('CREATE POLICY "Restrict booking_tokens to accessible properties"');
    expect(sql).toContain('CREATE POLICY "Restrict guest_documents to accessible properties"');
    expect(sql).toContain("AS RESTRICTIVE");
    expect(sql).toContain("public.has_property_access(b.property_id)");
  });

  it("enforces property-scoped AS RESTRICTIVE storage.objects RLS across all 7 buckets and blocks path traversal", () => {
    const sql = readFileSync(drizzlePath, "utf8");
    expect(sql).toContain("name NOT LIKE '%..%'");
    for (const bucket of [
      "guest-documents",
      "payment-screenshots",
      "cash-tx-attachments",
      "staff-documents",
      "inventory-photos",
      "laundry-slips",
      "hk-issue-photos",
    ]) {
      expect(sql).toContain(`'${bucket}'`);
    }
    expect(sql).toContain("public.has_property_access(ct.property_id)");
    expect(sql).toContain("public.has_property_access(s.property_id)");
    expect(sql).toContain("public.has_property_access(ii.property_id)");
    expect(sql).toContain("public.has_property_access(lb.property_id)");
    expect(sql).toContain("public.has_property_access((storage.foldername(name))[1])");
  });
});
