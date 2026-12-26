import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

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

  it("rejects saveBranding when settings.branding is denied in my_permissions() and allows when granted", async () => {
    vi.resetModules();
    vi.doMock("@tanstack/react-start", () => ({
      createServerFn: () => ({
        middleware() { return this; },
        inputValidator() { return this; },
        handler(fn: any) { return fn; },
      }),
    }));
    vi.doMock("@/integrations/supabase/auth-middleware", () => ({
      requireSupabaseAuth: {},
    }));

    const { saveBranding } = await import("@/lib/branding.functions");
    const baseInput = {
      property_id: "hotel-excella",
      name: "Hotel Excella",
      legal_name: "",
      address: "",
      gstin: "",
      phone: "",
      email: "",
      website: "",
      logo_url: "",
      signature_url: "",
      portal_title: "",
      welcome_message: "",
      invoice_footer: "",
      signatory_designation: "",
    };

    const deniedSupabase = {
      rpc: vi.fn().mockResolvedValue({ data: ["settings.general"], error: null }),
      from: vi.fn(),
    };
    await expect(
      (saveBranding as any)({ data: baseInput, context: { supabase: deniedSupabase, userId: "u-1" } }),
    ).rejects.toThrow("settings.branding");
    expect(deniedSupabase.from).not.toHaveBeenCalled();

    const grantedSupabase = {
      rpc: vi.fn().mockResolvedValue({ data: ["settings.branding"], error: null }),
      from: vi.fn().mockReturnValue({
        upsert: vi.fn().mockResolvedValue({ error: null }),
        update: vi.fn().mockReturnValue({
          eq: vi.fn().mockResolvedValue({ error: null }),
        }),
      }),
    };
    const res = await (saveBranding as any)({
      data: baseInput,
      context: { supabase: grantedSupabase, userId: "u-1" },
    });
    expect(res).toEqual({ ok: true, property_id: "hotel-excella" });
  });

  it("rejects push-admin handlers when settings.general is denied even for an admin role", async () => {
    vi.resetModules();
    vi.doMock("@tanstack/react-start", () => ({
      createServerFn: () => ({
        middleware() { return this; },
        inputValidator() { return this; },
        handler(fn: any) { return fn; },
      }),
    }));
    vi.doMock("@/integrations/supabase/auth-middleware", () => ({
      requireSupabaseAuth: {},
    }));

    const { sendTestPush } = await import("@/lib/push-admin.functions");
    const deniedAdminSupabase = {
      from: vi.fn().mockReturnValue({
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockResolvedValue({ data: [{ role: "admin" }], error: null }),
        }),
      }),
      rpc: vi.fn().mockResolvedValue({ data: ["settings.branding"], error: null }),
    };

    await expect(
      (sendTestPush as any)({ data: {}, context: { supabase: deniedAdminSupabase, userId: "u-admin" } }),
    ).rejects.toThrow("settings.general");
  });
});
