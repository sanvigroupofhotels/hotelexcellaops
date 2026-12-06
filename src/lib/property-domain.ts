/**
 * Multi-property hostname resolution, domain configuration, and public link helpers.
 *
 * Keeps Excella's existing custom domains intact while giving Hotel The Sunrise Inn
 * a working fallback URL today and a ready domain map for its dedicated custom domains.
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
    websiteUrl: "https://thesunriseinn.in",
    defaultPhone: DEFAULT_RECEPTION_PHONE,
    publicBookingUrl: "https://book.hotelexcella.in/whatsapp-booking?property=hotel-the-sunrise-inn",
    customBookingUrl: "https://book.thesunriseinn.in/whatsapp-booking",
    guestPortalOrigin: "https://guest.hotelexcella.in",
  },
};

export function normalizePropertyId(propertyId?: string | null): string {
  const trimmed = (propertyId ?? "").trim();
  if (trimmed === SUNRISE_INN_PROPERTY_ID || trimmed === DEFAULT_PROPERTY_ID) {
    return trimmed;
  }
  return trimmed || DEFAULT_PROPERTY_ID;
}

export function getPropertyDomainConfig(propertyId?: string | null): PropertyDomainConfig {
  const id = normalizePropertyId(propertyId);
  return PROPERTY_DOMAINS[id] ?? PROPERTY_DOMAINS[DEFAULT_PROPERTY_ID];
}

export function getPropertyDisplayName(propertyId?: string | null): string {
  return getPropertyDomainConfig(propertyId).name;
}

export function resolvePropertyFromHost(hostname: string, searchParam?: string | null): string {
  if (searchParam && (searchParam === SUNRISE_INN_PROPERTY_ID || searchParam === DEFAULT_PROPERTY_ID)) {
    return searchParam;
  }
  const host = (hostname || "").toLowerCase();
  if (host.includes("sunriseinn") || host.includes("thesunrise")) {
    return SUNRISE_INN_PROPERTY_ID;
  }
  return DEFAULT_PROPERTY_ID;
}

export function getPublicBookingUrl(
  propertyId: string,
  opts?: { useCustomDomain?: boolean },
): string {
  const cfg = getPropertyDomainConfig(propertyId);
  if (opts?.useCustomDomain) {
    return cfg.customBookingUrl;
  }
  if (typeof window !== "undefined") {
    const host = window.location.hostname.toLowerCase();
    if (cfg.id === SUNRISE_INN_PROPERTY_ID && (host.includes("sunriseinn") || host.includes("thesunrise"))) {
      return `https://${cfg.bookingDomain}/whatsapp-booking`;
    }
  }
  return cfg.publicBookingUrl;
}

export function getGuestPortalUrl(
  propertyId: string,
  token: string,
  opts?: { useCustomDomain?: boolean },
): string {
  const cfg = getPropertyDomainConfig(propertyId);
  const cleanToken = encodeURIComponent(String(token || "").trim());
  if (opts?.useCustomDomain) {
    return `https://${cfg.guestDomain}/portal/${cleanToken}`;
  }
  if (typeof window !== "undefined") {
    const host = window.location.hostname.toLowerCase();
    if (host === cfg.guestDomain) {
      return `${window.location.origin}/portal/${cleanToken}`;
    }
    if (cfg.id === SUNRISE_INN_PROPERTY_ID && (host.includes("sunriseinn") || host.includes("thesunrise"))) {
      return `https://${cfg.guestDomain}/portal/${cleanToken}`;
    }
    if (host === "localhost" || host === "127.0.0.1") {
      return `${window.location.origin}/portal/${cleanToken}`;
    }
  }
  return `${cfg.guestPortalOrigin}/portal/${cleanToken}`;
}

export function formatPhoneForTel(phone?: string | null): string {
  const raw = (phone || DEFAULT_RECEPTION_PHONE).trim();
  const digits = raw.replace(/\D/g, "");
  if (!digits) return "+919985908131";
  if (digits.length === 10) return `+91${digits}`;
  return `+${digits}`;
}

export function formatPhoneForWa(phone?: string | null): string {
  const raw = (phone || DEFAULT_RECEPTION_PHONE).trim();
  const digits = raw.replace(/\D/g, "");
  if (!digits) return "919985908131";
  if (digits.length === 10) return `91${digits}`;
  return digits;
}
