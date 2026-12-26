import { supabase } from "@/integrations/supabase/client";

export type MasterCategory = "lead_source" | "tag";

export interface MasterDataRow {
  id: string;
  category: string;
  value: string;
  label: string;
  sort_order: number;
  active: boolean;
  allowed_roles?: string[] | null;
  allowed_user_emails?: string[] | null;
  created_at: string;
  updated_at: string;
}

export async function listMasterData(category?: MasterCategory | string, propertyId?: string | null): Promise<MasterDataRow[]> {
  let q = supabase.from("master_data" as any).select("*");
  if (category) q = q.eq("category", category);
  if (propertyId && propertyId !== "all") q = q.eq("property_id", propertyId);
  const { data, error } = await q.order("sort_order").order("label");
  if (error) throw error;
  return (data ?? []) as unknown as MasterDataRow[];
}

export async function createMasterData(input: {
  property_id?: string | null;
  category: string;
  value: string;
  label: string;
  sort_order?: number;
  active?: boolean;
  allowed_roles?: string[] | null;
  allowed_user_emails?: string[] | null;
}) {
  let pid = String(input.property_id ?? "").trim();
  if (!pid && typeof window !== "undefined") {
    const { getRawActivePropertyIdSnapshot } = await import("@/context/property-context");
    pid = getRawActivePropertyIdSnapshot();
  }
  if (!pid || pid === "all") {
    throw new Error("Please select a specific property to create master data.");
  }
  const { error } = await supabase.from("master_data" as any).insert({ ...input, property_id: pid } as any);
  if (error) throw error;
}

export async function updateMasterData(
  id: string,
  patch: Partial<Pick<MasterDataRow, "label" | "sort_order" | "active" | "allowed_roles" | "allowed_user_emails">>,
) {
  const { error } = await supabase.from("master_data" as any).update(patch as any).eq("id", id);
  if (error) throw error;
}

export async function deleteMasterData(id: string) {
  const { error } = await supabase.from("master_data" as any).delete().eq("id", id);
  if (error) throw error;
}
