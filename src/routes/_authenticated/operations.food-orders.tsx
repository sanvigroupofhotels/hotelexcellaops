import { createFileRoute, Link, Navigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  Banknote,
  CheckCircle2,
  ChefHat,
  Clock,
  Copy,
  Loader2,
  MessageCircle,
  Plus,
  Receipt,
  Search,
  Send,
  UtensilsCrossed,
  Volume2,
  VolumeX,
  Wallet,
  X,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { FoodOrderNotificationActions } from "@/components/food-order-notification-actions";
import { ReceptionFoodOrderDialog } from "@/components/kitchen/reception-food-order-dialog";
import { SettleVendorDialog } from "@/components/kitchen/settle-vendor-dialog";
import { useActivePropertyId } from "@/context/property-context";
import { useAuth } from "@/lib/auth";
import { useUserRole } from "@/hooks/use-role";
import { listOperationalStaffRosterFn } from "@/lib/my-hr.functions";
import { supabase } from "@/integrations/supabase/client";
import { useKdsAudio } from "@/lib/kds-audio";
import {
  buildGuestOrderStatusWhatsAppLink,
  buildGuestOrderStatusWhatsAppMessage,
  buildKitchenGroupWhatsAppUrl,
  buildKitchenKotMessage,
  buildKitchenKotWhatsAppLink,
  buildStaffGroupOrderSummaryMessage,
  buildStaffGroupWhatsAppUrl,
  buildVendorSettlementWhatsAppLink,
  buildVendorSettlementWhatsAppMessage,
  FOOD_SAC_CODE,
  getKotElapsedSla,
  type KotStatus,
  type VendorSettlementSummary,
} from "@/lib/food-ordering-core";
import { listKitchenWaGroupUrls } from "@/lib/app-settings-api";
import {
  collectWalkInFoodOrderPayment,
  KITCHEN_VENDOR_PAYOUT_TYPE,
  listFoodOrders,
  listMenuItems,
  listVendorSettlementSummaries,
  markKotGuestNotified,
  areAllActiveKotsDelivered,
  markKotSentToKitchen,
  postFoodOrderToFolio,
  toggleMenuItemStock,
  updateKotStatus,
  type FoodOrderWithKots,
  type KitchenKotWithItems,
} from "@/lib/food-ordering-api";
import { getOpsSettings } from "@/lib/app-settings-api";
import { cancelFoodOrderFn } from "@/lib/food-ordering.functions";
import { getPropertyDisplayName } from "@/lib/property-domain";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/operations/food-orders")({
  validateSearch: (s: Record<string, unknown>): { order?: string } => ({
    order: typeof s.order === "string" && s.order.trim() ? s.order.trim() : undefined,
  }),
  component: FoodOrdersOperationsGate,
  head: () => ({ meta: [
    { title: "Food Orders & Settlements — Sanvi Group HEOS" },
    { name: "description", content: "Dispatch guest food orders and manage kitchen vendor settlements." },
    { property: "og:title", content: "Food Orders & Settlements — Sanvi Group HEOS" },
    { property: "og:description", content: "Dispatch guest food orders and manage kitchen vendor settlements." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
});

function inr(n: number) {
  return `₹${Math.round(Number(n) || 0).toLocaleString("en-IN")}`;
}

function FoodOrdersOperationsGate() {
  const { isKitchen, isLoading: roleLoading } = useUserRole();
  if (roleLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <Loader2 className="h-6 w-6 animate-spin text-gold" />
      </div>
    );
  }
  if (isKitchen) return <Navigate to="/kitchen" replace />;
  return <FoodOrdersOperationsPage />;
}

function FoodOrdersOperationsPage() {
  const qc = useQueryClient();
  const { user } = useAuth();
  const propertyId = useActivePropertyId();
  const { order: deepLinkOrder } = Route.useSearch();
  const [activeTab, setActiveTab] = useState<"orders" | "settlements">("orders");
  const [search, setSearch] = useState(deepLinkOrder ?? "");
  const [filter, setFilter] = useState<"all" | "unposted" | "posted">("all");
  useEffect(() => {
    if (!deepLinkOrder) return;
    setActiveTab("orders");
    setSearch(deepLinkOrder);
    if (typeof document !== "undefined") {
      window.setTimeout(() => {
        document.getElementById(`food-order-${deepLinkOrder}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
      }, 150);
    }
  }, [deepLinkOrder]);
  const [newOrderOpen, setNewOrderOpen] = useState(false);
  const [payoutTarget, setPayoutTarget] = useState<VendorSettlementSummary | null>(null);
  const [cancelTarget, setCancelTarget] = useState<FoodOrderWithKots | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);
  const [collectTarget, setCollectTarget] = useState<FoodOrderWithKots | null>(null);
  const { soundEnabled, soundRef, toggleSound, triggerChimeIfEnabled } = useKdsAudio();

  const actorName =
    (user?.user_metadata?.display_name as string) ||
    user?.email?.split("@")[0] ||
    "Reception";

  const ordersQ = useQuery({
    queryKey: ["food-orders", propertyId],
    queryFn: () => listFoodOrders(propertyId),
    refetchInterval: 30_000,
  });
  const kitchenIds = useMemo(
    () =>
      Array.from(
        new Set(
          (ordersQ.data ?? [])
            .flatMap((o) => o.kots.map((k) => k.kitchen_id))
            .filter(Boolean),
        ),
      ),
    [ordersQ.data],
  );
  const kitchenGroupUrlsQ = useQuery({
    queryKey: ["kitchen-wa-group-urls", kitchenIds.join(",")],
    queryFn: () => listKitchenWaGroupUrls(kitchenIds),
    enabled: kitchenIds.length > 0,
    staleTime: 60_000,
  });
  const kitchenWaGroupUrls = kitchenGroupUrlsQ.data ?? {};
  const linkedBookingIds = useMemo(
    () => [...new Set((ordersQ.data ?? []).map((o) => o.booking_id).filter(Boolean) as string[])],
    [ordersQ.data],
  );
  const bookingMetaQ = useQuery({
    queryKey: ["food-order-booking-meta", linkedBookingIds.join(",")],
    enabled: linkedBookingIds.length > 0,
    staleTime: 30_000,
    queryFn: async () => {
      const [{ data: bks }, { data: items }, { data: rms }] = await Promise.all([
        supabase.from("bookings" as any).select("id,booking_reference").in("id", linkedBookingIds),
        supabase.from("booking_items" as any).select("booking_id,assigned_room_id").in("booking_id", linkedBookingIds),
        supabase.from("rooms" as any).select("id,room_number"),
      ]);
      const roomById = new Map<string, string>(((rms ?? []) as any[]).map((r) => [r.id, String(r.room_number)]));
      const roomByBooking = new Map<string, string>();
      for (const it of (items ?? []) as any[]) {
        if (it.assigned_room_id && roomById.has(it.assigned_room_id) && !roomByBooking.has(it.booking_id)) {
          roomByBooking.set(it.booking_id, roomById.get(it.assigned_room_id)!);
        }
      }
      const map = new Map<string, { booking_reference: string; room_number: string | null }>();
      for (const b of (bks ?? []) as any[]) {
        map.set(b.id, {
          booking_reference: b.booking_reference ?? b.id.slice(0, 8),
          room_number: roomByBooking.get(b.id) ?? null,
        });
      }
      return map;
    },
  });

  const menuQ = useQuery({
    queryKey: ["menu-items", propertyId, "ops-stock"],
    queryFn: () => listMenuItems({ propertyId }),
  });
  const menuStockById = useMemo(
    () => new Map((menuQ.data ?? []).map((m) => [m.id, m.in_stock])),
    [menuQ.data],
  );
  const stockMut = useMutation({
    mutationFn: ({ menuItemId, inStock }: { menuItemId: string; inStock: boolean }) =>
      toggleMenuItemStock(menuItemId, inStock),
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: ["menu-items"] });
      qc.invalidateQueries({ queryKey: ["public-food-menu"] });
      qc.invalidateQueries({ queryKey: ["food-orders"] });
      toast.success(vars.inStock ? "Dish marked In Stock" : "Dish marked Out of Stock (hidden from guests)");
    },
    onError: (e: any) => toast.error(e?.message || "Could not update stock"),
  });

  const opsSettingsQ = useQuery({
    queryKey: ["ops-settings", propertyId],
    enabled: propertyId !== "all",
    staleTime: 60_000,
    queryFn: () => getOpsSettings(propertyId),
  });
  const kotDispatchEnabled = Boolean(opsSettingsQ.data?.enable_kot_dispatch);

  const statusMut = useMutation({
    mutationFn: async ({
      kotId,
      nextStatus,
      order,
    }: {
      kotId: string;
      nextStatus: KotStatus;
      order?: any;
    }) => {
      const updated = await updateKotStatus(kotId, nextStatus);
      if (
        nextStatus === "delivered" &&
        order?.booking_id &&
        !order.folio_charge_id &&
        order.status !== "paid_direct" &&
        order.status !== "cancelled" &&
        (await areAllActiveKotsDelivered(order.id))
      ) {
        try {
          await postFoodOrderToFolio({
            orderId: order.id,
            bookingId: order.booking_id,
            addedBy: actorName,
          });
        } catch {
          // Non-fatal: order can still be manually posted from the order card
        }
      }
      return updated;
    },
    onSuccess: (_data, vars) => {
      qc.invalidateQueries({ queryKey: ["food-orders"] });
      qc.invalidateQueries({ queryKey: ["kitchen-kots"] });
      qc.invalidateQueries({ queryKey: ["bookings"] });
      if (vars.nextStatus === "delivered" && vars.order?.booking_id) {
        qc.invalidateQueries({ queryKey: ["booking", vars.order.booking_id] });
        qc.invalidateQueries({ queryKey: ["booking-charges", vars.order.booking_id] });
        qc.invalidateQueries({ queryKey: ["booking-activities", vars.order.booking_id] });
        qc.invalidateQueries({ queryKey: ["all-charge-totals"] });
      }
      const label =
        vars.nextStatus === "preparing"
          ? "Order marked Preparing"
          : vars.nextStatus === "ready"
            ? "Order marked Ready for Delivery"
            : vars.nextStatus === "delivered"
              ? "Order marked Delivered"
              : "Order status updated";
      toast.success(label);
    },
    onError: (e: any) => toast.error(e?.message || "Could not update order status"),
  });

  useEffect(() => {
    const channel = supabase
      .channel(`ops-food-orders-${propertyId}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "food_orders" },
        (payload) => {
          const rec = (payload.new || payload.old) as any;
          if (rec?.property_id && propertyId !== "all" && rec.property_id !== propertyId) return;
          if (payload.eventType === "INSERT" && soundRef.current) {
            triggerChimeIfEnabled();
            toast.info(`New Food Order #${rec.order_reference || ""}${rec.room_number ? ` · Room ${rec.room_number}` : ""}`);
          }
          qc.invalidateQueries({ queryKey: ["food-orders"] });
          qc.invalidateQueries({ queryKey: ["vendor-settlements"] });
          qc.invalidateQueries({ queryKey: ["bookings"] });
          qc.invalidateQueries({ queryKey: ["all-charge-totals"] });
          if (rec?.booking_id) {
            qc.invalidateQueries({ queryKey: ["booking", rec.booking_id] });
            qc.invalidateQueries({ queryKey: ["booking-charges", rec.booking_id] });
            qc.invalidateQueries({ queryKey: ["booking-activities", rec.booking_id] });
          }
        },
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "food_order_kots" },
        () => {
          qc.invalidateQueries({ queryKey: ["food-orders"] });
          qc.invalidateQueries({ queryKey: ["vendor-settlements"] });
        },
      )
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [propertyId, qc, soundRef, triggerChimeIfEnabled]);

  const settlementsQ = useQuery({
    queryKey: ["vendor-settlements", propertyId],
    queryFn: () => listVendorSettlementSummaries(propertyId),
  });

  const orders = (ordersQ.data ?? []) as FoodOrderWithKots[];

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return orders.filter((o) => {
      if (filter === "unposted" && (o.folio_charge_id || o.status === "cancelled" || o.status === "paid_direct")) return false;
      if (filter === "posted" && !o.folio_charge_id && o.status !== "paid_direct") return false;
      if (q) {
        const hay = `${o.order_reference} ${o.guest_name} ${o.room_number ?? ""} ${o.phone}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [orders, filter, search]);

  const metrics = useMemo(() => {
    const activeOrders = orders.filter((o) => o.status !== "cancelled");
    const totalRevenue = activeOrders.reduce((s, o) => s + Number(o.total || 0), 0);
    const unpostedCount = activeOrders.filter((o) => !o.folio_charge_id && o.status !== "paid_direct").length;
    const totalVendor = activeOrders.reduce(
      (s, o) => s + o.kots.filter((k) => k.status !== "cancelled").reduce((ks, k) => ks + Number(k.vendor_total || 0), 0),
      0,
    );
    const totalHotelSubtotal = activeOrders.reduce((s, o) => s + Number(o.subtotal || 0), 0);
    return {
      totalOrders: activeOrders.length,
      unpostedCount,
      totalRevenue,
      netMargin: Math.round(totalHotelSubtotal - totalVendor),
    };
  }, [orders]);

  const totalUnsettledVendorDue = useMemo(
    () => (settlementsQ.data?.summaries ?? []).reduce((s, row) => s + row.unsettledPayable, 0),
    [settlementsQ.data?.summaries],
  );

  const unacknowledgedCount = useMemo(
    () =>
      (ordersQ.data ?? []).filter(
        (o) =>
          o.status !== "cancelled" &&
          o.status !== "paid_direct" &&
          (o.status === "received" || o.kots.some((k) => k.status === "new")),
      ).length,
    [ordersQ.data],
  );

  async function handleGuestWhatsAppDispatch(
    order: FoodOrderWithKots,
    kot: KitchenKotWithItems,
    stage: "preparing" | "ready",
  ) {
    const itemSummary = kot.items.map((it) => `${it.quantity}× ${it.item_name}`).slice(0, 5).join(", ");
    const msg = buildGuestOrderStatusWhatsAppMessage({
      hotelName: getPropertyDisplayName(order.property_id),
      orderReference: order.order_reference,
      roomNumber: order.room_number,
      guestName: order.guest_name,
      status: stage,
      itemSummary,
    });
    const url = buildGuestOrderStatusWhatsAppLink(order.phone, msg);
    if (!url) {
      toast.error("Valid guest phone number missing on this order.");
      return;
    }
    try {
      await markKotGuestNotified(kot.id, stage);
      qc.invalidateQueries({ queryKey: ["food-orders"] });
      qc.invalidateQueries({ queryKey: ["food-order-detail", order.id] });
    } catch {
      // non-fatal tracking error
    }
    window.open(url, "_blank", "noopener,noreferrer");
    toast.success(`Opened WhatsApp ${stage === "ready" ? "Out for Delivery" : "Preparing"} message`);
  }

  return (
    <div className="pb-14">
      <div className="space-y-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="font-display text-2xl text-foreground">Food Orders &amp; Settlements</h2>
            <p className="text-xs text-muted-foreground">
              {kotDispatchEnabled
                ? "Multi-Kitchen Digital Dispatch, WhatsApp KOTs & Vendor Payouts"
                : "Multi-Kitchen Digital Dispatch & Vendor Payouts"}
            </p>
          </div>
        </div>
        {/* Top Tab Switcher + New Reception Order Action */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex rounded-xl border border-border bg-card p-1 text-xs">
            <button
              type="button"
              onClick={() => setActiveTab("orders")}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-lg px-4 py-2 font-medium transition",
                activeTab === "orders" ? "bg-gold-soft text-gold" : "text-muted-foreground hover:text-foreground",
              )}
            >
              <UtensilsCrossed className="h-3.5 w-3.5" /> Orders & Dispatch
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("settlements")}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-lg px-4 py-2 font-medium transition",
                activeTab === "settlements" ? "bg-gold-soft text-gold" : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Wallet className="h-3.5 w-3.5" /> Vendor Settlements
              {totalUnsettledVendorDue > 0 && (
                <span className="rounded-full bg-amber-500/20 border border-amber-500/40 px-1.5 py-0.5 text-[10px] text-amber-400">
                  {inr(totalUnsettledVendorDue)}
                </span>
              )}
            </button>
          </div>

          <div className="flex items-center gap-2">
            {unacknowledgedCount > 0 && (
              <span className="inline-flex items-center gap-1 rounded-full border border-rose-500/40 bg-rose-500/15 px-2.5 py-1 text-xs font-semibold text-rose-400">
                {unacknowledgedCount} New Order{unacknowledgedCount > 1 ? "s" : ""}
              </span>
            )}
            <button
              type="button"
              onClick={toggleSound}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-2 text-xs hover:border-gold/50"
            >
              {soundEnabled ? <Volume2 className="h-3.5 w-3.5 text-gold" /> : <VolumeX className="h-3.5 w-3.5 text-muted-foreground" />}
              {soundEnabled ? "Sound On" : "Muted"}
            </button>

            {activeTab === "orders" && (
              <button
                type="button"
                onClick={() => setNewOrderOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg gold-gradient px-4 py-2 text-xs font-semibold text-charcoal shadow hover:opacity-95"
              >
                <Plus className="h-3.5 w-3.5" /> + New Food Order
              </button>
            )}
          </div>
        </div>

        {/* KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="luxe-card rounded-xl p-4">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Total Food Orders</div>
            <div className="font-display text-2xl mt-1">{metrics.totalOrders}</div>
          </div>
          <div className="luxe-card rounded-xl p-4">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Pending Folio Post</div>
            <div className="font-display text-2xl mt-1 text-amber-400">{metrics.unpostedCount}</div>
          </div>
          <div className="luxe-card rounded-xl p-4">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Guest Order Value</div>
            <div className="font-display text-2xl mt-1 text-gold">{inr(metrics.totalRevenue)}</div>
          </div>
          <div className="luxe-card rounded-xl p-4">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Net Margin (Excl. GST)</div>
            <div className="font-display text-2xl mt-1 text-emerald-400">{inr(metrics.netMargin)}</div>
          </div>
        </div>

        {activeTab === "orders" ? (
          <>
            {/* Filters */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="relative flex-1 min-w-[220px] max-w-sm">
                <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search order ref, room, guest, mobile…"
                  className="w-full rounded-lg border border-border bg-card pl-8 pr-3 py-2 text-xs"
                />
              </div>
              <div className="inline-flex rounded-lg border border-border bg-card p-0.5 text-xs">
                {(["all", "unposted", "posted"] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setFilter(k)}
                    className={cn(
                      "rounded-md px-3 py-1.5 transition capitalize",
                      filter === k ? "bg-gold-soft text-gold font-medium" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {k === "all" ? "All Orders" : k === "unposted" ? "Unposted to Folio" : "Posted"}
                  </button>
                ))}
              </div>
            </div>

            {ordersQ.isLoading ? (
              <div className="luxe-card rounded-xl p-12 flex justify-center">
                <Loader2 className="h-6 w-6 animate-spin text-gold" />
              </div>
            ) : filtered.length === 0 ? (
              <div className="luxe-card rounded-xl p-12 text-center space-y-2">
                <UtensilsCrossed className="h-9 w-9 text-muted-foreground/40 mx-auto" />
                <div className="font-display text-lg">No food orders yet</div>
                <p className="text-xs text-muted-foreground">
                  Orders placed from Room QR cards, Guest Portal, or your Website appear here automatically.
                </p>
              </div>
            ) : (
              <div className="space-y-4">
                {filtered.map((o) => {
                  const propName = getPropertyDisplayName(o.property_id);
                  const vendorSum = o.kots.reduce((s, k) => s + Number(k.vendor_total || 0), 0);
                  const hotelProfit = Math.round(Number(o.subtotal || 0) - vendorSum);
                  const bkMeta = o.booking_id ? bookingMetaQ.data?.get(o.booking_id) : undefined;
                  const stayRoom = bkMeta?.room_number ?? null;
                  const roomMismatch = Boolean(o.room_number && stayRoom && o.room_number.trim() !== stayRoom.trim());
                  const matchTagMatch = o.notes?.match(/\[Matched:\s*([^\]]+)\]/i);
                  const isHighlighted = Boolean(
                    deepLinkOrder && o.order_reference.toLowerCase() === deepLinkOrder.toLowerCase(),
                  );

                  return (
                    <div
                      key={o.id}
                      id={`food-order-${o.order_reference}`}
                      className={cn(
                        "luxe-card rounded-xl p-4 sm:p-5 space-y-3",
                        isHighlighted && "ring-2 ring-gold",
                      )}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-xs font-semibold text-gold">#{o.order_reference}</span>
                            <span className="rounded-full border border-border bg-secondary/40 px-2 py-0.5 text-[10px]">
                              {o.room_number ? `Room ${o.room_number}` : "Walk-In"}
                            </span>
                            <span className="rounded-full border border-border px-2 py-0.5 text-[10px] uppercase text-muted-foreground">
                              {o.source}
                            </span>
                            {o.status === "paid_direct" && (
                              <span className="rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-0.5 text-[10px] font-medium text-emerald-400">
                                ✓ Paid Direct (Cashbook)
                              </span>
                            )}
                            {o.booking_id === null && o.folio_charge_id === null && o.status !== "cancelled" && o.status !== "paid_direct" && (
                              <>
                                <span className="rounded-full border border-amber-500/50 bg-amber-500/15 px-2.5 py-0.5 text-[10px] font-medium text-amber-300">
                                  ⚠️ Collect on Delivery (Unbilled)
                                </span>
                                <button
                                  type="button"
                                  onClick={() => setCollectTarget(o)}
                                  className="inline-flex items-center gap-1 rounded-full gold-gradient px-2.5 py-0.5 text-[10px] font-semibold text-charcoal hover:opacity-95"
                                >
                                  <Banknote className="h-3 w-3" /> Collect Cash / UPI
                                </button>
                              </>
                            )}
                            {o.booking_id && bkMeta && (
                              <Link
                                to="/bookings/$id"
                                params={{ id: o.booking_id }}
                                className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-400 hover:underline"
                              >
                                Folio: {bkMeta.booking_reference}{stayRoom ? ` (Room ${stayRoom})` : ""}
                              </Link>
                            )}
                            {roomMismatch && (
                              <span className="rounded-full border border-amber-500/50 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                                Room Mismatch: Order Room {o.room_number} vs Stay Room {stayRoom}
                              </span>
                            )}
                            {matchTagMatch?.[1] && (
                              <span className="rounded-full border border-border bg-secondary/30 px-2 py-0.5 text-[10px] text-muted-foreground">
                                Matched via: {matchTagMatch[1]}
                              </span>
                            )}
                            {propertyId === "all" && (
                              <span className="rounded-full border border-gold/30 bg-gold-soft/30 px-2 py-0.5 text-[10px] text-gold">
                                {propName}
                              </span>
                            )}
                          </div>
                          <div className="text-sm font-medium">
                            {o.guest_name} · <span className="text-muted-foreground">{o.phone}</span>
                          </div>
                          <div className="text-[11px] text-muted-foreground">
                            {new Date(o.created_at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}
                            {o.notes ? ` · Note: ${o.notes}` : ""}
                          </div>
                        </div>

                        <div className="text-right space-y-0.5">
                          <div className="font-display text-xl text-gold">{inr(o.total)}</div>
                          <div className="text-[11px] text-muted-foreground">
                            Subtotal {inr(o.subtotal)} + GST ({Math.round(o.tax_rate * 100)}%, SAC {FOOD_SAC_CODE}) {inr(o.taxes)}
                          </div>
                          {vendorSum > 0 && hotelProfit !== 0 && (
                            <div className="text-[11px] text-emerald-400">
                              Vendor Cost {inr(vendorSum)} · Margin {hotelProfit >= 0 ? "+" : ""}{inr(hotelProfit)}
                            </div>
                          )}
                        </div>
                      </div>

                      {/* 4-Step Reception & Kitchen Order Stepper */}
                      {o.status !== "cancelled" && (
                        <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                          {(
                            [
                              { key: "received", label: "Received" },
                              { key: "preparing", label: "Preparing" },
                              { key: "ready", label: "Out for Delivery" },
                              { key: "delivered", label: "Delivered" },
                            ] as const
                          ).map((step, idx, arr) => {
                            const orderSteps = ["received", "preparing", "ready", "delivered"];
                            const currentIdx = Math.max(
                              0,
                              orderSteps.indexOf(
                                o.status === "paid_direct" ? "delivered" : String(o.status),
                              ),
                            );
                            const active = idx <= currentIdx;
                            return (
                              <div key={step.key} className="inline-flex items-center gap-1.5">
                                <span
                                  className={cn(
                                    "rounded-full border px-2 py-0.5 font-medium",
                                    active
                                      ? "border-gold/50 bg-gold/15 text-gold"
                                      : "border-border bg-muted/30 text-muted-foreground",
                                  )}
                                >
                                  {step.label}
                                </span>
                                {idx < arr.length - 1 && (
                                  <span className="text-muted-foreground/60">→</span>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {/* Per-Kitchen Split KOT Cards */}
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-border/60">
                        {o.kots.map((k) => {
                          const kotWithItems: KitchenKotWithItems = k;
                          return (
                            <div key={k.id} className="rounded-lg border border-border bg-background/40 p-3 space-y-2 text-xs">
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5 font-medium">
                                  <ChefHat className="h-3.5 w-3.5 text-gold" />
                                  <span>{k.kitchen?.name || "Kitchen"}</span>
                                  {kotDispatchEnabled && (
                                    <span className="font-mono text-[10px] text-muted-foreground">({k.kot_reference})</span>
                                  )}
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                  {k.status !== "delivered" && k.status !== "cancelled" && (() => {
                                    const sla = getKotElapsedSla(k.created_at, nowMs);
                                    const slaCls =
                                      sla.tier === "critical"
                                        ? "border-rose-500/40 bg-rose-500/15 text-rose-400"
                                        : sla.tier === "warn"
                                          ? "border-amber-500/40 bg-amber-500/15 text-amber-400"
                                          : "border-emerald-500/40 bg-emerald-500/10 text-emerald-400";
                                    return (
                                      <span className={cn("inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-mono tabular-nums", slaCls)}>
                                        <Clock className="h-2.5 w-2.5" />
                                        {sla.label}
                                      </span>
                                    );
                                  })()}
                                  <span className="rounded-full border border-border px-2 py-0.5 text-[10px] capitalize">
                                    {k.status.replace(/_/g, " ")}
                                  </span>
                                </div>
                              </div>
                              <div className="space-y-1 text-[11px] text-muted-foreground">
                                {k.items.map((it) => {
                                  const stockKnown = it.menu_item_id ? menuStockById.has(it.menu_item_id) : false;
                                  const inStock = it.menu_item_id ? (menuStockById.get(it.menu_item_id) ?? true) : true;
                                  return (
                                    <div key={it.id} className="flex items-center justify-between gap-2">
                                      <span className="truncate">{it.quantity}× {it.item_name}</span>
                                      <div className="flex items-center gap-2 shrink-0">
                                        {it.menu_item_id && stockKnown && (
                                          <button
                                            type="button"
                                            disabled={stockMut.isPending}
                                            onClick={() => stockMut.mutate({ menuItemId: it.menu_item_id!, inStock: !inStock })}
                                            className={cn(
                                              "rounded-full border px-2 py-0.5 text-[9px] font-medium transition",
                                              inStock
                                                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-400 hover:bg-emerald-500/20"
                                                : "border-rose-500/40 bg-rose-500/15 text-rose-400 hover:bg-rose-500/25",
                                            )}
                                          >
                                            {inStock ? "In Stock" : "Out of Stock"}
                                          </button>
                                        )}
                                        <span>{inr(it.guest_line_total)}</span>
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-border/40">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {(() => {
                                    const kName = k.kitchen?.name || "Kitchen";
                                    const kGroupUrl = kitchenWaGroupUrls[k.kitchen_id] || "";
                                    const kotText = buildKitchenKotMessage({
                                      hotelName: propName,
                                      kitchenName: kName,
                                      kitchenType: k.kitchen?.kitchen_type || "in_house",
                                      kotReference: k.kot_reference,
                                      orderReference: o.order_reference,
                                      roomNumber: o.room_number,
                                      guestName: o.guest_name,
                                      guestPhone: o.phone,
                                      orderTime: new Date(o.created_at).toLocaleTimeString("en-IN", {
                                        hour: "2-digit",
                                        minute: "2-digit",
                                      }),
                                      notes: o.notes,
                                      items: k.items.map((it) => ({
                                        quantity: it.quantity,
                                        item_name: it.item_name,
                                        vendor_line_total: it.vendor_line_total,
                                        notes: it.notes,
                                      })),
                                      vendorTotal: k.vendor_total,
                                    });
                                    return (
                                      <>
                                        {(k.status === "new" || k.status === "sent_to_kitchen" || o.status === "received") && (
                                          <button
                                            type="button"
                                            disabled={statusMut.isPending}
                                            onClick={async () => {
                                              try {
                                                await markKotSentToKitchen(k.id, actorName);
                                              } catch {}
                                              await statusMut.mutateAsync({
                                                kotId: k.id,
                                                nextStatus: "preparing",
                                                order: o,
                                              });
                                              window.open(
                                                buildKitchenGroupWhatsAppUrl(kotText),
                                                "_blank",
                                                "noopener,noreferrer",
                                              );
                                              toast.success(`Dispatched KOT & opened WhatsApp picker for ${kName}`);
                                            }}
                                            className="inline-flex items-center gap-1 rounded gold-gradient px-2.5 py-1 text-[10px] font-semibold text-charcoal disabled:opacity-60"
                                          >
                                            <Send className="h-3 w-3" /> Send to Kitchen (WhatsApp)
                                          </button>
                                        )}
                                        <button
                                          type="button"
                                          onClick={async () => {
                                            try {
                                              await markKotSentToKitchen(k.id, actorName);
                                              qc.invalidateQueries({ queryKey: ["food-orders"] });
                                              qc.invalidateQueries({ queryKey: ["kitchen-kots"] });
                                            } catch {}
                                            window.open(
                                              buildKitchenGroupWhatsAppUrl(kotText),
                                              "_blank",
                                              "noopener,noreferrer",
                                            );
                                            toast.success(`Opened WhatsApp picker for ${kName}`);
                                          }}
                                          className="inline-flex items-center gap-1 rounded border border-border bg-card px-2 py-1 text-[10px] hover:border-gold/50"
                                        >
                                          <Send className="h-3 w-3" /> Send to {kName} (WhatsApp)
                                        </button>
                                        {kotDispatchEnabled && (
                                          <button
                                            type="button"
                                            onClick={async () => {
                                              await navigator.clipboard?.writeText(kotText).catch(() => {});
                                              toast.success(`Copied KOT ${k.kot_reference}`);
                                            }}
                                            className="inline-flex items-center gap-1 rounded border border-border bg-card px-2 py-1 text-[10px] hover:border-gold/50"
                                          >
                                            <Copy className="h-3 w-3" /> Copy KOT
                                          </button>
                                        )}
                                        {(k.status === "new" || k.status === "sent_to_kitchen") && (
                                          <button
                                            type="button"
                                            disabled={statusMut.isPending}
                                            onClick={() => statusMut.mutate({ kotId: k.id, nextStatus: "preparing" })}
                                            className="inline-flex items-center gap-1 rounded border border-orange-500/40 bg-orange-500/10 px-2 py-1 text-[10px] font-medium text-orange-400 hover:bg-orange-500/20 disabled:opacity-60"
                                          >
                                            Start Preparing
                                          </button>
                                        )}
                                        {k.status === "preparing" && (
                                          <button
                                            type="button"
                                            disabled={statusMut.isPending}
                                            onClick={() => statusMut.mutate({ kotId: k.id, nextStatus: "ready" })}
                                            className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-1 text-[10px] font-medium text-emerald-400 hover:bg-emerald-500/20 disabled:opacity-60"
                                          >
                                            Mark Ready
                                          </button>
                                        )}
                                        {k.status === "ready" && (
                                          <button
                                            type="button"
                                            disabled={statusMut.isPending}
                                            onClick={() => statusMut.mutate({ kotId: k.id, nextStatus: "delivered", order: o })}
                                            className="inline-flex items-center gap-1 rounded border border-emerald-500/50 bg-emerald-500/15 px-2 py-1 text-[10px] font-semibold text-emerald-300 hover:bg-emerald-500/25 disabled:opacity-60"
                                          >
                                            <CheckCircle2 className="h-3 w-3" /> Mark Delivered
                                          </button>
                                        )}
                                        {kGroupUrl && (
                                          <button
                                            type="button"
                                            onClick={async () => {
                                              try {
                                                await markKotSentToKitchen(k.id, actorName);
                                                qc.invalidateQueries({ queryKey: ["food-orders"] });
                                                qc.invalidateQueries({ queryKey: ["kitchen-kots"] });
                                              } catch {}
                                              await navigator.clipboard?.writeText(kotText).catch(() => {});
                                              window.open(kGroupUrl, "_blank", "noopener,noreferrer");
                                              toast.success("Kitchen order copied — paste & send in Kitchen Group");
                                            }}
                                            className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-1 text-[10px] font-medium text-emerald-300 hover:bg-emerald-500/20"
                                          >
                                            <MessageCircle className="h-3 w-3" /> Copy &amp; Open Kitchen Group
                                          </button>
                                        )}
                                        {k.kitchen?.whatsapp_phone?.trim() && (
                                          <button
                                            type="button"
                                            onClick={() => {
                                              window.open(
                                                buildKitchenKotWhatsAppLink(k.kitchen!.whatsapp_phone!.trim(), kotText),
                                                "_blank",
                                                "noopener,noreferrer",
                                              );
                                            }}
                                            className="inline-flex items-center gap-1 rounded border border-border bg-card px-2 py-1 text-[10px] text-muted-foreground hover:text-foreground"
                                          >
                                            <MessageCircle className="h-3 w-3" /> Direct ({kName})
                                          </button>
                                        )}
                                        <button
                                          type="button"
                                          onClick={() => {
                                            const summary = buildStaffGroupOrderSummaryMessage({
                                              roomNumber: o.room_number,
                                              guestName: o.guest_name,
                                              phone: o.phone,
                                              items: o.kots.flatMap((kt) =>
                                                kt.items.map((it) => ({
                                                  quantity: it.quantity,
                                                  item_name: it.item_name,
                                                  notes: it.notes,
                                                })),
                                              ),
                                              total: o.total,
                                              folioPosted: Boolean(o.folio_charge_id),
                                              orderReference: o.order_reference,
                                              notes: o.notes,
                                            });
                                            window.open(buildStaffGroupWhatsAppUrl(summary), "_blank", "noopener,noreferrer");
                                          }}
                                          className="inline-flex items-center gap-1 rounded border border-border bg-card px-2 py-1 text-[10px] hover:border-gold/50"
                                        >
                                          <MessageCircle className="h-3 w-3 text-emerald-400" /> Share with Staff Group
                                        </button>
                                      </>
                                    );
                                  })()}
                                </div>

                                {o.phone && (k.status === "preparing" || k.status === "ready") && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleGuestWhatsAppDispatch(
                                        o,
                                        kotWithItems,
                                        k.status === "ready" ? "ready" : "preparing",
                                      )
                                    }
                                    className={cn(
                                      "inline-flex items-center gap-1 rounded border px-2 py-1 text-[10px] font-medium",
                                      (k.status === "ready" ? k.guest_notified_ready_at : k.guest_notified_preparing_at)
                                        ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-400"
                                        : "border-gold/40 bg-gold-soft text-gold",
                                    )}
                                  >
                                    <MessageCircle className="h-3 w-3" />
                                    {k.status === "ready" ? "WA: Out for Delivery" : "WA: Preparing"}
                                  </button>
                                )}
                              </div>
                              {k.sent_by_name && (
                                <div className="text-[10px] text-emerald-400 flex items-center gap-1">
                                  <CheckCircle2 className="h-3 w-3" /> Sent by {k.sent_by_name}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>

                      {/* Action Bar */}
                      <div className="pt-1 flex flex-wrap items-center justify-between gap-2">
                        {o.status === "cancelled" ? (
                          <span className="inline-flex items-center gap-1 rounded border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-[11px] font-medium text-rose-400">
                            <XCircle className="h-3.5 w-3.5" /> Cancelled (Folio Rolled Back)
                          </span>
                        ) : (
                          <>
                            <div className="flex flex-wrap items-center gap-2">
                              <FoodOrderNotificationActions orderId={o.id} propertyId={o.property_id} />
                              {!o.kots.some((k) => k.status === "delivered") && (
                                <button
                                  type="button"
                                  onClick={() => setCancelTarget(o)}
                                  className="mt-2.5 inline-flex items-center gap-1 rounded border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-[10px] font-medium text-rose-400 hover:bg-rose-500/20"
                                >
                                  <XCircle className="h-3 w-3" /> Cancel Order
                                </button>
                              )}
                            </div>
                            {o.folio_charge_id && (
                              <div className="flex flex-wrap items-center gap-2 pt-1">
                                <span className="inline-flex items-center gap-1 text-[11px] text-emerald-400">
                                  <Receipt className="h-3.5 w-3.5" /> Billed to room folio
                                </span>
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        ) : (
          /* Third-Party Vendor Settlements Tab */
          <div className="space-y-6">
            {settlementsQ.isLoading ? (
              <div className="luxe-card rounded-xl p-12 flex justify-center">
                <Loader2 className="h-6 w-6 animate-spin text-gold" />
              </div>
            ) : (settlementsQ.data?.summaries.length ?? 0) === 0 ? (
              <div className="luxe-card rounded-xl p-10 text-center space-y-2">
                <Wallet className="h-9 w-9 text-muted-foreground/40 mx-auto" />
                <div className="font-display text-lg">No Third-Party Kitchens Configured</div>
                <p className="text-xs text-muted-foreground">
                  Add a Third-Party Kitchen under Menu Master to track vendor payables, hotel markup, and Cashbook payouts.
                </p>
              </div>
            ) : (
              <>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {settlementsQ.data!.summaries.map((s) => (
                    <div key={s.kitchen.id} className="luxe-card rounded-xl p-5 space-y-4">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <div className="flex items-center gap-2">
                            <ChefHat className="h-4 w-4 text-gold" />
                            <h3 className="font-display text-lg">{s.kitchen.name}</h3>
                          </div>
                          <div className="text-[11px] text-muted-foreground mt-0.5">
                            {s.totalOrders} orders ({s.totalKots} KOTs) · Vendor Tax {s.kitchen.vendor_tax_percent}%
                          </div>
                        </div>
                        <span
                          className={cn(
                            "rounded-full border px-2.5 py-0.5 text-[10px] font-medium",
                            s.unsettledPayable > 0
                              ? "border-amber-500/40 bg-amber-500/10 text-amber-400"
                              : "border-emerald-500/40 bg-emerald-500/10 text-emerald-400",
                          )}
                        >
                          {s.unsettledPayable > 0 ? `${s.unsettledKots.length} Unsettled KOTs` : "All Settled"}
                        </span>
                      </div>

                      <div className="grid grid-cols-2 gap-3 text-xs rounded-lg border border-border/70 bg-background/40 p-3">
                        <div>
                          <div className="text-[10px] text-muted-foreground uppercase">Gross Sales</div>
                          <div className="font-medium text-sm">{inr(s.grossSales)}</div>
                        </div>
                        <div>
                          <div className="text-[10px] text-muted-foreground uppercase">Hotel Markup Earned</div>
                          <div className="font-medium text-sm text-emerald-400">+{inr(s.hotelMarginEarned)}</div>
                        </div>
                        <div>
                          <div className="text-[10px] text-muted-foreground uppercase">Total Settled</div>
                          <div className="font-medium text-sm">{inr(s.totalSettledPaid)}</div>
                        </div>
                        <div>
                          <div className="text-[10px] text-muted-foreground uppercase">Net Payable Due</div>
                          <div className="font-semibold text-sm text-gold">{inr(s.unsettledPayable)}</div>
                        </div>
                      </div>

                      <div className="flex justify-end">
                        <button
                          type="button"
                          disabled={s.unsettledKots.length === 0}
                          onClick={() => setPayoutTarget(s)}
                          className="inline-flex items-center gap-1.5 rounded-lg gold-gradient px-4 py-2 text-xs font-semibold text-charcoal disabled:opacity-40"
                        >
                          <Banknote className="h-3.5 w-3.5" /> Record Vendor Payout
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                {/* Settlement History Table */}
                <div className="luxe-card rounded-xl overflow-hidden">
                  <div className="px-4 py-3 border-b border-border flex items-center justify-between">
                    <h3 className="font-display text-base">Payout Ledger History</h3>
                    <span className="text-[11px] text-muted-foreground">
                      Category: {KITCHEN_VENDOR_PAYOUT_TYPE}
                    </span>
                  </div>
                  {(settlementsQ.data?.settlements.length ?? 0) === 0 ? (
                    <div className="p-8 text-center text-xs text-muted-foreground">
                      No vendor payouts recorded yet.
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead className="border-b border-border bg-muted/20 text-[10px] uppercase tracking-wider text-muted-foreground">
                          <tr>
                            <th className="text-left px-4 py-2.5">Date</th>
                            <th className="text-left px-3 py-2.5">Vendor Kitchen</th>
                            <th className="text-right px-3 py-2.5">KOTs</th>
                            <th className="text-right px-3 py-2.5">Gross Sales</th>
                            <th className="text-right px-3 py-2.5">Hotel Margin</th>
                            <th className="text-right px-3 py-2.5">Paid to Vendor</th>
                            <th className="text-left px-4 py-2.5">Staff / Ref</th>
                            <th className="text-right px-4 py-2.5">Vendor WA</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border/60">
                          {settlementsQ.data!.settlements.map((st) => {
                            const kitchenRow = settlementsQ.data!.kitchenById.get(st.kitchen_id);
                            const kName = kitchenRow?.name ?? "Vendor";
                            const modeLabel = st.cash_tx_id ? "Cash" : (st.notes?.match(/Mode:\s*(Cash|UPI|Bank Transfer)/i)?.[1] ?? "UPI / Bank");
                            const waMsg = buildVendorSettlementWhatsAppMessage({
                              hotelName: getPropertyDisplayName(st.property_id),
                              periodFrom: st.period_from,
                              periodTo: st.period_to,
                              kotCount: st.kot_count,
                              amountPaid: st.amount_paid,
                              mode: modeLabel,
                              paymentReference: st.payment_reference,
                            });
                            const waHref = kitchenRow?.whatsapp_phone
                              ? buildVendorSettlementWhatsAppLink(kitchenRow.whatsapp_phone, waMsg)
                              : "";
                            return (
                              <tr key={st.id}>
                                <td className="px-4 py-2.5 text-muted-foreground">
                                  {new Date(st.created_at).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })}
                                </td>
                                <td className="px-3 py-2.5 font-medium">{kName}</td>
                                <td className="px-3 py-2.5 text-right">{st.kot_count}</td>
                                <td className="px-3 py-2.5 text-right">{inr(st.gross_guest_sales)}</td>
                                <td className="px-3 py-2.5 text-right text-emerald-400">+{inr(st.hotel_margin_earned)}</td>
                                <td className="px-3 py-2.5 text-right font-semibold text-gold">{inr(st.amount_paid)}</td>
                                <td className="px-4 py-2.5 text-muted-foreground">
                                  {st.staff_name || modeLabel}
                                  {st.payment_reference ? ` · ${st.payment_reference}` : ""}
                                </td>
                                <td className="px-4 py-2.5 text-right">
                                  {waHref ? (
                                    <a
                                      href={waHref}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="inline-flex items-center gap-1 rounded border border-border bg-card px-2 py-1 text-[10px] hover:border-gold/50 text-gold"
                                    >
                                      <MessageCircle className="h-3 w-3" /> Send WA
                                    </a>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={async () => {
                                        await navigator.clipboard?.writeText(waMsg).catch(() => {});
                                        toast.success("Copied settlement summary");
                                      }}
                                      className="inline-flex items-center gap-1 rounded border border-border bg-card px-2 py-1 text-[10px] hover:border-gold/50"
                                    >
                                      <Copy className="h-3 w-3" /> Copy
                                    </button>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {payoutTarget && (
        <SettleVendorDialog
          propertyId={propertyId === "all" ? payoutTarget.kitchen.property_id : propertyId}
          summary={payoutTarget}
          onClose={() => setPayoutTarget(null)}
          onSaved={() => {
            qc.invalidateQueries({ queryKey: ["vendor-settlements"] });
            qc.invalidateQueries({ queryKey: ["food-orders"] });
            qc.invalidateQueries({ queryKey: ["cash-tx"] });
            qc.invalidateQueries({ queryKey: ["finance-expenses"] });
            qc.invalidateQueries({ queryKey: ["finance-itr-report"] });
            qc.invalidateQueries({ queryKey: ["finance-gst-summary"] });
          }}
        />
      )}

      {cancelTarget && (
        <CancelFoodOrderModal
          order={cancelTarget}
          onClose={() => setCancelTarget(null)}
          onCancelled={() => {
            const cancelledOrder = cancelTarget;
            setCancelTarget(null);
            qc.invalidateQueries({ queryKey: ["food-orders"] });
            qc.invalidateQueries({ queryKey: ["kitchen-kots"] });
            qc.invalidateQueries({ queryKey: ["vendor-settlements"] });
            qc.invalidateQueries({ queryKey: ["bookings"] });
            qc.invalidateQueries({ queryKey: ["all-charge-totals"] });
            qc.invalidateQueries({ queryKey: ["food-order-detail", cancelledOrder.id] });
            if (cancelledOrder.booking_id) {
              qc.invalidateQueries({ queryKey: ["booking", cancelledOrder.booking_id] });
              qc.invalidateQueries({ queryKey: ["booking-charges", cancelledOrder.booking_id] });
              qc.invalidateQueries({ queryKey: ["booking-activities", cancelledOrder.booking_id] });
            }
          }}
        />
      )}

      {collectTarget && (
        <CollectDirectFoodPaymentModal
          order={collectTarget}
          onClose={() => setCollectTarget(null)}
          onCollected={() => {
            setCollectTarget(null);
            qc.invalidateQueries({ queryKey: ["food-orders"] });
            qc.invalidateQueries({ queryKey: ["cash-tx"] });
          }}
        />
      )}

      <ReceptionFoodOrderDialog
        open={newOrderOpen}
        onClose={() => setNewOrderOpen(false)}
        propertyId={propertyId}
      />
    </div>
  );
}

function CollectDirectFoodPaymentModal({
  order,
  onClose,
  onCollected,
}: {
  order: FoodOrderWithKots;
  onClose: () => void;
  onCollected: () => void;
}) {
  const [mode, setMode] = useState<"Cash" | "UPI" | "Card">("Cash");
  const [staffId, setStaffId] = useState("");
  const [reference, setReference] = useState("");
  const [notes, setNotes] = useState("");

  const activePropertyId = useActivePropertyId();
  const targetPropertyId = order.property_id ?? activePropertyId;
  const staffQ = useQuery({
    queryKey: ["cashbook-staff", targetPropertyId],
    queryFn: () => listOperationalStaffRosterFn({ data: { propertyId: targetPropertyId, activeOnly: true, availability: "cashbook" } }),
  });

  const mut = useMutation({
    mutationFn: async () => {
      const staff = (staffQ.data ?? []).find((s) => s.id === staffId);
      if (mode === "Cash" && !staff) throw new Error("Select a Cashbook staff member for Cash collections.");
      if (mode !== "Cash" && reference.trim().length < 2) {
        throw new Error(`Enter the ${mode} transaction reference.`);
      }
      return collectWalkInFoodOrderPayment({
        order,
        mode,
        staffId: staff?.id ?? null,
        staffName: staff?.name ?? "Front Desk",
        reference,
        notes,
      });
    },
    onSuccess: () => {
      toast.success(
        mode === "Cash"
          ? `Collected ${inr(order.total)} (Cash) into Cashbook under "Food Charges"`
          : `Recorded ${inr(order.total)} (${mode}) as direct food sale — cash drawer untouched`,
      );
      onCollected();
    },
    onError: (e: any) => toast.error(e?.message || "Failed to collect payment"),
  });

  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          mut.mutate();
        }}
        className="luxe-card rounded-xl w-full max-w-md p-5 space-y-3"
      >
        <div className="flex items-center justify-between">
          <div>
            <h3 className="font-display text-lg">Collect Walk-In Payment</h3>
            <p className="text-[11px] text-muted-foreground">
              #{order.order_reference} · {order.guest_name} · {inr(order.total)}
            </p>
          </div>
          <button type="button" onClick={onClose}><X className="h-4 w-4" /></button>
        </div>

        <div className="flex gap-1.5">
          {(["Cash", "UPI", "Card"] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setMode(m)}
              className={cn(
                "flex-1 rounded-md border py-2 text-xs font-medium",
                mode === m ? "bg-gold-soft border-gold text-gold" : "border-border bg-card text-muted-foreground",
              )}
            >
              {m}
            </button>
          ))}
        </div>

        {mode === "Cash" && (
          <label className="block space-y-1">
            <span className="text-[11px] uppercase tracking-wider text-muted-foreground">Collected By (Cashbook Staff) *</span>
            <select
              required
              value={staffId}
              onChange={(e) => setStaffId(e.target.value)}
              className="w-full rounded-md border border-border bg-input/60 px-3 py-2 text-sm"
            >
              <option value="">Select Cashbook staff…</option>
              {(staffQ.data ?? []).map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
          </label>
        )}

        {mode !== "Cash" && (
          <label className="block space-y-1">
            <span className="text-[11px] uppercase tracking-wider text-muted-foreground">UTR / Reference</span>
            <input
              value={reference}
              onChange={(e) => setReference(e.target.value)}
              placeholder="UPI transaction reference / last 4 digits"
              className="w-full rounded-md border border-border bg-input/60 px-3 py-2 text-sm"
            />
          </label>
        )}

        <label className="block space-y-1">
          <span className="text-[11px] uppercase tracking-wider text-muted-foreground">Notes</span>
          <input
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Optional collection note…"
            className="w-full rounded-md border border-border bg-input/60 px-3 py-2 text-xs"
          />
        </label>

        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="rounded-md border border-border px-3 py-1.5 text-xs">
            Cancel
          </button>
          <button
            type="submit"
            disabled={mut.isPending}
            className="inline-flex items-center gap-1.5 rounded-md gold-gradient px-4 py-1.5 text-xs font-semibold text-charcoal disabled:opacity-50"
          >
            {mut.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Record {inr(order.total)} ({mode})
          </button>
        </div>
      </form>
    </div>
  );
}

const CANCEL_PRESETS = [
  "Guest requested",
  "Kitchen unavailable",
  "Dish out of stock",
  "Duplicate order",
];

function CancelFoodOrderModal({
  order,
  onClose,
  onCancelled,
}: {
  order: FoodOrderWithKots;
  onClose: () => void;
  onCancelled: () => void;
}) {
  const [reason, setReason] = useState("");
  const runCancel = useServerFn(cancelFoodOrderFn);
  const mut = useMutation({
    mutationFn: () =>
      runCancel({
        data: {
          order_id: order.id,
          reason: reason.trim(),
        },
      }),
    onSuccess: () => {
      toast.success(
        order.folio_charge_id
          ? `Order #${order.order_reference} cancelled & room folio charge removed`
          : `Order #${order.order_reference} cancelled`,
      );
      onCancelled();
    },
    onError: (e: any) => toast.error(e?.message || "Could not cancel food order"),
  });

  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          mut.mutate();
        }}
        className="luxe-card rounded-xl w-full max-w-md p-5 space-y-3"
      >
        <div className="flex items-center justify-between">
          <div>
            <h3 className="font-display text-lg text-rose-400">Cancel Food Order</h3>
            <p className="text-[11px] text-muted-foreground">
              #{order.order_reference} · {order.guest_name} {order.room_number ? `· Room ${order.room_number}` : ""}
            </p>
          </div>
          <button type="button" onClick={onClose}><X className="h-4 w-4" /></button>
        </div>

        {order.folio_charge_id && (
          <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-300">
            This order is linked to the guest's folio ({inr(order.total)}). Cancelling will automatically delete the room folio charge and cancel all kitchen KOTs.
          </div>
        )}

        <div className="space-y-1.5">
          <div className="text-[11px] uppercase tracking-wider text-muted-foreground">Cancellation Reason *</div>
          <div className="flex flex-wrap gap-1.5">
            {CANCEL_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => setReason(preset)}
                className={cn(
                  "rounded-full border px-2.5 py-1 text-[11px]",
                  reason === preset
                    ? "border-gold/60 bg-gold-soft text-gold"
                    : "border-border bg-card text-muted-foreground hover:text-foreground",
                )}
              >
                {preset}
              </button>
            ))}
          </div>
          <textarea
            required
            rows={2}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Enter reason for cancellation…"
            className="w-full rounded-md border border-border bg-input/60 px-3 py-2 text-xs"
          />
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="rounded-md border border-border px-3 py-1.5 text-xs">
            Keep Order
          </button>
          <button
            type="submit"
            disabled={mut.isPending || reason.trim().length < 2}
            className="inline-flex items-center gap-1.5 rounded-md bg-rose-600 px-4 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
          >
            {mut.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Confirm Cancel & Rollback
          </button>
        </div>
      </form>
    </div>
  );
}
