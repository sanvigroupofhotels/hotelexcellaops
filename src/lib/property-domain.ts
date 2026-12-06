/**
 * Multi-property hostname resolution, domain configuration, and public link helpers.
 *
 * Keeps Excella's existing custom domains intact while giving Hotel The Sunrise Inn
 * a working fallback URL today and an explicit allowlisted domain map for activation.
 */

export const DEFAULT_PROPERTY_ID = "hotel-excella";
export const SUNRISE_INN_PROPERTY_ID = "hotel-the-sunrise-inn";
export const DEFAULT_RECEPTION_PHONE = "+91 9985908131";

export interface PropertyDomainConfig {
  id: string;
  name: string;
  shortName: string;
  bookingDomain: string;
  opsDomain: string;
  guestDomain: string;
  /** Whether dedicated custom domains (book/ops/guest) for this property are verified & live in DNS/Lovable. */
  customDomainActive: boolean;
  websiteUrl: string;
  defaultPhone: string;
  /** Live URL used today when the property's dedicated booking domain is not yet pointed. */
  publicBookingUrl: string;
  /** Future custom domain URL once DNS is pointed to the booking engine. */
  customBookingUrl: string;
  /** Live origin used for guest portal links. */
  guestPortalOrigin: string;
}

export const PROPERTY_DOMAINS: Record<string, PropertyDomainConfig> = {
  [DEFAULT_PROPERTY_ID]: {
    id: DEFAULT_PROPERTY_ID,
    name: "Hotel Excella",
    shortName: "Hotel Excella",
    bookingDomain: "book.hotelexcella.in",
    opsDomain: "ops.hotelexcella.in",
    guestDomain: "guest.hotelexcella.in",
    customDomainActive: true,
    websiteUrl: "https://hotelexcella.in",
    defaultPhone: DEFAULT_RECEPTION_PHONE,
    publicBookingUrl: "https://book.hotelexcella.in/whatsapp-booking",
    customBookingUrl: "https://book.hotelexcella.in/whatsapp-booking",
    guestPortalOrigin: "https://guest.hotelexcella.in",
  },
  [SUNRISE_INN_PROPERTY_ID]: {
    id: SUNRISE_INN_PROPERTY_ID,
    name: "Hotel The Sunrise Inn",
    shortName: "The Sunrise Inn",
    bookingDomain: "book.thesunriseinn.in",
    opsDomain: "ops.thesunriseinn.in",
    guestDomain: "guest.thesunriseinn.in",
    customDomainActive: false,
    websiteUrl: "",
    defaultPhone: "",
    publicBookingUrl: "https://book.hotelexcella.in/whatsapp-booking?property=hotel-the-sunrise-inn",
    customBookingUrl: "https://book.thesunriseinn.in/whatsapp-booking",
    guestPortalOrigin: "https://guest.hotelexcella.in",
  },
};

const KNOWN_PROPERTY_IDS = new Set([DEFAULT_PROPERTY_ID, SUNRISE_INN_PROPERTY_ID]);

type HostKind = "booking" | "ops" | "guest";
const EXACT_HOST_ALLOWLIST = new Map<string, { propertyId: string; kind: HostKind; active: boolean }>();
for (const cfg of Object.values(PROPERTY_DOMAINS)) {
  EXACT_HOST_ALLOWLIST.set(cfg.bookingDomain.toLowerCase(), { propertyId: cfg.id, kind: "booking", active: cfg.customDomainActive });
  EXACT_HOST_ALLOWLIST.set(cfg.opsDomain.toLowerCase(), { propertyId: cfg.id, kind: "ops", active: cfg.customDomainActive });
  EXACT_HOST_ALLOWLIST.set(cfg.guestDomain.toLowerCase(), { propertyId: cfg.id, kind: "guest", active: cfg.customDomainActive });
}

export function isKnownPropertyId(propertyId?: string | null): boolean {
  return !!propertyId && KNOWN_PROPERTY_IDS.has(propertyId.trim());
}

export function normalizePropertyId(propertyId?: string | null): string {
  const trimmed = (propertyId ?? "").trim();
  if (KNOWN_PROPERTY_IDS.has(trimmed)) return trimmed;
  return trimmed || DEFAULT_PROPERTY_ID;
}

/** Per-property key in `app_settings`: legacy unprefixed key for default Excella, namespaced for secondary properties. */
export function scopedSettingKey(baseKey: string, propertyId?: string | null): string {
  const id = normalizePropertyId(propertyId);
  return id === DEFAULT_PROPERTY_ID ? baseKey : `${baseKey}:${id}`;
}

export function getPropertyDomainConfig(propertyId?: string | null): PropertyDomainConfig {
  const id = normalizePropertyId(propertyId);
  return PROPERTY_DOMAINS[id] ?? PROPERTY_DOMAINS[DEFAULT_PROPERTY_ID];
}

export function getPropertyDisplayName(propertyId?: string | null): string {
  return getPropertyDomainConfig(propertyId).name;
}

function cleanHostname(raw: string): string {
  return (raw || "").trim().toLowerCase().replace(/:\d+$/, "");
}

export interface PropertyRequestResolution {
  propertyId: string | null;
  hostPropertyId: string | null;
  hostKind: HostKind | null;
  isAllowedCustomHost: boolean;
  error?: string;
}

/**
 * Deterministic host vs `?property=` precedence using explicit allowlists (no loose substring matching).
 *
 * Rules:
 * 1. Unknown `?property=` values fail explicitly (`propertyId: null`, `error` set).
 * 2. Dedicated secondary-property hosts (`book.thesunriseinn.in`, `guest.thesunriseinn.in`, `ops.thesunriseinn.in`)
 *    always resolve to `hotel-the-sunrise-inn` and ignore conflicting `?property=hotel-excella`.
 * 3. Dedicated Excella hosts (`*.hotelexcella.in`) default to `hotel-excella`; while `hotel-the-sunrise-inn`
 *    custom domains are inactive (`customDomainActive === false`), `book.hotelexcella.in` and `guest.hotelexcella.in`
 *    accept `?property=hotel-the-sunrise-inn` as the approved fallback host. Once Sunrise custom domains are marked
 *    active, Excella custom hosts ignore conflicting query params too.
 * 4. Preview / localhost / unmapped hosts allow a valid `?property=` param, defaulting to `hotel-excella`.
 */
export function resolvePropertyRequest(
  hostname: string,
  searchParam?: string | null,
): PropertyRequestResolution {
  const host = cleanHostname(hostname);
  const hostEntry = EXACT_HOST_ALLOWLIST.get(host) ?? null;
  const trimmedSearch = typeof searchParam === "string" ? searchParam.trim() : "";

  if (trimmedSearch && !KNOWN_PROPERTY_IDS.has(trimmedSearch)) {
    return {
      propertyId: null,
      hostPropertyId: hostEntry?.propertyId ?? null,
      hostKind: hostEntry?.kind ?? null,
      isAllowedCustomHost: !!hostEntry,
      error: "Unknown hotel property requested.",
    };
  }

  if (hostEntry) {
    // Dedicated secondary host always owns its property regardless of conflicting query overrides.
    if (hostEntry.propertyId !== DEFAULT_PROPERTY_ID) {
      return {
        propertyId: hostEntry.propertyId,
        hostPropertyId: hostEntry.propertyId,
        hostKind: hostEntry.kind,
        isAllowedCustomHost: true,
      };
    }

    // Excella custom host: allow fallback `?property=<inactive-secondary>` only while that secondary's custom domain is inactive.
    if (trimmedSearch && trimmedSearch !== DEFAULT_PROPERTY_ID && (hostEntry.kind === "booking" || hostEntry.kind === "guest")) {
      const targetCfg = getPropertyDomainConfig(trimmedSearch);
      if (!targetCfg.customDomainActive) {
        return {
          propertyId: targetCfg.id,
          hostPropertyId: hostEntry.propertyId,
          hostKind: hostEntry.kind,
          isAllowedCustomHost: true,
        };
      }
    }

    return {
      propertyId: hostEntry.propertyId,
      hostPropertyId: hostEntry.propertyId,
      hostKind: hostEntry.kind,
      isAllowedCustomHost: true,
    };
  }

  // Preview, localhost, or empty SSR hostname
  return {
    propertyId: trimmedSearch || DEFAULT_PROPERTY_ID,
    hostPropertyId: null,
    hostKind: null,
    isAllowedCustomHost: false,
  };
}

export function resolvePropertyFromHost(hostname: string, searchParam?: string | null): string {
  return resolvePropertyRequest(hostname, searchParam).propertyId ?? DEFAULT_PROPERTY_ID;
}

/**
 * Checks whether a token-backed booking's true `propertyId` conflicts with an active custom domain host.
 * Returns null if compatible (or preview/shared fallback host), otherwise returns the canonical URL to use.
 */
export function getWrongHostCanonicalPortalUrl(
  hostname: string,
  bookingPropertyId: string,
  tokenOrRef: string,
): string | null {
  const host = cleanHostname(hostname);
  const hostEntry = EXACT_HOST_ALLOWLIST.get(host);
  if (!hostEntry) return null;
  const normBookingProp = normalizePropertyId(bookingPropertyId);
  if (hostEntry.propertyId === normBookingProp) return null;
  // While Sunrise custom domain is inactive, Excella's guest.hotelexcella.in acts as the approved shared host for Sunrise tokens.
  if (hostEntry.propertyId === DEFAULT_PROPERTY_ID && !getPropertyDomainConfig(normBookingProp).customDomainActive) {
    return null;
  }
  return getGuestPortalUrl(normBookingProp, tokenOrRef);
}

export function getPublicBookingUrl(
  propertyId: string,
  opts?: { useCustomDomain?: boolean; hostname?: string | null },
): string {
  const cfg = getPropertyDomainConfig(propertyId);
  if (opts?.useCustomDomain || cfg.customDomainActive) {
    return cfg.customBookingUrl;
  }
  const runtimeHost = opts?.hostname ?? (typeof window !== "undefined" ? window.location.hostname : "");
  const cleanHost = cleanHostname(runtimeHost);
  if (cfg.id === SUNRISE_INN_PROPERTY_ID && cleanHost === cfg.bookingDomain) {
    return cfg.customBookingUrl;
  }
  return cfg.publicBookingUrl;
}

export function getGuestPortalUrl(
  propertyId: string,
  token: string,
  opts?: { useCustomDomain?: boolean; origin?: string | null; hostname?: string | null },
): string {
  const cfg = getPropertyDomainConfig(propertyId);
  const cleanToken = encodeURIComponent(String(token || "").trim());
  if (opts?.useCustomDomain || (cfg.id !== DEFAULT_PROPERTY_ID && cfg.customDomainActive)) {
    return `https://${cfg.guestDomain}/portal/${cleanToken}`;
  }
  const runtimeHost = cleanHostname(opts?.hostname ?? (typeof window !== "undefined" ? window.location.hostname : ""));
  const runtimeOrigin = opts?.origin ?? (typeof window !== "undefined" ? window.location.origin : "");
  if (runtimeHost && runtimeOrigin) {
    if (runtimeHost === cfg.guestDomain) {
      return `${runtimeOrigin}/portal/${cleanToken}`;
    }
    if (runtimeHost === "localhost" || runtimeHost === "127.0.0.1") {
      return `${runtimeOrigin}/portal/${cleanToken}`;
    }
  }
  return `${cfg.guestPortalOrigin}/portal/${cleanToken}`;
}

export function formatPhoneForTel(phone?: string | null, defaultFallback = DEFAULT_RECEPTION_PHONE): string {
  const raw = (phone || defaultFallback).trim();
  const digits = raw.replace(/\D/g, "");
  if (!digits) return "";
  if (digits.length === 10) return `+91${digits}`;
  return `+${digits}`;
}

export function formatPhoneForWa(phone?: string | null, defaultFallback = DEFAULT_RECEPTION_PHONE): string {
  const raw = (phone || defaultFallback).trim();
  const digits = raw.replace(/\D/g, "");
  if (!digits) return "";
  if (digits.length === 10) return `91${digits}`;
  return digits;
}
