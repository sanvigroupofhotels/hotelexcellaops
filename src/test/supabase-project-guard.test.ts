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

  it("rejects missing expectedProjectRef in DEV mode", () => {
    expect(() =>
      assertSafeSupabaseProjectConfig({
        url: "https://ggfkhtmwiozknbfugdtj.supabase.co",
        enforceDevMode: true,
        context: "Test",
      }),
    ).toThrow(/EXPECTED_SUPABASE_PROJECT_REF/);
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
});
