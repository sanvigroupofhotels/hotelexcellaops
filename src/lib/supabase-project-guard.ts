export const PRODUCTION_SUPABASE_PROJECT_REF = "zkvstlhjrzvdsllasvsx";
export const DEV_SUPABASE_PROJECT_REF = "ggfkhtmwiozknbfugdtj";

export function extractSupabaseProjectRef(rawUrl: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  const match = parsed.hostname.toLowerCase().match(/^([a-z0-9-]+)\.supabase\.co$/);
  return match ? match[1] : null;
}

export interface SafeSupabaseProjectOptions {
  url: string;
  projectId?: string | null;
  expectedProjectRef?: string | null;
  enforceDevMode?: boolean;
  context?: string;
}

/**
 * Validates that a Supabase client URL/project ID matches any explicitly expected
 * project reference, and fails closed against Production (zkvstlhjrzvdsllasvsx)
 * whenever DEV mode or a non-production expected project is active.
 */
export function assertSafeSupabaseProjectConfig(opts: SafeSupabaseProjectOptions): {
  url: string;
  projectRef: string | null;
} {
  const ctx = opts.context ?? "Supabase";
  const url = opts.url.trim();
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`[${ctx}] Refusing to initialize Supabase client: invalid SUPABASE_URL.`);
  }

  const actualRef = extractSupabaseProjectRef(url);
  const explicitProjectId = opts.projectId?.trim() || null;
  if (explicitProjectId && actualRef && explicitProjectId !== actualRef) {
    throw new Error(
      `[${ctx}] Refusing to initialize Supabase client: project ID (${explicitProjectId}) does not match URL project (${actualRef}).`,
    );
  }

  const expected = opts.expectedProjectRef?.trim() || "";
  const devEnforced = Boolean(opts.enforceDevMode);

  if (devEnforced) {
    if (!expected) {
      throw new Error(
        `[${ctx}] Refusing to initialize Supabase client in DEV mode: EXPECTED_SUPABASE_PROJECT_REF / VITE_EXPECTED_SUPABASE_PROJECT_REF is required.`,
      );
    }
    if (
      expected === PRODUCTION_SUPABASE_PROJECT_REF ||
      actualRef === PRODUCTION_SUPABASE_PROJECT_REF ||
      explicitProjectId === PRODUCTION_SUPABASE_PROJECT_REF ||
      parsed.hostname.toLowerCase().includes(PRODUCTION_SUPABASE_PROJECT_REF)
    ) {
      throw new Error(
        `[${ctx}] Refusing to initialize Supabase client in DEV mode: Production project (${PRODUCTION_SUPABASE_PROJECT_REF}) is forbidden.`,
      );
    }
  }

  if (expected) {
    if (
      expected !== PRODUCTION_SUPABASE_PROJECT_REF &&
      (actualRef === PRODUCTION_SUPABASE_PROJECT_REF ||
        explicitProjectId === PRODUCTION_SUPABASE_PROJECT_REF ||
        parsed.hostname.toLowerCase().includes(PRODUCTION_SUPABASE_PROJECT_REF))
    ) {
      throw new Error(
        `[${ctx}] Refusing to initialize Supabase client: Production project (${PRODUCTION_SUPABASE_PROJECT_REF}) does not match expected project (${expected}).`,
      );
    }
    if (actualRef !== expected) {
      throw new Error(
        `[${ctx}] Refusing to initialize Supabase client: actual project (${actualRef ?? parsed.hostname}) does not match expected project (${expected}).`,
      );
    }
  }

  return { url, projectRef: actualRef };
}

export function isDevModeEnforced(envObj?: Record<string, string | undefined>): boolean {
  const metaMode = typeof import.meta !== "undefined" ? (import.meta as any).env?.MODE : undefined;
  const procEnv = envObj ?? (typeof process !== "undefined" ? process.env : undefined);
  return (
    metaMode === "development" ||
    procEnv?.HEOS_DEV_ONLY === "true" ||
    procEnv?.VITE_HEOS_DEV_ONLY === "true"
  );
}
