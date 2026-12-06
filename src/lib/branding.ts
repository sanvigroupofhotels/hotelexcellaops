/** Browser-safe identity defaults and legacy compatibility; no database imports. */
import { DEFAULT_PROPERTY_ID, getPropertyDisplayName } from "@/lib/property-domain";

export interface HotelIdentity {
  name: string;
  legal_name: string;
  logo_url: string;
  address: string;
  gstin: string;
  phone: string;
  email: string;
  website: string;
}

export interface BrandingSettings extends HotelIdentity {
  whatsapp_phone: string;
  upi_vpa: string;
  upi_payee_name: string;
  portal_title: string;
  welcome_message: string;
  invoice_footer: string;
  signature_url: string;
  signatory_designation: string;
}

export const DEFAULT_HOTEL: HotelIdentity = {
  name: "Hotel Excella", legal_name: "", logo_url: "",
  address: "Visakhapatnam, Andhra Pradesh", gstin: "",
  phone: "", email: "", website: "",
};

export const DEFAULT_BRANDING: BrandingSettings = {
  ...DEFAULT_HOTEL,
  whatsapp_phone: "",
  upi_vpa: "",
  upi_payee_name: "",
  portal_title: "Welcome to Hotel Excella",
  welcome_message: "Thank you for choosing us. We look forward to hosting you.",
  invoice_footer: "Thank you for staying with us.",
  signature_url: "",
  signatory_designation: "Authorised Signatory",
};

const EMPTY_SECONDARY_BRANDING: BrandingSettings = {
  name: "",
  legal_name: "",
  logo_url: "",
  address: "",
  gstin: "",
  phone: "",
  email: "",
  website: "",
  whatsapp_phone: "",
  upi_vpa: "",
  upi_payee_name: "",
  portal_title: "",
  welcome_message: "Thank you for choosing us. We look forward to hosting you.",
  invoice_footer: "",
  signature_url: "",
  signatory_designation: "Authorised Signatory",
};

/** Neutral branding template for non-default properties — zero Excella field leakage. */
export function emptySecondaryBranding(propertyName = "", propertyId?: string | null): BrandingSettings {
  const name = propertyName.trim() || (propertyId ? getPropertyDisplayName(propertyId) : "");
  return {
    ...EMPTY_SECONDARY_BRANDING,
    name,
    portal_title: name ? `Welcome to ${name}` : "Guest Portal",
    invoice_footer: name ? `Thank you for staying with ${name}.` : "Thank you for staying with us.",
  };
}

/** Branding is authoritative, including deliberately cleared fields. */
export function resolveBranding(branding?: unknown, legacyHotel?: unknown): BrandingSettings {
  const read = (v: unknown): Record<string, unknown> =>
    v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
  const merged = { ...DEFAULT_BRANDING, ...read(legacyHotel), ...read(branding) };
  return Object.fromEntries(Object.entries(DEFAULT_BRANDING).map(([key, fallback]) =>
    [key, typeof merged[key as keyof typeof merged] === "string" ? merged[key as keyof typeof merged] : fallback],
  )) as unknown as BrandingSettings;
}

/**
 * Resolve branding scoped to a propertyId.
 * - Default property (`hotel-excella`) uses `resolveBranding(branding, legacyHotel)` unchanged.
 * - Secondary properties use `emptySecondaryBranding` as base so Excella defaults/legacy never leak.
 */
export function resolvePropertyBranding(
  propertyId?: string | null,
  branding?: unknown,
  legacyHotel?: unknown,
): BrandingSettings {
  const effectiveId = (propertyId ?? "").trim() || DEFAULT_PROPERTY_ID;
  if (effectiveId === DEFAULT_PROPERTY_ID) {
    return resolveBranding(branding, legacyHotel);
  }
  const read = (v: unknown): Record<string, unknown> =>
    v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
  const raw = read(branding);
  const rawName = typeof raw.name === "string" ? raw.name : "";
  const base = emptySecondaryBranding(rawName, effectiveId);
  const merged = { ...base, ...raw };
  return Object.fromEntries(Object.entries(base).map(([key, fallback]) =>
    [key, typeof merged[key as keyof typeof merged] === "string" ? merged[key as keyof typeof merged] : fallback],
  )) as unknown as BrandingSettings;
}