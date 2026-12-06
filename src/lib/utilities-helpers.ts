import { type BrandingSettings } from "@/lib/branding";
import { computePricing, DEFAULT_TAX_RATE } from "@/lib/pricing";
import { DEFAULT_PROPERTY_ID, DEFAULT_RECEPTION_PHONE, getPropertyDisplayName } from "@/lib/property-domain";

export const DEFAULT_EXCELLA_UPI_VPA = "BHARATPE.9K0E0A0L5I003515@unitype";
export const DEFAULT_EXCELLA_UPI_PAYEE = "Hotel Excella";

export interface CounterUpiConfig {
  vpa: string;
  payee: string;
  configured: boolean;
}

/**
 * Resolve property-scoped Counter UPI defaults without leaking Excella's VPA
 * onto secondary properties like Hotel The Sunrise Inn.
 */
export function resolveCounterUpiConfig(
  propertyId: string,
  branding?: Partial<BrandingSettings> | null,
  propertyName?: string | null,
): CounterUpiConfig {
  const isDefault = !propertyId || propertyId === DEFAULT_PROPERTY_ID;
  const fallbackName = propertyName?.trim() || getPropertyDisplayName(propertyId);
  const vpa = (branding?.upi_vpa ?? "").trim() || (isDefault ? DEFAULT_EXCELLA_UPI_VPA : "");
  const payee =
    (branding?.upi_payee_name ?? "").trim() ||
    (branding?.name ?? "").trim() ||
    (isDefault ? DEFAULT_EXCELLA_UPI_PAYEE : fallbackName);
  return {
    vpa,
    payee,
    configured: vpa.includes("@"),
  };
}

export interface QuoteRoomSelection {
  name: string;
  count: number;
  rate: number;
}

export function buildQuoteEstimateSummary(input: {
  rooms: QuoteRoomSelection[];
  nights: number;
  extraAdults: number;
  early: boolean;
  late: boolean;
  taxRatePercent: number;
  checkIn: string;
  checkOut: string;
}) {
  const nights = Math.max(1, input.nights);
  const ratePct = Number.isFinite(input.taxRatePercent) ? Math.max(0, Math.min(100, input.taxRatePercent)) : DEFAULT_TAX_RATE * 100;
  const taxRate = ratePct / 100;

  const lineItems = input.rooms
    .filter((r) => r.count > 0)
    .map((r) => ({
      room_type: r.name,
      rooms: r.count,
      adults: r.count * 2,
      children: 0,
      check_in: input.checkIn,
      check_out: input.checkOut,
      breakfast_included: false,
      extra_bed: 0,
      rate: Math.max(0, Number(r.rate) || 0),
      early_check_in: false,
      early_check_in_slot: null,
      late_check_out: false,
      late_check_out_slot: null,
      pet_size: "none" as const,
      extra_adults: 0,
      drivers: 0,
    }));

  const roomRent = lineItems.reduce((sum, li) => sum + li.rate * li.rooms * nights, 0);
  const extraCharge = Math.max(0, input.extraAdults) * 500 * nights;
  const timingCharge = (Number(input.early) + Number(input.late)) * 500;
  const basePricing = lineItems.length > 0
    ? computePricing(lineItems, 0, taxRate, { taxesIncluded: false })
    : { subtotal: 0, taxes: 0, total: 0 };

  // Include estimator's quick add-ons using the exact same taxRate rounding rule
  const subtotal = basePricing.subtotal + extraCharge + timingCharge;
  const gst = Math.round(subtotal * taxRate);
  return {
    roomRent,
    extraCharge,
    timingCharge,
    subtotal,
    gst,
    total: subtotal + gst,
    taxRatePercent: ratePct,
  };
}

export function buildQuoteShareText(input: {
  propertyId: string;
  propertyName: string;
  phone?: string | null;
  checkInDisplay: string;
  checkOutDisplay: string;
  nights: number;
  rooms: QuoteRoomSelection[];
  summary: ReturnType<typeof buildQuoteEstimateSummary>;
  childrenCount: number;
}): string {
  const isDefault = !input.propertyId || input.propertyId === DEFAULT_PROPERTY_ID;
  const hotelTitle = (input.propertyName || getPropertyDisplayName(input.propertyId)).trim().toUpperCase();
  const contactPhone = (input.phone ?? "").trim() || (isDefault ? DEFAULT_RECEPTION_PHONE : "");
  const inr = (v: number) => "₹" + v.toLocaleString("en-IN", { maximumFractionDigits: 0 });
  return [
    `✨ ${hotelTitle} — STAY QUOTE ✨`,
    `Check-in: ${input.checkInDisplay} | Check-out: ${input.checkOutDisplay} (${input.nights}${input.nights === 1 ? " night)" : " nights)"}`,
    ...input.rooms
      .filter((r) => r.count > 0)
      .map((r) => `${r.count} × ${r.name} · ${inr(r.rate)}/night`),
    `Room rent: ${inr(input.summary.roomRent)}`,
    ...(input.summary.extraCharge ? [`Extra adults: ${inr(input.summary.extraCharge)}`] : []),
    ...(input.summary.timingCharge ? [`Timing charges: ${inr(input.summary.timingCharge)}`] : []),
    `Estimated GST (${input.summary.taxRatePercent}%): ${inr(input.summary.gst)}`,
    `Estimated total: ${inr(input.summary.total)}`,
    `Children: ${input.childrenCount} (subject to hotel policy)`,
    ...(contactPhone ? [`For availability and confirmation, contact reception: ${contactPhone}`] : []),
    "Rates are an estimate and subject to availability and applicable taxes.",
  ].join("\n");
}

export function buildGstBreakdownText(input: {
  propertyName: string;
  base: number;
  tax: number;
  half: number;
  total: number;
  rate: number;
  supply: "intra" | "inter";
  mode: "forward" | "reverse";
}): string {
  const inr = (amount: number) =>
    "₹" + amount.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return [
    `${input.propertyName} - Tariff Breakdown`,
    `Base Tariff: ${inr(input.base)}`,
    ...(input.supply === "intra"
      ? [`CGST (${input.rate / 2}%): ${inr(input.half)}`, `SGST (${input.rate / 2}%): ${inr(input.half)}`]
      : [`IGST (${input.rate}%): ${inr(input.tax)}`]),
    `Total Payable: ${inr(input.total)} (${input.mode === "reverse" ? "GST inclusive" : "GST added"})`,
  ].join("\n");
}

export function buildStandalonePaymentLinkShareText(input: {
  guestName: string;
  amount: number;
  purpose: string;
  shortUrl: string;
  propertyName: string;
}): string {
  const inr = (n: number) => `₹${Number(n).toLocaleString("en-IN")}`;
  return `Hello ${input.guestName.split(" ")[0]}, please pay ${inr(input.amount)} towards ${input.purpose} at ${input.propertyName} using this secure link: ${input.shortUrl}`;
}
