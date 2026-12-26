import { supabase } from "@/integrations/supabase/client";

export type IntegrationProvider =
  | "fabhotels" | "hotelzify" | "booking_com" | "agoda" | "razorpay" | "whatsapp" | "custom";

export type IntegrationType = "email_parser" | "api" | "webhook" | "csv_import";

export type IntegrationStatus = "draft" | "connected" | "disabled" | "error";

export interface IntegrationRow {
  id: string;
  name: string;
  provider: IntegrationProvider;
  type: IntegrationType;
  status: IntegrationStatus;
  config: Record<string, any>;
  last_sync_at: string | null;
  last_sync_status: string | null;
  last_sync_message: string | null;
  bookings_imported: number;
  created_at: string;
  updated_at: string;
}

export interface IntegrationRun {
  id: string;
  integration_id: string;
  started_at: string;
  finished_at: string | null;
  status: "running" | "success" | "partial" | "error";
  message: string | null;
  created_count: number;
  updated_count: number;
  payload_excerpt: string | null;
}

export const PROVIDER_LABELS: Record<IntegrationProvider, string> = {
  fabhotels: "FabHotels",
  hotelzify: "Hotelzify",
  booking_com: "Booking.com",
  agoda: "Agoda",
  razorpay: "Razorpay",
  whatsapp: "WhatsApp",
  custom: "Custom",
};

export const TYPE_LABELS: Record<IntegrationType, string> = {
  email_parser: "Email Parser",
  api: "API",
  webhook: "Webhook",
  csv_import: "CSV Import",
};

export const STATUS_STYLES: Record<IntegrationStatus, string> = {
  draft: "bg-muted text-muted-foreground border-border",
  connected: "bg-success/15 text-success border-success/40",
  disabled: "bg-muted/60 text-muted-foreground border-border",
  error: "bg-destructive/15 text-destructive border-destructive/40",
};

export function getIntegrationPropertyId(
  row: Pick<IntegrationRow, "config"> & { property_id?: string | null },
): string {
  const cfgPid = typeof row.config?.property_id === "string" ? row.config.property_id.trim() : "";
  if (cfgPid) return cfgPid;
  const colPid = typeof row.property_id === "string" ? row.property_id.trim() : "";
  if (colPid) return colPid;
  return "hotel-excella";
}

export async function listIntegrations(): Promise<IntegrationRow[]> {
  const { data, error } = await supabase
    .from("integrations" as any)
    .select("*")
    .order("created_at", { ascending: false });
  if (error) throw error;
  return (data ?? []) as unknown as IntegrationRow[];
}

export async function getIntegration(id: string): Promise<IntegrationRow> {
  const { data, error } = await supabase.from("integrations" as any).select("*").eq("id", id).single();
  if (error) throw error;
  return data as unknown as IntegrationRow;
}

export async function createIntegration(input: {
  name: string;
  provider: IntegrationProvider;
  type: IntegrationType;
  config?: Record<string, any>;
}): Promise<IntegrationRow> {
  const { data, error } = await supabase
    .from("integrations" as any)
    .insert({
      name: input.name,
      provider: input.provider,
      type: input.type,
      config: input.config ?? {},
      status: "draft",
    } as any)
    .select()
    .single();
  if (error) throw error;
  if (input.provider !== "custom" || normalizeLeadSource(input.name) !== "custom") {
    await ensureLeadSource(input.name).catch((e) => console.warn("lead source sync failed", e));
  }
  return data as unknown as IntegrationRow;
}

export const normalizeLeadSource = (v: string) => v.trim().toLowerCase().replace(/\s+/g, " ");

/** Create a lead_source entry for `name` unless one exists (case/space-insensitive). Returns true if created. */
export async function ensureLeadSource(name: string): Promise<boolean> {
  const label = name.trim().replace(/\s+/g, " ");
  if (!label) return false;
  const key = normalizeLeadSource(label);
  const { LEAD_SOURCES } = await import("@/lib/mock-data");
  if ((LEAD_SOURCES as readonly string[]).some((l) => normalizeLeadSource(String(l)) === key)) return false;
  const { data, error: readErr } = await supabase.from("master_data" as any).select("value,label").eq("category", "lead_source");
  if (readErr) throw readErr;
  if ((data ?? []).some((r: any) => normalizeLeadSource(String(r.value ?? "")) === key || normalizeLeadSource(String(r.label ?? "")) === key)) return false;
  const { error } = await supabase.from("master_data" as any).insert({ category: "lead_source", value: label, label, active: true } as any);
  if (error) throw error;
  return true;
}

export async function updateIntegration(
  id: string,
  patch: Partial<Pick<IntegrationRow, "name" | "status" | "config">>,
): Promise<void> {
  const { error } = await supabase.from("integrations" as any).update(patch as any).eq("id", id);
  if (error) throw error;
}

export async function deleteIntegration(id: string): Promise<void> {
  const { error } = await supabase.from("integrations" as any).delete().eq("id", id);
  if (error) throw error;
}

export async function listIntegrationRuns(integrationId: string): Promise<IntegrationRun[]> {
  const { data, error } = await supabase
    .from("integration_runs" as any)
    .select("*")
    .eq("integration_id", integrationId)
    .order("started_at", { ascending: false })
    .limit(50);
  if (error) throw error;
  return (data ?? []) as unknown as IntegrationRun[];
}
