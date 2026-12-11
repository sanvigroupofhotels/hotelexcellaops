import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  CheckCircle2,
  ChefHat,
  Loader2,
  Receipt,
  Search,
  UtensilsCrossed,
} from "lucide-react";
import { Topbar } from "@/components/topbar";
import { FoodOrderNotificationActions } from "@/components/food-order-notification-actions";
import { useActivePropertyId } from "@/context/property-context";
import { FOOD_SAC_CODE } from "@/lib/food-ordering-core";
import { listFoodOrders, type FoodOrderWithKots } from "@/lib/food-ordering-api";
import { getPropertyDisplayName } from "@/lib/property-domain";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/operations/food-orders")({
  component: FoodOrdersOperationsPage,
});

function inr(n: number) {
  return `₹${Math.round(Number(n) || 0).toLocaleString("en-IN")}`;
}

function FoodOrdersOperationsPage() {
  const propertyId = useActivePropertyId();
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"all" | "unposted" | "posted">("all");

  const ordersQ = useQuery({
    queryKey: ["food-orders", propertyId],
    queryFn: () => listFoodOrders(propertyId),
    refetchInterval: 30_000,
  });

  const orders = (ordersQ.data ?? []) as FoodOrderWithKots[];

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return orders.filter((o) => {
      if (filter === "unposted" && o.folio_charge_id) return false;
      if (filter === "posted" && !o.folio_charge_id) return false;
      if (q) {
        const hay = `${o.order_reference} ${o.guest_name} ${o.room_number ?? ""} ${o.phone}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [orders, filter, search]);

  const metrics = useMemo(() => {
    const totalRevenue = orders.reduce((s, o) => s + Number(o.total || 0), 0);
    const unpostedCount = orders.filter((o) => !o.folio_charge_id).length;
    const totalVendor = orders.reduce(
      (s, o) => s + o.kots.reduce((ks, k) => ks + Number(k.vendor_total || 0), 0),
      0,
    );
    const totalHotelSubtotal = orders.reduce((s, o) => s + Number(o.subtotal || 0), 0);
    return {
      totalOrders: orders.length,
      unpostedCount,
      totalRevenue,
      netMargin: Math.round(totalHotelSubtotal - totalVendor),
    };
  }, [orders]);

  return (
    <div className="min-h-screen pb-14">
      <Topbar
        title="Food Orders"
        subtitle="Multi-Kitchen Dispatch, Vendor Costing & Room Folio Posting"
      />

      <div className="max-w-7xl mx-auto px-4 md:px-6 pt-5 space-y-5">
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
              Orders placed from Room QR cards or the Guest Portal appear here automatically.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {filtered.map((o) => {
              const propName = getPropertyDisplayName(o.property_id);
              const vendorSum = o.kots.reduce((s, k) => s + Number(k.vendor_total || 0), 0);
              const hotelProfit = Math.round(Number(o.subtotal || 0) - vendorSum);

              return (
                <div key={o.id} className="luxe-card rounded-xl p-4 sm:p-5 space-y-3">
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

                  {/* Per-Kitchen Split KOT Cards */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-border/60">
                    {o.kots.map((k) => (
                      <div key={k.id} className="rounded-lg border border-border bg-background/40 p-3 space-y-2 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 font-medium">
                            <ChefHat className="h-3.5 w-3.5 text-gold" />
                            <span>{k.kitchen?.name || "Kitchen"}</span>
                            <span className="font-mono text-[10px] text-muted-foreground">({k.kot_reference})</span>
                          </div>
                          <span className="rounded-full border border-border px-2 py-0.5 text-[10px] capitalize">
                            {k.status.replace(/_/g, " ")}
                          </span>
                        </div>
                        <div className="space-y-1 text-[11px] text-muted-foreground">
                          {k.items.map((it) => (
                            <div key={it.id} className="flex justify-between gap-2">
                              <span>{it.quantity}× {it.item_name}</span>
                              <span>{inr(it.guest_line_total)}</span>
                            </div>
                          ))}
                        </div>
                        {k.sent_by_name && (
                          <div className="text-[10px] text-emerald-400 flex items-center gap-1">
                            <CheckCircle2 className="h-3 w-3" /> Sent by {k.sent_by_name}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>

                  {/* Action Bar */}
                  <div className="pt-1 flex flex-wrap items-center justify-between gap-2">
                    <FoodOrderNotificationActions orderId={o.id} propertyId={o.property_id} />
                    {o.folio_charge_id && (
                      <span className="inline-flex items-center gap-1 text-[11px] text-emerald-400">
                        <Receipt className="h-3.5 w-3.5" /> Billed to room folio
                      </span>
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
