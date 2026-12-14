/**
 * Housekeeping & Operations feature APIs backed by migration 0072:
 *  - public.lost_and_found_items
 *  - public.hk_restock_requests
 *  - public.housekeeping_tasks inspection sign-off columns
 *  - private storage bucket `hk-issue-photos` (<property_id>/issues/... & <property_id>/lost-and-found/...)
 */
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { compressUploadImage } from "@/lib/compress-upload-image";

export const HK_PHOTO_BUCKET = "hk-issue-photos";

export type LostAndFoundRow = Database["public"]["Tables"]["lost_and_found_items"]["Row"];
export type LostAndFoundStatus = "stored" | "claimed" | "disposed";
export type HkRestockRow = Database["public"]["Tables"]["hk_restock_requests"]["Row"];
export type HkRestockPriority = "low" | "normal" | "urgent";
export type HkRestockStatus = "pending" | "fulfilled" | "cancelled";
export type HkInspectionStatus = "approved" | "reclean_needed";

export const LOST_AND_FOUND_CATEGORIES = [
  "General",
  "Electronics",
  "Clothing",
  "Documents",
  "Valuables",
  "Accessories",
] as const;

export function buildHkPhotoPath(
  propertyId: string,
  folder: "issues" | "lost-and-found",
  fileName: string,
): string {
  const pid = (propertyId || "hotel-excella").trim();
  const safeName = (fileName || "photo.jpg").replace(/[^A-Za-z0-9._-]/g, "_");
  const nonce = Math.random().toString(36).slice(2, 8);
  return `${pid}/${folder}/${Date.now()}_${nonce}_${safeName}`;
}

export async function uploadHkPhoto(input: {
  propertyId: string;
  folder: "issues" | "lost-and-found";
  file: File;
}): Promise<string> {
  const compressed = await compressUploadImage(input.file);
  const path = buildHkPhotoPath(input.propertyId, input.folder, compressed.name || input.file.name);
  const { error } = await supabase.storage
    .from(HK_PHOTO_BUCKET)
    .upload(path, compressed, {
      contentType: compressed.type || "image/jpeg",
      upsert: false,
    });
  if (error) throw error;
  return path;
}

export async function getHkPhotoSignedUrl(path: string, expiresIn = 3600): Promise<string | null> {
  if (!path) return null;
  const { data, error } = await supabase.storage
    .from(HK_PHOTO_BUCKET)
    .createSignedUrl(path, expiresIn);
  if (error) return null;
  return data?.signedUrl ?? null;
}

// ── Lost & Found ──────────────────────────────────────────────────────────

export async function listLostAndFoundItems(propertyId: string): Promise<LostAndFoundRow[]> {
  let q = supabase
    .from("lost_and_found_items")
    .select("*")
    .order("found_at", { ascending: false });
  if (propertyId && propertyId !== "all") {
    q = q.eq("property_id", propertyId);
  }
  const { data, error } = await q;
  if (error) throw error;
  return data ?? [];
}

export async function createLostAndFoundItem(input: {
  property_id: string;
  room_id?: string | null;
  booking_id?: string | null;
  item_description: string;
  category?: string;
  found_location?: string | null;
  found_by_staff_id?: string | null;
  found_by_name?: string | null;
  photo_path?: string | null;
  notes?: string | null;
}): Promise<LostAndFoundRow> {
  const { data, error } = await supabase
    .from("lost_and_found_items")
    .insert({
      property_id: input.property_id,
      room_id: input.room_id ?? null,
      booking_id: input.booking_id ?? null,
      item_description: input.item_description.trim(),
      category: (input.category || "General").trim(),
      found_location: input.found_location?.trim() || null,
      found_by_staff_id: input.found_by_staff_id ?? null,
      found_by_name: input.found_by_name?.trim() || null,
      photo_path: input.photo_path ?? null,
      status: "stored",
      notes: input.notes?.trim() || null,
    })
    .select("*")
    .single();
  if (error) throw error;
  return data;
}

export async function updateLostAndFoundStatus(
  id: string,
  input: {
    status: LostAndFoundStatus;
    claimed_by_name?: string | null;
    notes?: string | null;
  },
): Promise<LostAndFoundRow> {
  const patch: Database["public"]["Tables"]["lost_and_found_items"]["Update"] = {
    status: input.status,
    updated_at: new Date().toISOString(),
  };
  if (input.status === "claimed") {
    patch.claimed_by_name = input.claimed_by_name?.trim() || null;
    patch.claimed_at = new Date().toISOString();
  }
  if (input.notes !== undefined) {
    patch.notes = input.notes?.trim() || null;
  }
  const { data, error } = await supabase
    .from("lost_and_found_items")
    .update(patch)
    .eq("id", id)
    .select("*")
    .single();
  if (error) throw error;
  return data;
}

// ── Linen & Amenity Restock Requests ──────────────────────────────────────

export async function listHkRestockRequests(propertyId: string): Promise<HkRestockRow[]> {
  let q = supabase
    .from("hk_restock_requests")
    .select("*")
    .order("created_at", { ascending: false });
  if (propertyId && propertyId !== "all") {
    q = q.eq("property_id", propertyId);
  }
  const { data, error } = await q;
  if (error) throw error;
  return data ?? [];
}

export async function createHkRestockRequest(input: {
  property_id: string;
  room_id?: string | null;
  item_name: string;
  quantity: number;
  priority?: HkRestockPriority;
  requested_by_user_id?: string | null;
  requested_by_name?: string | null;
  notes?: string | null;
}): Promise<HkRestockRow> {
  const { data, error } = await supabase
    .from("hk_restock_requests")
    .insert({
      property_id: input.property_id,
      room_id: input.room_id ?? null,
      item_name: input.item_name.trim(),
      quantity: Math.max(1, Math.round(Number(input.quantity) || 1)),
      priority: input.priority ?? "normal",
      status: "pending",
      requested_by_user_id: input.requested_by_user_id ?? null,
      requested_by_name: input.requested_by_name?.trim() || null,
      notes: input.notes?.trim() || null,
    })
    .select("*")
    .single();
  if (error) throw error;
  return data;
}

export async function updateHkRestockStatus(
  id: string,
  input: {
    status: "fulfilled" | "cancelled";
    fulfilled_by_name?: string | null;
    notes?: string | null;
  },
): Promise<HkRestockRow> {
  const patch: Database["public"]["Tables"]["hk_restock_requests"]["Update"] = {
    status: input.status,
    updated_at: new Date().toISOString(),
  };
  if (input.status === "fulfilled") {
    patch.fulfilled_by_name = input.fulfilled_by_name?.trim() || null;
    patch.fulfilled_at = new Date().toISOString();
  }
  if (input.notes !== undefined) {
    patch.notes = input.notes?.trim() || null;
  }
  const { data, error } = await supabase
    .from("hk_restock_requests")
    .update(patch)
    .eq("id", id)
    .select("*")
    .single();
  if (error) throw error;
  return data;
}

// ── Supervisor Inspection Sign-Off ────────────────────────────────────────

export async function inspectHousekeepingTask(input: {
  taskId: string;
  status: HkInspectionStatus;
  inspectorId: string;
  inspectorName: string;
  notes?: string | null;
}) {
  const { data, error } = await supabase
    .from("housekeeping_tasks")
    .update({
      inspection_status: input.status,
      inspected_by_user_id: input.inspectorId,
      inspected_by_name: input.inspectorName.trim() || "Supervisor",
      inspected_at: new Date().toISOString(),
      inspection_notes: input.notes?.trim() || null,
    })
    .eq("id", input.taskId)
    .select("*")
    .single();
  if (error) throw error;
  return data;
}
