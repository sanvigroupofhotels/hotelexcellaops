import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChefHat, CheckCircle2, MessageCircle, Receipt, Send, Loader2, Search, ArrowRightLeft, Unlink } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { useUserRole } from "@/hooks/use-role";
import { getPropertyDisplayName } from "@/lib/property-domain";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  buildGuestOrderStatusWhatsAppLink,
  buildGuestOrderStatusWhatsAppMessage,
  buildKitchenGroupWhatsAppUrl,
  buildKitchenKotMessage,
  buildKitchenKotWhatsAppLink,
} from "@/lib/food-ordering-core";
import { listKitchenWaGroupUrls } from "@/lib/app-settings-api";
import {
  detachFoodOrderFolio,
  getFoodOrderWithKots,
  markKotGuestNotified,
  markKotSentToKitchen,
  postFoodOrderToFolio,
  transferFoodOrderFolio,
} from "@/lib/food-ordering-api";
import { cn } from "@/lib/utils";

export type FolioLinkBookingOption = {
  key: string;
  id: string;
  item_id: string | null;
  booking_reference: string;
  guest_name: string;
  status: string;
  room_number: string | null;
};

const EXCLUDED_FOLIO_ITEM_STATUSES = new Set([
  "Removed",
  "Cancelled",
  "No-Show",
  "Checked-Out",
  "Stay Completed",
]);

/**
 * Expand active Checked-In / Confirmed bookings into one selectable option per
 * assigned room (for multi-room stays, all rooms are listed so staff can link
 * a food order to the exact ordering room's folio).
 */
export function buildFolioLinkRoomOptions(
  bkRows: ReadonlyArray<any>,
  itemRows: ReadonlyArray<any>,
  assignmentRows: ReadonlyArray<any>,
  roomRows: ReadonlyArray<any>,
): FolioLinkBookingOption[] {
  const roomById = new Map<string, string>(
    roomRows.map((r) => [r.id, String(r.room_number)]),
  );
  const openAssignmentRoomByItem = new Map<string, string>();
  const openAssignmentRoomsByBooking = new Map<string, Array<{ itemId: string; roomId: string }>>();

  for (const a of assignmentRows) {
    if (!a?.room_id || a.ended_reason) continue;
    if (a.item_id) openAssignmentRoomByItem.set(a.item_id, a.room_id);
    const list = openAssignmentRoomsByBooking.get(a.booking_id) ?? [];
    list.push({ itemId: a.item_id ?? a.id, roomId: a.room_id });
    openAssignmentRoomsByBooking.set(a.booking_id, list);
  }

  const roomsByBooking = new Map<string, Array<{ itemId: string; roomNumber: string }>>();
  for (const it of itemRows) {
    if (!it?.booking_id) continue;
    if (EXCLUDED_FOLIO_ITEM_STATUSES.has(String(it.item_status ?? ""))) continue;
    const roomId = openAssignmentRoomByItem.get(it.id) ?? it.assigned_room_id;
    const roomNumber = roomId ? roomById.get(roomId) : undefined;
    if (!roomNumber) continue;
    const arr = roomsByBooking.get(it.booking_id) ?? [];
    if (!arr.some((x) => x.itemId === it.id)) {
      arr.push({ itemId: it.id, roomNumber });
      roomsByBooking.set(it.booking_id, arr);
    }
  }

  for (const [bookingId, pairs] of openAssignmentRoomsByBooking.entries()) {
    const arr = roomsByBooking.get(bookingId) ?? [];
    for (const pair of pairs) {
      const roomNumber = roomById.get(pair.roomId);
      if (!roomNumber) continue;
      if (!arr.some((x) => x.roomNumber === roomNumber)) {
        arr.push({ itemId: pair.itemId, roomNumber });
      }
    }
    roomsByBooking.set(bookingId, arr);
  }

  const out: FolioLinkBookingOption[] = [];
  for (const b of bkRows) {
    const ref = b.booking_reference ?? String(b.id).slice(0, 8);
    const guestName = b.guest_name ?? "Guest";
    const assigned = (roomsByBooking.get(b.id) ?? []).sort((a, c) =>
      a.roomNumber.localeCompare(c.roomNumber, undefined, { numeric: true }),
    );
    if (assigned.length === 0) {
      out.push({
        key: `${b.id}:unassigned`,
        id: b.id,
        item_id: null,
        booking_reference: ref,
        guest_name: guestName,
        status: b.status,
        room_number: null,
      });
    } else {
      for (const r of assigned) {
        out.push({
          key: `${b.id}:${r.itemId}`,
          id: b.id,
          item_id: r.itemId,
          booking_reference: ref,
          guest_name: guestName,
          status: b.status,
          room_number: r.roomNumber,
        });
      }
    }
  }
  return out;
}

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
  const [linkDialogOpen, setLinkDialogOpen] = useState(false);
  const [linkDialogMode, setLinkDialogMode] = useState<"link" | "transfer">("link");
  const [bookingFilter, setBookingFilter] = useState("");
  const [selectedOptionKey, setSelectedOptionKey] = useState("");

  const orderQ = useQuery({
    queryKey: ["food-order-detail", orderId],
    queryFn: () => getFoodOrderWithKots(orderId),
    enabled: !!orderId && !isKitchen,
    staleTime: 20_000,
  });
  const kotKitchenIds = useMemo(
    () => Array.from(new Set((orderQ.data?.kots ?? []).map((k) => k.kitchen_id).filter(Boolean))),
    [orderQ.data?.kots],
  );
  const kitchenGroupQ = useQuery({
    queryKey: ["kitchen-wa-group-urls", kotKitchenIds.join(",")],
    queryFn: () => listKitchenWaGroupUrls(kotKitchenIds),
    enabled: !isKitchen && kotKitchenIds.length > 0,
    staleTime: 60_000,
  });
  const kitchenWaGroupUrls = kitchenGroupQ.data ?? {};

  const activeBookingsQ = useQuery({
    queryKey: ["food-order-active-bookings", orderQ.data?.property_id ?? propertyId],
    enabled: linkDialogOpen && !isKitchen,
    queryFn: async (): Promise<FolioLinkBookingOption[]> => {
      const pid = orderQ.data?.property_id || propertyId || "hotel-excella";
      const [{ data: bkRows }, { data: roomRows }] = await Promise.all([
        supabase
          .from("bookings" as any)
          .select("id,booking_reference,guest_name,status")
          .eq("property_id", pid)
          .in("status", ["Checked-In", "Confirmed"])
          .is("deleted_at", null)
          .order("check_in", { ascending: false })
          .limit(50),
        supabase.from("rooms" as any).select("id,room_number").eq("property_id", pid),
      ]);
      const bookings = (bkRows ?? []) as any[];
      const bookingIds = bookings.map((b) => b.id);
      if (bookingIds.length === 0) return [];
      const [{ data: itemRows }, { data: assignmentRows }] = await Promise.all([
        supabase
          .from("booking_items" as any)
          .select("id,booking_id,assigned_room_id,item_status")
          .in("booking_id", bookingIds),
        supabase
          .from("booking_room_assignments" as any)
          .select("id,booking_id,item_id,room_id,ended_reason")
          .in("booking_id", bookingIds)
          .is("ended_reason", null),
      ]);
      return buildFolioLinkRoomOptions(
        bookings,
        (itemRows ?? []) as any[],
        (assignmentRows ?? []) as any[],
        (roomRows ?? []) as any[],
      );
    },
  });

  const filteredBookings = useMemo(() => {
    const q = bookingFilter.trim().toLowerCase();
    const list = activeBookingsQ.data ?? [];
    if (!q) return list;
    return list.filter((b) =>
      `${b.room_number ?? ""} ${b.guest_name} ${b.booking_reference} ${b.status}`.toLowerCase().includes(q),
    );
  }, [activeBookingsQ.data, bookingFilter]);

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
      const msg = buildKitchenKotMessage({
        hotelName,
        kitchenName,
        kitchenType,
        kotReference: kot.kot_reference,
        orderReference: order.order_reference,
        roomNumber: order.room_number,
        guestName: order.guest_name,
        guestPhone: order.phone,
        orderTime: new Date(order.created_at).toLocaleTimeString("en-IN", {
          hour: "2-digit",
          minute: "2-digit",
        }),
        notes: order.notes,
        items: kot.items.map((it) => ({
          quantity: it.quantity,
          item_name: it.item_name,
          vendor_line_total: it.vendor_line_total,
          notes: it.notes,
        })),
        vendorTotal: kot.vendor_total,
      });
      const kGroupUrl = kitchenWaGroupUrls[kot.kitchen_id] || "";
      if (kGroupUrl) {
        await navigator.clipboard?.writeText(msg).catch(() => {});
        window.open(kGroupUrl, "_blank", "noopener,noreferrer");
        toast.success(`Copied KOT ${kot.kot_reference} — paste & send in Kitchen Group`);
      } else {
        window.open(buildKitchenGroupWhatsAppUrl(msg), "_blank", "noopener,noreferrer");
        toast.success(`Dispatched KOT ${kot.kot_reference} — select Kitchen Group in WhatsApp`);
      }
    } catch (err: any) {
      toast.error(err?.message || "Could not dispatch KOT");
    } finally {
      setBusyKotId(null);
    }
  }

  async function handlePostFolio(e: React.MouseEvent, selectedOpt?: FolioLinkBookingOption | null) {
    e.preventDefault();
    e.stopPropagation();
    const targetBooking = selectedOpt?.id || order.booking_id;
    if (!targetBooking) {
      setLinkDialogMode("link");
      setBookingFilter(order.room_number ?? "");
      setSelectedOptionKey("");
      setLinkDialogOpen(true);
      return;
    }
    setPostingFolio(true);
    try {
      if (linkDialogOpen && linkDialogMode === "transfer") {
        await transferFoodOrderFolio({
          orderId: order.id,
          newBookingId: targetBooking,
          newItemId: selectedOpt?.item_id ?? null,
          newRoomNumber: selectedOpt?.room_number ?? null,
          transferredBy: actorName,
        });
        toast.success(`Transferred #${order.order_reference} (₹${Math.round(order.total)}) to new folio`);
      } else {
        await postFoodOrderToFolio({
          orderId: order.id,
          bookingId: targetBooking,
          itemId: selectedOpt?.item_id ?? null,
          roomNumber: selectedOpt?.room_number ?? null,
          addedBy: actorName,
        });
        toast.success(`Posted #${order.order_reference} (₹${Math.round(order.total)}) to room folio`);
      }
      setLinkDialogOpen(false);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["food-order-detail", orderId] }),
        qc.invalidateQueries({ queryKey: ["food-orders"] }),
        qc.invalidateQueries({ queryKey: ["booking-charges"] }),
        qc.invalidateQueries({ queryKey: ["booking"] }),
        qc.invalidateQueries({ queryKey: ["bookings"] }),
        qc.invalidateQueries({ queryKey: ["booking-activities"] }),
        qc.invalidateQueries({ queryKey: ["all-charge-totals"] }),
      ]);
    } catch (err: any) {
      toast.error(err?.message || "Could not post order to room folio");
    } finally {
      setPostingFolio(false);
    }
  }

  async function handleDetachFolio(e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    setPostingFolio(true);
    try {
      await detachFoodOrderFolio({ orderId: order.id, detachedBy: actorName });
      setLinkDialogOpen(false);
      toast.success(`Detached #${order.order_reference} from folio (marked Unbilled)`);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["food-order-detail", orderId] }),
        qc.invalidateQueries({ queryKey: ["food-orders"] }),
        qc.invalidateQueries({ queryKey: ["booking-charges"] }),
        qc.invalidateQueries({ queryKey: ["booking"] }),
        qc.invalidateQueries({ queryKey: ["bookings"] }),
        qc.invalidateQueries({ queryKey: ["booking-activities"] }),
        qc.invalidateQueries({ queryKey: ["all-charge-totals"] }),
      ]);
    } catch (err: any) {
      toast.error(err?.message || "Could not detach from folio");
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
          <>
            <span className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-1 text-[10px] font-medium text-emerald-400">
              <CheckCircle2 className="h-3 w-3" /> Posted to Folio
            </span>
            <button
              type="button"
              disabled={postingFolio}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setLinkDialogMode("transfer");
                setBookingFilter("");
                setSelectedOptionKey("");
                setLinkDialogOpen(true);
              }}
              className="inline-flex items-center gap-1 rounded border border-border bg-card px-2 py-1 text-[10px] font-medium text-foreground hover:border-gold/50 hover:text-gold disabled:opacity-50"
            >
              <ArrowRightLeft className="h-3 w-3 text-gold" /> Transfer / Reassign Folio
            </button>
          </>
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

      {/* Clean Searchable Folio Link Dialog */}
      <Dialog open={linkDialogOpen} onOpenChange={(o) => { if (!o) setLinkDialogOpen(false); }}>
        <DialogContent
          className="max-w-md max-h-[88vh] overflow-y-auto"
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
        >
          <DialogHeader>
            <DialogTitle className="font-display text-base">
              {linkDialogMode === "transfer" ? `Transfer / Reassign Folio #${order.order_reference}` : `Link Food Order #${order.order_reference}`} (₹{Math.round(order.total)})
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-3 text-xs">
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                value={bookingFilter}
                onChange={(e) => setBookingFilter(e.target.value)}
                placeholder="Search Room #, Guest Name, or Booking Ref…"
                className="w-full rounded-md border border-border bg-input/60 pl-8 pr-3 py-2 text-xs"
              />
            </div>

            <div className="max-h-60 overflow-y-auto rounded-lg border border-border divide-y divide-border/50">
              {activeBookingsQ.isLoading ? (
                <div className="p-6 flex justify-center">
                  <Loader2 className="h-4 w-4 animate-spin text-gold" />
                </div>
              ) : filteredBookings.length === 0 ? (
                <div className="p-6 text-center text-muted-foreground">No matching Checked-In or Confirmed stays found.</div>
              ) : (
                filteredBookings.map((b) => {
                  const selected = selectedOptionKey === b.key;
                  return (
                    <button
                      key={b.key}
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedOptionKey(b.key);
                      }}
                      className={cn(
                        "w-full text-left px-3 py-2.5 flex items-center justify-between gap-2 transition",
                        selected ? "bg-gold-soft/40 text-gold" : "hover:bg-muted/30",
                      )}
                    >
                      <span>
                        <b>{b.room_number ? `Room ${b.room_number}` : "Unassigned"}</b> · {b.guest_name} · {b.status} ·{" "}
                        <span className="font-mono text-[11px]">{b.booking_reference}</span>
                      </span>
                      {selected && <CheckCircle2 className="h-4 w-4 shrink-0 text-gold" />}
                    </button>
                  );
                })
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              {(order.folio_charge_id || order.booking_id) ? (
                <button
                  type="button"
                  disabled={postingFolio}
                  onClick={handleDetachFolio}
                  className="inline-flex items-center gap-1.5 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive hover:bg-destructive/20 disabled:opacity-50"
                >
                  <Unlink className="h-3.5 w-3.5" /> Detach from Folio (Mark Unbilled)
                </button>
              ) : <span />}
              <div className="flex items-center gap-2 ml-auto">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setLinkDialogOpen(false);
                  }}
                  className="rounded-md border border-border bg-card px-3 py-2 text-xs"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!selectedOptionKey || postingFolio}
                  onClick={(e) => {
                    const opt = (activeBookingsQ.data ?? []).find((x) => x.key === selectedOptionKey);
                    if (opt) void handlePostFolio(e, opt);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-md gold-gradient px-3.5 py-2 text-xs font-semibold text-charcoal disabled:opacity-50"
                >
                  {postingFolio && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {linkDialogMode === "transfer" ? `Transfer ₹${Math.round(order.total)} to Selected Folio` : `Link & Post ₹${Math.round(order.total)} to Folio`}
                </button>
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
