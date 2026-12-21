/**
 * Multi-property hostname resolution, domain configuration, and public link helpers.
 *
 * Keeps Excella's existing custom domains intact while giving Hotel The Sunrise Inn
 * a working fallback URL today and an explicit allowlisted domain map for activation.
 */

export const DEFAULT_PROPERTY_ID = "hotel-excella";
export const SUNRISE_INN_PROPERTY_ID = "hotel-the-sunrise-inn";
export const DEFAULT_RECEPTION_PHONE = "+91 9985908131";

export interface PropertyRecordLike {
  id: string;
  name?: string | null;
  code?: string | null;
  phone?: string | null;
  address?: string | null;
  booking_prefix?: string | null;
  invoice_prefix?: string | null;
}

export interface PropertyDomainConfig {
  id: string;
  name: string;
  shortName: string;
  code?: string;
  bookingDomain: string;
  opsDomain: string;
  guestDomain: string;
  foodMenuDomain: string;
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
    code: "HEX",
    bookingDomain: "book.hotelexcella.in",
    opsDomain: "ops.hotelexcella.in",
    guestDomain: "guest.hotelexcella.in",
    foodMenuDomain: "foodmenu.hotelexcella.in",
    customDomainActive: true,
    websiteUrl: "https://hotelexcella.in",
    defaultPhone: DEFAULT_RECEPTION_PHONE,
    publicBookingUrl: "https://book.hotelexcella.in",
    customBookingUrl: "https://book.hotelexcella.in",
    guestPortalOrigin: "https://guest.hotelexcella.in",
  },
  [SUNRISE_INN_PROPERTY_ID]: {
    id: SUNRISE_INN_PROPERTY_ID,
    name: "Hotel The Sunrise Inn",
    shortName: "The Sunrise Inn",
    code: "TSI",
    bookingDomain: "book.thesunriseinn.in",
    opsDomain: "ops.thesunriseinn.in",
    guestDomain: "guest.thesunriseinn.in",
    foodMenuDomain: "foodmenu.thesunriseinn.in",
    customDomainActive: false,
    websiteUrl: "",
    defaultPhone: "",
    publicBookingUrl: "https://book.hotelexcella.in?property=hotel-the-sunrise-inn",
    customBookingUrl: "https://book.thesunriseinn.in",
    guestPortalOrigin: "https://guest.hotelexcella.in",
  },
};

const BUILTIN_PROPERTY_IDS = new Set([DEFAULT_PROPERTY_ID, SUNRISE_INN_PROPERTY_ID]);
const DYNAMIC_PROPERTY_DOMAINS = new Map<string, PropertyDomainConfig>();

type HostKind = "booking" | "ops" | "guest" | "foodmenu";
const EXACT_HOST_ALLOWLIST = new Map<string, { propertyId: string; kind: HostKind; active: boolean }>();
for (const cfg of Object.values(PROPERTY_DOMAINS)) {
  EXACT_HOST_ALLOWLIST.set(cfg.bookingDomain.toLowerCase(), { propertyId: cfg.id, kind: "booking", active: cfg.customDomainActive });
  EXACT_HOST_ALLOWLIST.set(cfg.opsDomain.toLowerCase(), { propertyId: cfg.id, kind: "ops", active: cfg.customDomainActive });
  EXACT_HOST_ALLOWLIST.set(cfg.guestDomain.toLowerCase(), { propertyId: cfg.id, kind: "guest", active: cfg.customDomainActive });
  EXACT_HOST_ALLOWLIST.set(cfg.foodMenuDomain.toLowerCase(), { propertyId: cfg.id, kind: "foodmenu", active: cfg.customDomainActive });
}

export function humanizePropertySlug(propertyId: string): string {
  return (propertyId || "")
    .trim()
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ") || "Hotel";
}

/**
 * Dynamically build domain/link configuration for any property row from the `properties` table,
 * allowing zero-code launch of new properties while keeping verified live domains intact.
 */
export function buildPropertyDomainConfig(property: PropertyRecordLike): PropertyDomainConfig {
  const id = (property.id || "").trim() || DEFAULT_PROPERTY_ID;
  const base = PROPERTY_DOMAINS[id];
  if (base) {
    const name = property.name?.trim() || base.name;
    return {
      ...base,
      name,
      shortName: id === DEFAULT_PROPERTY_ID ? name : (name.replace(/^hotel\s+(the\s+)?/i, "").trim() || base.shortName),
      code: property.code?.trim() || base.code,
      defaultPhone: property.phone?.trim() || base.defaultPhone,
    };
  }

  const name = property.name?.trim() || humanizePropertySlug(id);
  const shortName = name.replace(/^hotel\s+(the\s+)?/i, "").trim() || name;
  const domainSlug = id.replace(/[^a-z0-9]/gi, "").toLowerCase() || "property";
  return {
    id,
    name,
    shortName,
    code: property.code?.trim() || undefined,
    bookingDomain: `book.${domainSlug}.in`,
    opsDomain: `ops.${domainSlug}.in`,
    guestDomain: `guest.${domainSlug}.in`,
    foodMenuDomain: `foodmenu.${domainSlug}.in`,
    customDomainActive: false,
    websiteUrl: "",
    defaultPhone: property.phone?.trim() || "",
    publicBookingUrl: `https://book.hotelexcella.in?property=${encodeURIComponent(id)}`,
    customBookingUrl: `https://book.${domainSlug}.in`,
    guestPortalOrigin: "https://guest.hotelexcella.in",
  };
}

/** Sync active `properties` table records into runtime config so newly added hotels work zero-code. */
export function registerDynamicProperties(properties: PropertyRecordLike[]): void {
  DYNAMIC_PROPERTY_DOMAINS.clear();
  for (const prop of properties) {
    const id = (prop?.id ?? "").trim();
    if (!id) continue;
    DYNAMIC_PROPERTY_DOMAINS.set(id, buildPropertyDomainConfig(prop));
  }
}

export function isKnownPropertyId(propertyId?: string | null, loadedProperties?: PropertyRecordLike[]): boolean {
  const id = (propertyId ?? "").trim();
  if (!id) return false;
  if (BUILTIN_PROPERTY_IDS.has(id) || DYNAMIC_PROPERTY_DOMAINS.has(id)) return true;
  if (loadedProperties?.some((p) => p.id === id)) return true;
  return false;
}

export function normalizePropertyId(propertyId?: string | null): string {
  const trimmed = (propertyId ?? "").trim();
  if (!trimmed) return DEFAULT_PROPERTY_ID;
  if (BUILTIN_PROPERTY_IDS.has(trimmed) || DYNAMIC_PROPERTY_DOMAINS.has(trimmed)) return trimmed;
  return trimmed;
}

/** Per-property key in `app_settings`: legacy unprefixed key for default Excella, namespaced for secondary properties. */
export function scopedSettingKey(baseKey: string, propertyId?: string | null): string {
  const id = normalizePropertyId(propertyId);
  return id === DEFAULT_PROPERTY_ID ? baseKey : `${baseKey}:${id}`;
}

export function getPropertyDomainConfig(
  propertyId?: string | null,
  propertyRecord?: PropertyRecordLike | null,
): PropertyDomainConfig {
  const id = normalizePropertyId(propertyId);
  if (propertyRecord && propertyRecord.id === id) {
    return buildPropertyDomainConfig(propertyRecord);
  }
  const dynamic = DYNAMIC_PROPERTY_DOMAINS.get(id);
  if (dynamic) return dynamic;
  const builtin = PROPERTY_DOMAINS[id];
  if (builtin) return builtin;
  if (id !== DEFAULT_PROPERTY_ID) {
    return buildPropertyDomainConfig({ id, name: propertyRecord?.name });
  }
  return PROPERTY_DOMAINS[DEFAULT_PROPERTY_ID];
}

export function getPropertyDisplayName(
  propertyId?: string | null,
  propertyRecord?: PropertyRecordLike | null,
): string {
  return getPropertyDomainConfig(propertyId, propertyRecord).name;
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
  loadedProperties?: PropertyRecordLike[],
): PropertyRequestResolution {
  const host = cleanHostname(hostname);
  const hostEntry = EXACT_HOST_ALLOWLIST.get(host) ?? null;
  const trimmedSearch = typeof searchParam === "string" ? searchParam.trim() : "";

  if (trimmedSearch && !isKnownPropertyId(trimmedSearch, loadedProperties)) {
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

export function isBookingHost(hostname?: string | null): boolean {
  const clean = (hostname ?? "").trim().toLowerCase().split(":")[0];
  if (!clean) return false;
  const allow = EXACT_HOST_ALLOWLIST.get(clean);
  if (allow) return allow.kind === "booking";
  return clean.startsWith("book.");
}

export function isFoodMenuHost(hostname?: string | null): boolean {
  const clean = (hostname ?? "").trim().toLowerCase().split(":")[0];
  if (!clean) return false;
  const allow = EXACT_HOST_ALLOWLIST.get(clean);
  if (allow) return allow.kind === "foodmenu";
  return clean.startsWith("foodmenu.");
}

export function getPublicFoodMenuUrl(
  propertyId?: string | null,
  params?: Record<string, string | undefined | null>,
): string {
  const cfg = getPropertyDomainConfig(propertyId);
  const origin =
    cfg.customDomainActive && cfg.foodMenuDomain
      ? `https://${cfg.foodMenuDomain}`
      : "https://foodmenu.hotelexcella.in";
  const qs = new URLSearchParams();
  if (cfg.id !== DEFAULT_PROPERTY_ID) qs.set("property", cfg.id);
  for (const [k, v] of Object.entries(params ?? {})) {
    if (v && v.trim()) qs.set(k, v.trim());
  }
  const str = qs.toString();
  return str ? `${origin}?${str}` : origin;
}
