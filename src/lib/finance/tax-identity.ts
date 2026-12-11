import { z } from "zod";
import { gstinSchema } from "@/lib/invoice-billing";
import type { GstFilingFrequency, GstRecognitionBasis, PropertyTaxIdentity, SupplyType } from "@/lib/finance/types";

export const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
export const PAN_REGEX = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
export const STATE_CODE_REGEX = /^[0-9]{2}$/;

export { gstinSchema };

export const panSchema = z
  .string()
  .trim()
  .toUpperCase()
  .refine((v) => !v || PAN_REGEX.test(v), "Enter a valid 10-character PAN (e.g. ABCDE1234F), or leave blank.");

export const stateCodeSchema = z
  .string()
  .trim()
  .refine((v) => !v || STATE_CODE_REGEX.test(v), "Enter a 2-digit GST state code (e.g. 37), or leave blank.");

export function isValidGstin(value?: string | null): boolean {
  const clean = (value ?? "").trim().toUpperCase();
  return GSTIN_REGEX.test(clean);
}

export function isValidPan(value?: string | null): boolean {
  const clean = (value ?? "").trim().toUpperCase();
  return PAN_REGEX.test(clean);
}

export function extractStateCodeFromGstin(gstin?: string | null): string | null {
  const clean = (gstin ?? "").trim().toUpperCase();
  if (!GSTIN_REGEX.test(clean)) return null;
  return clean.slice(0, 2);
}

export function extractPanFromGstin(gstin?: string | null): string | null {
  const clean = (gstin ?? "").trim().toUpperCase();
  if (!GSTIN_REGEX.test(clean)) return null;
  return clean.slice(2, 12);
}

export function resolveSupplyType(
  hotelStateOrGstin?: string | null,
  partyStateOrGstin?: string | null,
): SupplyType {
  const h = normalizeStateCode(hotelStateOrGstin);
  const p = normalizeStateCode(partyStateOrGstin);
  if (h && p && h !== p) return "inter";
  return "intra";
}

export function normalizeStateCode(stateOrGstin?: string | null): string | null {
  const clean = (stateOrGstin ?? "").trim().toUpperCase();
  if (!clean) return null;
  if (STATE_CODE_REGEX.test(clean)) return clean;
  return extractStateCodeFromGstin(clean);
}

export interface PropertyTaxSourceLike {
  id: string;
  name?: string | null;
  legal_name?: string | null;
  gstin?: string | null;
  pan?: string | null;
  state_code?: string | null;
  gst_filing_frequency?: string | null;
  gst_recognition_basis?: string | null;
}

export function getPropertyTaxIdentity(property: PropertyTaxSourceLike): PropertyTaxIdentity {
  const gstin = (property.gstin ?? "").trim().toUpperCase() || null;
  const explicitPan = (property.pan ?? "").trim().toUpperCase() || null;
  const panDerivedFromGstin = extractPanFromGstin(gstin);
  const explicitState = normalizeStateCode(property.state_code);
  const stateCode = explicitState ?? extractStateCodeFromGstin(gstin);

  const freq: GstFilingFrequency =
    property.gst_filing_frequency === "qrmp" ? "qrmp" : "monthly";
  const basis: GstRecognitionBasis =
    property.gst_recognition_basis === "checkin" || property.gst_recognition_basis === "payment"
      ? property.gst_recognition_basis
      : "checkout";

  return {
    propertyId: property.id,
    propertyName: (property.name ?? "").trim() || property.id,
    legalName: (property.legal_name ?? "").trim(),
    gstin,
    pan: explicitPan,
    panDerivedFromGstin,
    stateCode,
    filingFrequency: freq,
    recognitionBasis: basis,
  };
}
