import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { gstinSchema } from "@/lib/invoice-billing";
import { DEFAULT_PROPERTY_ID, normalizePropertyId, scopedSettingKey } from "@/lib/property-domain";

const image = z.string().max(6_000_000).refine(
  (v) => !v || /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(v)
    || /^https:\/\/[^\s]+$/.test(v) || /^\/__l5e\/assets-v1\/[^\s]+$/.test(v),
  "Use an uploaded image or a secure image URL.",
);
const upiVpa = z.string().trim().max(120).refine(
  (v) => !v || /^[a-zA-Z0-9._-]+@[a-zA-Z0-9.-]{2,}$/.test(v),
  "Enter a valid UPI VPA (e.g. name@bank) or leave it blank.",
);
export const brandingSchema = z.object({
  property_id: z.string().trim().min(1).max(80).optional(),
  name: z.string().trim().min(1).max(150), legal_name: z.string().trim().max(200),
  address: z.string().trim().max(1000), gstin: gstinSchema,
  phone: z.string().trim().max(32), email: z.union([z.literal(""), z.email().max(255)]),
  website: z.string().trim().max(255),
  whatsapp_phone: z.string().trim().max(32).optional().default(""),
  upi_vpa: upiVpa.optional().default(""),
  upi_payee_name: z.string().trim().max(150).optional().default(""),
  logo_url: image, signature_url: image,
  portal_title: z.string().trim().max(200), welcome_message: z.string().trim().max(2000),
  invoice_footer: z.string().trim().max(2000), signatory_designation: z.string().trim().max(200),
});
export async function assertBrandingPermission(supabase: any): Promise<void> {
  const { data: permsData, error: permsErr } = await supabase.rpc("my_permissions");
  if (permsErr) throw new Error("Forbidden — could not verify settings.branding permission");
  const perms = new Set(
    ((permsData as any[]) ?? []).map((r) =>
      typeof r === "string" ? r : (r?.my_permissions ?? r?.permission_key ?? null),
    ).filter(Boolean),
  );
  if (!perms.has("settings.branding")) {
    throw new Error("Forbidden — settings.branding permission required");
  }
}

export const saveBranding = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => brandingSchema.parse(input))
  .handler(async ({ data, context }) => {
    await assertBrandingPermission(context.supabase);

    const propertyId = normalizePropertyId(data.property_id ?? DEFAULT_PROPERTY_ID);
    const { property_id: _ignored, ...value } = data;
    const key = scopedSettingKey("branding", propertyId);
    // Existing app_settings and properties write policies authorize the caller (admin/owner); never elevate.
    const { error } = await context.supabase.from("app_settings" as any)
      .upsert({ key, value, updated_at: new Date().toISOString() });
    if (error) throw error;

    const { error: propErr } = await context.supabase
      .from("properties" as any)
      .update({
        name: value.name,
        legal_name: value.legal_name || null,
        address: value.address || null,
        phone: value.phone || null,
        email: value.email || null,
        gstin: value.gstin || null,
      })
      .eq("id", propertyId);
    if (propErr) throw propErr;

    return { ok: true, property_id: propertyId };
  });