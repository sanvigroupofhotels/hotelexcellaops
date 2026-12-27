import { supabase } from "@/integrations/supabase/client";
import { toLocalYMD } from "@/lib/utils";

export interface RoomRateRow {
  room_type: string;
  default_rate: number;
  weekday_rate: number | null;
  weekend_rate: number | null;
  updated_at: string;
}

export interface RateOverrideRow {
  id: string;
  room_type: string;
  date: string; // YYYY-MM-DD
  rate: number;
  note: string | null;
  created_at: string;
}

function requireConcreteRateProperty(propertyId?: string | null): string {
  const pid = (propertyId ?? "").trim();
  if (!pid || pid === "all") {
    throw new Error("Please select a specific property to manage room rates.");
  }
  return pid;
}

export async function listRoomRates(propertyIdOrContext?: unknown): Promise<RoomRateRow[]> {
  const raw = typeof propertyIdOrContext === "string" ? propertyIdOrContext.trim() : "";
  if (!raw) return [];
  let q = supabase.from("room_rates").select("*");
  if (raw !== "all") q = q.eq("property_id", raw);
  const { data, error } = await q.order("room_type");
  if (error) throw error;
  return (data ?? []) as unknown as RoomRateRow[];
}

export async function upsertRoomRate(input: {
  room_type: string;
  default_rate: number;
  weekday_rate: number | null;
  weekend_rate: number | null;
}, propertyId?: string) {
  const { data: { user } } = await supabase.auth.getUser();
  const pid = requireConcreteRateProperty(propertyId);
  const { error } = await supabase
    .from("room_rates" as any)
    .upsert({ ...input, property_id: pid, updated_by: user?.id } as any, { onConflict: "property_id,room_type" });
  if (error) throw error;
}

export async function deleteRoomRate(
  room_type: string,
  propertyId?: string,
  client: any = supabase,
): Promise<void> {
  const pid = requireConcreteRateProperty(propertyId);
  const cleanType = room_type.trim();
  if (!cleanType) throw new Error("Category name is required.");

  const { data: roomsUsing, error: roomCheckErr } = await client
    .from("rooms")
    .select("id")
    .eq("property_id", pid)
    .eq("room_type", cleanType);
  if (roomCheckErr) throw roomCheckErr;
  const count = (roomsUsing ?? []).length;
  if (count > 0) {
    throw new Error(
      `${count} physical room${count === 1 ? "" : "s"} in Room Master still use "${cleanType}". Reassign them in Room Master first before deleting this category.`,
    );
  }

  const { error: ovrErr } = await client
    .from("rate_overrides")
    .delete()
    .eq("property_id", pid)
    .eq("room_type", cleanType);
  if (ovrErr) throw ovrErr;

  const { error: rateErr } = await client
    .from("room_rates")
    .delete()
    .eq("property_id", pid)
    .eq("room_type", cleanType);
  if (rateErr) throw rateErr;
}

export interface RenameRoomCategoryResult {
  rooms: number;
  active_booking_items: number;
  room_rates: number;
  rate_overrides: number;
  integrations_updated: number;
  fabhotels_rules_updated: number;
}

export async function renameRoomCategory(
  oldName: string,
  newName: string,
  propertyId?: string,
  client: any = supabase,
): Promise<RenameRoomCategoryResult> {
  const pid = requireConcreteRateProperty(propertyId);
  const oldTrim = oldName.trim();
  const newTrim = newName.trim();
  if (!oldTrim || !newTrim) {
    throw new Error("Both current and new category names are required.");
  }
  if (oldTrim === newTrim) {
    throw new Error("New category name must be different from the current name.");
  }
  const { data, error } = await client.rpc("rename_room_category", {
    p_property_id: pid,
    p_old_name: oldTrim,
    p_new_name: newTrim,
  });
  if (error) throw error;
  return {
    rooms: Number(data?.rooms ?? 0),
    active_booking_items: Number(data?.active_booking_items ?? 0),
    room_rates: Number(data?.room_rates ?? 0),
    rate_overrides: Number(data?.rate_overrides ?? 0),
    integrations_updated: Number(data?.integrations_updated ?? 0),
    fabhotels_rules_updated: Number(data?.fabhotels_rules_updated ?? 0),
  };
}

export async function listRateOverrides(opts?: { from?: string; to?: string; room_type?: string; room_types?: string[]; propertyId?: string }): Promise<RateOverrideRow[]> {
  let q = supabase.from("rate_overrides" as any).select("*");
  if (opts?.propertyId && opts.propertyId !== "all") q = q.eq("property_id", opts.propertyId);
  if (opts?.from) q = q.gte("date", opts.from);
  if (opts?.to) q = q.lte("date", opts.to);
  if (opts?.room_type) q = q.eq("room_type", opts.room_type);
  if (opts?.room_types?.length) q = q.in("room_type", opts.room_types);
  const { data, error } = await q.order("date");
  if (error) throw error;
  return (data ?? []) as unknown as RateOverrideRow[];
}

export async function upsertRateOverride(input: { property_id?: string; room_type: string; date: string; rate: number; note?: string }) {
  const { data: { user } } = await supabase.auth.getUser();
  const property_id = requireConcreteRateProperty(input.property_id);
  const { error } = await supabase
    .from("rate_overrides" as any)
    .upsert({ ...input, property_id, created_by: user?.id } as any, { onConflict: "property_id,room_type,date" });
  if (error) throw error;
}

export async function deleteRateOverride(room_type: string, date: string, propertyId?: string) {
  const pid = requireConcreteRateProperty(propertyId);
  const { error } = await supabase
    .from("rate_overrides" as any)
    .delete()
    .eq("property_id", pid)
    .eq("room_type", room_type)
    .eq("date", date);
  if (error) throw error;
}

/**
 * Bulk apply: writes one override per date in [from, to] (inclusive) for a single room_type.
 *
 * Uses pure string arithmetic on YYYY-MM-DD so timezone has zero effect on the
 * date list — a known-good approach that fixes the prior off-by-one where
 * `new Date("YYYY-MM-DD")` parsed as UTC could shift the produced keys.
 */
function addDaysISO(ymd: string, days: number): string {
  // Parse as UTC to avoid local-tz drift, then reformat.
  const [y, m, d] = ymd.split("-").map(Number);
  const t = Date.UTC(y, m - 1, d) + days * 86400000;
  return toLocalYMD(new Date(t));
}

export async function bulkApplyOverrides(input: { property_id?: string; room_type: string; from: string; to: string; rate: number; note?: string }) {
  const { data: { user } } = await supabase.auth.getUser();
  if (input.to < input.from) throw new Error("Invalid date range");
  const property_id = requireConcreteRateProperty(input.property_id);
  const rows: any[] = [];
  for (let key = input.from; key <= input.to; key = addDaysISO(key, 1)) {
    rows.push({ property_id, room_type: input.room_type, date: key, rate: input.rate, note: input.note ?? null, created_by: user?.id });
  }
  if (rows.length === 0) return;
  const { error } = await supabase.from("rate_overrides" as any).upsert(rows, { onConflict: "property_id,room_type,date" });
  if (error) throw error;
}

