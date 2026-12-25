import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertSafeSupabaseProjectConfig,
  DEV_SUPABASE_PROJECT_REF,
  extractSupabaseProjectRef,
  isDevModeEnforced,
  PRODUCTION_SUPABASE_PROJECT_REF,
} from "@/lib/supabase-project-guard";

const ROOT = process.cwd();

describe("supabase-project-guard", () => {
  it("extracts project ref from standard Supabase URLs", () => {
    expect(extractSupabaseProjectRef("https://ggfkhtmwiozknbfugdtj.supabase.co")).toBe(DEV_SUPABASE_PROJECT_REF);
    expect(extractSupabaseProjectRef("https://zkvstlhjrzvdsllasvsx.supabase.co/rest/v1")).toBe(PRODUCTION_SUPABASE_PROJECT_REF);
    expect(extractSupabaseProjectRef("not-a-url")).toBeNull();
  });

  it("defaults to DEV_SUPABASE_PROJECT_REF in DEV mode when expectedProjectRef is omitted", () => {
    expect(
      assertSafeSupabaseProjectConfig({
        url: `https://${DEV_SUPABASE_PROJECT_REF}.supabase.co`,
        enforceDevMode: true,
        context: "Test",
      }),
    ).toEqual({
      url: `https://${DEV_SUPABASE_PROJECT_REF}.supabase.co`,
      projectRef: DEV_SUPABASE_PROJECT_REF,
    });

    expect(() =>
      assertSafeSupabaseProjectConfig({
        url: `https://${PRODUCTION_SUPABASE_PROJECT_REF}.supabase.co`,
        enforceDevMode: true,
        context: "Test",
      }),
    ).toThrow(/zkvstlhjrzvdsllasvsx.*forbidden/i);

    expect(() =>
      assertSafeSupabaseProjectConfig({
        url: "https://someotherproj.supabase.co",
        enforceDevMode: true,
        context: "Test",
      }),
    ).toThrow(/does not match expected project \(ggfkhtmwiozknbfugdtj\)/);
  });

  it("rejects Production project ref in DEV mode even if expectedProjectRef is set to Production", () => {
    expect(() =>
      assertSafeSupabaseProjectConfig({
        url: `https://${PRODUCTION_SUPABASE_PROJECT_REF}.supabase.co`,
        projectId: PRODUCTION_SUPABASE_PROJECT_REF,
        expectedProjectRef: PRODUCTION_SUPABASE_PROJECT_REF,
        enforceDevMode: true,
        context: "Test",
      }),
    ).toThrow(/zkvstlhjrzvdsllasvsx.*forbidden/i);
  });

  it("rejects Production URL or projectId when expecting DEV", () => {
    expect(() =>
      assertSafeSupabaseProjectConfig({
        url: `https://${PRODUCTION_SUPABASE_PROJECT_REF}.supabase.co`,
        expectedProjectRef: DEV_SUPABASE_PROJECT_REF,
        enforceDevMode: true,
      }),
    ).toThrow(/zkvstlhjrzvdsllasvsx/);

    expect(() =>
      assertSafeSupabaseProjectConfig({
        url: `https://${DEV_SUPABASE_PROJECT_REF}.supabase.co`,
        projectId: PRODUCTION_SUPABASE_PROJECT_REF,
        expectedProjectRef: DEV_SUPABASE_PROJECT_REF,
        enforceDevMode: true,
      }),
    ).toThrow(/does not match URL project/);
  });

  it("rejects mismatched project ref even outside DEV mode when expectedProjectRef is set", () => {
    expect(() =>
      assertSafeSupabaseProjectConfig({
        url: "https://otherproject123.supabase.co",
        expectedProjectRef: DEV_SUPABASE_PROJECT_REF,
        enforceDevMode: false,
      }),
    ).toThrow(/does not match expected project/);
  });

  it("passes when DEV URL, projectId, and expectedProjectRef all match ggfkhtmwiozknbfugdtj", () => {
    expect(
      assertSafeSupabaseProjectConfig({
        url: `https://${DEV_SUPABASE_PROJECT_REF}.supabase.co`,
        projectId: DEV_SUPABASE_PROJECT_REF,
        expectedProjectRef: DEV_SUPABASE_PROJECT_REF,
        enforceDevMode: true,
      }),
    ).toEqual({
      url: `https://${DEV_SUPABASE_PROJECT_REF}.supabase.co`,
      projectRef: DEV_SUPABASE_PROJECT_REF,
    });
  });

  it("allows Production in non-DEV mode when expectedProjectRef is unset", () => {
    expect(
      assertSafeSupabaseProjectConfig({
        url: `https://${PRODUCTION_SUPABASE_PROJECT_REF}.supabase.co`,
        projectId: PRODUCTION_SUPABASE_PROJECT_REF,
        enforceDevMode: false,
      }),
    ).toEqual({
      url: `https://${PRODUCTION_SUPABASE_PROJECT_REF}.supabase.co`,
      projectRef: PRODUCTION_SUPABASE_PROJECT_REF,
    });
  });

  it("detects explicit DEV enforcement flags", () => {
    expect(isDevModeEnforced({ HEOS_DEV_ONLY: "true" })).toBe(true);
    expect(isDevModeEnforced({ VITE_HEOS_DEV_ONLY: "true" })).toBe(true);
  });

  it("wires assertSafeSupabaseProjectConfig before createClient across all 5 client paths", () => {
    const files = [
      "src/integrations/supabase/client.ts",
      "src/integrations/supabase/client.server.ts",
      "src/integrations/supabase/auth-middleware.ts",
      "src/lib/mcp/supabase.ts",
      "src/lib/ota-email-sync-runner.ts",
    ];
    for (const rel of files) {
      const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
      const guardIdx = src.indexOf("assertSafeSupabaseProjectConfig(");
      const clientIdx = src.lastIndexOf("createClient");
      expect(guardIdx, `${rel} must call assertSafeSupabaseProjectConfig`).toBeGreaterThan(-1);
      expect(guardIdx, `${rel} must guard before createClient`).toBeLessThan(clientIdx);
    }
  });

  it("runtime: supabaseAdmin and supabaseForUser reject Production when HEOS_DEV_ONLY=true", async () => {
    const prevUrl = process.env.SUPABASE_URL;
    const prevKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const prevPub = process.env.SUPABASE_PUBLISHABLE_KEY;
    const prevDev = process.env.HEOS_DEV_ONLY;
    const prevExp = process.env.EXPECTED_SUPABASE_PROJECT_REF;
    const prevProj = process.env.SUPABASE_PROJECT_ID;
    try {
      process.env.SUPABASE_URL = `https://${PRODUCTION_SUPABASE_PROJECT_REF}.supabase.co`;
      process.env.SUPABASE_SERVICE_ROLE_KEY = "dummy-service-key";
      process.env.SUPABASE_PUBLISHABLE_KEY = "sb_publishable_dummy";
      process.env.SUPABASE_PROJECT_ID = PRODUCTION_SUPABASE_PROJECT_REF;
      process.env.HEOS_DEV_ONLY = "true";
      delete process.env.EXPECTED_SUPABASE_PROJECT_REF;

      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      expect(() => (supabaseAdmin as any).from("bookings")).toThrow(/zkvstlhjrzvdsllasvsx.*forbidden/i);

      const { supabaseForUser } = await import("@/lib/mcp/supabase");
      expect(() =>
        supabaseForUser({ getToken: () => "tok" } as any),
      ).toThrow(/zkvstlhjrzvdsllasvsx.*forbidden/i);
    } finally {
      if (prevUrl === undefined) delete process.env.SUPABASE_URL;
      else process.env.SUPABASE_URL = prevUrl;
      if (prevKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      else process.env.SUPABASE_SERVICE_ROLE_KEY = prevKey;
      if (prevPub === undefined) delete process.env.SUPABASE_PUBLISHABLE_KEY;
      else process.env.SUPABASE_PUBLISHABLE_KEY = prevPub;
      if (prevDev === undefined) delete process.env.HEOS_DEV_ONLY;
      else process.env.HEOS_DEV_ONLY = prevDev;
      if (prevExp === undefined) delete process.env.EXPECTED_SUPABASE_PROJECT_REF;
      else process.env.EXPECTED_SUPABASE_PROJECT_REF = prevExp;
      if (prevProj === undefined) delete process.env.SUPABASE_PROJECT_ID;
      else process.env.SUPABASE_PROJECT_ID = prevProj;
    }
  });
});
