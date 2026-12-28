import { applyTaxes } from "@/lib/pricing";
import { buildRoomTypeAvailability, normalizeRoomTypeKey } from "@/lib/room-type-availability-core";
import { resolvePropertyBranding } from "@/lib/branding";
import { mergePropertyBranding, type PropertyBrandingRecord } from "@/lib/invoice-data";
import {
  DEFAULT_PROPERTY_ID,
  DEFAULT_RECEPTION_PHONE,
  getPropertyDisplayName,
  scopedSettingKey,
} from "@/lib/property-domain";

export interface BookingEngineAvailabilityInput {
  check_in: string;
  check_out: string;
  guests?: number;
  property_id?: string;
}

export function nightsBetween(check_in: string, check_out: string): number {
  const a = new Date(check_in + "T00:00:00").getTime();
  const b = new Date(check_out + "T00:00:00").getTime();
  return Math.max(1, Math.round((b - a) / (1000 * 60 * 60 * 24)));
}

export function isWeekendISO(iso: string): boolean {
  const d = new Date(iso + "T00:00:00").getDay();
  return d === 5 || d === 6;
}

export function resolveTaxDecimal(settings: Record<string, any>, propertyId: string): number {
  const ops = settings[scopedSettingKey("ops", propertyId)];
  const pct = Number(ops?.tax_rate_percent);
  if (Number.isFinite(pct) && pct >= 0 && pct <= 100) return pct / 100;
  if (propertyId === DEFAULT_PROPERTY_ID) {
    const legacyRate = Number(settings.tax?.rate);
    if (Number.isFinite(legacyRate) && legacyRate >= 0 && legacyRate <= 1) return legacyRate;
  }
  return 0.05;
}

async function loadPropertyRow(client: any, propertyId: string): Promise<PropertyBrandingRecord | null> {
  const { data } = await client.from("properties").select("*").eq("id", propertyId).maybeSingle();
  return (data ?? null) as PropertyBrandingRecord | null;
}

/** Shared live availability/rate composition for public booking and trusted voice tools. */
export async function loadBookingEngineAvailability(input: BookingEngineAvailabilityInput, client: any) {
  if (input.check_out <= input.check_in) throw new Error("Check-out must be after check-in.");
  const propertyId = input.property_id || DEFAULT_PROPERTY_ID;
  const nights = nightsBetween(input.check_in, input.check_out);
  const settingKeys = propertyId === DEFAULT_PROPERTY_ID
    ? [scopedSettingKey("ops", propertyId), scopedSettingKey("branding", propertyId), "tax"]
    : [scopedSettingKey("ops", propertyId), scopedSettingKey("branding", propertyId)];

  const [
    { data: rooms },
    { data: rates },
    { data: overrides },
    { data: settingRows },
    { data: bookingRows },
    { data: itemRows },
    { data: maintRows },
    propertyRow,
  ] = await Promise.all([
    client.from("rooms").select("id,room_type").eq("active", true).eq("property_id", propertyId),
    client.from("room_rates").select("room_type,default_rate,weekday_rate,weekend_rate").eq("property_id", propertyId),
    client.from("rate_overrides").select("room_type,date,rate").eq("property_id", propertyId).gte("date", input.check_in).lt("date", input.check_out),
    client.from("app_settings").select("key,value").in("key", settingKeys),
    client.from("bookings")
      .select("id,room_id,room_details,check_in,check_out,status,draft_expires_at")
      .eq("property_id", propertyId)
      .lt("check_in", input.check_out)
      .gte("check_out", input.check_in),
    client.from("booking_items")
      .select("booking_id, room_type, rooms, check_in, check_out, item_status, bookings!inner(id, status, draft_expires_at, property_id)")
      .eq("property_id", propertyId)
      .eq("bookings.property_id", propertyId)
      .lt("check_in", input.check_out)
      .gte("check_out", input.check_in),
    client.from("room_maintenance")
      .select("room_id,start_date,end_date,active,rooms!inner(room_type, property_id)")
      .eq("active", true)
      .eq("rooms.property_id", propertyId)
      .lt("start_date", input.check_out)
      .gt("end_date", input.check_in),
    loadPropertyRow(client, propertyId),
  ]);

  const taxSettingsMap: Record<string, any> = {};
  for (const r of (settingRows ?? []) as any[]) taxSettingsMap[r.key] = r.value ?? {};
  const tax_rate = resolveTaxDecimal(taxSettingsMap, propertyId);
  const scopedBranding = resolvePropertyBranding(
    propertyId,
    taxSettingsMap[scopedSettingKey("branding", propertyId)],
  );
  const isSecondary = propertyId !== DEFAULT_PROPERTY_ID;
  const fallbackPhone = isSecondary ? "" : DEFAULT_RECEPTION_PHONE;
  const whatsappPhone = (
    scopedBranding.whatsapp_phone || propertyRow?.phone || scopedBranding.phone || fallbackPhone
  ).trim();

  const totalRoomsByType: Record<string, number> = {};
  for (const r of (rooms ?? []) as any[]) {
    totalRoomsByType[r.room_type] = (totalRoomsByType[r.room_type] || 0) + 1;
  }
  const availability = buildRoomTypeAvailability({
    check_in: input.check_in,
    check_out: input.check_out,
    rooms: (rooms ?? []) as any[],
    bookingItems: (itemRows ?? []) as any[],
    legacyBookings: (bookingRows ?? []) as any[],
    maintenanceBlocks: (maintRows ?? []) as any[],
    includeDraftHolds: true,
  });

  const ratesByType: Record<string, any> = {};
  for (const r of (rates ?? []) as any[]) ratesByType[r.room_type] = r;
  const pickRates = (type: string) =>
    ratesByType[type] ?? ratesByType[`${type} Room`] ?? ratesByType[type.replace(/\s+Room$/i, "")] ?? {};
  const pickRateKey = (type: string): string =>
    ratesByType[type] ? type
      : ratesByType[`${type} Room`] ? `${type} Room`
      : ratesByType[type.replace(/\s+Room$/i, "")] ? type.replace(/\s+Room$/i, "")
      : type;
  const overridesByKey: Record<string, number> = {};
  for (const o of (overrides ?? []) as any[]) overridesByKey[`${o.room_type}|${o.date}`] = Number(o.rate);

  const results = Object.keys(totalRoomsByType).map((type) => {
    const r = pickRates(type);
    const rateKey = pickRateKey(type);
    const displayType = /\bRoom\b/i.test(type) ? type : `${type} Room`;
    const nightly: { date: string; rate: number }[] = [];
    let subtotal = 0;
    for (let i = 0; i < nights; i++) {
      const d = new Date(input.check_in + "T00:00:00");
      d.setDate(d.getDate() + i);
      const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      let rate = overridesByKey[`${rateKey}|${iso}`] ?? overridesByKey[`${type}|${iso}`];
      if (rate == null) {
        if (isWeekendISO(iso)) rate = Number(r.weekend_rate ?? r.default_rate ?? 0);
        else rate = Number(r.weekday_rate ?? r.default_rate ?? 0);
      }
      nightly.push({ date: iso, rate });
      subtotal += rate;
    }
    const { taxes, total } = applyTaxes(subtotal, tax_rate);
    return {
      type: displayType,
      room_type_key: type,
      available: Object.values(availability.byType).find((row) => normalizeRoomTypeKey(row.room_type) === normalizeRoomTypeKey(type))?.available ?? 0,
      total_rooms: totalRoomsByType[type] ?? 0,
      nights,
      nightly,
      subtotal,
      tax_rate,
      taxes,
      total,
    };
  }).sort((a, b) => a.subtotal - b.subtotal);

  const opsSettings = taxSettingsMap[scopedSettingKey("ops", propertyId)] ?? {};
  return {
    nights,
    results,
    property: {
      id: propertyId,
      name: (propertyRow?.name || getPropertyDisplayName(propertyId)).trim(),
      address: (propertyRow?.address || scopedBranding.address || "").trim(),
      phone: whatsappPhone,
      gstin: (propertyRow?.gstin || scopedBranding.gstin || "").trim(),
      booking_prefix: propertyRow?.booking_prefix ?? null,
      invoice_prefix: propertyRow?.invoice_prefix ?? null,
      check_in_time: String(opsSettings.check_in_time || "13:00"),
      check_out_time: String(opsSettings.check_out_time || "11:00"),
    },
  };
}
