import { supabase } from "@/integrations/supabase/client";
import { normalizeOrThrow, normalizePhoneNumber } from "@/lib/phone";
import {
  extractPanFromGstin,
  extractStateCodeFromGstin,
  isValidGstin,
  panSchema,
  stateCodeSchema,
} from "@/lib/finance/tax-identity";

export interface VendorRow {
  id: string;
  name: string;
  contact_person: string;
  phone: string;
  alt_phones: string[];
  address: string | null;
  maps_url: string | null;
  notes: string | null;
  gstin?: string | null;
  pan?: string | null;
  state_code?: string | null;
  vendor_kind: string[];
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface VendorInput {
  name: string;
  contact_person: string;
  phone: string;
  alt_phones?: string[];
  address?: string | null;
  maps_url?: string | null;
  notes?: string | null;
  gstin?: string | null;
  pan?: string | null;
  state_code?: string | null;
  vendor_kind?: string[];
  active?: boolean;
}

const STATE_ABBR_BY_CODE: Record<string, string> = {
  "07": "DL",
  "27": "MH",
  "29": "KA",
  "32": "KL",
  "33": "TN",
  "36": "TS",
  "37": "AP",
};

/** Derive 2-digit GST state code and 10-char PAN from a valid 15-char GSTIN. */
export function deriveVendorTaxFromGstin(rawGstin?: string | null): {
  gstin: string | null;
  pan: string | null;
  state_code: string | null;
  valid: boolean;
} {
  const gstin = rawGstin?.trim().toUpperCase() || null;
  if (!gstin) return { gstin: null, pan: null, state_code: null, valid: true };
  if (!isValidGstin(gstin)) return { gstin, pan: null, state_code: null, valid: false };
  return {
    gstin,
    pan: extractPanFromGstin(gstin),
    state_code: extractStateCodeFromGstin(gstin),
    valid: true,
  };
}

/** Format vendor tax badge line e.g. `GSTIN: 37AAAAA0000A1Z5 · PAN: AAAAA0000A · AP (37)`. */
export function formatVendorTaxSummary(
  v: Pick<VendorRow, "gstin" | "pan" | "state_code">,
): string | null {
  const parts: string[] = [];
  if (v.gstin) parts.push(`GSTIN: ${v.gstin}`);
  if (v.pan) parts.push(`PAN: ${v.pan}`);
  if (v.state_code) {
    const abbr = STATE_ABBR_BY_CODE[v.state_code];
    parts.push(abbr ? `${abbr} (${v.state_code})` : `State (${v.state_code})`);
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

function clean(input: VendorInput) {
  const name = input.name?.trim();
  const contact_person = input.contact_person?.trim();
  if (!name) throw new Error("Vendor name is required");
  if (!contact_person) throw new Error("Contact person is required");
  const phone = normalizeOrThrow(input.phone);
  const alt_phones = (input.alt_phones ?? [])
    .map((p) => normalizePhoneNumber(p))
    .filter((p) => /^\+91\d{10}$/.test(p));
  const gstin = input.gstin?.trim().toUpperCase() || null;
  if (gstin && !isValidGstin(gstin)) {
    throw new Error("Enter a valid 15-character GSTIN (e.g. 37AAAAA0000A1Z5), or leave blank.");
  }
  const derived = deriveVendorTaxFromGstin(gstin);
  const rawPan = input.pan?.trim().toUpperCase() || derived.pan || "";
  const pan = panSchema.parse(rawPan) || null;
  const rawState = input.state_code?.trim() || derived.state_code || "";
  const state_code = stateCodeSchema.parse(rawState) || null;
  const out: Record<string, unknown> = {
    name,
    contact_person,
    phone,
    alt_phones,
    address: input.address?.trim() || null,
    maps_url: input.maps_url?.trim() || null,
    notes: input.notes?.trim() || null,
    ...(input.gstin !== undefined ? { gstin } : {}),
    ...(input.pan !== undefined || input.gstin !== undefined ? { pan } : {}),
    ...(input.state_code !== undefined || input.gstin !== undefined ? { state_code } : {}),
    active: input.active ?? true,
  };
  if (Array.isArray(input.vendor_kind)) {
    out.vendor_kind = Array.from(new Set(input.vendor_kind.filter(Boolean)));
  }
  return out;
}

export async function listVendors(opts?: { activeOnly?: boolean; kind?: string; propertyId?: string | null }): Promise<VendorRow[]> {
  let q = supabase.from("vendors" as any).select("*").order("name");
  if (opts?.activeOnly) q = q.eq("active", true);
  if (opts?.kind) q = q.contains("vendor_kind", [opts.kind]);
  if (opts?.propertyId && opts.propertyId !== "all") q = q.eq("property_id", opts.propertyId);
  const { data, error } = await q;
  if (error) throw error;
  return (data ?? []) as any;
}

export async function getVendor(id: string): Promise<VendorRow | null> {
  const { data, error } = await supabase.from("vendors" as any).select("*").eq("id", id).maybeSingle();
  if (error) throw error;
  return (data ?? null) as any;
}

export async function createVendor(input: VendorInput & { property_id?: string | null }): Promise<VendorRow> {
  const { data: u } = await supabase.auth.getUser();
  let pid = String(input.property_id ?? "").trim();
  if (!pid && typeof window !== "undefined") {
    const { getRawActivePropertyIdSnapshot } = await import("@/context/property-context");
    pid = getRawActivePropertyIdSnapshot();
  }
  if (!pid || pid === "all") {
    throw new Error("Please select a specific property to create a vendor.");
  }
  const row = { ...clean(input), property_id: pid, user_id: u?.user?.id ?? null };
  const { data, error } = await supabase.from("vendors" as any).insert(row).select().single();
  if (error) throw error;
  return data as any;
}

export async function updateVendor(id: string, input: VendorInput): Promise<VendorRow> {
  const { data, error } = await supabase
    .from("vendors" as any).update(clean(input)).eq("id", id).select().single();
  if (error) throw error;
  return data as any;
}

export async function deleteVendor(id: string): Promise<void> {
  const { error } = await supabase.from("vendors" as any).delete().eq("id", id);
  if (error) throw error;
}
