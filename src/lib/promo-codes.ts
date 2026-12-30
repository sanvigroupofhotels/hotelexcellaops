export interface PromoCodeRule {
  code: string;
  active: boolean;
  isPublic?: boolean;
  discountType: "percent" | "fixed";
  discountValue: number;
  minBookingAmount?: number;
  label?: string;
}

export interface PromoCodesSettings {
  rules: PromoCodeRule[];
}

export const DEFAULT_PROMO_CODES: PromoCodesSettings = {
  rules: [],
};

export const PROMO_CODES_SETTING_KEY = "direct_promo_codes";

export function normalizePromoCode(raw?: string | null): string {
  return String(raw ?? "").trim().toUpperCase().replace(/\s+/g, "");
}

export function sanitizePromoRules(raw: unknown): PromoCodeRule[] {
  const list = Array.isArray((raw as any)?.rules)
    ? (raw as any).rules
    : Array.isArray(raw)
      ? raw
      : [];
  const out: PromoCodeRule[] = [];
  const seen = new Set<string>();

  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const code = normalizePromoCode((item as any).code);
    if (!code || code.length > 32 || seen.has(code)) continue;
    const discountType = (item as any).discountType === "fixed" ? "fixed" : "percent";
    const rawVal = Number((item as any).discountValue ?? 0);
    if (!Number.isFinite(rawVal) || rawVal <= 0) continue;
    const discountValue =
      discountType === "percent"
        ? Math.min(50, Math.max(1, Math.round(rawVal)))
        : Math.max(1, Math.round(rawVal));
    const minRaw = Number((item as any).minBookingAmount ?? 0);
    const minBookingAmount = Number.isFinite(minRaw) && minRaw > 0 ? Math.round(minRaw) : undefined;
    const label = String((item as any).label ?? "").trim().slice(0, 80) || undefined;

    seen.add(code);
    out.push({
      code,
      active: Boolean((item as any).active ?? true),
      isPublic: Boolean((item as any).isPublic ?? false),
      discountType,
      discountValue,
      ...(minBookingAmount ? { minBookingAmount } : {}),
      ...(label ? { label } : {}),
    });
  }
  return out;
}

export type PromoValidationResult =
  | {
      valid: true;
      code: string;
      label: string;
      discountAmount: number;
      netTotal: number;
      rule: PromoCodeRule;
    }
  | {
      valid: false;
      reason: string;
    };

export function validatePromoCode(input: {
  code?: string | null;
  rules: PromoCodeRule[];
  grossTotal: number;
}): PromoValidationResult {
  const code = normalizePromoCode(input.code);
  if (!code) {
    return { valid: false, reason: "Enter a promo code." };
  }
  const gross = Math.max(0, Math.round(Number(input.grossTotal) || 0));
  if (gross <= 0) {
    return { valid: false, reason: "Select rooms before applying a promo code." };
  }
  const rule = (input.rules ?? []).find((r) => normalizePromoCode(r.code) === code && r.active);
  if (!rule) {
    return { valid: false, reason: "Invalid or inactive promo code for this hotel." };
  }
  if (rule.minBookingAmount && gross < rule.minBookingAmount) {
    return {
      valid: false,
      reason: `Minimum booking total of ₹${rule.minBookingAmount.toLocaleString("en-IN")} required for ${rule.code}.`,
    };
  }

  const rawDiscount =
    rule.discountType === "percent"
      ? Math.round((gross * Math.min(50, Math.max(0, rule.discountValue))) / 100)
      : Math.round(Math.max(0, rule.discountValue));
  const discountAmount = Math.min(gross, Math.max(0, rawDiscount));
  const netTotal = Math.max(0, gross - discountAmount);
  const label =
    rule.label ||
    (rule.discountType === "percent"
      ? `${rule.discountValue}% off direct stay`
      : `₹${rule.discountValue.toLocaleString("en-IN")} off direct stay`);

  return {
    valid: true,
    code: rule.code,
    label,
    discountAmount,
    netTotal,
    rule,
  };
}

export function pickFeaturedPromoCode(rules: PromoCodeRule[]): PromoCodeRule | null {
  return (rules ?? []).find((r) => r.active) ?? null;
}

export function getPublicPromoCodes(rules: PromoCodeRule[]): PromoCodeRule[] {
  return (rules ?? []).filter((r) => r.active && Boolean(r.isPublic));
}
