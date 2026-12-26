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
          const notification_id = body?.notification_id;
          if (!notification_id || typeof notification_id !== "string") {
            return Response.json({ ok: false, error: "missing notification_id" });
          }

          const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

          const { data: n, error: nErr } = await supabaseAdmin
            .from("notifications" as any)
            .select("id,title,body,entity_type,entity_id,metadata,audience_role,user_id,priority")
            .eq("id", notification_id)
            .maybeSingle();
          if (nErr || !n) {
            return Response.json({ ok: false, error: nErr?.message ?? "not_found" });
          }
          const notif: any = n;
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
          // Resolve against current roles, not the stale single role cached at signup.
          const ids = [...new Set((candidates as any[]).map((s) => s.user_id))];
          const { data: roles, error: roleError } = ids.length
            ? await supabaseAdmin.from("user_roles").select("user_id,role").in("user_id", ids)
            : { data: [], error: null };
          if (roleError) return Response.json({ ok: false, error: roleError.message });
          const subs = (candidates as any[]).filter((s) => {
            if (isSuperAdminOnly) return Boolean(notif.user_id && s.user_id === notif.user_id);
            return notif.user_id || pushAudienceMatches(notif.audience_role, (roles ?? []).filter((r) => r.user_id === s.user_id).map((r) => String(r.role)));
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
