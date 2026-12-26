export const PRODUCTION_PROJECT_REF = "zkvstlhjrzvdsllasvsx";

export interface IsolatedTestDbConfig {
  url: string;
  serviceRoleKey: string;
  projectRef: string;
}

/**
 * Fail-closed preflight guard ensuring database integration tests can only run
 * when explicitly pointed at a dedicated, isolated test Supabase project.
 */
export function assertIsolatedTestSupabaseEnv(
  env: Record<string, string | undefined> = process.env,
): IsolatedTestDbConfig {
  if (env.HEOS_ISOLATED_TEST_DB !== "true") {
    throw new Error(
      "Refusing to run database integration tests: HEOS_ISOLATED_TEST_DB must be set to 'true'.",
    );
  }

  const url = env.TEST_SUPABASE_URL?.trim() || env.SUPABASE_URL?.trim() || "";
  const serviceRoleKey =
    env.TEST_SUPABASE_SERVICE_ROLE_KEY?.trim() || env.SUPABASE_SERVICE_ROLE_KEY?.trim() || "";
  const projectRef = env.TEST_SUPABASE_PROJECT_REF?.trim() ?? "";

  if (!url || !serviceRoleKey) {
    throw new Error(
      "Refusing to run database integration tests: TEST_SUPABASE_URL/SUPABASE_URL and service role key are required.",
    );
  }

  if (!projectRef) {
    throw new Error(
      "Refusing to run database integration tests: TEST_SUPABASE_PROJECT_REF must explicitly identify the dedicated test project.",
    );
  }

  if (projectRef === PRODUCTION_PROJECT_REF || url.includes(PRODUCTION_PROJECT_REF)) {
    throw new Error(
      `Refusing to run database integration tests: Production project reference (${PRODUCTION_PROJECT_REF}) is explicitly forbidden.`,
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(
      "Refusing to run database integration tests: SUPABASE_URL is not a valid URL.",
    );
  }

  const isLocalHost =
    projectRef === "local" &&
    (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost");
  const expectedSupabaseHost = `${projectRef}.supabase.co`;
  const isExpectedTestHost =
    parsed.protocol === "https:" && parsed.hostname === expectedSupabaseHost;

  if (!isLocalHost && !isExpectedTestHost) {
    throw new Error(
      `Refusing to run database integration tests: SUPABASE_URL host (${parsed.hostname}) does not match dedicated test project ref (${projectRef}).`,
    );
  }

  const explicitTestUrl = env.TEST_SUPABASE_URL?.trim();
  const viteUrl = env.VITE_SUPABASE_URL?.trim();
  if (!explicitTestUrl && viteUrl && viteUrl.includes(PRODUCTION_PROJECT_REF)) {
    throw new Error(
      `Refusing to run database integration tests: VITE_SUPABASE_URL targets forbidden Production project (${PRODUCTION_PROJECT_REF}).`,
    );
  }
  if (!explicitTestUrl && viteUrl && !isLocalHost) {
    try {
      const parsedVite = new URL(viteUrl);
      if (parsedVite.hostname === parsed.hostname) {
        throw new Error(
          "Refusing to run database integration tests: SUPABASE_URL matches VITE_SUPABASE_URL.",
        );
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith("Refusing to run")) {
        throw err;
      }
    }
  }

  return { url, serviceRoleKey, projectRef };
}
