import { describe, expect, it } from "vitest";
import { assertIsolatedTestSupabaseEnv } from "@/test/helpers/test-db-preflight";

describe("assertIsolatedTestSupabaseEnv preflight guard", () => {
  const validEnv = {
    HEOS_ISOLATED_TEST_DB: "true",
    TEST_SUPABASE_PROJECT_REF: "heostestref123",
    SUPABASE_URL: "https://heostestref123.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
  };

  it("allows execution when isolated test flags and matching project ref are set", () => {
    expect(assertIsolatedTestSupabaseEnv(validEnv)).toEqual({
      url: "https://heostestref123.supabase.co",
      serviceRoleKey: "test-service-role-key",
      projectRef: "heostestref123",
    });
  });

  it("refuses to run when HEOS_ISOLATED_TEST_DB is not 'true'", () => {
    expect(() =>
      assertIsolatedTestSupabaseEnv({ ...validEnv, HEOS_ISOLATED_TEST_DB: undefined }),
    ).toThrow(/HEOS_ISOLATED_TEST_DB/);
  });

  it("refuses to run when TEST_SUPABASE_PROJECT_REF is missing", () => {
    expect(() =>
      assertIsolatedTestSupabaseEnv({ ...validEnv, TEST_SUPABASE_PROJECT_REF: "" }),
    ).toThrow(/TEST_SUPABASE_PROJECT_REF/);
  });

  it("refuses to run when SUPABASE_URL host does not match TEST_SUPABASE_PROJECT_REF", () => {
    expect(() =>
      assertIsolatedTestSupabaseEnv({
        ...validEnv,
        SUPABASE_URL: "https://prodproject999.supabase.co",
      }),
    ).toThrow(/does not match dedicated test project ref/);
  });

  it("refuses to run when SUPABASE_URL matches VITE_SUPABASE_URL", () => {
    expect(() =>
      assertIsolatedTestSupabaseEnv({
        ...validEnv,
        VITE_SUPABASE_URL: "https://heostestref123.supabase.co",
      }),
    ).toThrow(/matches VITE_SUPABASE_URL/);
  });

  it("explicitly rejects Production project reference even when env vars are internally consistent", () => {
    expect(() =>
      assertIsolatedTestSupabaseEnv({
        HEOS_ISOLATED_TEST_DB: "true",
        TEST_SUPABASE_PROJECT_REF: "zkvstlhjrzvdsllasvsx",
        SUPABASE_URL: "https://zkvstlhjrzvdsllasvsx.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
      }),
    ).toThrow(/zkvstlhjrzvdsllasvsx/);
  });

  it("explicitly rejects Production URL even when TEST_SUPABASE_PROJECT_REF is non-production", () => {
    expect(() =>
      assertIsolatedTestSupabaseEnv({
        ...validEnv,
        SUPABASE_URL: "https://zkvstlhjrzvdsllasvsx.supabase.co",
      }),
    ).toThrow(/zkvstlhjrzvdsllasvsx/);
  });

  it("explicitly rejects VITE_SUPABASE_URL pointing to Production", () => {
    expect(() =>
      assertIsolatedTestSupabaseEnv({
        ...validEnv,
        VITE_SUPABASE_URL: "https://zkvstlhjrzvdsllasvsx.supabase.co",
      }),
    ).toThrow(/zkvstlhjrzvdsllasvsx/);
  });
});
