import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChefHat, CheckCircle2, MessageCircle, Receipt, Send, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { useUserRole } from "@/hooks/use-role";
import { getPropertyDisplayName } from "@/lib/property-domain";
import {
  buildGuestOrderStatusWhatsAppLink,
  buildGuestOrderStatusWhatsAppMessage,
  buildKitchenKotMessage,
  buildKitchenWhatsAppLink,
} from "@/lib/food-ordering-core";
import {
  getFoodOrderWithKots,
  markKotGuestNotified,
  markKotSentToKitchen,
  postFoodOrderToFolio,
} from "@/lib/food-ordering-api";

export function FoodOrderNotificationActions({
  orderId,
  propertyId,
  compact = false,
}: {
  orderId: string;
  propertyId?: string | null;
  compact?: boolean;
}) {
  const qc = useQueryClient();
  const { user } = useAuth();
  const { isKitchen } = useUserRole();
  const [busyKotId, setBusyKotId] = useState<string | null>(null);
  const [postingFolio, setPostingFolio] = useState(false);
  const [pickingBooking, setPickingBooking] = useState(false);
  const [selectedBookingId, setSelectedBookingId] = useState("");

  const orderQ = useQuery({
    queryKey: ["food-order-detail", orderId],
    queryFn: () => getFoodOrderWithKots(orderId),
    enabled: !!orderId && !isKitchen,
    staleTime: 20_000,
  });

  const activeBookingsQ = useQuery({
    queryKey: ["food-order-active-bookings", orderQ.data?.property_id ?? propertyId],
    enabled: pickingBooking && !isKitchen,
    queryFn: async () => {
      const pid = orderQ.data?.property_id || propertyId || "hotel-excella";
      const { data } = await supabase
        .from("bookings" as any)
        .select("id,booking_reference,guest_name,status")
        .eq("property_id", pid)
        .in("status", ["Checked-In", "Confirmed"])
        .is("deleted_at", null)
        .order("check_in", { ascending: false })
        .limit(40);
      return (data ?? []) as unknown as Array<{
        id: string;
        booking_reference: string;
        guest_name: string;
        status: string;
      }>;
    },
  });

  if (isKitchen || !orderQ.data) return null;
  const order = orderQ.data;
  const actorName =
    (user?.user_metadata?.display_name as string) ||
    user?.email?.split("@")[0] ||
    "Staff";
  const hotelName = getPropertyDisplayName(order.property_id);

  async function handleSendKot(e: React.MouseEvent, kotId: string) {
    e.preventDefault();
    e.stopPropagation();
    const kot = order.kots.find((k) => k.id === kotId);
    if (!kot) return;
    setBusyKotId(kotId);
    try {
      const kitchenName = kot.kitchen?.name || "Kitchen";
      const kitchenPhone = kot.kitchen?.whatsapp_phone?.trim() || "";
      const kitchenType = kot.kitchen?.kitchen_type || "in_house";
      await markKotSentToKitchen(kot.id, actorName);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["food-order-detail", orderId] }),
        qc.invalidateQueries({ queryKey: ["food-orders"] }),
        qc.invalidateQueries({ queryKey: ["kitchen-kots"] }),
      ]);
      if (kitchenPhone) {
        const msg = buildKitchenKotMessage({
          hotelName,
          kitchenName,
          kitchenType,
          kotReference: kot.kot_reference,
          orderReference: order.order_reference,
          roomNumber: order.room_number,
          guestName: order.guest_name,
          notes: order.notes,
          items: kot.items.map((it) => ({
            quantity: it.quantity,
            item_name: it.item_name,
            vendor_line_total: it.vendor_line_total,
            notes: it.notes,
          })),
          vendorTotal: kot.vendor_total,
        });
        window.open(buildKitchenWhatsAppLink(kitchenPhone, msg), "_blank", "noopener,noreferrer");
        toast.success(`Dispatched KOT ${kot.kot_reference} to ${kitchenName}`);
      } else {
        toast.success(`Marked KOT ${kot.kot_reference} sent (${kitchenName} has no WhatsApp number configured)`);
      }
    } catch (err: any) {
      toast.error(err?.message || "Could not dispatch KOT");
    } finally {
      setBusyKotId(null);
    }
  }

  async function handlePostFolio(e: React.MouseEvent, bookingIdOverride?: string) {
    e.preventDefault();
    e.stopPropagation();
    const targetBooking = bookingIdOverride || order.booking_id;
    if (!targetBooking) {
      setPickingBooking((v) => !v);
      return;
    }
    setPostingFolio(true);
    try {
      await postFoodOrderToFolio({
        orderId: order.id,
        bookingId: targetBooking,
        addedBy: actorName,
      });
      setPickingBooking(false);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["food-order-detail", orderId] }),
        qc.invalidateQueries({ queryKey: ["food-orders"] }),
        qc.invalidateQueries({ queryKey: ["bookings"] }),
      ]);
      toast.success(`Posted #${order.order_reference} (₹${Math.round(order.total)}) to room folio`);
    } catch (err: any) {
      toast.error(err?.message || "Could not post order to room folio");
    } finally {
      setPostingFolio(false);
    }
  }

  async function handleNotifyGuestStatus(e: React.MouseEvent, kotId: string) {
    e.preventDefault();
    e.stopPropagation();
    const kot = order.kots.find((k) => k.id === kotId);
    if (!kot || !order.phone) return;
    const stage: "preparing" | "ready" = kot.status === "ready" ? "ready" : "preparing";
    const summary = kot.items.map((it) => `${it.quantity}× ${it.item_name}`).slice(0, 5).join(", ");
    const msg = buildGuestOrderStatusWhatsAppMessage({
      hotelName,
      orderReference: order.order_reference,
      roomNumber: order.room_number,
      guestName: order.guest_name,
      status: stage,
      itemSummary: summary,
    });
    const url = buildGuestOrderStatusWhatsAppLink(order.phone, msg);
    if (!url) {
      toast.error("Guest mobile number is missing or invalid.");
      return;
    }
    try {
      await markKotGuestNotified(kot.id, stage);
      qc.invalidateQueries({ queryKey: ["food-order-detail", orderId] });
      qc.invalidateQueries({ queryKey: ["food-orders"] });
    } catch {
      // non-fatal timestamp error
    }
    window.open(url, "_blank", "noopener,noreferrer");
    toast.success(`Opened guest WhatsApp ${stage === "ready" ? "delivery" : "preparing"} update`);
  }

  return (
    <div
      className={compact ? "mt-2 space-y-1.5" : "mt-2.5 space-y-2"}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        {order.kots.map((kot) => {
          const alreadySent = Boolean(kot.sent_to_kitchen_at);
          const kName = kot.kitchen?.name || "Kitchen";
          return (
            <button
              key={kot.id}
              type="button"
              disabled={busyKotId === kot.id}
              onClick={(e) => handleSendKot(e, kot.id)}
              className={
                alreadySent
                  ? "inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-1 text-[10px] font-medium text-emerald-400 hover:bg-emerald-500/20 disabled:opacity-50"
                  : "inline-flex items-center gap-1 rounded border border-gold/50 bg-gold-soft px-2 py-1 text-[10px] font-medium text-gold hover:bg-gold/20 disabled:opacity-50"
              }
              title={
                alreadySent
                  ? `Already dispatched${kot.sent_by_name ? ` by ${kot.sent_by_name}` : ""} — click to resend`
                  : `Send KOT to ${kName} via WhatsApp`
              }
            >
              {busyKotId === kot.id ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : alreadySent ? (
                <Send className="h-3 w-3" />
              ) : (
                <ChefHat className="h-3 w-3" />
              )}
              {alreadySent
                ? `Resend${order.kots.length > 1 ? ` · ${kName}` : ""}`
                : `Send to Kitchen${order.kots.length > 1 ? ` · ${kName}` : ""}`}
            </button>
          );
        })}

        {order.folio_charge_id ? (
          <span className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-1 text-[10px] font-medium text-emerald-400">
            <CheckCircle2 className="h-3 w-3" /> Posted to Folio
          </span>
        ) : (
          <button
            type="button"
            disabled={postingFolio}
            onClick={(e) => handlePostFolio(e)}
            className="inline-flex items-center gap-1 rounded border border-border bg-card px-2 py-1 text-[10px] font-medium text-foreground hover:border-gold/50 hover:text-gold disabled:opacity-50"
          >
            {postingFolio ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Receipt className="h-3 w-3 text-gold" />
            )}
            {order.booking_id ? "Post to Room Folio" : "Link to Room Folio"}
          </button>
        )}

        {order.phone &&
          order.kots
            .filter((k) => k.status === "preparing" || k.status === "ready")
            .map((kot) => {
              const stageReady = kot.status === "ready";
              const notified = stageReady ? kot.guest_notified_ready_at : kot.guest_notified_preparing_at;
              return (
                <button
                  key={`wa-${kot.id}`}
                  type="button"
                  onClick={(e) => handleNotifyGuestStatus(e, kot.id)}
                  className={
                    notified
                      ? "inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-1 text-[10px] font-medium text-emerald-400 hover:bg-emerald-500/20"
                      : "inline-flex items-center gap-1 rounded border border-gold/40 bg-card px-2 py-1 text-[10px] font-medium text-gold hover:bg-gold-soft"
                  }
                >
                  <MessageCircle className="h-3 w-3" />
                  {notified
                    ? `Guest Notified (${stageReady ? "Delivery" : "Prep"})`
                    : stageReady
                      ? "Notify Guest (Out for Delivery)"
                      : "Notify Guest (Preparing)"}
                </button>
              );
            })}
      </div>

      {pickingBooking && !order.folio_charge_id && (
        <div className="flex items-center gap-1.5 rounded-md border border-border bg-card/80 p-1.5">
          <select
            value={selectedBookingId}
            onChange={(e) => setSelectedBookingId(e.target.value)}
            className="flex-1 bg-input/60 border border-border rounded px-2 py-1 text-[11px]"
          >
            <option value="">Select checked-in / confirmed booking…</option>
            {(activeBookingsQ.data ?? []).map((b) => (
              <option key={b.id} value={b.id}>
                {b.booking_reference} · {b.guest_name} ({b.status})
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={!selectedBookingId || postingFolio}
            onClick={(e) => handlePostFolio(e, selectedBookingId)}
            className="rounded bg-gold-soft border border-gold/40 px-2 py-1 text-[10px] font-medium text-gold disabled:opacity-40"
          >
            Post
          </button>
        </div>
      )}
    </div>
  );
}
