/**
 * Shared PostgreSQL-backed rate limiter for public HTTP endpoints and portal lookups.
 * Reuses `public.consume_portal_lookup_attempt` (migration 0103) with a namespace prefix
 * so counters are isolated per endpoint and shared across serverless isolates.
 */

export class PublicRateLimitError extends Error {
  readonly status = 429;
  constructor(message = "Too many requests. Please wait a few minutes and try again.") {
    super(message);
    this.name = "PublicRateLimitError";
  }
}

const isolateRateLimitBuckets = new Map<string, { windowStartMs: number; count: number }>();
const MAX_ISOLATE_BUCKETS = 2000;
let lastSharedPruneAtMs = 0;
const SHARED_PRUNE_INTERVAL_MS = 5 * 60_000;

function assertIsolateRateLimit(key: string, maxAttempts: number, windowMs: number, nowMs: number) {
  if (isolateRateLimitBuckets.size >= 500) {
    for (const [k, b] of isolateRateLimitBuckets) {
      if (nowMs - b.windowStartMs >= windowMs) {
        isolateRateLimitBuckets.delete(k);
      }
    }
    while (isolateRateLimitBuckets.size >= MAX_ISOLATE_BUCKETS) {
      const oldestKey = isolateRateLimitBuckets.keys().next().value;
      if (!oldestKey) break;
      isolateRateLimitBuckets.delete(oldestKey);
    }
  }
  const existing = isolateRateLimitBuckets.get(key);
  if (!existing || nowMs - existing.windowStartMs >= windowMs) {
    isolateRateLimitBuckets.set(key, { windowStartMs: nowMs, count: 1 });
    return;
  }
  if (existing.count >= maxAttempts) {
    throw new PublicRateLimitError();
  }
  existing.count += 1;
}

export function extractClientIp(request: Request): string {
  const cfIp = request.headers.get("cf-connecting-ip")?.trim();
  if (cfIp) return cfIp;
  const xff = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (xff) return xff;
  return "anonymous";
}

export async function consumeSharedPublicRateLimit(
  supabaseAdmin: any,
  opts: {
    namespace: string;
    clientKey: string;
    maxAttempts: number;
    windowMinutes?: number;
    nowMs?: number;
  },
): Promise<void> {
  const windowMinutes = opts.windowMinutes ?? 15;
  const cleanKey = (opts.clientKey || "anonymous").trim().toLowerCase() || "anonymous";
  const namespacedKey = `${opts.namespace}:${cleanKey}`;

  if (typeof supabaseAdmin?.rpc === "function") {
    const { data, error } = await supabaseAdmin.rpc("consume_portal_lookup_attempt", {
      p_client_key: namespacedKey,
      p_window_minutes: windowMinutes,
      p_max_attempts: opts.maxAttempts,
    });
    if (!error) {
      const nowMs = opts.nowMs ?? Date.now();
      if (nowMs - lastSharedPruneAtMs >= SHARED_PRUNE_INTERVAL_MS && typeof supabaseAdmin?.from === "function") {
        lastSharedPruneAtMs = nowMs;
        try {
          const tableQuery = supabaseAdmin.from("portal_lookup_rate_limits");
          if (typeof tableQuery?.delete === "function") {
            const staleBefore = new Date(nowMs - Math.max(windowMinutes, 60) * 60_000).toISOString();
            await tableQuery.delete().lt("window_started_at", staleBefore);
          }
        } catch {
          /* best-effort cleanup of expired rate-limit rows */
        }
      }
      if (data && data.allowed === false) {
        throw new PublicRateLimitError();
      }
      return;
    }
    if (error.code !== "PGRST202") {
      throw error;
    }
  }

  assertIsolateRateLimit(
    namespacedKey,
    opts.maxAttempts,
    windowMinutes * 60_000,
    opts.nowMs ?? Date.now(),
  );
}
