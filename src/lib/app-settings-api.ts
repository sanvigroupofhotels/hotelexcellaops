import { supabase } from "@/integrations/supabase/client";
import {
  DEFAULT_HOTEL,
  DEFAULT_BRANDING,
  resolveBranding,
  resolvePropertyBranding,
  type BrandingSettings,
  type HotelIdentity,
} from "@/lib/branding";
import { saveBranding } from "@/lib/branding.functions";
import { mergePropertyBranding, type PropertyBrandingRecord } from "@/lib/invoice-data";
import { DEFAULT_PROPERTY_ID, normalizePropertyId, scopedSettingKey } from "@/lib/property-domain";
import {
  DEFAULT_PROMO_CODES,
  PROMO_CODES_SETTING_KEY,
  sanitizePromoRules,
  type PromoCodesSettings,
} from "@/lib/promo-codes";
import {
  DEFAULT_EMAIL_AUTOMATION_SETTINGS,
  EMAIL_AUTOMATION_SETTINGS_KEY,
  sanitizeEmailAutomationSettings,
  type EmailAutomationSettings,
} from "@/lib/lifecycle-email-automation";
import {
  DEFAULT_WABA_SETTINGS,
  sanitizeWabaSettings,
  WABA_SETTINGS_KEY,
  type WabaSettings,
} from "@/lib/waba-provider";
export { DEFAULT_HOTEL, DEFAULT_BRANDING };
export type { BrandingSettings };

function resolvePropertyArg(propertyIdOrCtx?: unknown): string {
  return typeof propertyIdOrCtx === "string" && propertyIdOrCtx.trim()
    ? normalizePropertyId(propertyIdOrCtx)
    : DEFAULT_PROPERTY_ID;
}

export interface PaymentSettings {
  allow_full_payment: boolean;
  allow_part_payment: boolean;
  default_part_percent: number;
  allow_pay_at_hotel: boolean;
}

export const DEFAULT_PAYMENT_SETTINGS: PaymentSettings = {
  allow_full_payment: true,
  allow_part_payment: true,
  default_part_percent: 25,
  allow_pay_at_hotel: true,
};

export async function getPaymentSettings(propertyIdOrCtx?: unknown): Promise<PaymentSettings> {
  const propertyId = resolvePropertyArg(propertyIdOrCtx);
  const key = scopedSettingKey("payment_settings", propertyId);
  const { data, error } = await supabase
    .from("app_settings" as any)
    .select("value")
    .eq("key", key)
    .maybeSingle();
  if (error) throw error;
  const v = (data as any)?.value ?? {};
  return { ...DEFAULT_PAYMENT_SETTINGS, ...v };
}

export async function setPaymentSettings(value: PaymentSettings, propertyId?: string): Promise<void> {
  const key = scopedSettingKey("payment_settings", resolvePropertyArg(propertyId));
  const { error } = await supabase
    .from("app_settings" as any)
    .upsert({ key, value, updated_at: new Date().toISOString() } as any);
  if (error) throw error;
}

// ===== Generic app settings (hotel info, ops, branding, documents retention) =====

export interface EarlyCheckInRatesConfig {
  "10-13": number;
  "8-10": number;
  "6-8": number;
  "before-6": null;
}

export interface LateCheckOutRatesConfig {
  "upto-2pm": number;
  "2-4pm": number;
  "after-4pm": null;
}

export type HotelSettings = HotelIdentity;
export interface OpsSettings {
  check_in_time: string;
  check_out_time: string;
  currency: string;
  timezone: string;
  tax_rate_percent: number;
  food_tax_rate_percent?: number;
  enable_kot_dispatch?: boolean;
  early_check_in_rates?: EarlyCheckInRatesConfig;
  late_check_out_rates?: LateCheckOutRatesConfig;
}
/**
 * Documents Retention setting.
 * retention_days = 0 means "Never Delete" — cleanup job is a no-op.
 */
export interface DocumentsRetentionSettings {
  retention_days: number;
}

export const DEFAULT_OPS: OpsSettings = {
  check_in_time: "13:00",
  check_out_time: "11:00",
  currency: "INR",
  timezone: "Asia/Kolkata",
  tax_rate_percent: 5,
  food_tax_rate_percent: 5,
  enable_kot_dispatch: false,
  early_check_in_rates: {
    "10-13": 500,
    "8-10": 750,
    "6-8": 1000,
    "before-6": null,
  },
  late_check_out_rates: {
    "upto-2pm": 500,
    "2-4pm": 1000,
    "after-4pm": null,
  },
};
export const DEFAULT_DOCUMENTS_RETENTION: DocumentsRetentionSettings = {
  retention_days: 60,
};

export const DOCUMENTS_RETENTION_OPTIONS: { label: string; days: number }[] = [
  { label: "30 days", days: 30 },
  { label: "60 days", days: 60 },
  { label: "90 days", days: 90 },
  { label: "180 days", days: 180 },
  { label: "Never delete", days: 0 },
];

async function readSetting<T>(key: string, fallback: T): Promise<T> {
  const { data, error } = await supabase
    .from("app_settings" as any)
    .select("value")
    .eq("key", key)
    .maybeSingle();
  if (error) throw error;
  const v = (data as any)?.value ?? {};
  return { ...fallback, ...v };
}
async function writeSetting<T>(key: string, value: T): Promise<void> {
  const { error } = await supabase
    .from("app_settings" as any)
    .upsert({ key, value, updated_at: new Date().toISOString() } as any);
  if (error) throw error;
}

export const getHotelSettings = async (propertyIdOrCtx?: unknown): Promise<HotelSettings> => {
  const branding = await getBrandingSettings(propertyIdOrCtx);
  return Object.fromEntries(Object.keys(DEFAULT_HOTEL).map((key) => [key, branding[key as keyof HotelIdentity]])) as unknown as HotelSettings;
};
export const setHotelSettings = async (v: HotelSettings, propertyId?: string) => {
  const pid = resolvePropertyArg(propertyId);
  return setBrandingSettings({ ...await getBrandingSettings(pid), ...v }, pid);
};

export const getOpsSettings = async (propertyIdOrCtx?: unknown): Promise<OpsSettings> => {
  const raw = await readSetting(scopedSettingKey("ops", resolvePropertyArg(propertyIdOrCtx)), DEFAULT_OPS);
  return {
    ...DEFAULT_OPS,
    ...raw,
    early_check_in_rates: {
      ...DEFAULT_OPS.early_check_in_rates!,
      ...(raw.early_check_in_rates ?? {}),
    },
    late_check_out_rates: {
      ...DEFAULT_OPS.late_check_out_rates!,
      ...(raw.late_check_out_rates ?? {}),
    },
  };
};
export const setOpsSettings = (v: OpsSettings, propertyId?: string) =>
  writeSetting(scopedSettingKey("ops", resolvePropertyArg(propertyId)), v);

export async function getPropertyTaxRate(propertyIdOrCtx?: unknown): Promise<{ percent: number; rate: number }> {
  const ops = await getOpsSettings(propertyIdOrCtx);
  const value = Number(ops.tax_rate_percent);
  const percent = Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : 5;
  return { percent, rate: percent / 100 };
}

export async function getPropertyFoodTaxRate(propertyIdOrCtx?: unknown): Promise<{ percent: number; rate: number }> {
  const ops = await getOpsSettings(propertyIdOrCtx);
  const value = Number(ops.food_tax_rate_percent ?? 5);
  const percent = Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : 5;
  return { percent, rate: percent / 100 };
}

export async function getBrandingSettings(propertyIdOrCtx?: unknown): Promise<BrandingSettings> {
  const propertyId = resolvePropertyArg(propertyIdOrCtx);
  if (propertyId === DEFAULT_PROPERTY_ID) {
    const { data, error } = await supabase.from("app_settings" as any).select("key,value").in("key", ["hotel", "branding"]);
    if (error) throw error;
    const settings = new Map((data ?? []).map((row: any) => [row.key, row.value]));
    return resolveBranding(settings.get("branding"), settings.get("hotel"));
  }

  const scopedKey = scopedSettingKey("branding", propertyId);
  const [settingsRes, propRes] = await Promise.all([
    supabase.from("app_settings" as any).select("value").eq("key", scopedKey).maybeSingle(),
    supabase.from("properties" as any).select("*").eq("id", propertyId).maybeSingle(),
  ]);
  if (settingsRes.error) throw settingsRes.error;
  if (propRes.error) throw propRes.error;

  const scopedRaw = (settingsRes.data as any)?.value ?? null;
  const propRow = (propRes.data ?? null) as PropertyBrandingRecord | null;
  return mergePropertyBranding(resolvePropertyBranding(propertyId), propRow, propertyId, scopedRaw);
}
export const setBrandingSettings = async (v: BrandingSettings, propertyId?: string): Promise<void> => {
  const pid = resolvePropertyArg(propertyId);
  await saveBranding({ data: { ...v, property_id: pid } });
};

export const getDocumentsRetention = (propertyIdOrCtx?: unknown) =>
  readSetting(scopedSettingKey("documents_retention", resolvePropertyArg(propertyIdOrCtx)), DEFAULT_DOCUMENTS_RETENTION);
export const setDocumentsRetention = (v: DocumentsRetentionSettings, propertyId?: string) => {
  if (propertyId === "all") throw new Error("Please select a specific property to update document retention.");
  return writeSetting(scopedSettingKey("documents_retention", resolvePropertyArg(propertyId)), v);
};

export interface RecycleBinRetentionSettings {
  retention_days: number;
}
export const DEFAULT_RECYCLE_BIN_RETENTION: RecycleBinRetentionSettings = {
  retention_days: 45,
};

export const getRecycleBinRetention = async (propertyIdOrCtx?: unknown): Promise<RecycleBinRetentionSettings> => {
  return readSetting(scopedSettingKey("recycle_bin_retention", resolvePropertyArg(propertyIdOrCtx)), DEFAULT_RECYCLE_BIN_RETENTION);
};

export const setRecycleBinRetention = async (v: RecycleBinRetentionSettings, propertyId?: string): Promise<void> => {
  if (propertyId === "all") throw new Error("Please select a specific property to update recycle bin retention.");
  const days = Math.max(1, Math.min(365, Math.round(Number(v.retention_days) || 45)));
  return writeSetting(scopedSettingKey("recycle_bin_retention", resolvePropertyArg(propertyId)), { retention_days: days });
};

export interface AuditLogRetentionSettings {
  retention_days: number;
}
export const DEFAULT_AUDIT_LOG_RETENTION: AuditLogRetentionSettings = {
  retention_days: 1095, // 3 years
};

export const getAuditLogRetention = async (propertyIdOrCtx?: unknown): Promise<AuditLogRetentionSettings> => {
  return readSetting(scopedSettingKey("audit_log_retention", resolvePropertyArg(propertyIdOrCtx)), DEFAULT_AUDIT_LOG_RETENTION);
};

export const setAuditLogRetention = async (v: AuditLogRetentionSettings, propertyId?: string): Promise<void> => {
  if (propertyId === "all") throw new Error("Please select a specific property to update audit log retention.");
  const days = Math.max(30, Math.min(3650, Math.round(Number(v.retention_days) || 1095)));
  return writeSetting(scopedSettingKey("audit_log_retention", resolvePropertyArg(propertyId)), { retention_days: days });
};

export interface HrSettings {
  geo_fence_enabled: boolean;
  property_lat: number | null;
  property_lng: number | null;
  geo_radius_meters: number;
  face_match_threshold: number;
  liveness_required: boolean;
  liveness_ear_threshold: number;
  liveness_motion_min: number;
  auto_post_cashbook_default: boolean;
  salary_expense_type: string;
  advance_expense_type: string;
}

export const DEFAULT_HR_SETTINGS: HrSettings = {
  geo_fence_enabled: false,
  property_lat: null,
  property_lng: null,
  geo_radius_meters: 150,
  face_match_threshold: 0.45,
  liveness_required: true,
  liveness_ear_threshold: 0.21,
  liveness_motion_min: 0.015,
  auto_post_cashbook_default: true,
  salary_expense_type: "Staff Salary",
  advance_expense_type: "Staff Advance",
};

export const getHrSettings = (propertyIdOrCtx?: unknown): Promise<HrSettings> =>
  readSetting(scopedSettingKey("hr_settings", resolvePropertyArg(propertyIdOrCtx)), DEFAULT_HR_SETTINGS);

export const setHrSettings = (v: HrSettings, propertyId?: string): Promise<void> =>
  writeSetting(scopedSettingKey("hr_settings", resolvePropertyArg(propertyId)), {
    ...DEFAULT_HR_SETTINGS,
    ...v,
    geo_radius_meters: Math.max(25, Math.min(5000, Number(v.geo_radius_meters) || 150)),
    face_match_threshold: Math.max(0.3, Math.min(0.65, Number(v.face_match_threshold) || 0.45)),
    liveness_ear_threshold: Math.max(0.12, Math.min(0.32, Number(v.liveness_ear_threshold) || 0.21)),
    liveness_motion_min: Math.max(0.005, Math.min(0.1, Number(v.liveness_motion_min) || 0.015)),
  });

export const getFabHotelsRates = async (
  propertyIdOrCtx?: unknown,
): Promise<import("@/lib/fabhotels-rates").FabHotelsRateRule[]> => {
  const raw = await readSetting<{ rules?: import("@/lib/fabhotels-rates").FabHotelsRateRule[] }>(
    scopedSettingKey("fabhotels_rates", resolvePropertyArg(propertyIdOrCtx)),
    { rules: [] },
  );
  return Array.isArray(raw?.rules) ? raw.rules : [];
};

export const setFabHotelsRates = (
  rules: import("@/lib/fabhotels-rates").FabHotelsRateRule[],
  propertyId?: string,
): Promise<void> =>
  writeSetting(scopedSettingKey("fabhotels_rates", resolvePropertyArg(propertyId)), { rules });

/**
 * Per-property direct-booking promo codes (stored strictly under the property's
 * scoped key so Hotel Excella promo codes never leak to The Sunrise Inn).
 */
export async function getDirectPromoCodes(propertyId?: string | null): Promise<PromoCodesSettings> {
  const cleanProp = typeof propertyId === "string" ? propertyId.trim() : "";
  if (!cleanProp || cleanProp === "all") return DEFAULT_PROMO_CODES;
  const key = scopedSettingKey(PROMO_CODES_SETTING_KEY, normalizePropertyId(cleanProp));
  const raw = await readSetting<PromoCodesSettings>(key, DEFAULT_PROMO_CODES);
  return { rules: sanitizePromoRules(raw) };
}

export async function setDirectPromoCodes(
  value: PromoCodesSettings,
  propertyId?: string | null,
): Promise<PromoCodesSettings> {
  const cleanProp = typeof propertyId === "string" ? propertyId.trim() : "";
  if (!cleanProp || cleanProp === "all") {
    throw new Error("Select a specific property to update promo codes.");
  }
  const clean: PromoCodesSettings = { rules: sanitizePromoRules(value) };
  await writeSetting(scopedSettingKey(PROMO_CODES_SETTING_KEY, normalizePropertyId(cleanProp)), clean);
  return clean;
}

export async function getEmailAutomationSettings(propertyId?: string | null): Promise<EmailAutomationSettings> {
  const cleanProp = typeof propertyId === "string" ? propertyId.trim() : "";
  if (!cleanProp || cleanProp === "all") return DEFAULT_EMAIL_AUTOMATION_SETTINGS;
  const key = scopedSettingKey(EMAIL_AUTOMATION_SETTINGS_KEY, normalizePropertyId(cleanProp));
  const raw = await readSetting<EmailAutomationSettings>(key, DEFAULT_EMAIL_AUTOMATION_SETTINGS);
  return sanitizeEmailAutomationSettings(raw);
}

export async function setEmailAutomationSettings(
  value: EmailAutomationSettings,
  propertyId?: string | null,
): Promise<EmailAutomationSettings> {
  const cleanProp = typeof propertyId === "string" ? propertyId.trim() : "";
  if (!cleanProp || cleanProp === "all") {
    throw new Error("Select a specific property to update email automation settings.");
  }
  const clean = sanitizeEmailAutomationSettings(value);
  await writeSetting(scopedSettingKey(EMAIL_AUTOMATION_SETTINGS_KEY, normalizePropertyId(cleanProp)), clean);
  return clean;
}

export async function getWabaSettings(propertyId?: string | null): Promise<WabaSettings> {
  const cleanProp = typeof propertyId === "string" ? propertyId.trim() : "";
  if (!cleanProp || cleanProp === "all") return DEFAULT_WABA_SETTINGS;
  const key = scopedSettingKey(WABA_SETTINGS_KEY, normalizePropertyId(cleanProp));
  const raw = await readSetting<WabaSettings>(key, DEFAULT_WABA_SETTINGS);
  return sanitizeWabaSettings(raw);
}

export async function setWabaSettings(
  value: WabaSettings,
  propertyId?: string | null,
): Promise<WabaSettings> {
  const cleanProp = typeof propertyId === "string" ? propertyId.trim() : "";
  if (!cleanProp || cleanProp === "all") {
    throw new Error("Select a specific property to update WhatsApp API settings.");
  }
  const clean = sanitizeWabaSettings(value);
  await writeSetting(scopedSettingKey(WABA_SETTINGS_KEY, normalizePropertyId(cleanProp)), clean);
  return clean;
}

export function kitchenWaGroupSettingKey(kitchenId: string): string {
  const cleanId = (kitchenId ?? "").trim();
  if (!cleanId) throw new Error("Kitchen ID is required.");
  return `food_kitchen_wa_group:${cleanId}`;
}

export const getKitchenWaGroupUrl = async (kitchenId: string): Promise<string> => {
  const cleanId = (kitchenId ?? "").trim();
  if (!cleanId) return "";
  const raw = await readSetting<{ url?: string }>(kitchenWaGroupSettingKey(cleanId), { url: "" });
  return typeof raw?.url === "string" ? raw.url.trim() : "";
};

export const setKitchenWaGroupUrl = async (
  kitchenId: string,
  rawUrl: string,
): Promise<string> => {
  const { validateKitchenWaGroupUrl } = await import("@/lib/food-ordering-core");
  const checked = validateKitchenWaGroupUrl(rawUrl);
  if (!checked.valid) {
    throw new Error(checked.error || "Invalid WhatsApp group invite link");
  }
  await writeSetting(kitchenWaGroupSettingKey(kitchenId), {
    url: checked.normalized,
  });
  return checked.normalized;
};

export async function listKitchenWaGroupUrls(
  kitchenIds: ReadonlyArray<string>,
  client: any = supabase,
): Promise<Record<string, string>> {
  const cleanIds = Array.from(new Set(kitchenIds.map((id) => (id ?? "").trim()).filter(Boolean)));
  if (cleanIds.length === 0) return {};
  const keys = cleanIds.map((id) => kitchenWaGroupSettingKey(id));
  const { data, error } = await client
    .from("app_settings")
    .select("key,value")
    .in("key", keys);
  if (error) return {};
  const { validateKitchenWaGroupUrl } = await import("@/lib/food-ordering-core");
  const out: Record<string, string> = {};
  for (const row of (data ?? []) as Array<{ key: string; value?: { url?: unknown } | string | null }>) {
    const id = row.key.replace(/^food_kitchen_wa_group:/, "");
    const rawUrl =
      typeof row.value === "string"
        ? row.value
        : typeof row.value?.url === "string"
          ? row.value.url
          : "";
    const checked = validateKitchenWaGroupUrl(rawUrl);
    if (id && checked.valid && checked.normalized) {
      out[id] = checked.normalized;
    }
  }
  return out;
}
