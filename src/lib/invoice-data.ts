import type { Db } from "@/lib/db";
import type { BookingRow } from "@/lib/bookings-api";
import type { BookingItemRow } from "@/lib/booking-items-api";
import type { BookingPaymentRow } from "@/lib/booking-payments-api";
import type { BookingChargeRow } from "@/lib/booking-charges-api";
import type { InvoiceBilling } from "@/lib/invoice-billing";
import { resolveBranding, type BrandingSettings } from "@/lib/branding";
import { formatHotelTime } from "@/lib/time-format";
import { dayUseTimeLabel, isDayUse } from "@/lib/day-use";
import { DEFAULT_PROPERTY_ID } from "@/lib/property-domain";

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
 * Merge property identity into resolved global branding.
 * - For `hotel-excella` (default property), `app_settings` branding stays authoritative.
 * - For secondary properties (e.g. `hotel-the-sunrise-inn`), non-empty fields from `properties`
 *   override global branding while empty fields fall back to `app_settings`.
 */
export function mergePropertyBranding(
  baseBranding: BrandingSettings,
  property?: PropertyBrandingRecord | null,
  propertyId?: string | null,
): BrandingSettings {
  const effectiveId = cleanStr(propertyId ?? property?.id) || DEFAULT_PROPERTY_ID;
  if (!property || effectiveId === DEFAULT_PROPERTY_ID) {
    return baseBranding;
  }

  const name = cleanStr(property.name) || baseBranding.name;
  const legalName = cleanStr(property.legal_name) || cleanStr(property.name) || baseBranding.legal_name;
  const address = cleanStr(property.address) || baseBranding.address;
  const phone = cleanStr(property.phone) || baseBranding.phone;
  const email = cleanStr(property.email) || baseBranding.email;
  const gstin = cleanStr(property.gstin) || baseBranding.gstin;
  const logoUrl = cleanStr(property.logo_url);
  const rawFooter = baseBranding.invoice_footer || "";
  const invoiceFooter = /hotel\s+excella/i.test(rawFooter)
    ? rawFooter.replace(/hotel\s+excella/gi, name)
    : rawFooter || `Thank you for staying with ${name}.`;

  return resolveBranding({
    ...baseBranding,
    name,
    legal_name: legalName,
    address,
    phone,
    email,
    gstin,
    logo_url: logoUrl,
    portal_title: `Welcome to ${name}`,
    invoice_footer: invoiceFooter,
  });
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
  const [customer, rooms, propertyRes] = await Promise.all([
    booking.customer_id
      ? client.from("customers" as any).select("company_name,gst_number,company_address").eq("id", booking.customer_id).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    assignedIds.length
      ? client.from("rooms").select("id,room_number").in("id", assignedIds)
      : Promise.resolve({ data: [], error: null }),
    client.from("properties" as any).select("*").eq("id", propertyId).maybeSingle(),
  ]);
  if (customer.error) throw customer.error;
  if (rooms.error) throw rooms.error;
  if (propertyRes.error) throw propertyRes.error;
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
  const ops = (settings.get("ops") ?? {}) as Record<string, unknown>;
  const baseBranding = resolveBranding(settings.get("branding"), settings.get("hotel"));
  const branding = mergePropertyBranding(baseBranding, property, propertyId);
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