import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { assertBrandingPermission } from "@/lib/branding.functions";
import { assertAdmin } from "@/lib/push-admin.functions";

const root = process.cwd();

describe("MOD-11 PR B: Effective permission enforcement for settings writes, branding, and push admin", () => {
  it("keeps Drizzle 0097 and Supabase 20261226130000 migrations byte-for-byte identical and registered in _journal.json", () => {
    const drizzleSql = fs.readFileSync(
      path.join(root, "drizzle/migrations/0097_enforce_settings_effective_permissions.sql"),
      "utf8",
    );
    const supabaseSql = fs.readFileSync(
      path.join(root, "supabase/migrations/20261226130000_enforce_settings_effective_permissions.sql"),
      "utf8",
    );
    expect(drizzleSql).toBe(supabaseSql);

    const journal = JSON.parse(
      fs.readFileSync(path.join(root, "drizzle/migrations/meta/_journal.json"), "utf8"),
    );
    const entry = journal.entries.find((e: any) => e.tag === "0097_enforce_settings_effective_permissions");
    expect(entry).toMatchObject({ idx: 97, tag: "0097_enforce_settings_effective_permissions" });
  });

  it("enforces my_permissions() via can_write_app_setting(key) in Admins can write settings", () => {
    const sql = fs.readFileSync(
      path.join(root, "drizzle/migrations/0097_enforce_settings_effective_permissions.sql"),
      "utf8",
    );
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.can_write_app_setting(p_key text)");
    expect(sql).toContain("'settings.branding'");
    expect(sql).toContain("'settings.operations'");
    expect(sql).toContain("'settings.payment_settings'");
    expect(sql).toContain("'settings.documents'");
    expect(sql).toContain("'settings.general'");
    expect(sql).toContain("IN (SELECT public.my_permissions())");
    expect(sql).toContain("USING (public.can_write_app_setting(key))");
    expect(sql).toContain("WITH CHECK (public.can_write_app_setting(key))");
  });

  it("rejects branding writes when settings.branding is denied in my_permissions() and allows when granted", async () => {
    const brandingSrc = fs.readFileSync(path.join(root, "src/lib/branding.functions.ts"), "utf8");
    expect(brandingSrc).toContain("await assertBrandingPermission(context.supabase);");

    const deniedSupabase = {
      rpc: vi.fn().mockResolvedValue({ data: ["settings.general"], error: null }),
    };
    await expect(assertBrandingPermission(deniedSupabase)).rejects.toThrow("settings.branding");

    const erroredSupabase = {
      rpc: vi.fn().mockResolvedValue({ data: null, error: { message: "rpc failed" } }),
    };
    await expect(assertBrandingPermission(erroredSupabase)).rejects.toThrow("settings.branding");

    const grantedSupabase = {
      rpc: vi.fn().mockResolvedValue({ data: ["settings.branding"], error: null }),
    };
    await expect(assertBrandingPermission(grantedSupabase)).resolves.toBeUndefined();
  });

  it("rejects push-admin access when settings.general is denied even for an admin role", async () => {
    const deniedAdminSupabase = {
      from: vi.fn().mockReturnValue({
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockResolvedValue({ data: [{ role: "admin" }], error: null }),
        }),
      }),
      rpc: vi.fn().mockResolvedValue({ data: ["settings.branding"], error: null }),
    };
    await expect(assertAdmin({ supabase: deniedAdminSupabase, userId: "u-admin" })).rejects.toThrow("settings.general");

    const nonAdminSupabase = {
      from: vi.fn().mockReturnValue({
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockResolvedValue({ data: [{ role: "fo_staff" }], error: null }),
        }),
      }),
      rpc: vi.fn().mockResolvedValue({ data: ["settings.general"], error: null }),
    };
    await expect(assertAdmin({ supabase: nonAdminSupabase, userId: "u-fo" })).rejects.toThrow("owner/admin role required");

    const grantedAdminSupabase = {
      from: vi.fn().mockReturnValue({
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockResolvedValue({ data: [{ role: "admin" }], error: null }),
        }),
      }),
      rpc: vi.fn().mockResolvedValue({ data: ["settings.general"], error: null }),
    };
    await expect(assertAdmin({ supabase: grantedAdminSupabase, userId: "u-admin" })).resolves.toBeUndefined();
  });
});
