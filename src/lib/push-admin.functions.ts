import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { hasAdministratorAccess } from "@/lib/access-policy";
import { DEFAULT_PROPERTY_ID, scopedSettingKey } from "@/lib/property-domain";

/**
 * Admin-only operations for the Push Notification framework.
 *
 *   - getPushDispatchConfig:  diagnostic view of app_settings + env wiring
 *   - configurePushDispatch:  one-click sync of env secret + URL into app_settings
 *   - sendTestPush:           insert a synthetic notification targeted at the caller
 *
 * All require a protected Owner/Admin role.
 */

export async function assertAdmin(ctx: any) {
  const { data, error } = await ctx.supabase.from("user_roles").select("role").eq("user_id", ctx.userId);
  if (error || !hasAdministratorAccess((data ?? []).map((row: { role: string }) => row.role))) throw new Error("Forbidden — owner/admin role required");
  const { data: permsData, error: permsErr } = await ctx.supabase.rpc("my_permissions");
  if (permsErr) throw new Error("Forbidden — could not verify settings.general permission");
  const perms = new Set(
    ((permsData as any[]) ?? []).map((r) =>
      typeof r === "string" ? r : (r?.my_permissions ?? r?.permission_key ?? null),
    ).filter(Boolean),
  );
  if (!perms.has("settings.general")) {
    throw new Error("Forbidden — settings.general permission required");
  }
}

function resolveNotificationPropertyId(propertyId?: string): string {
  const clean = typeof propertyId === "string" ? propertyId.trim() : "";
  if (!clean || clean === "all") return DEFAULT_PROPERTY_ID;
  return clean;
}

export const getPushDispatchConfig = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d?: { propertyId?: string }) => d ?? {})
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const targetPropertyId = resolveNotificationPropertyId(data?.propertyId);
    const recipientsKey = scopedSettingKey("notification_email_recipients", targetPropertyId);
    const fromKey = scopedSettingKey("notification_email_from", targetPropertyId);
    const [{ data: dispatchRows }, { data: settingRows }] = await Promise.all([
      supabaseAdmin
        .from("internal_dispatch_config" as any)
        .select("key,value")
        .in("key", [
          "push_dispatch_url",
          "push_dispatch_secret",
          "notification_email_dispatch_url",
          "notification_email_dispatch_secret",
        ]),
      supabaseAdmin
        .from("app_settings" as any)
        .select("key,value")
        .in("key", [recipientsKey, fromKey]),
    ]);

    const map = new Map((dispatchRows ?? []).map((r: any) => [r.key, r.value]));
    const settingsMap = new Map((settingRows ?? []).map((r: any) => [r.key, r.value]));
    const recipientRowVal = settingsMap.get(recipientsKey);
    const fromRowVal = settingsMap.get(fromKey);
    const url = String(map.get("push_dispatch_url") ?? "");
    const secret = String(map.get("push_dispatch_secret") ?? "");
    const emailUrl = String(map.get("notification_email_dispatch_url") ?? "");
    const emailSecret = String(map.get("notification_email_dispatch_secret") ?? "");
    const recipients = (() => {
      const v: any = recipientRowVal;
      if (Array.isArray(v)) return v as string[];
      if (typeof v === "string") return [v];
      return [];
    })();
    const notificationEmailFrom =
      typeof fromRowVal === "string" && fromRowVal.trim().length > 0 ? fromRowVal.trim() : null;

    return {
      push_dispatch_url: url,
      push_dispatch_secret_present: secret.length > 0,
      env_secret_present: Boolean(process.env.PUSH_DISPATCH_SECRET),
      env_vapid_public_present: Boolean(process.env.VAPID_PUBLIC_KEY),
      env_vapid_private_present: Boolean(process.env.VAPID_PRIVATE_KEY),
      env_vapid_subject: process.env.VAPID_SUBJECT ?? null,
      env_resend_present: Boolean(process.env.RESEND_API_KEY),
      env_gmail_present: Boolean(process.env.GOOGLE_MAIL_API_KEY),
      env_lovable_api_key_present: Boolean(process.env.LOVABLE_API_KEY),
      notification_email_dispatch_url: emailUrl,
      notification_email_dispatch_secret_present: emailSecret.length > 0,
      notification_email_recipients: recipients,
      notification_email_from: notificationEmailFrom,
      secret_matches_env:
        secret.length > 0 && process.env.PUSH_DISPATCH_SECRET === secret,
    };
  });

export const configurePushDispatch = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { origin: string }) => d)
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const envSecret = process.env.PUSH_DISPATCH_SECRET;
    if (!envSecret) throw new Error("PUSH_DISPATCH_SECRET env var is not configured on the server");
    if (!process.env.VAPID_PRIVATE_KEY) throw new Error("VAPID_PRIVATE_KEY env var is not configured on the server");
    if (!process.env.VAPID_PUBLIC_KEY) throw new Error("VAPID_PUBLIC_KEY env var is not configured on the server");

    const origin = data.origin.replace(/\/+$/, "");
    if (!/^https?:\/\//.test(origin)) throw new Error("origin must be a fully-qualified URL");
    const pushUrl = `${origin}/api/public/push-dispatch`;
    const emailUrl = `${origin}/api/public/notification-email-dispatch`;

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const rows = [
      { key: "push_dispatch_url", value: pushUrl as any },
      { key: "push_dispatch_secret", value: envSecret as any },
      // Email dispatch reuses the same shared secret + origin — one config switch
      // configures both channels for the operator.
      { key: "notification_email_dispatch_url", value: emailUrl as any },
      { key: "notification_email_dispatch_secret", value: envSecret as any },
    ];
    const { error } = await supabaseAdmin
      .from("internal_dispatch_config" as any)
      .upsert(rows, { onConflict: "key" });
    if (error) throw error;

    await supabaseAdmin
      .from("app_settings" as any)
      .delete()
      .in("key", ["push_dispatch_secret", "notification_email_dispatch_secret"]);

    return { ok: true, push_dispatch_url: pushUrl, notification_email_dispatch_url: emailUrl };
  });

function isValidSenderFrom(value: string): boolean {
  if (!value || /[\r\n]/.test(value)) return false;
  const trimmed = value.trim();
  const bareEmailRe = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
  if (bareEmailRe.test(trimmed)) return true;
  const namedMatch = /^([^<>]+)<([^\s@<>]+@[^\s@<>]+\.[^\s@<>]+)>$/.exec(trimmed);
  return Boolean(namedMatch && namedMatch[1].trim().length > 0);
}

export async function executeSetNotificationEmailRecipients(
  supabaseAdmin: any,
  data: { recipients: string[]; propertyId?: string; senderFrom?: string },
) {
  const targetPropertyId =
    typeof data.propertyId === "string" && data.propertyId.trim() === "all"
      ? null
      : resolveNotificationPropertyId(data.propertyId);
  if (!targetPropertyId) {
    throw new Error("Please select a specific property before saving notification recipients.");
  }
  const cleaned = (data.recipients ?? [])
    .map((s) => String(s).trim())
    .filter((s) => /.+@.+\..+/.test(s));
  if (cleaned.length === 0) throw new Error("At least one valid email is required.");
  const recipientsKey = scopedSettingKey("notification_email_recipients", targetPropertyId);
  const fromKey = scopedSettingKey("notification_email_from", targetPropertyId);
  const hasExplicitSenderField = typeof data.senderFrom === "string";
  const senderFrom = hasExplicitSenderField ? data.senderFrom!.trim() : "";

  if (senderFrom && !isValidSenderFrom(senderFrom)) {
    throw new Error("Sender email (From) must contain a valid email address.");
  }

  if (targetPropertyId !== DEFAULT_PROPERTY_ID && !senderFrom) {
    if (hasExplicitSenderField) {
      throw new Error(
        "Please configure a sender email (From) for this secondary property before saving notification recipients.",
      );
    }
    const { data: existingFrom } = await supabaseAdmin
      .from("app_settings" as any)
      .select("value")
      .eq("key", fromKey)
      .maybeSingle();
    const hasExistingFrom =
      typeof (existingFrom as any)?.value === "string" && (existingFrom as any).value.trim().length > 0;
    if (!hasExistingFrom) {
      throw new Error(
        "Please configure a sender email (From) for this secondary property before saving notification recipients.",
      );
    }
  }

  const upserts: Array<{ key: string; value: any }> = [{ key: recipientsKey, value: cleaned as any }];
  if (senderFrom) {
    upserts.push({ key: fromKey, value: senderFrom as any });
  }
  const { error } = await supabaseAdmin
    .from("app_settings" as any)
    .upsert(upserts, { onConflict: "key" });
  if (error) throw error;
  if (targetPropertyId === DEFAULT_PROPERTY_ID && hasExplicitSenderField && !senderFrom) {
    const { error: deleteError } = await supabaseAdmin
      .from("app_settings" as any)
      .delete()
      .eq("key", fromKey);
    if (deleteError) throw deleteError;
  }
  return {
    ok: true,
    recipients: cleaned,
    propertyId: targetPropertyId,
    key: recipientsKey,
    senderFrom: senderFrom || null,
  };
}

export const setNotificationEmailRecipients = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { recipients: string[]; propertyId?: string; senderFrom?: string }) => d)
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    return executeSetNotificationEmailRecipients(supabaseAdmin, data);
  });

export const sendTestPush = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d?: { propertyId?: string | null }) => d ?? {})
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const propertyId = data?.propertyId?.trim() || "";
    if (!propertyId || propertyId === "all") {
      throw new Error("Please select a specific property to send a test push.");
    }
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: inserted, error } = await supabaseAdmin
      .from("notifications" as any)
      .insert({
        type: "test",
        title: "Push test",
        body: "If you can read this on your device, push delivery is working end-to-end.",
        user_id: context.userId,
        property_id: propertyId,
        priority: "low",
        status: "unread",
        metadata: { source: "admin_test", origin: "settings_general", property_id: propertyId },
      })
      .select("id")
      .single();
    if (error) throw error;
    return { ok: true, notification_id: (inserted as any).id };
  });

export const sendTestInAppNotification = sendTestPush; // alias for the operational shipment
