/**
 * Expected Arrival / Departure applier (server, service-role).
 *
 * Server twin of `expected-time-charges.ts`. Both share the SAME pure planner
 * (`planExpectedTimeSync`) and the same canonical charge-row builder, so the
 * Guest Portal cannot drift from the staff-side behaviour or double-charge.
 */
import {
  planExpectedTimeSync,
  hhmmFromISO,
  type ExpectedTimeSyncPlan,
  type ExpectedTimeOverride,
} from "@/lib/expected-times";
import { buildBookingChargeRow } from "@/lib/booking-charge-row";
import { DEFAULT_OPS, type OpsSettings } from "@/lib/app-settings-api";
import { DEFAULT_PROPERTY_ID, scopedSettingKey } from "@/lib/property-domain";
import { computeBookingItemSubtotal, rowToLineItem } from "@/lib/booking-items-api";
import { resolveBookingTaxRate } from "@/lib/booking-pricing-sync";
import { computePricing } from "@/lib/pricing";

export async function syncExpectedTimesAdmin(
  db: any,
  bookingId: string,
  opts: {
    expectedArrivalAt?: string | null;
    expectedDepartureAt?: string | null;
    applyItemIds?: string[] | null;
    syncEarly?: boolean;
    syncLate?: boolean;
    addedBy?: string | null;
    /** Reception-negotiated amounts per item + category. */
    overrides?: ExpectedTimeOverride[];
  } = {},
): Promise<ExpectedTimeSyncPlan> {
  const patch: Record<string, unknown> = {};
  if (opts.expectedArrivalAt !== undefined) patch.expected_arrival_at = opts.expectedArrivalAt || null;
  if (opts.expectedDepartureAt !== undefined) patch.expected_departure_at = opts.expectedDepartureAt || null;
  if (Object.keys(patch).length > 0) {
    const { error } = await db.from("bookings").update(patch).eq("id", bookingId);
    if (error) throw error;
  }

  const { data: booking } = await db
    .from("bookings")
    .select("id, property_id, user_id, expected_arrival_at, expected_departure_at, discount, total_override, taxes_included, tax_rate")
    .eq("id", bookingId)
    .maybeSingle();
  if (!booking) return {
    early: null, late: null, itemUpdates: [], chargeCreates: [], chargeUpdates: [], chargeDeletes: [],
    overrideWarnings: [],
  };

  const propertyId = booking.property_id || DEFAULT_PROPERTY_ID;
  const [{ data: items }, { data: charges }, { data: opsRow }] = await Promise.all([
    db.from("booking_items").select("*").eq("booking_id", bookingId),
    db.from("booking_charges").select("*").eq("booking_id", bookingId),
    db.from("app_settings").select("value").eq("key", scopedSettingKey("ops", propertyId)).maybeSingle(),
  ]);
  const ops: OpsSettings = { ...DEFAULT_OPS, ...((opsRow as any)?.value ?? {}) };

  const plan = planExpectedTimeSync({
    items: (items ?? []) as any,
    charges: (charges ?? []) as any,
    expectedArrival: hhmmFromISO(booking.expected_arrival_at),
    expectedDeparture: hhmmFromISO(booking.expected_departure_at),
    applyItemIds: opts.applyItemIds ?? null,
    standardCheckIn: ops.check_in_time || DEFAULT_OPS.check_in_time,
    standardCheckOut: ops.check_out_time || DEFAULT_OPS.check_out_time,
    earlyRates: ops.early_check_in_rates ?? DEFAULT_OPS.early_check_in_rates,
    lateRates: ops.late_check_out_rates ?? DEFAULT_OPS.late_check_out_rates,
    syncEarly: opts.syncEarly,
    syncLate: opts.syncLate,
    overrides: opts.overrides ?? [],
  });

  const itemById = new Map((items ?? []).map((it: any) => [it.id, it]));
  const updatedItemsById = new Map<string, any>();
  for (const u of plan.itemUpdates) {
    const cur = itemById.get(u.id);
    const merged = cur ? { ...cur, ...u.patch } : u.patch;
    if (cur) updatedItemsById.set(u.id, merged);
    const patchWithSubtotal = cur
      ? { ...u.patch, subtotal: computeBookingItemSubtotal(rowToLineItem(merged as any)) }
      : u.patch;
    const { error } = await db.from("booking_items").update(patchWithSubtotal).eq("id", u.id);
    if (error) throw error;
  }
  for (const c of plan.chargeCreates) {
    const row = buildBookingChargeRow(
      {
        booking_id: bookingId,
        item_id: c.item_id,
        category: c.category,
        quantity: c.quantity,
        unit_price: c.unit_price,
        standard_unit_price: c.standard_unit_price,
        price_overridden: c.price_overridden,
        notes: c.notes,
        ...(c.item_id ? { item_id: c.item_id } : {}),
        added_by: opts.addedBy ?? "Guest Portal",
      },
      booking.user_id,
    );
    const { error } = await db.from("booking_charges").insert(row);
    if (error) throw error;
  }
  for (const c of plan.chargeUpdates) {
    const { error } = await db
      .from("booking_charges")
      .update({
        quantity: c.quantity,
        unit_price: c.unit_price,
        standard_unit_price: c.standard_unit_price,
        price_overridden: c.price_overridden,
        amount: Number((c.quantity * c.unit_price).toFixed(2)),
        notes: c.notes,
      })
      .eq("id", c.id);
    if (error) throw error;
  }
  if (plan.chargeDeletes.length > 0) {
    const { error } = await db.from("booking_charges").delete().in("id", plan.chargeDeletes);
    if (error) throw error;
  }
  if (plan.itemUpdates.length > 0) {
    const activeRows = (items ?? [])
      .map((it: any) => updatedItemsById.get(it.id) ?? it)
      .filter((r: any) => (r.item_status ?? "") !== "Removed");
    if (activeRows.length > 0) {
      const p = computePricing(
        activeRows.map(rowToLineItem),
        Number(booking.discount ?? 0) || 0,
        resolveBookingTaxRate(booking.tax_rate),
        {
          totalOverride: booking.total_override == null ? null : Number(booking.total_override),
          taxesIncluded: !!booking.taxes_included,
        },
      );
      const { error: updBookingErr } = await db
        .from("bookings")
        .update({ amount: p.total, subtotal: p.subtotal, taxes: p.taxes, tax_rate: p.taxRate })
        .eq("id", bookingId);
      if (updBookingErr) throw updBookingErr;
    }
  }

  return plan;
}
