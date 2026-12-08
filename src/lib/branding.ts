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

export interface PropertyBranding extends BrandingSettings {
  id: string;
  code: string;
  monogram: string;
}

export interface PropertyIdentityInput {
  id?: string | null;
  name?: string | null;
  code?: string | null;
  legal_name?: string | null;
  address?: string | null;
  phone?: string | null;
  email?: string | null;
  gstin?: string | null;
  logo_url?: string | null;
}

/**
 * Derive a compact gold monogram badge (2-3 uppercase chars) from a hotel's code or name:
 *   e.g. code "HEX" -> "HEX", code "TSI" -> "TSI", "Hotel Sanvi Grand" -> "HSG".
 */
export function derivePropertyMonogram(name?: string | null, code?: string | null): string {
  const cleanCode = (code ?? "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (cleanCode) return cleanCode.slice(0, 3);
  const words = (name ?? "")
    .trim()
    .split(/\s+/)
    .map((w) => w.replace(/[^A-Za-z0-9]/g, ""))
    .filter(Boolean);
  if (words.length === 0) return "H";
  const meaningful = words.length > 3 ? words.filter((w) => w.toLowerCase() !== "the") : words;
  if (meaningful.length >= 2) {
    return meaningful.slice(0, 3).map((w) => w[0].toUpperCase()).join("");
  }
  return meaningful[0].slice(0, 2).toUpperCase();
}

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
 * Resolve full typed branding scoped to a propertyId.
 * - Default property (`hotel-excella`) uses `resolveBranding(branding, legacyHotel)`.
 * - Secondary/custom properties use `emptySecondaryBranding` as base + `properties` row fields so Excella defaults never leak.
 */
export function resolvePropertyBranding(
  propertyId?: string | null,
  branding?: unknown,
  legacyOrProperty?: unknown,
  propertyRecord?: PropertyIdentityInput | null,
): PropertyBranding {
  const effectiveId = (propertyId ?? "").trim() || DEFAULT_PROPERTY_ID;
  const read = (v: unknown): Record<string, unknown> =>
    v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
  const looksLikeProperty = (v: unknown): v is PropertyIdentityInput => {
    const obj = read(v);
    return typeof obj.code === "string" || typeof obj.booking_prefix === "string" || typeof obj.invoice_prefix === "string";
  };

  const explicitProp = propertyRecord ?? (looksLikeProperty(legacyOrProperty) ? legacyOrProperty : null);
  const code = (explicitProp?.code ?? "").trim().toUpperCase();

  if (effectiveId === DEFAULT_PROPERTY_ID) {
    const resolved = resolveBranding(branding, looksLikeProperty(legacyOrProperty) ? undefined : legacyOrProperty);
    const name = (explicitProp?.name ?? "").trim() || resolved.name || "Hotel Excella";
    const finalBranding: BrandingSettings = {
      ...resolved,
      name,
      legal_name: resolved.legal_name || (explicitProp?.legal_name ?? "").trim(),
      address: resolved.address || (explicitProp?.address ?? "").trim(),
      phone: resolved.phone || (explicitProp?.phone ?? "").trim(),
      email: resolved.email || (explicitProp?.email ?? "").trim(),
      gstin: resolved.gstin || (explicitProp?.gstin ?? "").trim(),
      logo_url: resolved.logo_url || (explicitProp?.logo_url ?? "").trim(),
    };
    return {
      ...finalBranding,
      id: effectiveId,
      code: code || "HEX",
      monogram: derivePropertyMonogram(finalBranding.name, code || "HEX"),
    };
  }

  const raw = read(branding);
  const rawName = (typeof raw.name === "string" ? raw.name.trim() : "")
    || (explicitProp?.name ?? "").trim();
  const base = emptySecondaryBranding(rawName, effectiveId);
  const mergedRaw: Record<string, unknown> = { ...base, ...raw };
  if (explicitProp) {
    if (!String(raw.name ?? "").trim() && explicitProp.name?.trim()) mergedRaw.name = explicitProp.name.trim();
    if (!String(raw.legal_name ?? "").trim() && explicitProp.legal_name?.trim()) mergedRaw.legal_name = explicitProp.legal_name.trim();
    if (!String(raw.address ?? "").trim() && explicitProp.address?.trim()) mergedRaw.address = explicitProp.address.trim();
    if (!String(raw.phone ?? "").trim() && explicitProp.phone?.trim()) mergedRaw.phone = explicitProp.phone.trim();
    if (!String(raw.email ?? "").trim() && explicitProp.email?.trim()) mergedRaw.email = explicitProp.email.trim();
    if (!String(raw.gstin ?? "").trim() && explicitProp.gstin?.trim()) mergedRaw.gstin = explicitProp.gstin.trim();
    if (!String(raw.logo_url ?? "").trim() && explicitProp.logo_url?.trim()) mergedRaw.logo_url = explicitProp.logo_url.trim();
  }

  const finalSettings = Object.fromEntries(Object.entries(base).map(([key, fallback]) =>
    [key, typeof mergedRaw[key] === "string" ? mergedRaw[key] : fallback],
  )) as unknown as BrandingSettings;

  return {
    ...finalSettings,
    id: effectiveId,
    code,
    monogram: derivePropertyMonogram(finalSettings.name, code),
  };
}