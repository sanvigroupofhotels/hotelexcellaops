/**
 * Push Notification Dispatcher
 *
 * Called by the `notifications_dispatch_push` trigger after a new in-app
 * notification is inserted. Fans out a Web Push delivery to every matching
 * push_subscriptions row.
 *
 * Push is ADDITIVE — failures here NEVER block or alter the in-app
 * notification. We always respond 200 with a body describing the outcome.
 */
import { createFileRoute } from "@tanstack/react-router";
import { resolveNotificationRoute } from "@/lib/notification-routing";
import { pushAudienceMatches } from "@/lib/push-audience";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// `web-push` is a Node-only library; load lazily so route module never crashes
// the worker bundle if the package fails to resolve.
async function getWebPush() {
  // @ts-ignore - no types bundled
  const mod: any = await import("web-push");
  return mod.default ?? mod;
}

export const Route = createFileRoute("/api/public/push-dispatch")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const headerSecret = request.headers.get("x-dispatch-secret") ?? "";
          const expected = process.env.PUSH_DISPATCH_SECRET ?? "";
          if (!expected || !headerSecret) {
            return new Response(JSON.stringify({ ok: false, error: "unauthorized" }), {
              status: 401, headers: { "content-type": "application/json" },
            });
          }
          const { createHash, timingSafeEqual } = await import("node:crypto");
          const digest = (v: string) => createHash("sha256").update(v, "utf8").digest();
          if (!timingSafeEqual(digest(headerSecret), digest(expected))) {
            return new Response(JSON.stringify({ ok: false, error: "unauthorized" }), {
              status: 401, headers: { "content-type": "application/json" },
            });
          }
          const body = await request.json().catch(() => ({}));
          const rawNotificationId = body?.notification_id;
          if (!rawNotificationId || typeof rawNotificationId !== "string") {
            return Response.json({ ok: false, error: "missing notification_id" }, { status: 400 });
          }
          const notification_id = rawNotificationId.trim();
          if (!UUID_RE.test(notification_id)) {
            return Response.json({ ok: false, error: "invalid notification_id" }, { status: 400 });
          }

          const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

          const { data: n, error: nErr } = await supabaseAdmin
            .from("notifications" as any)
            .select("id,title,body,entity_type,entity_id,metadata,audience_role,user_id,priority,property_id")
            .eq("id", notification_id)
            .maybeSingle();
          if (nErr || !n) {
            return Response.json({ ok: false, error: nErr?.message ?? "not_found" });
          }
          const notif: any = n;
          const notifPropertyId = String(notif.property_id || notif.metadata?.property_id || "").trim() || null;
          const isSuperAdminOnly =
            notif.metadata?.super_admin_only === true || notif.audience_role === "super_admin";

          // Fetch subscriptions: targeted user OR role audience OR all (broadcast).
          // Super-Admin-only notifications must never broadcast to other admins or reception.
          if (isSuperAdminOnly && !notif.user_id) {
            return Response.json({ ok: true, skipped: "super_admin_only_no_target", sent: 0 });
          }
          let query = supabaseAdmin.from("push_subscriptions" as any).select("*");
          if (notif.user_id) query = query.eq("user_id", notif.user_id);
          const { data: candidates = [], error: sErr } = await query;
          if (sErr) return Response.json({ ok: false, error: sErr.message });
          // Resolve against current roles and property assignment, not stale signup metadata.
          const ids = [...new Set((candidates as any[]).map((s) => s.user_id))];
          const [{ data: roles, error: roleError }, { data: profiles, error: profError }] = ids.length
            ? await Promise.all([
                supabaseAdmin.from("user_roles").select("user_id,role").in("user_id", ids),
                supabaseAdmin.from("profiles" as any).select("id,assigned_property_id").in("id", ids),
              ])
            : [{ data: [], error: null }, { data: [], error: null }];
          if (roleError) return Response.json({ ok: false, error: roleError.message });
          if (profError) return Response.json({ ok: false, error: profError.message });
          const assignedPropByUser = new Map<string, string>(
            ((profiles ?? []) as any[]).map((p) => [String(p.id), String(p.assigned_property_id || "").trim()]),
          );
          const subs = (candidates as any[]).filter((s) => {
            if (isSuperAdminOnly) return Boolean(notif.user_id && s.user_id === notif.user_id);
            const userRoles = (roles ?? []).filter((r) => r.user_id === s.user_id).map((r) => String(r.role));
            const matchesAudience = notif.user_id || pushAudienceMatches(notif.audience_role, userRoles);
            if (!matchesAudience) return false;
            if (!notif.user_id) {
              const isCentral = userRoles.some((r) => {
                const lc = r.toLowerCase();
                return lc === "super_admin" || lc === "admin" || lc === "owner";
              });
              if (!isCentral) {
                if (!notifPropertyId || notifPropertyId === "all") return false;
                const assignedProp = assignedPropByUser.get(String(s.user_id)) || "";
                if (assignedProp !== notifPropertyId) return false;
              }
            }
            return true;
          });

          const vapidPublic = process.env.VAPID_PUBLIC_KEY;
          const vapidPrivate = process.env.VAPID_PRIVATE_KEY;
          const vapidSubject = process.env.VAPID_SUBJECT || "mailto:reception@hotelexcella.in";
          if (!vapidPublic || !vapidPrivate) {
            return Response.json({ ok: false, error: "vapid_not_configured", sent: 0 });
          }

          let webpush: any;
          try {
            webpush = await getWebPush();
            webpush.setVapidDetails(vapidSubject, vapidPublic, vapidPrivate);
          } catch (e: any) {
            return Response.json({ ok: false, error: `web_push_load_failed: ${e?.message ?? e}` });
          }

          const url = entityUrl(notif);
          const payload = JSON.stringify({
            notification_id: notif.id,
            title: notif.title,
            body: notif.body,
            url,
            tag: `notif-${notif.id}`,
          });

          let sent = 0;
          let pruned = 0;
          await Promise.all((subs as any[]).map(async (s) => {
            try {
              await webpush.sendNotification(
                { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
                payload,
                { TTL: 60 * 60 * 24 },
              );
              sent++;
            } catch (err: any) {
              const code = err?.statusCode;
              if (code === 404 || code === 410) {
                await supabaseAdmin.from("push_subscriptions" as any).delete().eq("endpoint", s.endpoint);
                pruned++;
              }
            }
          }));

          return Response.json({ ok: true, sent, pruned, total: (subs as any[]).length });
        } catch (e: any) {
          console.error("[push-dispatch] error", e);
          return Response.json({ ok: false, error: e?.message ?? "internal" });
        }
      },
    },
  },
});

function entityUrl(n: any): string {
  // Single source of truth — same resolver as in-app bell + SW click handler.
  return resolveNotificationRoute({
    entity_type: n.entity_type,
    entity_id: n.entity_id,
    metadata: n.metadata,
  });
}
