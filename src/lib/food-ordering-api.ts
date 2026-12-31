/**
 * Authenticated Multi-Kitchen Food Ordering & Menu Master client API.
 * Strictly property-scoped and role-enforced via Postgres RLS.
 */
import { supabase } from "@/integrations/supabase/client";
import { createBookingCharge, deleteBookingCharge } from "@/lib/booking-charges-api";
import { logBookingActivity } from "@/lib/booking-activities-api";
import { createCashTx, softDeleteCashTx, uploadCashTxAttachment } from "@/lib/cash-api";
import { getActiveAuditClose, isTxLocked } from "@/lib/cash-audit-api";
import { createFinanceExpense } from "@/lib/finance/finance-api";
import { emitMenuPriceChangedAlert, emitNotification } from "@/lib/notification-engine";
import {
  buildVendorSettlementSummary,
  deriveParentOrderStatusFromKots,
  DEFAULT_FOOD_GST_RATE,
  FOOD_SAC_CODE,
  parseMenuCsv,
  planMenuCsvUpsert,
  suggestGuestPrice,
  validateKitchenServiceHours,
  type FoodOrderItemRow,
  type FoodOrderKotRow,
  type FoodOrderRow,
  type KitchenRow,
  type KitchenServiceHours,
  type KitchenType,
  type KotStatus,
  type MealSection,
  type MenuItemRow,
  type MenuPricingStatus,
  type VendorPayoutMode,
  type VendorSettlementRow,
  type VendorSettlementSummary,
} from "@/lib/food-ordering-core";
import { resolveConcretePropertyId, scopedPropertyFilter } from "@/context/property-context";

export interface FoodOrderWithKots extends FoodOrderRow {
  kots: Array<FoodOrderKotRow & { items: FoodOrderItemRow[]; kitchen?: KitchenRow | null }>;
}

export interface KitchenKotWithItems extends FoodOrderKotRow {
  items: FoodOrderItemRow[];
  kitchen?: KitchenRow | null;
}

const KITCHEN_VENDOR_SAFE_COLS =
  "id, property_id, name, kitchen_type, whatsapp_phone, vendor_tax_percent, vendor_tax_included, active, created_at, updated_at";
const MENU_ITEM_VENDOR_SAFE_COLS =
  "id, property_id, kitchen_id, sort_order, dietary_type, category, name, description, image_url, in_stock, vendor_price, pricing_status, created_at, updated_at";
const KOT_VENDOR_SAFE_COLS =
  "id, order_id, property_id, kitchen_id, kot_reference, order_reference, room_number, guest_name, guest_phone, order_notes, status, vendor_subtotal, vendor_tax, vendor_total, sent_to_kitchen_at, sent_by_name, ready_at, settlement_id, guest_notified_preparing_at, guest_notified_ready_at, created_at, updated_at";
const ORDER_ITEM_VENDOR_SAFE_COLS =
  "id, order_id, kot_id, menu_item_id, item_name, category, dietary_type, quantity, vendor_unit_price, vendor_line_total, notes";

export async function listKitchens(
  propertyId?: string | null,
  opts?: { vendorSafe?: boolean },
): Promise<KitchenRow[]> {
  let q = supabase
    .from("kitchens" as any)
    .select(opts?.vendorSafe ? KITCHEN_VENDOR_SAFE_COLS : "*")
    .order("created_at", { ascending: true });
  const scoped = scopedPropertyFilter(propertyId);
  if (scoped) q = q.eq("property_id", scoped);
  const { data, error } = await q;
  if (error) throw error;
  return (data ?? []) as unknown as KitchenRow[];
}

function isMissingMigrationColumnError(err: any): boolean {
  if (!err) return false;
  const code = String(err.code ?? "");
  if (code === "42703" || code === "PGRST204") return true;
  const msg = String(err.message ?? err.details ?? "").toLowerCase();
  return msg.includes("column") && (msg.includes("does not exist") || msg.includes("could not find"));
}

export async function upsertKitchen(input: {
  id?: string;
  property_id?: string | null;
  name: string;
  kitchen_type: KitchenType;
  whatsapp_phone: string;
  vendor_tax_percent?: number;
  vendor_tax_included?: boolean;
  default_margin_percent?: number;
  active?: boolean;
  service_hours?: KitchenServiceHours | null;
  default_meal_section?: MealSection | null;
}): Promise<KitchenRow> {
  const pid = resolveConcretePropertyId(input.property_id);
  const row: any = {
    property_id: pid,
    name: input.name.trim(),
    kitchen_type: input.kitchen_type,
    whatsapp_phone: input.whatsapp_phone.trim(),
    vendor_tax_percent: Math.max(0, Number(input.vendor_tax_percent) || 0),
    vendor_tax_included: input.vendor_tax_included ?? true,
    default_margin_percent: Math.max(0, Number(input.default_margin_percent ?? 25) || 0),
    active: input.active ?? true,
    updated_at: new Date().toISOString(),
  };
  if (input.service_hours !== undefined) {
    const check = validateKitchenServiceHours(input.service_hours);
    if (!check.valid) throw new Error(check.error || "Invalid kitchen timings.");
    row.service_hours = check.normalized;
  }
  if (input.default_meal_section !== undefined) {
    row.default_meal_section = input.default_meal_section || null;
  }
  const runWrite = async (payload: any) => {
    if (input.id) {
      return supabase.from("kitchens" as any).update(payload).eq("id", input.id).select().single();
    }
    return supabase.from("kitchens" as any).insert(payload).select().single();
  };
  const { data, error } = await runWrite(row);
  if (error) {
    if (isMissingMigrationColumnError(error) && ("service_hours" in row || "default_meal_section" in row)) {
      const hasCustomSettings =
        row.service_hours?.mode === "slots" ||
        Boolean(row.service_hours?.manual_closed) ||
        Boolean(row.default_meal_section);
      if (hasCustomSettings) {
        throw new Error(
          "Pending database migration: kitchen timings and default meal section cannot be saved until the latest migration is applied.",
        );
      }
      const { service_hours: _sh, default_meal_section: _dms, ...fallbackRow } = row;
      const retry = await runWrite(fallbackRow);
      if (retry.error) throw retry.error;
      return retry.data as unknown as KitchenRow;
    }
    throw error;
  }
  return data as unknown as KitchenRow;
}

export async function deleteKitchen(id: string): Promise<void> {
  const { error } = await supabase.from("kitchens" as any).delete().eq("id", id);
  if (error) throw error;
}

export async function listMenuItems(opts: {
  propertyId?: string | null;
  kitchenId?: string | null;
  vendorSafe?: boolean;
} = {}): Promise<MenuItemRow[]> {
  let q = supabase
    .from("menu_items" as any)
    .select(opts.vendorSafe ? MENU_ITEM_VENDOR_SAFE_COLS : "*")
    .order("sort_order", { ascending: true })
    .order("category", { ascending: true })
    .order("name", { ascending: true });
  const scoped = scopedPropertyFilter(opts.propertyId);
  if (scoped) q = q.eq("property_id", scoped);
  if (opts.kitchenId) q = q.eq("kitchen_id", opts.kitchenId);
  const { data, error } = await q;
  if (error) throw error;
  return (data ?? []) as unknown as MenuItemRow[];
}

export async function upsertMenuItem(input: {
  id?: string;
  property_id?: string | null;
  kitchen_id: string;
  kitchen_name?: string;
  sort_order?: number;
  dietary_type?: string;
  category: string;
  meal_section?: MealSection | null;
  name: string;
  description?: string;
  image_url?: string;
  in_stock?: boolean;
  vendor_price: number;
  guest_price?: number | null;
  pricing_status?: MenuPricingStatus;
  /** Suppress per-item owner price alert during bulk imports (caller emits one summary alert). */
  suppressPriceAlert?: boolean;
}): Promise<MenuItemRow> {
  const pid = resolveConcretePropertyId(input.property_id);
  const row: any = {
    property_id: pid,
    kitchen_id: input.kitchen_id,
    sort_order: Math.max(1, Math.round(Number(input.sort_order) || 1)),
    dietary_type: (input.dietary_type || "General").trim(),
    category: input.category.trim(),
    ...(input.meal_section !== undefined ? { meal_section: input.meal_section || null } : {}),
    name: input.name.trim(),
    description: (input.description || "").trim(),
    image_url: (input.image_url || "").trim(),
    in_stock: input.in_stock ?? true,
    vendor_price: Math.max(0, Number(input.vendor_price) || 0),
    guest_price: input.guest_price === undefined ? undefined : input.guest_price,
    pricing_status: input.pricing_status ?? "approved",
    updated_at: new Date().toISOString(),
  };
  if (row.guest_price === undefined) delete row.guest_price;
  const runItemWrite = async (payload: any) => {
    if (input.id) {
      return supabase.from("menu_items" as any).update(payload).eq("id", input.id).select().single();
    }
    return supabase.from("menu_items" as any).insert(payload).select().single();
  };
  let saved: MenuItemRow;
  const writeRes = await runItemWrite(row);
  if (writeRes.error) {
    if (isMissingMigrationColumnError(writeRes.error) && "meal_section" in row) {
      if (row.meal_section) {
        throw new Error(
          "Pending database migration: dish meal section override cannot be saved until the latest migration is applied.",
        );
      }
      const { meal_section: _ms, ...fallbackRow } = row;
      const retry = await runItemWrite(fallbackRow);
      if (retry.error) throw retry.error;
      saved = retry.data as unknown as MenuItemRow;
    } else {
      throw writeRes.error;
    }
  } else {
    saved = writeRes.data as unknown as MenuItemRow;
  }

  if (saved.pricing_status === "pending_review" && !input.suppressPriceAlert) {
    let kitchenName = input.kitchen_name?.trim() || "";
    if (!kitchenName) {
      try {
        const { data: kRow } = await supabase
          .from("kitchens" as any)
          .select("name")
          .eq("id", input.kitchen_id)
          .maybeSingle();
        kitchenName = (kRow as any)?.name || "Partner Kitchen";
      } catch {
        kitchenName = "Partner Kitchen";
      }
    }
    void emitMenuPriceChangedAlert({
      kitchen_id: input.kitchen_id,
      kitchen_name: kitchenName,
      item_name: saved.name,
      vendor_price: saved.vendor_price,
      property_id: pid,
    });
  }

  return saved;
}

export async function toggleMenuItemStock(id: string, in_stock: boolean): Promise<void> {
  const { error } = await supabase
    .from("menu_items" as any)
    .update({ in_stock, updated_at: new Date().toISOString() } as any)
    .eq("id", id);
  if (error) throw error;
}

export async function deleteMenuItem(id: string): Promise<void> {
  const { error } = await supabase.from("menu_items" as any).delete().eq("id", id);
  if (error) throw error;
}

export async function importMenuCsvToKitchen(opts: {
  propertyId: string;
  kitchen: KitchenRow;
  csvText: string;
  isThirdPartyUploader?: boolean;
}): Promise<{ imported: number; created: number; updated: number }> {
  const parsed = parseMenuCsv(opts.csvText);
  if (parsed.length === 0) throw new Error("No valid dishes found in CSV.");

  const pid = resolveConcretePropertyId(opts.propertyId);
  const { data: existingRows, error: exErr } = await supabase
    .from("menu_items" as any)
    .select("id, name, vendor_price, guest_price, pricing_status")
    .eq("kitchen_id", opts.kitchen.id);
  if (exErr) throw exErr;

  const existing = (existingRows ?? []) as unknown as Array<
    Pick<MenuItemRow, "id" | "name" | "guest_price" | "vendor_price" | "pricing_status">
  >;
  const { updates, inserts } = planMenuCsvUpsert({
    propertyId: pid,
    kitchen: opts.kitchen,
    existingItems: existing,
    parsedRows: parsed,
    isThirdPartyUploader: opts.isThirdPartyUploader,
  });

  const nowIso = new Date().toISOString();
  for (const upd of updates) {
    const { error } = await supabase
      .from("menu_items" as any)
      .update({ ...upd.patch, updated_at: nowIso } as any)
      .eq("id", upd.id)
      .eq("kitchen_id", opts.kitchen.id);
    if (error) throw error;
  }

  const chunkSize = 100;
  for (let i = 0; i < inserts.length; i += chunkSize) {
    const { error } = await supabase.from("menu_items" as any).insert(inserts.slice(i, i + chunkSize) as any);
    if (error) throw error;
  }

  const pendingChanged = [
    ...updates.filter((u) => u.patch.pricing_status === "pending_review").map((u) => u.patch),
    ...inserts.filter((r) => r.pricing_status === "pending_review"),
  ];
  if (pendingChanged.length > 0 && opts.isThirdPartyUploader) {
    const sample = pendingChanged[0];
    void emitMenuPriceChangedAlert({
      kitchen_id: opts.kitchen.id,
      kitchen_name: opts.kitchen.name,
      item_name: pendingChanged.length === 1 ? sample.name : `${sample.name} (+${pendingChanged.length - 1} more)`,
      vendor_price: sample.vendor_price,
      property_id: pid,
    });
  }
  return {
    imported: updates.length + inserts.length,
    created: inserts.length,
    updated: updates.length,
  };
}

export interface MarginRecalcPreviewRow {
  id: string;
  name: string;
  category: string;
  vendorPrice: number;
  landedCost: number;
  oldGuestPrice: number | null;
  newGuestPrice: number;
}

export function computeRoundedGuestPrice(opts: {
  vendorPrice: number;
  vendorTaxPercent: number;
  vendorTaxIncluded: boolean;
  marginPercent: number;
  roundTo?: number;
}): { landedCost: number; suggestedGuestPrice: number } {
  const res = suggestGuestPrice({
    vendorPrice: opts.vendorPrice,
    vendorTaxPercent: opts.vendorTaxPercent,
    vendorTaxIncluded: opts.vendorTaxIncluded,
    marginPercent: opts.marginPercent,
    roundTo: opts.roundTo ?? 5,
  });
  return {
    landedCost: res.fullVendorCost,
    suggestedGuestPrice: res.suggestedGuestPrice,
  };
}

/**
 * Recalculates guest selling prices across every dish in a kitchen using the
 * landed vendor cost + margin% rounded to the nearest `roundTo` (default ₹5).
 */
export async function recalculateKitchenMenuMargins(opts: {
  kitchenId: string;
  marginPercent: number;
  roundTo?: number;
  previewOnly?: boolean;
}): Promise<{ updated: number; previewRows: MarginRecalcPreviewRow[] }> {
  const [{ data: kitchen, error: kErr }, { data: itemRows, error: iErr }] = await Promise.all([
    supabase.from("kitchens" as any).select("*").eq("id", opts.kitchenId).single(),
    supabase
      .from("menu_items" as any)
      .select("*")
      .eq("kitchen_id", opts.kitchenId)
      .order("sort_order", { ascending: true })
      .order("name", { ascending: true }),
  ]);
  if (kErr || !kitchen) throw new Error(kErr?.message || "Kitchen not found");
  if (iErr) throw iErr;

  const k = kitchen as unknown as KitchenRow;
  const rows = (itemRows ?? []) as unknown as MenuItemRow[];
  const roundTo = Math.max(1, Number(opts.roundTo ?? 5) || 5);
  const previewRows: MarginRecalcPreviewRow[] = rows.map((it) => {
    const { landedCost, suggestedGuestPrice } = computeRoundedGuestPrice({
      vendorPrice: it.vendor_price,
      vendorTaxPercent: k.vendor_tax_percent,
      vendorTaxIncluded: k.vendor_tax_included,
      marginPercent: opts.marginPercent,
      roundTo,
    });
    return {
      id: it.id,
      name: it.name,
      category: it.category,
      vendorPrice: it.vendor_price,
      landedCost,
      oldGuestPrice: it.guest_price,
      newGuestPrice: suggestedGuestPrice,
    };
  });

  if (opts.previewOnly) {
    return { updated: 0, previewRows };
  }

  let updated = 0;
  const nowIso = new Date().toISOString();
  for (const row of previewRows) {
    const { error } = await supabase
      .from("menu_items" as any)
      .update({
        guest_price: row.newGuestPrice,
        pricing_status: "approved",
        updated_at: nowIso,
      } as any)
      .eq("id", row.id);
    if (error) throw error;
    updated++;
  }
  return { updated, previewRows };
}

export async function approveMenuItemsBulk(opts: {
  items: MenuItemRow[];
  kitchen: KitchenRow;
  marginPercent: number;
  roundTo?: number;
}): Promise<number> {
  let updated = 0;
  for (const item of opts.items) {
    const { suggestedGuestPrice } = suggestGuestPrice({
      vendorPrice: item.vendor_price,
      vendorTaxPercent: opts.kitchen.vendor_tax_percent,
      vendorTaxIncluded: opts.kitchen.vendor_tax_included,
      marginPercent: opts.marginPercent,
      roundTo: opts.roundTo ?? 5,
    });
    const { error } = await supabase
      .from("menu_items" as any)
      .update({
        guest_price: suggestedGuestPrice,
        pricing_status: "approved",
        updated_at: new Date().toISOString(),
      } as any)
      .eq("id", item.id);
    if (error) throw error;
    updated++;
  }
  return updated;
}

export async function listFoodOrders(propertyId?: string | null, limit = 100): Promise<FoodOrderWithKots[]> {
  let q = supabase
    .from("food_orders" as any)
    .select("*")
    .order("created_at", { ascending: false })
    .limit(limit);
  const scoped = scopedPropertyFilter(propertyId);
  if (scoped) q = q.eq("property_id", scoped);
  const { data: orders, error } = await q;
  if (error) throw error;
  const orderRows = (orders ?? []) as unknown as FoodOrderRow[];
  if (orderRows.length === 0) return [];

  const orderIds = orderRows.map((o) => o.id);
  const [{ data: kots }, { data: items }, kitchens] = await Promise.all([
    supabase.from("food_order_kots" as any).select("*").in("order_id", orderIds).order("created_at", { ascending: true }),
    supabase.from("food_order_items" as any).select("*").in("order_id", orderIds),
    listKitchens(propertyId),
  ]);

  const kitchenById = new Map(kitchens.map((k) => [k.id, k]));
  const itemsByKot = new Map<string, FoodOrderItemRow[]>();
  for (const it of (items ?? []) as unknown as FoodOrderItemRow[]) {
    const arr = itemsByKot.get(it.kot_id) ?? [];
    arr.push(it);
    itemsByKot.set(it.kot_id, arr);
  }
  const kotsByOrder = new Map<string, FoodOrderWithKots["kots"]>();
  for (const kot of (kots ?? []) as unknown as FoodOrderKotRow[]) {
    const arr = kotsByOrder.get(kot.order_id) ?? [];
    arr.push({
      ...kot,
      items: itemsByKot.get(kot.id) ?? [],
      kitchen: kitchenById.get(kot.kitchen_id) ?? null,
    });
    kotsByOrder.set(kot.order_id, arr);
  }

  return orderRows.map((o) => ({
    ...o,
    kots: kotsByOrder.get(o.id) ?? [],
  }));
}

export async function getFoodOrderWithKots(orderId: string): Promise<FoodOrderWithKots | null> {
  const { data: order, error } = await supabase
    .from("food_orders" as any)
    .select("*")
    .eq("id", orderId)
    .maybeSingle();
  if (error) throw error;
  if (!order) return null;
  const o = order as unknown as FoodOrderRow;
  const [{ data: kots }, { data: items }, kitchens] = await Promise.all([
    supabase.from("food_order_kots" as any).select("*").eq("order_id", o.id).order("created_at", { ascending: true }),
    supabase.from("food_order_items" as any).select("*").eq("order_id", o.id),
    listKitchens(o.property_id),
  ]);
  const kitchenById = new Map(kitchens.map((k) => [k.id, k]));
  const itemsByKot = new Map<string, FoodOrderItemRow[]>();
  for (const it of (items ?? []) as unknown as FoodOrderItemRow[]) {
    const arr = itemsByKot.get(it.kot_id) ?? [];
    arr.push(it);
    itemsByKot.set(it.kot_id, arr);
  }
  return {
    ...o,
    kots: ((kots ?? []) as unknown as FoodOrderKotRow[]).map((k) => ({
      ...k,
      items: itemsByKot.get(k.id) ?? [],
      kitchen: kitchenById.get(k.kitchen_id) ?? null,
    })),
  };
}

export async function listKitchenKots(opts: {
  propertyId?: string | null;
  kitchenId?: string | null;
  limit?: number;
  vendorSafe?: boolean;
} = {}): Promise<KitchenKotWithItems[]> {
  let q = supabase
    .from("food_order_kots" as any)
    .select(opts.vendorSafe ? KOT_VENDOR_SAFE_COLS : "*")
    .order("created_at", { ascending: false })
    .limit(opts.limit ?? 80);
  const scoped = scopedPropertyFilter(opts.propertyId);
  if (scoped) q = q.eq("property_id", scoped);
  if (opts.kitchenId) q = q.eq("kitchen_id", opts.kitchenId);
  const { data: kots, error } = await q;
  if (error) throw error;
  const kotRows = (kots ?? []) as unknown as FoodOrderKotRow[];
  if (kotRows.length === 0) return [];

  const kotIds = kotRows.map((k) => k.id);
  const [{ data: items }, kitchens] = await Promise.all([
    supabase
      .from("food_order_items" as any)
      .select(opts.vendorSafe ? ORDER_ITEM_VENDOR_SAFE_COLS : "*")
      .in("kot_id", kotIds),
    listKitchens(opts.propertyId, { vendorSafe: opts.vendorSafe }),
  ]);
  const kitchenById = new Map(kitchens.map((k) => [k.id, k]));
  const itemsByKot = new Map<string, FoodOrderItemRow[]>();
  for (const it of (items ?? []) as unknown as FoodOrderItemRow[]) {
    const arr = itemsByKot.get(it.kot_id) ?? [];
    arr.push(it);
    itemsByKot.set(it.kot_id, arr);
  }
  return kotRows.map((k) => ({
    ...k,
    items: itemsByKot.get(k.id) ?? [],
    kitchen: kitchenById.get(k.kitchen_id) ?? null,
  }));
}

export async function markKotSentToKitchen(kotId: string, actorName: string): Promise<FoodOrderKotRow> {
  const { data: existing, error: fetchErr } = await supabase
    .from("food_order_kots" as any)
    .select("*")
    .eq("id", kotId)
    .single();
  if (fetchErr) throw fetchErr;
  const cur = existing as unknown as FoodOrderKotRow;
  const nextStatus: KotStatus = cur.status === "new" ? "sent_to_kitchen" : cur.status;
  const nowIso = new Date().toISOString();
  const { data, error } = await supabase
    .from("food_order_kots" as any)
    .update({
      status: nextStatus,
      sent_to_kitchen_at: cur.sent_to_kitchen_at ?? nowIso,
      sent_by_name: actorName.trim() || "Staff",
      updated_at: nowIso,
    } as any)
    .eq("id", kotId)
    .select()
    .single();
  if (error) throw error;

  await supabase
    .from("food_orders" as any)
    .update({ status: "sent_to_kitchen", updated_at: nowIso } as any)
    .eq("id", cur.order_id)
    .eq("status", "new");

  return data as unknown as FoodOrderKotRow;
}

export async function updateKotStatus(kotId: string, nextStatus: KotStatus): Promise<FoodOrderKotRow> {
  const nowIso = new Date().toISOString();
  const patch: any = { status: nextStatus, updated_at: nowIso };
  if (nextStatus === "ready") patch.ready_at = nowIso;

  const { data, error } = await supabase
    .from("food_order_kots" as any)
    .update(patch)
    .eq("id", kotId)
    .select()
    .single();
  if (error) throw error;
  const kot = data as unknown as FoodOrderKotRow;

  try {
    const { data: siblingKots } = await supabase
      .from("food_order_kots" as any)
      .select("status")
      .eq("order_id", kot.order_id);
    const parentStatus = deriveParentOrderStatusFromKots(
      ((siblingKots ?? []) as unknown as Array<{ status: string }>).map((k) => k.status),
    );
    await supabase
      .from("food_orders" as any)
      .update({ status: parentStatus, updated_at: nowIso } as any)
      .eq("id", kot.order_id)
      .neq("status", "cancelled")
      .neq("status", "paid_direct");
  } catch {
    // Non-fatal rollup fallback
  }

  if (nextStatus === "ready") {
    await emitNotification({
      type: "food_order_ready",
      title: `Order Ready · ${kot.room_number ? `Room ${kot.room_number}` : kot.guest_name} (#${kot.kot_reference})`,
      body: `Kitchen marked order #${kot.order_reference} ready for pickup/delivery.`,
      entity_type: "food_order",
      entity_id: kot.order_id,
      entity_reference: kot.order_reference,
      priority: "high",
      audience_role: "operations",
      propertyId: kot.property_id,
      metadata: {
        order_id: kot.order_id,
        kot_id: kot.id,
        kot_reference: kot.kot_reference,
        room_number: kot.room_number,
        property_id: kot.property_id,
      },
    });
  }
  return kot;
}

export async function areAllActiveKotsDelivered(orderId: string): Promise<boolean> {
  const { data: siblingKots, error } = await supabase
    .from("food_order_kots" as any)
    .select("status")
    .eq("order_id", orderId);
  if (error) return false;
  const statuses = ((siblingKots ?? []) as unknown as Array<{ status: string }>).map((k) => k.status);
  return deriveParentOrderStatusFromKots(statuses) === "delivered";
}

export async function linkFoodOrderBooking(orderId: string, bookingId: string): Promise<void> {
  const { error } = await supabase
    .from("food_orders" as any)
    .update({ booking_id: bookingId, updated_at: new Date().toISOString() } as any)
    .eq("id", orderId);
  if (error) throw error;
}

/**
 * 1-click Post to Room Folio (`booking_charges` category "Food", SAC 996331).
 * Idempotent: returns immediately if `folio_charge_id` is already recorded.
 */
export async function postFoodOrderToFolio(opts: {
  orderId: string;
  bookingId?: string | null;
  itemId?: string | null;
  roomNumber?: string | null;
  addedBy?: string | null;
}): Promise<{ chargeId: string; order: FoodOrderRow }> {
  const { data: orderData, error: oErr } = await supabase
    .from("food_orders" as any)
    .select("*")
    .eq("id", opts.orderId)
    .single();
  if (oErr) throw oErr;
  const order = orderData as unknown as FoodOrderRow;
  if (order.status === "paid_direct" || order.paid_direct === true) {
    throw new Error("Walk-in (paid direct) food orders are already settled and cannot be posted to a room folio.");
  }
  if (order.status === "cancelled") {
    throw new Error("Cancelled food orders cannot be posted to folio.");
  }
  if (order.folio_charge_id) {
    return { chargeId: order.folio_charge_id, order };
  }
  const targetBookingId = opts.bookingId || order.booking_id;
  if (!targetBookingId) {
    throw new Error("Select a checked-in booking before posting this food order to the folio.");
  }

  let resolvedItemId = opts.itemId ?? null;
  if (!resolvedItemId && order.room_number?.trim()) {
    try {
      const { data: roomMatch } = await supabase
        .from("rooms" as any)
        .select("id")
        .eq("property_id", order.property_id)
        .ilike("room_number", order.room_number.trim())
        .maybeSingle();
      if ((roomMatch as any)?.id) {
        const { data: itemMatch } = await supabase
          .from("booking_items" as any)
          .select("id")
          .eq("booking_id", targetBookingId)
          .eq("assigned_room_id", (roomMatch as any).id)
          .limit(1)
          .maybeSingle();
        resolvedItemId = (itemMatch as any)?.id ?? null;
      }
    } catch {
      resolvedItemId = null;
    }
  }

  const taxRate = Number(order.tax_rate) > 1 ? Number(order.tax_rate) / 100 : (Number(order.tax_rate) || DEFAULT_FOOD_GST_RATE);
  const pct = Math.round(taxRate * 100);
  const halfTax = Math.round((Number(order.taxes) / 2) * 100) / 100;
  const sgstAmt = Math.round((Number(order.taxes) - halfTax) * 100) / 100;
  const charge = await createBookingCharge({
    booking_id: targetBookingId,
    item_id: resolvedItemId,
    category: "Food",
    other_description: `Room Service · #${order.order_reference}`,
    quantity: 1,
    unit_price: Number(order.total),
    sac_code: FOOD_SAC_CODE,
    tax_rate: taxRate,
    taxable_amount: Number(order.subtotal),
    tax_amount: Number(order.taxes),
    added_by: opts.addedBy?.trim() || "Front Desk",
    notes: `SAC ${FOOD_SAC_CODE} · Order #${order.order_reference} · Subtotal ₹${Math.round(order.subtotal)} + Food GST (${pct}%: CGST ₹${halfTax} + SGST ₹${sgstAmt})`,
  });

  const nowIso = new Date().toISOString();
  const nextRoomNumber = opts.roomNumber?.trim() || order.room_number || null;
  const { data: updated, error: uErr } = await supabase
    .from("food_orders" as any)
    .update({
      booking_id: targetBookingId,
      room_number: nextRoomNumber,
      folio_charge_id: charge.id,
      folio_posted_at: nowIso,
      updated_at: nowIso,
    } as any)
    .eq("id", order.id)
    .select()
    .single();
  if (uErr) throw uErr;

  void logBookingActivity({
    booking_id: targetBookingId,
    action: "booking_updated",
    notes: `Food order #${order.order_reference} posted to folio (₹${Math.round(order.total)} · SAC ${FOOD_SAC_CODE})`,
    metadata: { food_order_id: order.id, charge_id: charge.id, amount: order.total },
  }).catch(() => {});

  return { chargeId: charge.id, order: updated as unknown as FoodOrderRow };
}

/**
 * Transfer a food order's folio charge from its current booking to a different
 * checked-in/active booking: voids/deletes the old booking_charges row, posts
 * the SAC 996331 5% GST charge onto the new booking, and records an audit note.
 */
export async function transferFoodOrderFolio(opts: {
  orderId: string;
  newBookingId: string;
  newItemId?: string | null;
  newRoomNumber?: string | null;
  reason?: string | null;
  transferredBy?: string | null;
}): Promise<{ chargeId: string; order: FoodOrderRow }> {
  const { data: orderData, error: oErr } = await supabase
    .from("food_orders" as any)
    .select("*")
    .eq("id", opts.orderId)
    .single();
  if (oErr) throw oErr;
  const order = orderData as unknown as FoodOrderRow;
  if (order.status === "cancelled") {
    throw new Error("Cancelled food orders cannot be transferred.");
  }
  if (!opts.newBookingId) {
    throw new Error("Select a destination booking to transfer the folio charge.");
  }
  if (order.booking_id === opts.newBookingId && !opts.newItemId && order.folio_charge_id) {
    return { chargeId: order.folio_charge_id, order };
  }

  const oldBookingId = order.booking_id;
  const actor = opts.transferredBy?.trim() || "Front Desk";
  const reasonClean = opts.reason?.trim() || "";

  // Look up readable booking references for the audit trail (best-effort)
  let oldRef = oldBookingId ? oldBookingId.slice(0, 8) : "Unassigned";
  let newRef = opts.newBookingId.slice(0, 8);
  try {
    const ids = [oldBookingId, opts.newBookingId].filter(Boolean) as string[];
    const { data: bkRows } = await supabase
      .from("bookings" as any)
      .select("id,booking_reference")
      .in("id", ids);
    for (const r of (bkRows ?? []) as any[]) {
      if (r.id === oldBookingId && r.booking_reference) oldRef = r.booking_reference;
      if (r.id === opts.newBookingId && r.booking_reference) newRef = r.booking_reference;
    }
  } catch {
    // Non-fatal
  }

  if (order.folio_charge_id) {
    await deleteBookingCharge(order.folio_charge_id);
  }

  const dateLabel = new Date().toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
  const auditEntry = `Transferred from ${oldRef} to ${newRef} by ${actor} on ${dateLabel}${reasonClean ? ` (${reasonClean})` : ""} | [Matched: Manual Staff Link by ${actor}]`;
  const nextNotes = order.notes?.trim() ? `${order.notes.trim()} | ${auditEntry}` : auditEntry;

  const { error: resetErr } = await supabase
    .from("food_orders" as any)
    .update({
      booking_id: opts.newBookingId,
      room_number: opts.newRoomNumber?.trim() || order.room_number || null,
      folio_charge_id: null,
      folio_posted_at: null,
      notes: nextNotes,
      updated_at: new Date().toISOString(),
    } as any)
    .eq("id", order.id);
  if (resetErr) throw resetErr;

  const res = await postFoodOrderToFolio({
    orderId: order.id,
    bookingId: opts.newBookingId,
    itemId: opts.newItemId ?? null,
    roomNumber: opts.newRoomNumber ?? null,
    addedBy: actor,
  });

  if (oldBookingId) {
    void logBookingActivity({
      booking_id: oldBookingId,
      action: "booking_updated",
      notes: `Food order #${order.order_reference} (₹${Math.round(order.total)}) transferred out to ${newRef} by ${actor}`,
      metadata: { food_order_id: order.id, new_booking_id: opts.newBookingId },
    }).catch(() => {});
  }

  return res;
}

/**
 * Detach a food order from its currently linked booking & delete any folio
 * charge so it becomes Unbilled / pending verification.
 */
export async function detachFoodOrderFolio(opts: {
  orderId: string;
  reason?: string | null;
  detachedBy?: string | null;
}): Promise<FoodOrderRow> {
  const { data: orderData, error: oErr } = await supabase
    .from("food_orders" as any)
    .select("*")
    .eq("id", opts.orderId)
    .single();
  if (oErr) throw oErr;
  const order = orderData as unknown as FoodOrderRow;
  const oldBookingId = order.booking_id;
  const actor = opts.detachedBy?.trim() || "Front Desk";
  const reasonClean = opts.reason?.trim() || "";

  if (order.folio_charge_id) {
    await deleteBookingCharge(order.folio_charge_id);
  }

  const dateLabel = new Date().toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
  const auditEntry = `Detached from folio by ${actor} on ${dateLabel}${reasonClean ? ` (${reasonClean})` : ""}`;
  const nextNotes = order.notes?.trim() ? `${order.notes.trim()} | ${auditEntry}` : auditEntry;

  const { data: updated, error: uErr } = await supabase
    .from("food_orders" as any)
    .update({
      booking_id: null,
      folio_charge_id: null,
      folio_posted_at: null,
      notes: nextNotes,
      updated_at: new Date().toISOString(),
    } as any)
    .eq("id", order.id)
    .select()
    .single();
  if (uErr) throw uErr;

  if (oldBookingId) {
    void logBookingActivity({
      booking_id: oldBookingId,
      action: "booking_updated",
      notes: `Food order #${order.order_reference} (₹${Math.round(order.total)}) detached from folio by ${actor}`,
      metadata: { food_order_id: order.id },
    }).catch(() => {});
  }

  return updated as unknown as FoodOrderRow;
}

/**
 * 1-tap Walk-In / Unbilled food order collection: posts collection under
 * Cashbook category "Food Charges" and stamps billing status as `paid_direct`.
 */
export async function collectWalkInFoodOrderPayment(input: {
  order: FoodOrderRow;
  mode: "Cash" | "UPI" | "Card";
  staffId?: string | null;
  staffName: string;
  reference?: string | null;
  notes?: string | null;
}): Promise<{ order: FoodOrderRow; cashTxId: string | null }> {
  const amount = Math.round((Number(input.order.total) || 0) * 100) / 100;
  if (!(amount > 0)) throw new Error("Order total must be greater than zero.");
  if (input.order.status === "cancelled") throw new Error("Cancelled orders cannot be collected.");
  if (input.order.folio_charge_id) {
    throw new Error("This order is already posted to a room folio and cannot be collected as a walk-in payment.");
  }
  if (input.mode === "Cash" && !input.staffId) throw new Error("Select a Cashbook staff member for Cash collections.");

  const pid = resolveConcretePropertyId(input.order.property_id);
  // Only physical cash touches the drawer. UPI / Card walk-ins are digital receipts and must
  // never inflate the Cashbook balance or Night Audit cash variance.
  let cashTx: { id: string } | null = null;
  if (input.mode === "Cash") {
    cashTx = await createCashTx({
      property_id: pid,
      kind: "collection",
      type_name: "Food Charges",
      staff_id: input.staffId,
      staff_name: input.staffName,
      amount,
      guest_name: input.order.guest_name,
      guest_mobile: input.order.phone,
      room_number: input.order.room_number,
      description: `Walk-In Food #${input.order.order_reference} (${input.mode})`,
      notes: [
        input.reference?.trim() ? `Ref: ${input.reference.trim()}` : null,
        input.notes?.trim() || null,
      ]
        .filter(Boolean)
        .join(" · ") || null,
    });
  }

  const nowIso = new Date().toISOString();
  const noteTag = `Paid Direct (${input.mode})${input.reference?.trim() ? ` · Ref: ${input.reference.trim()}` : ""}`;
  const mergedNotes = input.order.notes ? `${input.order.notes} | ${noteTag}` : noteTag;

  const { data: updated, error } = await supabase
    .from("food_orders" as any)
    .update({
      status: "paid_direct",
      paid_direct: true,
      payment_mode: input.mode,
      cash_tx_id: cashTx?.id ?? null,
      notes: mergedNotes,
      updated_at: nowIso,
    } as any)
    .eq("id", input.order.id)
    .select()
    .single();
  if (error) {
    if (cashTx) await softDeleteCashTx(cashTx.id).catch(() => {});
    throw error;
  }

  return { order: updated as unknown as FoodOrderRow, cashTxId: cashTx?.id ?? null };
}

export const KITCHEN_VENDOR_PAYOUT_TYPE = "Kitchen Vendor Payout";

export async function listVendorSettlements(propertyId?: string | null): Promise<VendorSettlementRow[]> {
  let q = supabase
    .from("kitchen_vendor_settlements" as any)
    .select("*")
    .order("created_at", { ascending: false })
    .limit(200);
  const scoped = scopedPropertyFilter(propertyId);
  if (scoped) q = q.eq("property_id", scoped);
  const { data, error } = await q;
  if (error) throw error;
  return (data ?? []) as unknown as VendorSettlementRow[];
}

export async function listVendorSettlementSummaries(propertyId?: string | null): Promise<{
  summaries: VendorSettlementSummary[];
  settlements: VendorSettlementRow[];
  kitchenById: Map<string, KitchenRow>;
}> {
  let kotsQ = supabase
    .from("food_order_kots" as any)
    .select("*")
    .order("created_at", { ascending: false })
    .limit(1000);
  const scoped = scopedPropertyFilter(propertyId);
  if (scoped) kotsQ = kotsQ.eq("property_id", scoped);

  const [kitchens, settlements, kotsRes] = await Promise.all([
    listKitchens(propertyId),
    listVendorSettlements(propertyId),
    kotsQ,
  ]);
  if (kotsRes.error) throw kotsRes.error;
  const kots = (kotsRes.data ?? []) as unknown as FoodOrderKotRow[];
  const kitchenById = new Map(kitchens.map((k) => [k.id, k]));

  return {
    summaries: buildVendorSettlementSummary(kitchens, kots, settlements),
    settlements,
    kitchenById,
  };
}

export async function recordVendorSettlementPayout(
  input: {
    propertyId: string;
    kitchen: KitchenRow;
    kots: FoodOrderKotRow[];
    amountPaid: number;
    paymentMode?: VendorPayoutMode;
    staffId?: string | null;
    staffName: string;
    paymentReference?: string | null;
    notes?: string | null;
    occurredAt?: string | null;
    attachmentFile?: File | null;
  },
  deps?: {
    dbClient?: any;
    createCashTxFn?: typeof createCashTx;
    softDeleteCashTxFn?: typeof softDeleteCashTx;
    uploadCashTxAttachmentFn?: typeof uploadCashTxAttachment;
    getActiveAuditCloseFn?: typeof getActiveAuditClose;
    createFinanceExpenseFn?: typeof createFinanceExpense;
    settleVendorWithExpenseFn?: (payload: {
      propertyId: string;
      kitchenId: string;
      kotIds: string[];
      amountPaid: number;
      paymentMode: "UPI" | "Bank Transfer";
      paymentReference: string;
      staffId?: string | null;
      staffName?: string | null;
      notes?: string | null;
      occurredAt?: string | null;
    }) => Promise<any>;
    userId?: string | null;
  },
): Promise<{ settlement: VendorSettlementRow; cashTxId: string | null }> {
  const client = deps?.dbClient ?? supabase;
  const createCash = deps?.createCashTxFn ?? createCashTx;
  const deleteCash = deps?.softDeleteCashTxFn ?? softDeleteCashTx;
  const uploadAttach = deps?.uploadCashTxAttachmentFn ?? uploadCashTxAttachment;
  const getAuditClose = deps?.getActiveAuditCloseFn ?? getActiveAuditClose;
  const recordFinanceExpense = deps?.createFinanceExpenseFn ?? createFinanceExpense;

  const pid = resolveConcretePropertyId(input.propertyId);
  const paymentMode: VendorPayoutMode = input.paymentMode ?? "Cash";
  const amountPaid = Math.round((Number(input.amountPaid) || 0) * 100) / 100;
  if (!(amountPaid > 0)) throw new Error("Payout amount must be greater than zero.");
  if (paymentMode === "Cash" && !input.staffId) {
    throw new Error("Select a Cashbook staff member for Cash payouts.");
  }
  if ((paymentMode === "UPI" || paymentMode === "Bank Transfer") && !input.paymentReference?.trim()) {
    throw new Error(`Enter the UTR / transaction reference for ${paymentMode} payouts.`);
  }

  const nonDelivered = input.kots.filter((k) => k.status !== "delivered" && k.status !== "cancelled");
  if (nonDelivered.length > 0) {
    throw new Error("Only delivered KOTs can be settled. Mark pending KOTs as delivered first.");
  }

  const candidateIds = input.kots
    .filter((k) => !k.settlement_id && k.status === "delivered")
    .map((k) => k.id);
  if (candidateIds.length === 0) throw new Error("No unsettled delivered KOTs selected for payout.");

  // Re-verify live unsettled & delivered KOTs from DB to guard against double-settlements
  const { data: liveUnsettled, error: liveErr } = await client
    .from("food_order_kots" as any)
    .select("*")
    .in("id", candidateIds)
    .is("settlement_id", null)
    .eq("status", "delivered");
  if (liveErr) throw liveErr;
  const eligibleKots = ((liveUnsettled ?? []) as unknown as FoodOrderKotRow[]).filter(
    (k) => !k.settlement_id && k.status === "delivered",
  );
  if (eligibleKots.length === 0) {
    throw new Error("Selected KOTs are not delivered or have already been settled.");
  }

  const occurredIso = input.occurredAt?.trim()
    ? (input.occurredAt.length === 10 ? `${input.occurredAt}T12:00:00.000Z` : input.occurredAt)
    : new Date().toISOString();

  let cashTxId: string | null = null;
  const dates = eligibleKots.map((k) => k.created_at.slice(0, 10)).sort();
  const periodFrom = dates[0] ?? null;
  const periodTo = dates[dates.length - 1] ?? null;
  const grossSales = Math.round(eligibleKots.reduce((s, k) => s + (Number(k.guest_subtotal) || 0), 0) * 100) / 100;
  const vendorPayable = Math.round(eligibleKots.reduce((s, k) => s + (Number(k.vendor_total) || 0), 0) * 100) / 100;
  const hotelMargin = Math.round((grossSales - vendorPayable) * 100) / 100;

  // UPI / Bank Transfer: one atomic DB transaction (settlement + finance_expenses + KOT lock).
  // Avoids finance_expenses is_admin() RLS failures for reception and leaves no orphaned locks.
  if ((paymentMode === "UPI" || paymentMode === "Bank Transfer") && (deps?.settleVendorWithExpenseFn || !deps?.dbClient)) {
    const settleAtomic: (payload: any) => Promise<any> =
      deps?.settleVendorWithExpenseFn ??
      (async (payload: any) => {
        const { settleVendorWithExpenseServerFn } = await import("@/lib/food-ordering.functions");
        return settleVendorWithExpenseServerFn({ data: payload } as any);
      });
    const res: any = await settleAtomic({
      propertyId: pid,
      kitchenId: input.kitchen.id,
      kotIds: eligibleKots.map((k) => k.id),
      amountPaid,
      paymentMode,
      paymentReference: input.paymentReference!.trim(),
      staffId: input.staffId || null,
      staffName: input.staffName || paymentMode,
      notes: input.notes?.trim() || null,
      occurredAt: occurredIso,
    });
    return { settlement: res.settlement as VendorSettlementRow, cashTxId: null };
  }

  if (paymentMode === "Cash") {
    const activeClose = await getAuditClose(pid);
    if (isTxLocked(occurredIso, activeClose)) {
      throw new Error(
        `Cashbook is locked through ${activeClose?.closed_through_date}. Reopen Cash Audit or pick an open date.`,
      );
    }
    const cashTx = await createCash({
      property_id: pid,
      kind: "expense",
      type_name: KITCHEN_VENDOR_PAYOUT_TYPE,
      staff_id: input.staffId!,
      staff_name: input.staffName,
      amount: amountPaid,
      occurred_at: occurredIso,
      description: `${input.kitchen.name} payout (${eligibleKots.length} KOTs${periodFrom ? ` · ${periodFrom} to ${periodTo}` : ""})`,
      notes: [
        input.paymentReference?.trim() ? `Ref: ${input.paymentReference.trim()}` : null,
        input.notes?.trim() || null,
      ]
        .filter(Boolean)
        .join(" · ") || null,
    });
    cashTxId = cashTx.id;

    if (input.attachmentFile) {
      await uploadAttach(cashTx.id, input.attachmentFile).catch((e) => {
        console.warn("[vendor payout attachment]", e?.message);
      });
    }
  }

  let actorUserId = deps?.userId ?? null;
  if (actorUserId === null && !deps?.dbClient) {
    const { data: authData } = await supabase.auth.getUser();
    actorUserId = authData.user?.id ?? null;
  }

  const modeTag = `Mode: ${paymentMode}`;
  const combinedNotes = [modeTag, input.notes?.trim() || null].filter(Boolean).join(" · ");

  const { data: settlementData, error: setErr } = await client
    .from("kitchen_vendor_settlements" as any)
    .insert({
      property_id: pid,
      kitchen_id: input.kitchen.id,
      period_from: periodFrom,
      period_to: periodTo,
      kot_count: eligibleKots.length,
      gross_guest_sales: grossSales,
      hotel_margin_earned: hotelMargin,
      vendor_payable_amount: vendorPayable,
      amount_paid: amountPaid,
      cash_tx_id: cashTxId,
      staff_id: input.staffId || null,
      staff_name: input.staffName || (paymentMode === "Cash" ? "Staff" : paymentMode),
      payment_reference: input.paymentReference?.trim() || (paymentMode === "Cash" ? "Cash" : null),
      notes: combinedNotes,
      created_by: actorUserId,
    } as any)
    .select()
    .single();

  if (setErr) {
    if (cashTxId) await deleteCash(cashTxId).catch(() => {});
    throw setErr;
  }
  const settlement = settlementData as unknown as VendorSettlementRow;

  const { data: linkedKots, error: linkErr } = await client
    .from("food_order_kots" as any)
    .update({ settlement_id: settlement.id, updated_at: new Date().toISOString() } as any)
    .in("id", eligibleKots.map((k) => k.id))
    .is("settlement_id", null)
    .eq("status", "delivered")
    .select("id");

  if (linkErr || !linkedKots || linkedKots.length !== eligibleKots.length) {
    // Partial claim (another session grabbed some KOTs) or failure: release anything we locked.
    await client
      .from("food_order_kots" as any)
      .update({ settlement_id: null } as any)
      .eq("settlement_id", settlement.id)
      .catch(() => {});
    await client.from("kitchen_vendor_settlements" as any).delete().eq("id", settlement.id).catch(() => {});
    if (cashTxId) await deleteCash(cashTxId).catch(() => {});
    throw linkErr ?? new Error("Double-settlement prevented: KOTs were already claimed by another settlement.");
  }

  // Fallback finance_expenses sync for in-memory dbClient tests (with rollback on error)
  if (paymentMode === "UPI" || paymentMode === "Bank Transfer") {
    const rawTaxSum = Math.round(eligibleKots.reduce((s, k) => s + (Number(k.vendor_tax) || 0), 0) * 100) / 100;
    const taxPortion = vendorPayable > 0 ? Math.round((rawTaxSum / vendorPayable) * amountPaid * 100) / 100 : 0;
    const cgst = Math.round((taxPortion / 2) * 100) / 100;
    const sgst = Math.round((taxPortion - cgst) * 100) / 100;
    const baseAmt = Math.round((amountPaid - taxPortion) * 100) / 100;
    try {
      await recordFinanceExpense({
        property_id: pid,
        expense_date: occurredIso.slice(0, 10),
        vendor_name: input.kitchen.name,
        category_name: "Kitchen Purchases",
        itr_head: "Kitchen & F&B Purchases",
        description: `${input.kitchen.name} payout (${eligibleKots.length} KOTs${periodFrom ? ` · ${periodFrom} to ${periodTo}` : ""})`,
        invoice_number: input.paymentReference?.trim() || null,
        invoice_date: occurredIso.slice(0, 10),
        payment_mode: paymentMode,
        supply_type: "intra",
        gst_rate_percent: taxPortion > 0 ? Number(input.kitchen.vendor_tax_percent || 0) : 0,
        base_amount: baseAmt,
        cgst_amount: cgst,
        sgst_amount: sgst,
        igst_amount: 0,
        total_amount: amountPaid,
        itc_eligible: false,
        notes: combinedNotes,
      });
    } catch (expErr) {
      await client
        .from("food_order_kots" as any)
        .update({ settlement_id: null } as any)
        .eq("settlement_id", settlement.id)
        .catch(() => {});
      await client.from("kitchen_vendor_settlements" as any).delete().eq("id", settlement.id).catch(() => {});
      throw expErr;
    }
  }

  return { settlement, cashTxId };
}

export const settleKitchenKots = recordVendorSettlementPayout;

export async function markKotGuestNotified(
  kotId: string,
  stage: "preparing" | "ready",
): Promise<void> {
  const nowIso = new Date().toISOString();
  const patch: Record<string, string> = { updated_at: nowIso };
  if (stage === "preparing") patch.guest_notified_preparing_at = nowIso;
  if (stage === "ready") patch.guest_notified_ready_at = nowIso;
  const { error } = await supabase
    .from("food_order_kots" as any)
    .update(patch as any)
    .eq("id", kotId);
  if (error) throw error;
}
