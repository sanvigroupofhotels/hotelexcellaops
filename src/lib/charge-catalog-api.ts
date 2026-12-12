import type { Db } from "@/lib/db";
import { supabase } from "@/integrations/supabase/client";
import {
  getRawActivePropertyIdSnapshot,
  resolveConcretePropertyId,
  scopedPropertyFilter,
} from "@/context/property-context";

/**
 * `application_mode` — controls how the shared Add-Charge workflow behaves
 * for multi-room bookings:
 *   • per_room    → one charge is posted per selected operational room
 *                   (Early Check-In, Extra Bed, Cleaning Fee, …).
 *   • per_booking → a single booking-level charge, regardless of room count
 *                   (Airport Transfer, Booking Fee, …).
 */
export type ChargeApplicationMode = "per_room" | "per_booking";

export interface ChargeCatalogRow {
  id: string;
  property_id?: string | null;
  key: string;
  label: string;
  default_price: number;
  taxable: boolean;
  sac_code?: string | null;
  gst_rate_percent?: number;
  tax_inclusive?: boolean;
  sort_order: number;
  active: boolean;
  inventory_item_id: string | null;
  auto_consume_qty: number;
  application_mode: ChargeApplicationMode;
  created_at: string;
  updated_at: string;
}

export interface ChargeCatalogInput {
  key: string;
  label: string;
  default_price?: number;
  taxable?: boolean;
  sac_code?: string | null;
  gst_rate_percent?: number;
  tax_inclusive?: boolean;
  sort_order?: number;
  active?: boolean;
  inventory_item_id?: string | null;
  auto_consume_qty?: number;
  application_mode?: ChargeApplicationMode;
  property_id?: string | null;
}

function slugify(s: string) {
  return s.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
}

export async function listChargeCatalog(
  opts?: { activeOnly?: boolean; propertyId?: string | null },
  client: Db = supabase,
): Promise<ChargeCatalogRow[]> {
  let q = client.from("charge_catalog" as any).select("*").order("sort_order").order("label");
  if (opts?.activeOnly) q = q.eq("active", true);
  const scoped = scopedPropertyFilter(opts?.propertyId);
  if (scoped) q = q.eq("property_id", scoped);
  const { data, error } = await q;
  if (error) throw error;
  return (data ?? []) as any;
}

export function buildChargeCatalogTaxMetadata(input: {
  gst_rate_percent?: number | null;
  sac_code?: string | null;
  tax_inclusive?: boolean | null;
  taxable?: boolean | null;
}) {
  const gst_rate_percent = Math.min(100, Math.max(0, Number(input.gst_rate_percent ?? 0) || 0));
  const sac_code = input.sac_code?.trim().toUpperCase() || null;
  const tax_inclusive = Boolean(input.tax_inclusive);
  const taxable = input.taxable !== undefined ? Boolean(input.taxable) : gst_rate_percent > 0;
  return { sac_code, gst_rate_percent, tax_inclusive, taxable };
}

export function formatChargeCatalogTaxBadge(
  row: Pick<ChargeCatalogRow, "default_price" | "sac_code" | "gst_rate_percent" | "tax_inclusive">,
): string {
  const parts = [`₹${Number(row.default_price || 0).toLocaleString("en-IN")}`];
  if (row.sac_code) parts.push(`SAC ${row.sac_code}`);
  parts.push(`${Number(row.gst_rate_percent ?? 0)}% GST`);
  parts.push(row.tax_inclusive ? "Tax Inclusive" : "Tax Exclusive");
  return parts.join(" · ");
}

export async function createChargeCatalog(input: ChargeCatalogInput): Promise<ChargeCatalogRow> {
  const label = input.label?.trim();
  if (!label) throw new Error("Label is required");
  const key = input.key?.trim() || slugify(label);
  if (!key) throw new Error("Key is required");
  const { data: u } = await supabase.auth.getUser();
  const property_id = resolveConcretePropertyId(input.property_id ?? getRawActivePropertyIdSnapshot());
  const taxMeta = buildChargeCatalogTaxMetadata({
    gst_rate_percent: input.gst_rate_percent,
    sac_code: input.sac_code,
    tax_inclusive: input.tax_inclusive,
    taxable: input.taxable,
  });
  const row = {
    key,
    label,
    default_price: input.default_price ?? 0,
    taxable: taxMeta.taxable,
    sac_code: taxMeta.sac_code,
    gst_rate_percent: taxMeta.gst_rate_percent,
    tax_inclusive: taxMeta.tax_inclusive,
    sort_order: input.sort_order ?? 100,
    active: input.active ?? true,
    application_mode: input.application_mode ?? "per_booking",
    inventory_item_id: input.inventory_item_id ?? null,
    auto_consume_qty: input.auto_consume_qty ?? 1,
    property_id,
    user_id: u?.user?.id ?? null,
  };
  const { data, error } = await supabase.from("charge_catalog" as any).insert(row).select().single();
  if (error) throw error;
  return data as any;
}

export async function updateChargeCatalog(id: string, patch: Partial<ChargeCatalogInput>): Promise<void> {
  const next: any = { ...patch };
  if (patch.label != null) next.label = patch.label.trim();
  if (patch.sac_code !== undefined) next.sac_code = patch.sac_code?.trim().toUpperCase() || null;
  if (patch.gst_rate_percent !== undefined) {
    next.gst_rate_percent = Math.min(100, Math.max(0, Number(patch.gst_rate_percent ?? 0) || 0));
    if (patch.taxable === undefined) next.taxable = next.gst_rate_percent > 0;
  }
  if (patch.tax_inclusive !== undefined) next.tax_inclusive = Boolean(patch.tax_inclusive);
  const { error } = await supabase.from("charge_catalog" as any).update(next).eq("id", id);
  if (error) throw error;
}

export async function deleteChargeCatalog(id: string): Promise<void> {
  const { error } = await supabase.from("charge_catalog" as any).delete().eq("id", id);
  if (error) throw error;
}
