/**
 * Non-PII Advertising Attribution Contract & Precedence Helpers.
 *
 * Precedence model: Last Non-Direct Click within a configurable window
 * (default 30 days). Direct/untagged visits preserve existing unexpired
 * attribution; paid click IDs or utm_source overwrite it.
 */

export const DEFAULT_ATTRIBUTION_WINDOW_DAYS = 30;
export const ATTRIBUTION_STORAGE_KEY = "heos_attr_v1";

export interface AttributionPayload {
  utm_source?: string | null;
  utm_medium?: string | null;
  utm_campaign?: string | null;
  utm_content?: string | null;
  utm_term?: string | null;
  gclid?: string | null;
  gbraid?: string | null;
  wbraid?: string | null;
  fbclid?: string | null;
  ga_client_id?: string | null;
  /** Explicit opt-in only: true = granted; false/null/undefined = not granted. */
  consent_analytics?: boolean | null;
  captured_at?: string | null;
  landing_path?: string | null;
  referrer_host?: string | null;
}

const cleanStr = (v: unknown, max = 160): string | null => {
  if (typeof v !== "string") return null;
  const trimmed = v.trim();
  return trimmed ? trimmed.slice(0, max) : null;
};

export function resolveAttributionWindowDays(override?: unknown): number {
  const raw =
    override ??
    (typeof process !== "undefined" ? process.env?.ATTRIBUTION_WINDOW_DAYS : undefined);
  const parsed = Number(raw);
  if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 365) {
    return Math.floor(parsed);
  }
  return DEFAULT_ATTRIBUTION_WINDOW_DAYS;
}

export function sanitizeAttribution(raw: Partial<AttributionPayload> | null | undefined): AttributionPayload | null {
  if (!raw || typeof raw !== "object") return null;
  const out: AttributionPayload = {
    utm_source: cleanStr(raw.utm_source, 120),
    utm_medium: cleanStr(raw.utm_medium, 120),
    utm_campaign: cleanStr(raw.utm_campaign, 160),
    utm_content: cleanStr(raw.utm_content, 160),
    utm_term: cleanStr(raw.utm_term, 160),
    gclid: cleanStr(raw.gclid, 200),
    gbraid: cleanStr(raw.gbraid, 200),
    wbraid: cleanStr(raw.wbraid, 200),
    fbclid: cleanStr(raw.fbclid, 200),
    ga_client_id: cleanStr(raw.ga_client_id, 120),
    consent_analytics: typeof raw.consent_analytics === "boolean" ? raw.consent_analytics : null,
    captured_at: cleanStr(raw.captured_at, 40),
    landing_path: cleanStr(raw.landing_path, 200),
    referrer_host: cleanStr(raw.referrer_host, 120),
  };
  return out;
}

export function hasPaidAttributionSignal(attr: AttributionPayload | null | undefined): boolean {
  if (!attr) return false;
  return Boolean(
    attr.gclid ||
      attr.gbraid ||
      attr.wbraid ||
      attr.fbclid ||
      attr.utm_source,
  );
}

export function isAttributionExpired(
  attr: AttributionPayload | null | undefined,
  windowDays = DEFAULT_ATTRIBUTION_WINDOW_DAYS,
  now: Date = new Date(),
): boolean {
  if (!attr?.captured_at) return false;
  const capturedMs = new Date(attr.captured_at).getTime();
  if (Number.isNaN(capturedMs)) return true;
  const maxAgeMs = Math.max(1, windowDays) * 86_400_000;
  return now.getTime() - capturedMs > maxAgeMs;
}

export function parseAttributionFromSearch(
  search: string,
  opts?: {
    landingPath?: string | null;
    referrerHost?: string | null;
    gaClientId?: string | null;
    consentAnalytics?: boolean | null;
    now?: Date;
  },
): AttributionPayload | null {
  const qs = new URLSearchParams(search.startsWith("?") ? search : `?${search}`);
  const nowIso = (opts?.now ?? new Date()).toISOString();
  const candidate = sanitizeAttribution({
    utm_source: qs.get("utm_source"),
    utm_medium: qs.get("utm_medium"),
    utm_campaign: qs.get("utm_campaign"),
    utm_content: qs.get("utm_content"),
    utm_term: qs.get("utm_term"),
    gclid: qs.get("gclid"),
    gbraid: qs.get("gbraid"),
    wbraid: qs.get("wbraid"),
    fbclid: qs.get("fbclid"),
    ga_client_id: opts?.gaClientId ?? null,
    consent_analytics: opts?.consentAnalytics ?? null,
    captured_at: nowIso,
    landing_path: opts?.landingPath ?? null,
    referrer_host: opts?.referrerHost ?? null,
  });
  if (!candidate) return null;
  if (!hasPaidAttributionSignal(candidate) && candidate.consent_analytics == null && !candidate.ga_client_id) {
    return null;
  }
  return candidate;
}

/**
 * Last Non-Direct Click merge:
 * - Expired existing attribution is discarded.
 * - Incoming paid click IDs or utm_source overwrite existing attribution.
 * - Direct/untagged visits preserve unexpired existing attribution while updating consent/ga_client_id if provided.
 */
export function mergeAttribution(
  existing: AttributionPayload | null | undefined,
  incoming: AttributionPayload | null | undefined,
  windowDays = DEFAULT_ATTRIBUTION_WINDOW_DAYS,
  now: Date = new Date(),
): AttributionPayload | null {
  const cleanExisting = existing && !isAttributionExpired(existing, windowDays, now)
    ? sanitizeAttribution(existing)
    : null;
  const cleanIncoming = sanitizeAttribution(incoming);

  if (cleanIncoming && hasPaidAttributionSignal(cleanIncoming)) {
    return {
      ...cleanIncoming,
      ga_client_id: cleanIncoming.ga_client_id ?? cleanExisting?.ga_client_id ?? null,
      consent_analytics:
        typeof cleanIncoming.consent_analytics === "boolean"
          ? cleanIncoming.consent_analytics
          : (cleanExisting?.consent_analytics ?? null),
      captured_at: cleanIncoming.captured_at ?? now.toISOString(),
    };
  }

  if (cleanExisting) {
    return {
      ...cleanExisting,
      ga_client_id: cleanIncoming?.ga_client_id ?? cleanExisting.ga_client_id ?? null,
      consent_analytics:
        typeof cleanIncoming?.consent_analytics === "boolean"
          ? cleanIncoming.consent_analytics
          : (cleanExisting.consent_analytics ?? null),
    };
  }

  return cleanIncoming;
}

/**
 * Booking inherits attribution from its source lead only when the booking
 * has no paid attribution signal of its own.
 */
export function inheritBookingAttribution(
  bookingAttr: AttributionPayload | null | undefined,
  leadAttr: AttributionPayload | null | undefined,
  windowDays = DEFAULT_ATTRIBUTION_WINDOW_DAYS,
  now: Date = new Date(),
): AttributionPayload | null {
  const cleanBooking = bookingAttr && !isAttributionExpired(bookingAttr, windowDays, now)
    ? sanitizeAttribution(bookingAttr)
    : null;
  if (cleanBooking && hasPaidAttributionSignal(cleanBooking)) {
    return cleanBooking;
  }
  const cleanLead = leadAttr && !isAttributionExpired(leadAttr, windowDays, now)
    ? sanitizeAttribution(leadAttr)
    : null;
  if (cleanLead) {
    return {
      ...cleanLead,
      consent_analytics:
        typeof cleanBooking?.consent_analytics === "boolean"
          ? cleanBooking.consent_analytics
          : (cleanLead.consent_analytics ?? null),
      ga_client_id: cleanBooking?.ga_client_id ?? cleanLead.ga_client_id ?? null,
    };
  }
  return cleanBooking;
}

export function appendAttributionToUrl(rawUrl: string, attr: AttributionPayload | null | undefined): string {
  if (!attr) return rawUrl;
  try {
    const u = new URL(rawUrl);
    const keys = [
      "utm_source",
      "utm_medium",
      "utm_campaign",
      "utm_content",
      "utm_term",
      "gclid",
      "gbraid",
      "wbraid",
      "fbclid",
    ] as const;
    for (const k of keys) {
      const val = attr[k];
      if (val && !u.searchParams.has(k)) {
        u.searchParams.set(k, val);
      }
    }
    return u.toString();
  } catch {
    return rawUrl;
  }
}

export function loadStoredAttribution(
  windowDays = DEFAULT_ATTRIBUTION_WINDOW_DAYS,
  now: Date = new Date(),
): AttributionPayload | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage?.getItem(ATTRIBUTION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = sanitizeAttribution(JSON.parse(raw));
    if (!parsed || isAttributionExpired(parsed, windowDays, now)) {
      window.localStorage?.removeItem(ATTRIBUTION_STORAGE_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function saveStoredAttribution(attr: AttributionPayload | null): void {
  if (typeof window === "undefined") return;
  try {
    if (!attr || attr.consent_analytics === false) {
      window.localStorage?.removeItem(ATTRIBUTION_STORAGE_KEY);
      return;
    }
    window.localStorage?.setItem(ATTRIBUTION_STORAGE_KEY, JSON.stringify(attr));
  } catch {
    // Ignore storage quota/privacy mode errors
  }
}
