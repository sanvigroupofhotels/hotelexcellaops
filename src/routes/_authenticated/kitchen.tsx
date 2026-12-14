import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  Bell,
  BellOff,
  CheckCircle2,
  ChefHat,
  Clock,
  Copy,
  Flame,
  Loader2,
  MessageCircle,
  Minus,
  Pencil,
  Phone,
  Plus,
  Trash2,
  UtensilsCrossed,
  Volume2,
  VolumeX,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { Topbar } from "@/components/topbar";
import { useActivePropertyId } from "@/context/property-context";
import { useAssignedKitchenId, useUserRole } from "@/hooks/use-role";
import { supabase } from "@/integrations/supabase/client";
import { getPropertyDisplayName } from "@/lib/property-domain";
import { buildKitchenKotMessage, getKotElapsedSla, type KotStatus } from "@/lib/food-ordering-core";
import {
  adjustKotItemsFn,
  getKotGuestWhatsAppLinkFn,
  getVendorPayoutLedgerFn,
  rejectKotOutOfStockFn,
} from "@/lib/food-ordering.functions";
import {
  listKitchenKots,
  listKitchens,
  listMenuItems,
  toggleMenuItemStock,
  updateKotStatus,
  type KitchenKotWithItems,
} from "@/lib/food-ordering-api";
import { useKdsAudio } from "@/lib/kds-audio";
import { getPushAlertsEnabled, setPushAlertsEnabled } from "@/lib/kitchen-alert-prefs";
import { usePushNotifications } from "@/hooks/use-push-notifications";
import { cn } from "@/lib/utils";
import { phoneToWaDigits } from "@/lib/phone";
import { FloatingFaceKioskButton } from "@/components/floating-face-kiosk-button";

export const Route = createFileRoute("/_authenticated/kitchen")({
  component: KitchenQueuePage,
  head: () => ({ meta: [
    { title: "Kitchen Queue — Sanvi Group HEOS" },
    { name: "description", content: "Prepare and track hotel room-service kitchen tickets." },
    { property: "og:title", content: "Kitchen Queue — Sanvi Group HEOS" },
    { property: "og:description", content: "Prepare and track hotel room-service kitchen tickets." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
});

function inr(n: number) {
  return `₹${Math.round(Number(n) || 0).toLocaleString("en-IN")}`;
}

export async function copyTextWithFallback(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand textarea fallback
    }
  }
  if (typeof document === "undefined") return false;
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

const STATUS_BADGE: Record<KotStatus, { label: string; cls: string }> = {
  new: { label: "New Ticket", cls: "border-amber-500/40 bg-amber-500/15 text-amber-400" },
  sent_to_kitchen: { label: "Sent to Kitchen", cls: "border-gold/40 bg-gold-soft text-gold" },
  preparing: { label: "Preparing", cls: "border-orange-500/40 bg-orange-500/15 text-orange-400" },
  ready: { label: "Ready for Pickup", cls: "border-emerald-500/40 bg-emerald-500/15 text-emerald-400" },
  delivered: { label: "Delivered", cls: "border-border bg-muted/40 text-muted-foreground" },
  cancelled: { label: "Cancelled", cls: "border-destructive/40 bg-destructive/10 text-destructive" },
};

function KitchenQueuePage() {
  const qc = useQueryClient();
  const propertyId = useActivePropertyId();
  const { isKitchen, isLoading: roleLoading } = useUserRole();
  const { data: assignedKitchenId, isLoading: kitchenIdLoading } = useAssignedKitchenId();
  const [selectedKitchenId, setSelectedKitchenId] = useState<string>("");
  const [viewTab, setViewTab] = useState<"queue" | "payouts">("queue");
  const [statusFilter, setStatusFilter] = useState<"active" | "completed" | "all">("active");
  const { soundEnabled, soundRef, toggleSound, triggerChimeIfEnabled } = useKdsAudio();
  const { diag: pushDiag, enable: enablePush, disable: disablePush } = usePushNotifications();
  const [pushPrefEnabled, setPushPrefEnabled] = useState<boolean>(() => getPushAlertsEnabled());
  const [alertBannerDismissed, setAlertBannerDismissed] = useState(false);
  const [alertSettingsOpen, setAlertSettingsOpen] = useState(false);
  const showPushPromptBanner =
    pushPrefEnabled &&
    !alertBannerDismissed &&
    (pushDiag.status === "permission_default" || pushDiag.status === "subscribe_failed" || pushDiag.status === "persist_failed");
  const handleTogglePushPref = async () => {
    if (pushPrefEnabled) {
      setPushAlertsEnabled(false);
      setPushPrefEnabled(false);
      await disablePush().catch(() => {});
      toast.success("Phone push alerts turned off");
    } else {
      setPushAlertsEnabled(true);
      setPushPrefEnabled(true);
      setAlertBannerDismissed(false);
      const res = await enablePush().catch(() => "unknown_error" as const);
      if (res === "enabled") toast.success("Phone push alerts enabled");
      else if (res === "permission_denied") toast.error("Browser notifications are blocked — allow them in site settings");
    }
  };
  const [notifyingKotId, setNotifyingKotId] = useState<string | null>(null);
  const [editingKotId, setEditingKotId] = useState<string | null>(null);
  const [itemQtyDraft, setItemQtyDraft] = useState<Record<string, number>>({});
  const [rejectTarget, setRejectTarget] = useState<KitchenKotWithItems | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [isOffline, setIsOffline] = useState(
    () => typeof navigator !== "undefined" && navigator.onLine === false,
  );
  useEffect(() => {
    if (typeof window === "undefined") return;
    const goOnline = () => setIsOffline(false);
    const goOffline = () => setIsOffline(true);
    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);
    return () => {
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
    };
  }, []);
  const getGuestWaLink = useServerFn(getKotGuestWhatsAppLinkFn);
  const adjustKotItems = useServerFn(adjustKotItemsFn);
  const rejectKot = useServerFn(rejectKotOutOfStockFn);
  const fetchVendorPayouts = useServerFn(getVendorPayoutLedgerFn);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const rejectMut = useMutation({
    mutationFn: ({ kotId, reason }: { kotId: string; reason: string }) =>
      rejectKot({ data: { kot_id: kotId, reason } }),
    onSuccess: () => {
      setRejectTarget(null);
      setRejectReason("");
      qc.invalidateQueries({ queryKey: ["kitchen-kots"] });
      qc.invalidateQueries({ queryKey: ["food-orders"] });
      qc.invalidateQueries({ queryKey: ["bookings"] });
      qc.invalidateQueries({ queryKey: ["notifications"] });
      toast.success("KOT rejected, folio reversed & Reception alerted");
    },
    onError: (e: any) => toast.error(e?.message || "Could not reject KOT"),
  });

  const adjustMut = useMutation({
    mutationFn: ({ kotId, updates }: { kotId: string; updates: Array<{ item_id: string; quantity: number }> }) =>
      adjustKotItems({ data: { kot_id: kotId, updates } }),
    onSuccess: () => {
      setEditingKotId(null);
      setItemQtyDraft({});
      qc.invalidateQueries({ queryKey: ["kitchen-kots"] });
      qc.invalidateQueries({ queryKey: ["food-orders"] });
      qc.invalidateQueries({ queryKey: ["bookings"] });
      toast.success("KOT quantities updated & folio charge synced");
    },
    onError: (e: any) => toast.error(e?.message || "Could not adjust KOT items"),
  });

  const stockMut = useMutation({
    mutationFn: ({ menuItemId, inStock }: { menuItemId: string; inStock: boolean }) =>
      toggleMenuItemStock(menuItemId, inStock),
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: ["menu-items"] });
      qc.invalidateQueries({ queryKey: ["public-food-menu"] });
      qc.invalidateQueries({ queryKey: ["kitchen-kots"] });
      toast.success(vars.inStock ? "Dish marked In Stock" : "Dish marked Out of Stock (hidden from guests)");
    },
    onError: (e: any) => toast.error(e?.message || "Failed to toggle dish stock"),
  });

  async function handleNotifyGuestWhatsApp(kot: KitchenKotWithItems) {
    const stage = kot.status === "ready" ? "ready" : "preparing";
    setNotifyingKotId(kot.id);
    try {
      const res = await getGuestWaLink({ data: { kot_id: kot.id, stage } });
      qc.invalidateQueries({ queryKey: ["kitchen-kots"] });
      qc.invalidateQueries({ queryKey: ["food-orders"] });
      if ((res as any)?.whatsappUrl) {
        window.open((res as any).whatsappUrl, "_blank", "noopener,noreferrer");
      }
      toast.success(
        stage === "ready"
          ? "Opened WhatsApp delivery alert for guest"
          : "Opened WhatsApp preparing alert for guest",
      );
    } catch (e: any) {
      toast.error(e?.message || "Could not prepare guest WhatsApp alert");
    } finally {
      setNotifyingKotId(null);
    }
  }

  const effectiveKitchenId =
    isKitchen && assignedKitchenId ? assignedKitchenId : selectedKitchenId || undefined;

  const kitchenReady = !roleLoading && (!isKitchen || (!kitchenIdLoading && Boolean(assignedKitchenId)));
  const kitchensQ = useQuery({
    queryKey: ["kitchens", propertyId, isKitchen ? "vendor" : "staff"],
    queryFn: () => listKitchens(propertyId, { vendorSafe: isKitchen }),
    enabled: kitchenReady,
  });

  const kotsQ = useQuery({
    queryKey: ["kitchen-kots", propertyId, effectiveKitchenId ?? "all", isKitchen ? "vendor" : "staff"],
    queryFn: () =>
      listKitchenKots({
        propertyId,
        kitchenId: effectiveKitchenId ?? null,
        vendorSafe: isKitchen,
      }),
    enabled: kitchenReady,
    refetchInterval: 30_000,
  });

  const payoutsQ = useQuery({
    queryKey: ["vendor-payouts", propertyId, effectiveKitchenId ?? "all"],
    queryFn: () =>
      fetchVendorPayouts({
        data: {
          property_id: propertyId,
          kitchen_id: effectiveKitchenId ?? null,
        },
      }),
    enabled: viewTab === "payouts" && kitchenReady,
  });

  const menuQ = useQuery({
    queryKey: ["menu-items", propertyId, effectiveKitchenId ?? "all", "kds-stock", isKitchen ? "vendor" : "staff"],
    queryFn: () =>
      listMenuItems({
        propertyId,
        kitchenId: effectiveKitchenId ?? null,
        vendorSafe: isKitchen,
      }),
    enabled: kitchenReady,
  });
  const menuStockById = useMemo(
    () => new Map((menuQ.data ?? []).map((m) => [m.id, m.in_stock])),
    [menuQ.data],
  );

  useEffect(() => {
    const channel = supabase
      .channel(`kitchen-kots-${propertyId}-${effectiveKitchenId ?? "all"}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "food_order_kots" },
        (payload) => {
          const rec = (payload.new || payload.old) as any;
          if (rec?.property_id && propertyId !== "all" && rec.property_id !== propertyId) return;
          if (effectiveKitchenId && rec?.kitchen_id && rec.kitchen_id !== effectiveKitchenId) return;
          if (payload.eventType === "INSERT" && soundRef.current) {
            triggerChimeIfEnabled();
            toast.info(`New KOT #${rec.kot_reference || ""}${rec.room_number ? ` · Room ${rec.room_number}` : ""}`);
          }
          qc.invalidateQueries({ queryKey: ["kitchen-kots"] });
        },
      )
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [propertyId, effectiveKitchenId, qc, soundRef, triggerChimeIfEnabled]);

  const statusMut = useMutation({
    mutationFn: ({ kotId, next }: { kotId: string; next: KotStatus }) => updateKotStatus(kotId, next),
    onSuccess: (kot) => {
      qc.invalidateQueries({ queryKey: ["kitchen-kots"] });
      qc.invalidateQueries({ queryKey: ["food-orders"] });
      qc.invalidateQueries({ queryKey: ["food-order-detail", kot.order_id] });
      toast.success(
        kot.status === "ready"
          ? `KOT ${kot.kot_reference} marked Ready — Front Desk notified`
          : `KOT ${kot.kot_reference} updated to ${kot.status.replace(/_/g, " ")}`,
      );
    },
    onError: (e: any) => toast.error(e?.message || "Could not update KOT"),
  });

  const filteredKots = useMemo(() => {
    const rows = (kotsQ.data ?? []) as KitchenKotWithItems[];
    return rows.filter((k) => {
      if (statusFilter === "active") {
        return ["new", "sent_to_kitchen", "preparing", "ready"].includes(k.status);
      }
      if (statusFilter === "completed") {
        return k.status === "delivered" || k.status === "cancelled";
      }
      return true;
    });
  }, [kotsQ.data, statusFilter]);

  return (
    <div className="min-h-screen pb-28 md:pb-8">
      <Topbar title="Kitchen Queue" subtitle="Live KOT Tickets & Preparation Console" />

      <div className="max-w-6xl mx-auto px-4 md:px-6 pt-5 space-y-5">
        {isOffline && (
          <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-xs font-medium text-amber-800 dark:text-amber-300">
            You appear to be offline — live KOT updates will resume automatically when the connection returns.
          </div>
        )}
        {!roleLoading && isKitchen && !kitchenIdLoading && !assignedKitchenId && (
          <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-5 text-sm text-foreground">
            <div className="font-semibold">Kitchen account not linked yet</div>
            <p className="mt-1 text-muted-foreground">
              Your login is not assigned to a kitchen. Please ask the hotel Admin or Super Admin to link your profile in User Management.
            </p>
          </div>
        )}
        {showPushPromptBanner && (
          <div className="rounded-xl border border-gold/40 bg-gold-soft/40 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0 flex-1">
              <Bell className="h-4 w-4 text-gold shrink-0 mt-0.5" />
              <div className="text-xs leading-relaxed">
                <span className="font-semibold text-foreground">Enable Phone Order Alerts</span>
                <span className="text-muted-foreground"> — Tap once and choose Allow so new KOTs ping this device even when the screen is locked.</span>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  enablePush()
                    .then((res) => {
                      if (res === "enabled") toast.success("Phone order alerts enabled");
                      else if (res === "permission_denied") toast.error("Notifications blocked in browser settings");
                    })
                    .catch(() => toast.error("Could not enable alerts on this browser"));
                }}
                className="rounded-lg bg-gold px-3 py-1.5 text-xs font-semibold text-charcoal hover:opacity-90"
              >
                Enable Alerts
              </button>
              <button
                type="button"
                onClick={() => setAlertBannerDismissed(true)}
                className="rounded-lg border border-border px-2.5 py-1.5 text-xs text-muted-foreground hover:text-foreground"
              >
                Later
              </button>
            </div>
          </div>
        )}

        {/* Controls Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg border border-border bg-card p-0.5 mr-1">
              <button
                type="button"
                onClick={() => setViewTab("queue")}
                className={cn(
                  "rounded-md px-3 py-1.5 text-xs font-medium transition",
                  viewTab === "queue" ? "bg-gold-soft text-gold" : "text-muted-foreground hover:text-foreground",
                )}
              >
                Live KOTs
              </button>
              <button
                type="button"
                onClick={() => setViewTab("payouts")}
                className={cn(
                  "rounded-md px-3 py-1.5 text-xs font-medium transition",
                  viewTab === "payouts" ? "bg-gold-soft text-gold" : "text-muted-foreground hover:text-foreground",
                )}
              >
                My Payouts
              </button>
            </div>

            {viewTab === "queue" && (["active", "completed", "all"] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setStatusFilter(tab)}
                className={cn(
                  "rounded-lg px-3.5 py-2 text-xs font-medium border transition capitalize",
                  statusFilter === tab
                    ? "border-gold/50 bg-gold-soft text-gold"
                    : "border-border bg-card text-muted-foreground hover:text-foreground",
                )}
              >
                {tab === "active" ? "Active Tickets" : tab === "completed" ? "Delivered / Closed" : "All Tickets"}
              </button>
            ))}

            {!(isKitchen && assignedKitchenId) && (kitchensQ.data?.length ?? 0) > 1 && (
              <select
                value={selectedKitchenId}
                onChange={(e) => setSelectedKitchenId(e.target.value)}
                className="rounded-lg border border-border bg-card px-3 py-2 text-xs"
              >
                <option value="">All Kitchens</option>
                {(kitchensQ.data ?? []).map((k) => (
                  <option key={k.id} value={k.id}>
                    {k.name}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={toggleSound}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-2 text-xs hover:border-gold/50"
            >
              {soundEnabled ? <Volume2 className="h-4 w-4 text-gold" /> : <VolumeX className="h-4 w-4 text-muted-foreground" />}
              {soundEnabled ? "Sound On" : "Muted"}
            </button>
            <button
              type="button"
              onClick={() => setAlertSettingsOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-2 text-xs hover:border-gold/50"
              title="Alert Settings"
            >
              {pushPrefEnabled ? <Bell className="h-4 w-4 text-gold" /> : <BellOff className="h-4 w-4 text-muted-foreground" />}
              Alerts
            </button>
          </div>
        </div>

        {viewTab === "payouts" ? (
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="luxe-card rounded-xl p-4">
                <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Pending Payout (Delivered KOTs)</div>
                <div className="font-display text-2xl text-gold mt-1">
                  {inr(payoutsQ.data?.pendingPayoutAmount ?? 0)}
                </div>
                <div className="text-xs text-muted-foreground mt-0.5">
                  {payoutsQ.data?.pendingPayoutKotCount ?? 0} delivered KOT(s) awaiting settlement
                </div>
              </div>
              <div className="luxe-card rounded-xl p-4">
                <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Total Settled Payouts</div>
                <div className="font-display text-2xl text-emerald-400 mt-1">
                  {inr((payoutsQ.data?.settlements ?? []).reduce((s, r) => s + Number(r.amount_paid || 0), 0))}
                </div>
                <div className="text-xs text-muted-foreground mt-0.5">
                  {(payoutsQ.data?.settlements ?? []).length} settlement batch(es)
                </div>
              </div>
            </div>

            {payoutsQ.isLoading ? (
              <div className="luxe-card rounded-xl p-10 flex justify-center">
                <Loader2 className="h-6 w-6 animate-spin text-gold" />
              </div>
            ) : (payoutsQ.data?.settlements?.length ?? 0) === 0 ? (
              <div className="luxe-card rounded-xl p-10 text-center text-xs text-muted-foreground">
                No vendor settlements recorded yet.
              </div>
            ) : (
              <div className="luxe-card rounded-xl overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="border-b border-border bg-card/60 text-[10px] uppercase tracking-wider text-muted-foreground">
                      <tr>
                        <th className="text-left px-4 py-3">Settlement Date</th>
                        <th className="text-left px-4 py-3">Period</th>
                        <th className="text-left px-4 py-3">UTR / Payment Ref</th>
                        <th className="text-right px-4 py-3">KOTs Settled</th>
                        <th className="text-right px-4 py-3">Amount Paid</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/60">
                      {payoutsQ.data!.settlements.map((s) => (
                        <tr key={s.id} className="hover:bg-card/40">
                          <td className="px-4 py-3 whitespace-nowrap">
                            {new Date(s.created_at).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })}
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap text-muted-foreground">
                            {s.period_from && s.period_to ? `${s.period_from} → ${s.period_to}` : "—"}
                          </td>
                          <td className="px-4 py-3 font-mono text-[11px]">
                            {s.payment_reference || "Cash"}
                          </td>
                          <td className="px-4 py-3 text-right tabular-nums">{s.kot_count}</td>
                          <td className="px-4 py-3 text-right font-semibold text-emerald-400 tabular-nums">
                            {inr(s.amount_paid)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        ) : kotsQ.isError || kitchensQ.isError ? (
          <div className="luxe-card rounded-xl border border-destructive/40 bg-destructive/5 p-8 text-center space-y-3">
            <div className="font-display text-lg text-destructive">Unable to load KOT queue</div>
            <p className="text-xs text-muted-foreground">
              Check your internet connection and retry so you do not miss incoming room orders.
            </p>
            <button
              type="button"
              onClick={() => {
                void kitchensQ.refetch();
                void kotsQ.refetch();
              }}
              className="rounded-lg border border-gold/50 bg-gold-soft px-4 py-2 text-xs font-semibold text-gold hover:opacity-90"
            >
              Retry
            </button>
          </div>
        ) : kotsQ.isLoading ? (
          <div className="luxe-card rounded-xl p-12 flex justify-center">
            <Loader2 className="h-6 w-6 animate-spin text-gold" />
          </div>
        ) : filteredKots.length === 0 ? (
          <div className="luxe-card rounded-xl p-12 text-center space-y-2">
            <ChefHat className="h-10 w-10 text-muted-foreground/40 mx-auto" />
            <div className="font-display text-lg">No KOT tickets right now</div>
            <p className="text-xs text-muted-foreground">
              New room service orders will chime and appear automatically in real time.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredKots.map((kot) => {
              const badge = STATUS_BADGE[kot.status] ?? STATUS_BADGE.new;
              const isThirdParty = kot.kitchen?.kitchen_type === "third_party";
              return (
                <div key={kot.id} className="luxe-card rounded-xl p-4 flex flex-col justify-between gap-4">
                  <div className="space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs font-semibold text-gold">{kot.kot_reference}</span>
                          {kot.kitchen && (
                            <span className="rounded border border-border bg-secondary/40 px-1.5 py-0.5 text-[10px] text-muted-foreground">
                              {kot.kitchen.name}
                            </span>
                          )}
                        </div>
                        <div className="font-display text-lg mt-0.5">
                          {kot.room_number ? `Room ${kot.room_number}` : "Walk-In / Dining"}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {kot.guest_name} · #{kot.order_reference}
                        </div>
                        {kot.guest_phone?.trim() && (
                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5" data-testid="kot-guest-contact">
                            <a
                              href={`tel:+${phoneToWaDigits(kot.guest_phone)}`}
                              className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2 py-1 text-[11px] font-medium hover:border-gold/50"
                            >
                              <Phone className="h-3 w-3 text-gold" /> {kot.guest_phone}
                            </a>
                            <a
                              href={`https://wa.me/${phoneToWaDigits(kot.guest_phone)}?text=${encodeURIComponent(
                                `Hi ${kot.guest_name}, this is ${kot.kitchen?.name || "the kitchen"} regarding your order #${kot.order_reference}${kot.room_number ? ` (Room ${kot.room_number})` : ""}.`,
                              )}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-2 py-1 text-[11px] font-medium text-emerald-400"
                            >
                              <MessageCircle className="h-3 w-3" /> WhatsApp Guest
                            </a>
                          </div>
                        )}
                      </div>
                      <span className={cn("rounded-full border px-2.5 py-0.5 text-[10px] font-medium shrink-0", badge.cls)}>
                        {badge.label}
                      </span>
                    </div>

                    <div className="text-[11px] text-muted-foreground flex flex-wrap items-center justify-between gap-1.5">
                      <span className="flex items-center gap-1.5">
                        <Clock className="h-3 w-3" />
                        {new Date(kot.created_at).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}
                        {kot.sent_by_name && <span>· Dispatched by {kot.sent_by_name}</span>}
                      </span>
                      {kot.status !== "delivered" && kot.status !== "cancelled" && (() => {
                        const sla = getKotElapsedSla(kot.created_at, nowMs);
                        const slaCls =
                          sla.tier === "critical"
                            ? "border-rose-500/40 bg-rose-500/15 text-rose-400"
                            : sla.tier === "warn"
                              ? "border-amber-500/40 bg-amber-500/15 text-amber-400"
                              : "border-emerald-500/40 bg-emerald-500/10 text-emerald-400";
                        return (
                          <span className={cn("rounded-full border px-2 py-0.5 text-[10px] font-mono tabular-nums", slaCls)}>
                            {sla.label}
                          </span>
                        );
                      })()}
                    </div>

                    {/* Dish Lines — strictly vendor-side pricing ONLY (no guest markup exposed!) */}
                    <div className="rounded-lg border border-border/70 bg-background/40 p-3 space-y-2">
                      {kot.items.map((it) => {
                        const isEditing = editingKotId === kot.id;
                        const draftQty = isEditing ? (itemQtyDraft[it.id] ?? it.quantity) : it.quantity;
                        return (
                          <div key={it.id} className="flex items-center justify-between gap-2 text-sm">
                            <div className="min-w-0 flex-1">
                              {!isEditing && <span className="font-semibold text-gold mr-1.5">{it.quantity}×</span>}
                              <span className={cn("font-medium", isEditing && draftQty === 0 && "line-through text-muted-foreground")}>
                                {it.item_name}
                              </span>
                              {it.notes && (
                                <div className="text-[11px] text-amber-400 mt-0.5">Note: {it.notes}</div>
                              )}
                            </div>

                            {isEditing ? (
                              <div className="flex items-center gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setItemQtyDraft((prev) => ({
                                      ...prev,
                                      [it.id]: Math.max(0, (prev[it.id] ?? it.quantity) - 1),
                                    }))
                                  }
                                  className="rounded border border-border p-1 hover:border-gold/50"
                                >
                                  <Minus className="h-3 w-3" />
                                </button>
                                <span className="w-5 text-center text-xs font-mono tabular-nums">{draftQty}</span>
                                <button
                                  type="button"
                                  disabled={draftQty >= it.quantity}
                                  onClick={() =>
                                    setItemQtyDraft((prev) => ({
                                      ...prev,
                                      [it.id]: Math.min(it.quantity, (prev[it.id] ?? it.quantity) + 1),
                                    }))
                                  }
                                  className="rounded border border-border p-1 hover:border-gold/50 disabled:opacity-40"
                                >
                                  <Plus className="h-3 w-3" />
                                </button>
                                <button
                                  type="button"
                                  title="Remove out-of-stock item"
                                  onClick={() => setItemQtyDraft((prev) => ({ ...prev, [it.id]: 0 }))}
                                  className="rounded border border-rose-500/40 p-1 text-rose-400 hover:bg-rose-500/15"
                                >
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              </div>
                            ) : (
                              <div className="flex items-center gap-1.5 shrink-0">
                                {it.menu_item_id && menuStockById.has(it.menu_item_id) && (() => {
                                  const inStock = menuStockById.get(it.menu_item_id) ?? true;
                                  return (
                                    <button
                                      type="button"
                                      disabled={stockMut.isPending}
                                      onClick={() => stockMut.mutate({ menuItemId: it.menu_item_id!, inStock: !inStock })}
                                      title="Toggle dish availability on guest menu"
                                      className={cn(
                                        "rounded-full border px-2 py-0.5 text-[10px] font-medium transition",
                                        inStock
                                          ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-400 hover:bg-emerald-500/20"
                                          : "border-rose-500/40 bg-rose-500/15 text-rose-400 hover:bg-rose-500/25",
                                      )}
                                    >
                                      {inStock ? "In Stock" : "Out of Stock"}
                                    </button>
                                  );
                                })()}
                                {isThirdParty && (
                                  <span className="text-xs text-muted-foreground tabular-nums">
                                    {inr(it.vendor_line_total)}
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}

                      {editingKotId === kot.id && (
                        <div className="flex items-center justify-end gap-2 pt-2 border-t border-border/50">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingKotId(null);
                              setItemQtyDraft({});
                            }}
                            className="rounded border border-border px-2.5 py-1 text-[11px]"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={adjustMut.isPending}
                            onClick={() =>
                              adjustMut.mutate({
                                kotId: kot.id,
                                updates: kot.items.map((it) => ({
                                  item_id: it.id,
                                  quantity: itemQtyDraft[it.id] ?? it.quantity,
                                })),
                              })
                            }
                            className="inline-flex items-center gap-1 rounded gold-gradient px-3 py-1 text-[11px] font-semibold text-charcoal disabled:opacity-50"
                          >
                            {adjustMut.isPending && <Loader2 className="h-3 w-3 animate-spin" />}
                            Save Adjustments
                          </button>
                        </div>
                      )}

                      {kot.order_notes && (
                        <div className="pt-2 border-t border-border/50 text-xs text-amber-400">
                          Special Note: {kot.order_notes}
                        </div>
                      )}
                      {isThirdParty && (
                        <div className="pt-2 border-t border-border/50 flex justify-between text-xs font-medium">
                          <span className="text-muted-foreground">Vendor Payout Total</span>
                          <span>{inr(kot.vendor_total)}</span>
                        </div>
                      )}
                    </div>

                    {(kot.status === "new" || kot.status === "sent_to_kitchen" || kot.status === "preparing") &&
                      editingKotId !== kot.id && (
                        <button
                          type="button"
                          onClick={() => {
                            const init: Record<string, number> = {};
                            kot.items.forEach((it) => { init[it.id] = it.quantity; });
                            setItemQtyDraft(init);
                            setEditingKotId(kot.id);
                          }}
                          className="inline-flex items-center gap-1 text-[11px] text-gold hover:underline"
                        >
                          <Pencil className="h-3 w-3" /> Adjust out-of-stock / quantities
                        </button>
                      )}
                  </div>

                  {/* High-Contrast Tablet Action Buttons */}
                  <div className="pt-1 flex flex-col gap-2">
                    {(kot.status === "new" || kot.status === "sent_to_kitchen") && (
                      <button
                        type="button"
                        disabled={statusMut.isPending}
                        onClick={() => statusMut.mutate({ kotId: kot.id, next: "preparing" })}
                        className="w-full inline-flex items-center justify-center gap-2 rounded-lg gold-gradient px-4 py-3 text-sm font-semibold text-charcoal disabled:opacity-50"
                      >
                        <Flame className="h-4 w-4" /> Accept & Start Preparing
                      </button>
                    )}
                    {kot.status === "preparing" && (
                      <button
                        type="button"
                        disabled={statusMut.isPending}
                        onClick={() => statusMut.mutate({ kotId: kot.id, next: "ready" })}
                        className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-emerald-500/60 bg-emerald-500/20 px-4 py-3 text-sm font-semibold text-emerald-300 hover:bg-emerald-500/30 disabled:opacity-50"
                      >
                        <UtensilsCrossed className="h-4 w-4" /> Mark Ready for Pickup
                      </button>
                    )}
                    {kot.status === "ready" && (
                      <button
                        type="button"
                        disabled={statusMut.isPending}
                        onClick={() => statusMut.mutate({ kotId: kot.id, next: "delivered" })}
                        className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-border bg-card px-4 py-3 text-sm font-semibold hover:border-gold/50 disabled:opacity-50"
                      >
                        <CheckCircle2 className="h-4 w-4 text-emerald-400" /> Mark Delivered
                      </button>
                    )}

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={async () => {
                          const msg = buildKitchenKotMessage({
                            hotelName: getPropertyDisplayName(kot.property_id),
                            kitchenName: kot.kitchen?.name || "Kitchen",
                            kitchenType: kot.kitchen?.kitchen_type || "in_house",
                            kotReference: kot.kot_reference,
                            orderReference: kot.order_reference,
                            roomNumber: kot.room_number,
                            guestName: kot.guest_name,
                            guestPhone: kot.guest_phone,
                            orderTime: new Date(kot.created_at).toLocaleTimeString("en-IN", {
                              hour: "2-digit",
                              minute: "2-digit",
                            }),
                            notes: kot.order_notes,
                            items: kot.items.map((it) => ({
                              quantity: it.quantity,
                              item_name: it.item_name,
                              vendor_line_total: it.vendor_line_total,
                              notes: it.notes,
                            })),
                            vendorTotal: kot.vendor_total,
                          });
                          const copied = await copyTextWithFallback(msg);
                          if (copied) {
                            toast.success(`Copied KOT ${kot.kot_reference}`);
                          } else {
                            toast.error("Clipboard blocked — please copy manually.");
                          }
                        }}
                        className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg border border-border bg-card px-3 py-2 text-xs font-medium hover:border-gold/50"
                      >
                        <Copy className="h-3.5 w-3.5 text-gold" /> Copy KOT Summary
                      </button>

                      {(kot.status === "preparing" || kot.status === "ready") &&
                        (!isKitchen || kot.kitchen?.kitchen_type === "in_house") && (
                          <button
                            type="button"
                            disabled={notifyingKotId === kot.id}
                            onClick={() => handleNotifyGuestWhatsApp(kot)}
                            className={cn(
                              "flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium disabled:opacity-50",
                              (kot.status === "ready" ? kot.guest_notified_ready_at : kot.guest_notified_preparing_at)
                                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-400"
                                : "border-gold/40 bg-gold-soft text-gold",
                            )}
                          >
                            {notifyingKotId === kot.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <MessageCircle className="h-3.5 w-3.5" />
                            )}
                            {(kot.status === "ready" ? kot.guest_notified_ready_at : kot.guest_notified_preparing_at)
                              ? "Resend Guest WA"
                              : "WhatsApp Guest"}
                          </button>
                        )}
                      {(kot.status === "new" || kot.status === "sent_to_kitchen" || kot.status === "preparing") && (
                        <button
                          type="button"
                          onClick={() => {
                            setRejectTarget(kot);
                            setRejectReason("Items out of stock");
                          }}
                          className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs font-medium text-rose-400 hover:bg-rose-500/20"
                        >
                          <XCircle className="h-3.5 w-3.5" /> Cancel / Reject Order
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {rejectTarget && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl border border-border bg-card p-5 space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="text-[11px] uppercase tracking-wider text-rose-400">Reject Kitchen Ticket</div>
                <h3 className="font-display text-lg">
                  {rejectTarget.kot_reference} · {rejectTarget.room_number ? `Room ${rejectTarget.room_number}` : rejectTarget.guest_name}
                </h3>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Reverses any posted room folio charge automatically and sends a high-priority alert to Reception.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setRejectTarget(null)}
                className="rounded-md p-1 text-muted-foreground hover:text-foreground"
              >
                <XCircle className="h-4 w-4" />
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {["Items out of stock", "Kitchen equipment issue", "Kitchen closed / unable to fulfill"].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setRejectReason(preset)}
                  className={cn(
                    "rounded-full border px-2.5 py-1 text-[11px] transition",
                    rejectReason === preset
                      ? "border-rose-500/50 bg-rose-500/15 text-rose-300"
                      : "border-border bg-background/50 text-muted-foreground hover:text-foreground",
                  )}
                >
                  {preset}
                </button>
              ))}
            </div>
            <label className="block space-y-1">
              <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Rejection Reason *</span>
              <input
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                placeholder="Reason for rejecting order…"
                className="w-full rounded-md border border-border bg-input/60 px-3 py-2 text-xs"
              />
            </label>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setRejectTarget(null)}
                className="rounded-lg border border-border px-3 py-2 text-xs font-medium"
              >
                Keep Ticket
              </button>
              <button
                type="button"
                disabled={rejectMut.isPending || rejectReason.trim().length < 2}
                onClick={() => rejectMut.mutate({ kotId: rejectTarget.id, reason: rejectReason.trim() })}
                className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
              >
                {rejectMut.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Confirm Reject & Reverse Folio
              </button>
            </div>
          </div>
        </div>
      )}

      {alertSettingsOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-border bg-card p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg">Order Alert Settings</h3>
              <button
                type="button"
                onClick={() => setAlertSettingsOpen(false)}
                className="text-xs text-muted-foreground hover:text-foreground"
              >
                Close
              </button>
            </div>
            <p className="text-xs text-muted-foreground">
              Alerts default to ON for new and cancelled KOTs assigned to your kitchen. You can mute either channel here anytime.
            </p>
            <div className="space-y-2.5">
              <button
                type="button"
                onClick={() => void handleTogglePushPref()}
                className="w-full flex items-center justify-between rounded-xl border border-border bg-background/60 px-3.5 py-3 text-left hover:border-gold/50"
              >
                <div>
                  <div className="text-sm font-medium">Phone Push Notifications</div>
                  <div className="text-[11px] text-muted-foreground">
                    {pushPrefEnabled
                      ? pushDiag.status === "enabled"
                        ? "Active on this device"
                        : pushDiag.status === "permission_denied"
                          ? "Blocked in browser settings"
                          : "Enabled (tap Allow once when prompted)"
                      : "Turned off for this device"}
                  </div>
                </div>
                <span className={cn("text-xs font-semibold px-2 py-0.5 rounded-full", pushPrefEnabled ? "bg-gold-soft text-gold" : "bg-muted text-muted-foreground")}>
                  {pushPrefEnabled ? "ON" : "OFF"}
                </span>
              </button>
              <button
                type="button"
                onClick={toggleSound}
                className="w-full flex items-center justify-between rounded-xl border border-border bg-background/60 px-3.5 py-3 text-left hover:border-gold/50"
              >
                <div>
                  <div className="text-sm font-medium">Active Screen Chime</div>
                  <div className="text-[11px] text-muted-foreground">Plays a 2-tone alert sound while Kitchen Queue is open</div>
                </div>
                <span className={cn("text-xs font-semibold px-2 py-0.5 rounded-full", soundEnabled ? "bg-gold-soft text-gold" : "bg-muted text-muted-foreground")}>
                  {soundEnabled ? "ON" : "OFF"}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      <FloatingFaceKioskButton />
    </div>
  );
}
