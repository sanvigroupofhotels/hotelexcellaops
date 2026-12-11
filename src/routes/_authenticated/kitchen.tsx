import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
  ChefHat,
  Clock,
  Flame,
  Loader2,
  UtensilsCrossed,
  Volume2,
  VolumeX,
} from "lucide-react";
import { toast } from "sonner";
import { Topbar } from "@/components/topbar";
import { useActivePropertyId } from "@/context/property-context";
import { useAssignedKitchenId, useUserRole } from "@/hooks/use-role";
import { supabase } from "@/integrations/supabase/client";
import type { KotStatus } from "@/lib/food-ordering-core";
import {
  listKitchenKots,
  listKitchens,
  updateKotStatus,
  type KitchenKotWithItems,
} from "@/lib/food-ordering-api";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/kitchen")({
  component: KitchenQueuePage,
});

function inr(n: number) {
  return `₹${Math.round(Number(n) || 0).toLocaleString("en-IN")}`;
}

function playKitchenChime() {
  if (typeof window === "undefined") return;
  try {
    const Ctx = window.AudioContext || (window as any).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const notes = [880, 1174.66];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.value = freq;
      const start = ctx.currentTime + idx * 0.16;
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.2, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.3);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.32);
    });
  } catch {
    // Audio playback blocked before user gesture; ignore gracefully.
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
  const { isKitchen } = useUserRole();
  const { data: assignedKitchenId } = useAssignedKitchenId();
  const [selectedKitchenId, setSelectedKitchenId] = useState<string>("");
  const [statusFilter, setStatusFilter] = useState<"active" | "completed" | "all">("active");
  const [soundEnabled, setSoundEnabled] = useState(true);
  const soundRef = useRef(soundEnabled);
  soundRef.current = soundEnabled;

  const effectiveKitchenId =
    isKitchen && assignedKitchenId ? assignedKitchenId : selectedKitchenId || undefined;

  const kitchensQ = useQuery({
    queryKey: ["kitchens", propertyId],
    queryFn: () => listKitchens(propertyId),
  });

  const kotsQ = useQuery({
    queryKey: ["kitchen-kots", propertyId, effectiveKitchenId ?? "all"],
    queryFn: () =>
      listKitchenKots({
        propertyId,
        kitchenId: effectiveKitchenId ?? null,
      }),
    refetchInterval: 30_000,
  });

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
            playKitchenChime();
            toast.info(`New KOT #${rec.kot_reference || ""}${rec.room_number ? ` · Room ${rec.room_number}` : ""}`);
          }
          qc.invalidateQueries({ queryKey: ["kitchen-kots"] });
        },
      )
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [propertyId, effectiveKitchenId, qc]);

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
    <div className="min-h-screen pb-10">
      <Topbar title="Kitchen Queue" subtitle="Live KOT Tickets & Preparation Console" />

      <div className="max-w-6xl mx-auto px-4 md:px-6 pt-5 space-y-5">
        {/* Controls Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {(["active", "completed", "all"] as const).map((tab) => (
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

          <button
            type="button"
            onClick={() => {
              const next = !soundEnabled;
              setSoundEnabled(next);
              if (next) playKitchenChime();
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-2 text-xs hover:border-gold/50"
          >
            {soundEnabled ? <Volume2 className="h-4 w-4 text-gold" /> : <VolumeX className="h-4 w-4 text-muted-foreground" />}
            {soundEnabled ? "Chime On" : "Muted"}
          </button>
        </div>

        {kotsQ.isLoading ? (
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
                      </div>
                      <span className={cn("rounded-full border px-2.5 py-0.5 text-[10px] font-medium shrink-0", badge.cls)}>
                        {badge.label}
                      </span>
                    </div>

                    <div className="text-[11px] text-muted-foreground flex items-center gap-1.5">
                      <Clock className="h-3 w-3" />
                      {new Date(kot.created_at).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}
                      {kot.sent_by_name && <span>· Dispatched by {kot.sent_by_name}</span>}
                    </div>

                    {/* Dish Lines — strictly vendor-side pricing ONLY (no guest markup exposed!) */}
                    <div className="rounded-lg border border-border/70 bg-background/40 p-3 space-y-2">
                      {kot.items.map((it) => (
                        <div key={it.id} className="flex items-start justify-between gap-2 text-sm">
                          <div className="min-w-0">
                            <span className="font-semibold text-gold mr-1.5">{it.quantity}×</span>
                            <span className="font-medium">{it.item_name}</span>
                            {it.notes && (
                              <div className="text-[11px] text-amber-400 mt-0.5">Note: {it.notes}</div>
                            )}
                          </div>
                          {isThirdParty && (
                            <span className="text-xs text-muted-foreground tabular-nums shrink-0">
                              {inr(it.vendor_line_total)}
                            </span>
                          )}
                        </div>
                      ))}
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
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
