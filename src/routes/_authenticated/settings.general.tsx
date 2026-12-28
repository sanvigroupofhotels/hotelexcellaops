import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Loader2, CheckCircle2, XCircle, AlertTriangle, Bell, BellRing, Send } from "lucide-react";
import { cn } from "@/lib/utils";
import { usePushNotifications, type PushStatus } from "@/hooks/use-push-notifications";
import { useKdsAudio } from "@/lib/kds-audio";
import { getPushAlertsEnabled, setPushAlertsEnabled } from "@/lib/kitchen-alert-prefs";
import { getPushDispatchConfig, configurePushDispatch, sendTestPush, setNotificationEmailRecipients } from "@/lib/push-admin.functions";
import { getFoodKitchenWaGroupUrl, setFoodKitchenWaGroupUrl } from "@/lib/app-settings-api";
import { useUserRole } from "@/hooks/use-role";
import { useActivePropertyId } from "@/context/property-context";
import { ReviewTagQrCard } from "@/components/review-tag-qr-card";

export const Route = createFileRoute("/_authenticated/settings/general")({
  component: GeneralPage,
  head: () => ({ meta: [
    { title: "General Settings — Hotel Excella Operations" },
    { name: "description", content: "Hotel Excella operational notifications and dispatch settings." },
    { property: "og:title", content: "General Settings — Hotel Excella Operations" },
    { property: "og:description", content: "Hotel Excella operational notifications and dispatch settings." },
    { property: "og:type", content: "website" }, { name: "twitter:card", content: "summary" },
  ] }),
});

const inputCls = "w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gold/40";
const labelCls = "text-[11px] uppercase tracking-wider text-muted-foreground";

function GeneralPage() {
  return (
    <div className="space-y-4">
      <PushNotificationCard />
      <PushDispatchAdminCard />
      <NotificationRecipientsCard />
      <FoodKitchenWaGroupCard />
      <ReviewTagQrCard />
    </div>
  );
}

/** Human-readable status label + remediation guidance for every PushStatus. */
function statusCopy(s: PushStatus): { label: string; tone: "ok" | "warn" | "bad" | "muted"; help: string | null } {
  switch (s) {
    case "enabled":            return { label: "Push enabled on this device", tone: "ok",   help: null };
    case "checking":           return { label: "Checking browser capability…", tone: "muted", help: null };
    case "requesting":         return { label: "Awaiting browser permission…", tone: "muted", help: "Approve the prompt at the top of your browser window." };
    case "registering_sw":     return { label: "Installing service worker…",   tone: "muted", help: null };
    case "subscribing":        return { label: "Creating push subscription…",  tone: "muted", help: null };
    case "persisting":         return { label: "Saving subscription…",          tone: "muted", help: null };
    case "permission_default": return { label: "Push not enabled yet",         tone: "muted", help: "Click \"Enable on this device\" to receive native notifications." };
    case "permission_denied":  return { label: "Browser permission denied",    tone: "bad",   help: "Click the lock/site-settings icon in your address bar → Notifications → Allow, then reload this page." };
    case "unsupported":        return { label: "Browser unsupported",          tone: "bad",   help: "This browser doesn't support Web Push. Chrome, Edge, Firefox, or Safari 16.4+ are required." };
    case "insecure_context":   return { label: "Requires HTTPS",                tone: "bad",   help: "Push notifications need a secure (https://) connection. Use the published URL." };
    case "sw_failed":          return { label: "Service worker registration failed", tone: "bad", help: "Try a hard reload (Ctrl/Cmd+Shift+R). Private/incognito windows often block service workers." };
    case "subscribe_failed":   return { label: "Subscription creation failed", tone: "bad",   help: "An older subscription may be stuck. Try Disable then Enable again, or clear site data and reload." };
    case "persist_failed":     return { label: "Could not save subscription",  tone: "bad",   help: "Check your internet connection and try again. Sign out and back in if the problem persists." };
    case "vapid_invalid":      return { label: "Administrator configuration required", tone: "bad", help: "VAPID public key is not configured. Notify your administrator." };
    case "unknown_error":      return { label: "Unexpected error",              tone: "bad",   help: "Try again. If it keeps failing, share the error detail with your administrator." };
    case "idle":               return { label: "Initialising…",                 tone: "muted", help: null };
  }
}

function StatusBadge({ status }: { status: PushStatus }) {
  const c = statusCopy(status);
  const Icon = c.tone === "ok" ? CheckCircle2 : c.tone === "bad" ? XCircle : AlertTriangle;
  const toneCls =
    c.tone === "ok" ? "text-emerald-400" :
    c.tone === "bad" ? "text-rose-400" :
    c.tone === "warn" ? "text-amber-400" :
    "text-muted-foreground";
  return (
    <div className={cn("flex items-center gap-1.5 text-sm", toneCls)}>
      <Icon className="h-4 w-4 flex-shrink-0" />
      <span>{c.label}</span>
    </div>
  );
}

function PushNotificationCard() {
  const { diag, enable, disable, refresh } = usePushNotifications();
  const { soundEnabled, toggleSound } = useKdsAudio();
  const [pushPref, setPushPref] = useState<boolean>(() => getPushAlertsEnabled());
  const help = statusCopy(diag.status).help;
  const busy = diag.status === "checking" || diag.status === "requesting" || diag.status === "registering_sw" || diag.status === "subscribing" || diag.status === "persisting";
  const enableDisabled = busy || diag.status === "enabled" || diag.status === "unsupported" || diag.status === "insecure_context" || diag.status === "permission_denied" || diag.status === "vapid_invalid";

  return (
    <Card title="Push Notifications">
      <p className="text-sm text-muted-foreground">
        Receive notifications even when Excella isn't open. In-app notifications keep working regardless.
      </p>
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="space-y-1.5 min-w-0 w-full sm:flex-1">
          <StatusBadge status={diag.status} />
          {help && <div className="text-[11px] text-muted-foreground max-w-[420px]">{help}</div>}
          {diag.errorDetail && (
            <div className="text-[10px] font-mono text-rose-300/80 max-w-[420px] break-words bg-rose-500/5 border border-rose-500/20 rounded px-2 py-1">
              {diag.errorDetail}
            </div>
          )}
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {diag.status !== "enabled" && (
            <button
              type="button"
              disabled={enableDisabled}
              onClick={() => {
                setPushAlertsEnabled(true);
                setPushPref(true);
                enable().then((res) => {
                  if (res === "enabled") toast.success("Push notifications enabled");
                  else if (res === "permission_denied") toast.error("Browser permission denied");
                }).catch((e: any) => toast.error(e?.message ?? "Push setup failed"));
              }}
              className="px-3 py-1.5 rounded-md bg-gold text-bg-darkest text-xs font-medium disabled:opacity-50 inline-flex items-center gap-1.5"
            >
              {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Bell className="h-3 w-3" />}
              Enable on this device
            </button>
          )}
          {diag.status === "enabled" && (
            <button
              type="button"
              onClick={() => {
                setPushAlertsEnabled(false);
                setPushPref(false);
                disable().then(() => toast.success("Push disabled on this device")).catch(() => { /* graceful */ });
              }}
              className="px-3 py-1.5 rounded-md border border-border text-xs"
            >
              Disable
            </button>
          )}
          <button
            type="button"
            onClick={() => { refresh().catch(() => { /* noop */ }); }}
            className="px-2 py-1.5 rounded-md border border-border text-[11px] text-muted-foreground hover:text-foreground"
          >
            Re-check
          </button>
        </div>
      </div>

      <div className="flex items-center justify-between gap-3 pt-2 border-t border-border/60">
        <div className="min-w-0">
          <div className="text-xs font-medium text-foreground">Active Screen Order Chime</div>
          <div className="text-[11px] text-muted-foreground">
            Default ON · Plays a loud multi-burst alert chime for new food orders across the PMS and Kitchen screens.
          </div>
        </div>
        <button
          type="button"
          onClick={toggleSound}
          className={`shrink-0 px-3 py-1.5 rounded-md border text-xs font-medium ${soundEnabled ? "border-gold/50 bg-gold-soft text-gold" : "border-border text-muted-foreground"}`}
        >
          {soundEnabled ? "ON" : "OFF"}
        </button>
      </div>
      {!pushPref && (
        <div className="text-[11px] text-muted-foreground">
          Phone push prompt is currently muted on this device. Click <strong>Enable on this device</strong> to turn it back on.
        </div>
      )}

      {/* Diagnostics — collapsed by default */}
      <details className="rounded-md border border-border/60 bg-muted/10 px-3 py-2 text-[11px]">
        <summary className="cursor-pointer text-muted-foreground hover:text-foreground">Diagnostics</summary>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1 mt-2 font-mono">
          <DiagRow label="Permission" value={diag.permission} />
          <DiagRow label="Secure context" value={String(diag.secureContext)} />
          <DiagRow label="ServiceWorker" value={String(diag.hasServiceWorker)} />
          <DiagRow label="PushManager" value={String(diag.hasPushManager)} />
          <DiagRow label="Notification API" value={String(diag.hasNotification)} />
          <DiagRow label="VAPID key" value={diag.vapidKeyPresent ? "present" : "missing"} />
          <DiagRow label="SW scope" value={diag.swScope ?? "—"} />
          <DiagRow label="Endpoint" value={diag.subscriptionEndpoint ? diag.subscriptionEndpoint.slice(0, 48) + "…" : "—"} />
        </div>
      </details>
    </Card>
  );
}

function DiagRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-2 sm:contents min-w-0">
      <span className="text-muted-foreground shrink-0">{label}</span>
      <span className="min-w-0 break-all text-right sm:text-left">{value}</span>
    </div>
  );
}

/** Admin-only card to configure & test the Push dispatch trigger. */
function PushDispatchAdminCard() {
  const { canManage: isAdmin } = useUserRole();
  const activePropertyId = useActivePropertyId();
  const cfg = useServerFn(getPushDispatchConfig);
  const configure = useServerFn(configurePushDispatch);
  const test = useServerFn(sendTestPush);
  const qc = useQueryClient();
  const { data: status, isLoading } = useQuery({
    queryKey: ["push-dispatch-config"],
    queryFn: () => cfg(),
    enabled: isAdmin,
  });
  const configureM = useMutation({
    mutationFn: () => configure({ data: { origin: window.location.origin } }),
    onSuccess: (d: any) => {
      toast.success(`Push dispatch configured · ${d.push_dispatch_url}`);
      qc.invalidateQueries({ queryKey: ["push-dispatch-config"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to configure push dispatch"),
  });
  const testM = useMutation({
    mutationFn: () => test({ data: { propertyId: activePropertyId } }),
    onSuccess: () => toast.success("Test notification dispatched — check the bell and your device"),
    onError: (e: any) => toast.error(e?.message ?? "Failed to send test"),
  });

  if (!isAdmin) return null;

  return (
    <Card title="Push Dispatch (Admin)">
      <p className="text-sm text-muted-foreground">
        Configures the server-side dispatcher that fans out Web Push deliveries when notifications are created. One-time per environment.
      </p>
      {isLoading ? <Loader /> : (
        <div className="space-y-2 text-[12px]">
          <StatusLine label="Dispatch URL" ok={Boolean(status?.push_dispatch_url)} detail={status?.push_dispatch_url || "not set"} />
          <StatusLine label="Dispatch secret matches env" ok={Boolean(status?.secret_matches_env)} detail={status?.push_dispatch_secret_present ? (status?.secret_matches_env ? "ok" : "drift — re-run configure") : "not set"} />
          <StatusLine label="Server VAPID keys" ok={Boolean(status?.env_vapid_private_present && status?.env_vapid_public_present)} detail={status?.env_vapid_subject ?? "—"} />
        </div>
      )}
      <div className="flex flex-wrap gap-2 pt-1">
        <button
          type="button"
          onClick={() => configureM.mutate()}
          disabled={configureM.isPending}
          className="inline-flex items-center gap-1.5 rounded-md border border-gold/40 bg-gold-soft/40 text-foreground px-3 py-1.5 text-xs font-medium hover:bg-gold-soft/60 disabled:opacity-60"
        >
          {configureM.isPending && <Loader2 className="h-3 w-3 animate-spin" />}
          <BellRing className="h-3 w-3" />
          Auto-configure dispatcher
        </button>
        <button
          type="button"
          onClick={() => testM.mutate()}
          disabled={testM.isPending}
          className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-3 py-1.5 text-xs hover:border-gold/40 disabled:opacity-60"
        >
          {testM.isPending && <Loader2 className="h-3 w-3 animate-spin" />}
          <Send className="h-3 w-3" />
          Send test notification
        </button>
      </div>
    </Card>
  );
}

/**
 * Notification Recipients — owner-editable inbox list used by the Email
 * channel of the Notification Engine. No code change needed to add/remove.
 */
function NotificationRecipientsCard() {
  const { canManage: isAdmin } = useUserRole();
  const cfg = useServerFn(getPushDispatchConfig);
  const save = useServerFn(setNotificationEmailRecipients);
  const qc = useQueryClient();
  const { data: status } = useQuery({
    queryKey: ["push-dispatch-config"],
    queryFn: () => cfg(),
    enabled: isAdmin,
  });
  const [draft, setDraft] = useState<string>("");
  useEffect(() => {
    if (status?.notification_email_recipients?.length != null) {
      setDraft((status.notification_email_recipients ?? []).join(", "));
    }
  }, [status?.notification_email_recipients]);
  const saveM = useMutation({
    mutationFn: () => save({ data: { recipients: draft.split(/[,\s]+/).filter(Boolean) } }),
    onSuccess: () => {
      toast.success("Notification recipients updated");
      qc.invalidateQueries({ queryKey: ["push-dispatch-config"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to save recipients"),
  });
  if (!isAdmin) return null;
  return (
    <Card title="Notification Email Recipients">
      <p className="text-sm text-muted-foreground">
        Operator inboxes that receive emails for every notification (new bookings, cancellations, payments, complaints, reviews, abandoned leads). Comma-separated.
      </p>
      <div className="space-y-2">
        <Field label="Recipients">
          <textarea
            className={cn(inputCls, "min-h-[60px] font-mono text-xs")}
            value={draft}
            placeholder="ops@hotel.com, manager@hotel.com"
            onChange={(e) => setDraft(e.target.value)}
          />
        </Field>
        <div className="text-[11px] text-muted-foreground">
          Email channel status:{" "}
          {status?.env_resend_present
            ? <span className="text-emerald-400">Resend connected</span>
            : <span className="text-rose-400">Resend not connected</span>}
          {" · "}
          {status?.notification_email_dispatch_secret_present
            ? <span className="text-emerald-400">Dispatcher configured</span>
            : <span className="text-rose-400">Run "Auto-configure dispatcher" above</span>}
        </div>
      </div>
      <div className="flex justify-end">
        <button
          onClick={() => saveM.mutate()}
          disabled={saveM.isPending}
          className="inline-flex items-center gap-1.5 gold-gradient text-charcoal rounded-md px-5 py-2 text-xs font-medium disabled:opacity-60"
        >
          {saveM.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Save recipients
        </button>
      </div>
    </Card>
  );
}

function FoodKitchenWaGroupCard() {
  const qc = useQueryClient();
  const { isAdmin } = useUserRole();
  const propertyId = useActivePropertyId();
  const isGroupAll = !propertyId || propertyId === "all";
  const groupQ = useQuery({
    queryKey: ["food-kitchen-wa-group", propertyId || "none"],
    queryFn: () => getFoodKitchenWaGroupUrl(propertyId),
    enabled: isAdmin && !isGroupAll,
  });
  const [urlDraft, setUrlDraft] = useState("");
  useEffect(() => {
    setUrlDraft(groupQ.data ?? "");
  }, [groupQ.data]);

  const saveM = useMutation({
    mutationFn: () => setFoodKitchenWaGroupUrl(urlDraft, propertyId),
    onSuccess: (saved) => {
      setUrlDraft(saved);
      qc.invalidateQueries({ queryKey: ["food-kitchen-wa-group"] });
      toast.success(saved ? "Kitchen WhatsApp group link saved" : "Kitchen WhatsApp group link cleared");
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to save WhatsApp group link"),
  });

  if (!isAdmin) return null;

  return (
    <Card title="Food Ordering — Kitchen WhatsApp Group">
      <p className="text-xs text-muted-foreground leading-relaxed">
        Optional: paste your Kitchen WhatsApp group invite link (from WhatsApp: Group info → Invite via link → Copy link).
        When saved, <span className="text-foreground font-medium">Copy &amp; Open Kitchen Group</span> appears on food orders
        alongside the pre-filled WhatsApp picker. Leave blank to clear.
      </p>
      {isGroupAll ? (
        <p className="text-xs text-amber-400">Select a specific hotel in the property switcher to configure its Kitchen WhatsApp group link.</p>
      ) : (
        <div className="space-y-2.5">
          <input
            type="url"
            value={urlDraft}
            onChange={(e) => setUrlDraft(e.target.value)}
            placeholder="https://chat.whatsapp.com/..."
            className="w-full rounded-md border border-border bg-input/60 px-3 py-2 text-xs font-mono text-foreground focus:outline-none focus:ring-2 focus:ring-gold/40"
          />
          <button
            type="button"
            onClick={() => saveM.mutate()}
            disabled={saveM.isPending}
            className="inline-flex items-center gap-1.5 gold-gradient text-charcoal rounded-md px-5 py-2 text-xs font-medium disabled:opacity-60"
          >
            {saveM.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Save Group Link
          </button>
        </div>
      )}
    </Card>
  );
}

function StatusLine({ label, ok, detail }: { label: string; ok: boolean; detail: string }) {
  const Icon = ok ? CheckCircle2 : XCircle;
  return (
    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 sm:gap-3 border-b border-border/40 pb-2">
      <span className="text-muted-foreground shrink-0">{label}</span>
      <span className={cn("inline-flex items-start sm:items-center gap-1.5 font-mono min-w-0 sm:justify-end sm:max-w-[460px]", ok ? "text-emerald-400" : "text-rose-400")}>
        <Icon className="h-3.5 w-3.5 flex-shrink-0 mt-0.5 sm:mt-0" />
        <span className="min-w-0 break-all sm:text-right">{detail}</span>
      </span>
    </div>
  );
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return <div className="luxe-card rounded-xl p-4 sm:p-5 space-y-4 overflow-hidden"><h3 className="font-display text-lg md:text-xl">{title}</h3>{children}</div>;
}
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (<div className="space-y-1.5"><div className={labelCls}>{label}</div>{children}</div>);
}
function Loader() { return <div className="flex justify-center p-8"><Loader2 className="h-5 w-5 animate-spin text-gold" /></div>; }
