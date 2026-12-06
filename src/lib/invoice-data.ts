import type { Db } from "@/lib/db";
import type { BookingRow } from "@/lib/bookings-api";
import type { BookingItemRow } from "@/lib/booking-items-api";
import type { BookingPaymentRow } from "@/lib/booking-payments-api";
import type { BookingChargeRow } from "@/lib/booking-charges-api";
import type { InvoiceBilling } from "@/lib/invoice-billing";
import {
  emptySecondaryBranding,
  resolveBranding,
  resolvePropertyBranding,
  type BrandingSettings,
} from "@/lib/branding";
import { formatHotelTime } from "@/lib/time-format";
import { dayUseTimeLabel, isDayUse } from "@/lib/day-use";
import { DEFAULT_PROPERTY_ID, getPropertyDisplayName, scopedSettingKey } from "@/lib/property-domain";

export interface PropertyBrandingRecord {
  id: string;
  name?: string | null;
  legal_name?: string | null;
  address?: string | null;
  phone?: string | null;
  email?: string | null;
  gstin?: string | null;
  logo_url?: string | null;
  booking_prefix?: string | null;
  invoice_prefix?: string | null;
}

const cleanStr = (value?: string | null): string =>
  typeof value === "string" ? value.trim() : "";

/**
 * Resolve authoritative branding for a property without cross-hotel leakage.
 * - For `hotel-excella` (default property), global `app_settings` (`branding`/`hotel`) stays authoritative.
 * - For secondary properties (e.g. `hotel-the-sunrise-inn`), only that property's `properties` row
 *   and property-scoped `branding:<propertyId>` setting are used; unset fields stay blank rather than
 *   inheriting Hotel Excella's legal name, GSTIN, address, phone, email, signature, footer, or UPI.
 */
export function mergePropertyBranding(
  baseBranding: BrandingSettings,
  property?: PropertyBrandingRecord | null,
  propertyId?: string | null,
  scopedBranding?: unknown,
): BrandingSettings {
  const effectiveId = cleanStr(propertyId ?? property?.id) || DEFAULT_PROPERTY_ID;
  if (effectiveId === DEFAULT_PROPERTY_ID) {
    return baseBranding;
  }

  const scoped = scopedBranding
    ? resolvePropertyBranding(effectiveId, scopedBranding)
    : emptySecondaryBranding("", effectiveId);

  const name = cleanStr(property?.name) || cleanStr(scoped.name) || getPropertyDisplayName(effectiveId);
  const legalName = cleanStr(property?.legal_name) || cleanStr(scoped.legal_name);
  const address = cleanStr(property?.address) || cleanStr(scoped.address);
  const phone = cleanStr(property?.phone) || cleanStr(scoped.phone);
  const email = cleanStr(property?.email) || cleanStr(scoped.email);
  const gstin = cleanStr(property?.gstin) || cleanStr(scoped.gstin);
  const logoUrl = cleanStr(property?.logo_url) || cleanStr(scoped.logo_url);
  // Both properties operate under SANVI GROUP OF HOTELS with the same authorised
  // signatory; safely fall back to the group signature if the secondary property has
  // not uploaded or copied one yet, while keeping GSTIN, legal name, contact & UPI isolated.
  const signatureUrl = cleanStr(scoped.signature_url) || cleanStr(baseBranding.signature_url);

  const rawFooter = cleanStr(scoped.invoice_footer);
  const invoiceFooter = /hotel\s+excella/i.test(rawFooter)
    ? rawFooter.replace(/hotel\s+excella/gi, name)
    : rawFooter || `Thank you for staying with ${name}.`;

  const portalTitle = cleanStr(scoped.portal_title) || `Welcome to ${name}`;

  return resolvePropertyBranding(effectiveId, {
    ...scoped,
    name,
    legal_name: legalName,
    address,
    phone,
    email,
    gstin,
    logo_url: logoUrl,
    signature_url: signatureUrl,
    portal_title: portalTitle,
    invoice_footer: invoiceFooter,
  });
}

/**
 * Returns missing required invoice/tax identity fields for secondary properties
 * so staff/guest UI can gate legal Tax Invoice generation instead of leaking defaults.
 */
export function getInvoiceIdentityIssues(
  branding: BrandingSettings,
  opts: { propertyId?: string | null; isFinal?: boolean; hasTaxes?: boolean } = {},
): string[] {
  const effectiveId = cleanStr(opts.propertyId) || DEFAULT_PROPERTY_ID;
  if (effectiveId === DEFAULT_PROPERTY_ID) return [];

  const missing: string[] = [];
  if (!cleanStr(branding.name)) missing.push("Hotel / Unit Name");
  if (opts.isFinal) {
    if (!cleanStr(branding.legal_name)) missing.push("Legal Entity Name");
    if (!cleanStr(branding.address)) missing.push("Official Address");
    if (opts.hasTaxes && !cleanStr(branding.gstin)) missing.push("GSTIN");
  }
  return missing;
}

/** One caller-scoped read for all invoice surfaces; callers authorize first. */
export async function loadInvoiceData(client: Db, bookingId: string) {
  const results = await Promise.all([
    client.from("bookings").select("*").eq("id", bookingId).maybeSingle(),
    client.from("booking_items" as any).select("*").eq("booking_id", bookingId).order("position"),
    client.from("booking_payments" as any).select("*").eq("booking_id", bookingId).order("occurred_at"),
    client.from("booking_charges" as any).select("*").eq("booking_id", bookingId).order("created_at"),
    client.from("app_settings" as any).select("key,value").in("key", ["hotel", "branding", "ops"]),
    client.from("booking_room_assignments" as any).select("item_id,room_id,rooms(room_number)").eq("booking_id", bookingId),
  ]);
  for (const result of results) if (result.error) throw result.error;
  const booking = results[0].data as unknown as BookingRow | null;
  if (!booking) throw new Error("Booking not found or unavailable.");
  const items = (results[1].data ?? []) as unknown as BookingItemRow[];
  const assignedIds = [...new Set(items.map((i) => i.assigned_room_id).filter((id): id is string => !!id))];
  const propertyId = booking.property_id || DEFAULT_PROPERTY_ID;
  const isSecondary = propertyId !== DEFAULT_PROPERTY_ID;
  const scopedKeys = isSecondary
    ? [scopedSettingKey("branding", propertyId), scopedSettingKey("ops", propertyId)]
    : [];

  const [customer, rooms, propertyRes, scopedSettingsRes] = await Promise.all([
    booking.customer_id
      ? client.from("customers" as any).select("company_name,gst_number,company_address").eq("id", booking.customer_id).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    assignedIds.length
      ? client.from("rooms").select("id,room_number").in("id", assignedIds)
      : Promise.resolve({ data: [], error: null }),
    client.from("properties" as any).select("*").eq("id", propertyId).maybeSingle(),
    scopedKeys.length
      ? client.from("app_settings" as any).select("key,value").in("key", scopedKeys)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (customer.error) throw customer.error;
  if (rooms.error) throw rooms.error;
  if (propertyRes.error) throw propertyRes.error;
  if (scopedSettingsRes.error) throw scopedSettingsRes.error;

  const property = (propertyRes.data ?? null) as unknown as PropertyBrandingRecord | null;
  const roomById = new Map((rooms.data ?? []).map((r) => [r.id, r.room_number]));
  const roomLabels: Record<string, string> = {};
  for (const item of items) {
    const labels = (results[5].data ?? [] as any[])
      .filter((a: any) => a.item_id === item.id)
      .map((a: any) => a.rooms?.room_number).filter(Boolean);
    const assigned = item.assigned_room_id ? roomById.get(item.assigned_room_id) : null;
    if (assigned) labels.unshift(assigned);
    roomLabels[item.id] = [...new Set(labels)].join(", ");
  }
  const settings = new Map((results[4].data ?? []).map((r: any) => [r.key, r.value]));
  const scopedMap = new Map(((scopedSettingsRes.data ?? []) as any[]).map((r: any) => [r.key, r.value]));

  const ops = (isSecondary
    ? (scopedMap.get(scopedSettingKey("ops", propertyId)) ?? {})
    : (settings.get("ops") ?? {})) as Record<string, unknown>;
  const baseBranding = resolveBranding(settings.get("branding"), settings.get("hotel"));
  const scopedBranding = isSecondary ? scopedMap.get(scopedSettingKey("branding", propertyId)) : undefined;
  const branding = mergePropertyBranding(baseBranding, property, propertyId, scopedBranding);
  return {
    booking, items,
    payments: (results[2].data ?? []) as unknown as BookingPaymentRow[],
    charges: (results[3].data ?? []) as unknown as BookingChargeRow[],
    branding,
    property,
    invoicePrefix: property?.invoice_prefix ?? null,
    bookingPrefix: property?.booking_prefix ?? null,
    billing: customer.data as unknown as InvoiceBilling | null,
    roomLabels,
    checkInTime: isDayUse(booking.check_in, booking.check_out) ? dayUseTimeLabel(booking.expected_arrival_at) : formatHotelTime(typeof ops.check_in_time === "string" ? ops.check_in_time : "13:00"),
    checkOutTime: isDayUse(booking.check_in, booking.check_out) ? dayUseTimeLabel(booking.expected_departure_at) : formatHotelTime(typeof ops.check_out_time === "string" ? ops.check_out_time : "11:00"),
  };
}