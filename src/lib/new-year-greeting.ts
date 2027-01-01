import {
  DEFAULT_PROPERTY_ID,
  getPropertyDisplayName,
  resolvePropertyRequest,
} from "@/lib/property-domain";

export const NEW_YEAR_GREETING_ENABLED = true;
export const NEW_YEAR_GREETING_KEY = "heos-ny-2027-v1";

export const NEW_YEAR_START_IST_MS = Date.parse("2027-01-01T00:00:00+05:30");
export const NEW_YEAR_END_IST_MS = Date.parse("2027-01-07T23:59:59.999+05:30");

export type NewYearGreetingAudience = "guest" | "staff";

export function isNewYearGreetingActive(now: Date = new Date()): boolean {
  if (!NEW_YEAR_GREETING_ENABLED) return false;
  const ts = now.getTime();
  return ts >= NEW_YEAR_START_IST_MS && ts <= NEW_YEAR_END_IST_MS;
}

export function newYearGreetingAllowed(pathname: string): boolean {
  return !/^\/(\.well-known|\.lovable|mcp|api|oauth|auth\/callback|review)(\/|\?|\.|$)/.test(
    pathname || "/",
  );
}

export function getNewYearGreetingAudience(pathname: string): NewYearGreetingAudience {
  return /^\/(order-food|booknow|booking-engine|whatsapp-booking|portal)(\/|\?|\.|$)/.test(
    pathname || "/",
  )
    ? "guest"
    : "staff";
}

export function newYearGreetingKeyForProperty(
  propertyId?: string | null,
  audience: NewYearGreetingAudience = "guest",
): string {
  const clean = (propertyId ?? "").trim() || "default";
  return `${NEW_YEAR_GREETING_KEY}:${audience}:${clean}`;
}

export function resolveNewYearGreetingProperty(
  hostname: string,
  search: string,
  pathname: string = "/",
): { propertyId: string | null; propertyName: string | null } {
  const params = new URLSearchParams(search || "");
  const propertyParam = params.get("property");
  const res = resolvePropertyRequest(hostname, propertyParam);
  if (!res.propertyId) {
    return { propertyId: null, propertyName: null };
  }
  // On neutral portal URLs without an explicit ?property= or dedicated Sunrise host,
  // avoid assuming Hotel Excella so secondary-property guests never see the wrong brand.
  const isPortal = /^\/portal(\/|\?|\.|$)/.test(pathname || "");
  if (isPortal && !propertyParam && !res.hostPropertyId) {
    return { propertyId: null, propertyName: null };
  }
  if (isPortal && !propertyParam && res.hostPropertyId === DEFAULT_PROPERTY_ID) {
    return { propertyId: null, propertyName: null };
  }
  return {
    propertyId: res.propertyId,
    propertyName: getPropertyDisplayName(res.propertyId),
  };
}

export function getSafeSessionStorage(): Pick<Storage, "getItem" | "setItem"> | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function claimNewYearGreeting(
  storage: Pick<Storage, "getItem" | "setItem"> | null | undefined,
  key: string = NEW_YEAR_GREETING_KEY,
): boolean {
  if (!storage) return true;
  try {
    if (storage.getItem(key)) return false;
    storage.setItem(key, "seen");
  } catch {
    // Restricted storage must never prevent entry to the application.
  }
  return true;
}
