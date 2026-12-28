import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  CheckCircle2,
  ChefHat,
  Copy,
  Loader2,
  MessageCircle,
  Minus,
  Plus,
  Search,
  Send,
  UtensilsCrossed,
} from "lucide-react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { supabase } from "@/integrations/supabase/client";
import { resolveConcretePropertyId, useActivePropertyId } from "@/context/property-context";
import { getPropertyDisplayName } from "@/lib/property-domain";
import {
  buildKitchenKotMessage,
  buildKitchenKotWhatsAppLink,
  buildStaffGroupOrderSummaryMessage,
  buildStaffGroupWhatsAppUrl,
  computeGuestFoodTotals,
  DEFAULT_FOOD_GST_PERCENT,
  FOOD_SAC_CODE,
  type FoodOrderItemRow,
  type FoodOrderKotRow,
  type FoodOrderRow,
  type KitchenRow,
  type MenuItemRow,
} from "@/lib/food-ordering-core";
import { listKitchens, listMenuItems, markKotSentToKitchen } from "@/lib/food-ordering-api";
import { createPublicFoodOrderFn } from "@/lib/food-ordering.functions";
import { refreshAfterBookingMutation } from "@/lib/booking-pricing-sync";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/utils";

type AssignedRoomSlot = {
  itemId: string;
  roomNumber: string;
};

type CheckedInBookingOption = {
  id: string;
  booking_reference: string;
  guest_name: string;
  phone: string;
  room_number: string | null;
  rooms: AssignedRoomSlot[];
  status: string;
};

type CreatedReceptionOrderState = {
  order: FoodOrderRow;
  kots: FoodOrderKotRow[];
  itemsByKot: Record<string, FoodOrderItemRow[]>;
};

const inr = (n: number) => `₹${Math.round(Number(n) || 0).toLocaleString("en-IN")}`;

export function buildReceptionFoodBookingOptions(
  bkRows: ReadonlyArray<any>,
  itemRows: ReadonlyArray<any>,
  assignmentRows: ReadonlyArray<any>,
  roomRows: ReadonlyArray<any>,
): CheckedInBookingOption[] {
  const roomById = new Map<string, string>(
    roomRows.map((r) => [r.id, String(r.room_number)]),
  );
  const excludedItemStatuses = new Set([
    "Removed",
    "Cancelled",
    "No-Show",
    "Checked-Out",
    "Stay Completed",
  ]);
  const openAssignmentRoomByItem = new Map<string, string>();
  const openAssignmentRoomsByBooking = new Map<string, Array<{ itemId: string; roomId: string }>>();
  for (const a of assignmentRows) {
    if (!a?.room_id || a.ended_reason) continue;
    if (a.item_id) openAssignmentRoomByItem.set(a.item_id, a.room_id);
    const list = openAssignmentRoomsByBooking.get(a.booking_id) ?? [];
    list.push({ itemId: a.item_id ?? a.id, roomId: a.room_id });
    openAssignmentRoomsByBooking.set(a.booking_id, list);
  }

  const roomsByBooking = new Map<string, AssignedRoomSlot[]>();
  for (const it of itemRows) {
    if (it.item_status && excludedItemStatuses.has(String(it.item_status))) continue;
    const resolvedRoomId = it.assigned_room_id || openAssignmentRoomByItem.get(it.id);
    if (!resolvedRoomId) continue;
    const rn = roomById.get(resolvedRoomId);
    if (!rn) continue;
    const list = roomsByBooking.get(it.booking_id) ?? [];
    if (!list.some((x) => x.itemId === it.id)) {
      list.push({ itemId: it.id, roomNumber: rn });
      roomsByBooking.set(it.booking_id, list);
    }
  }

  // Fallback for bookings that have open room assignments without item-level assigned_room_id
  for (const [bookingId, assigns] of openAssignmentRoomsByBooking) {
    const list = roomsByBooking.get(bookingId) ?? [];
    for (const a of assigns) {
      const rn = roomById.get(a.roomId);
      if (!rn) continue;
      if (!list.some((x) => x.roomNumber === rn)) {
        list.push({ itemId: a.itemId, roomNumber: rn });
      }
    }
    if (list.length > 0) roomsByBooking.set(bookingId, list);
  }

  return bkRows.map((b) => {
    const rooms = roomsByBooking.get(b.id) ?? [];
    return {
      id: b.id,
      booking_reference: b.booking_reference ?? b.id.slice(0, 8),
      guest_name: b.guest_name ?? "Guest",
      phone: b.phone ?? "",
      room_number: rooms[0]?.roomNumber ?? null,
      rooms,
      status: b.status,
    };
  });
}

export function ReceptionFoodOrderDialog({
  open,
  onClose,
  propertyId: propOverride,
  defaultBookingId,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  propertyId?: string | null;
  defaultBookingId?: string | null;
  onCreated?: () => void;
}) {
  const qc = useQueryClient();
  const { user } = useAuth();
  const ctxPropId = useActivePropertyId();
  const propertyId = resolveConcretePropertyId(propOverride ?? ctxPropId);
  const hotelName = getPropertyDisplayName(propertyId);
  const submitOrder = useServerFn(createPublicFoodOrderFn);

  const [isWalkIn, setIsWalkIn] = useState(false);
  const [bookingSearch, setBookingSearch] = useState("");
  const [selectedBookingId, setSelectedBookingId] = useState(defaultBookingId ?? "");
  const [guestName, setGuestName] = useState("");
  const [phone, setPhone] = useState("");
  const [roomNumber, setRoomNumber] = useState("");
  const [selectedItemId, setSelectedItemId] = useState<string>("");
  const [dishSearch, setDishSearch] = useState("");
  const [notes, setNotes] = useState("");
  const [cart, setCart] = useState<Record<string, { item: MenuItemRow; qty: number; notes?: string }>>({});
  const [submitting, setSubmitting] = useState(false);
  const [createdResult, setCreatedResult] = useState<CreatedReceptionOrderState | null>(null);

  const kitchensQ = useQuery({
    queryKey: ["kitchens", propertyId],
    queryFn: () => listKitchens(propertyId),
    enabled: open,
  });

  const menuQ = useQuery({
    queryKey: ["menu-items", propertyId, "all-approved"],
    queryFn: () => listMenuItems({ propertyId }),
    enabled: open,
  });

  const bookingsQ = useQuery({
    queryKey: ["reception-food-bookings", propertyId],
    enabled: open,
    queryFn: async (): Promise<CheckedInBookingOption[]> => {
      const todayYmd = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
      const [{ data: checkedInRows }, { data: arrivalRows }, { data: roomRows }] = await Promise.all([
        supabase
          .from("bookings" as any)
          .select("id,booking_reference,guest_name,phone,status,check_in")
          .eq("property_id", propertyId)
          .eq("status", "Checked-In")
          .is("deleted_at", null)
          .order("check_in", { ascending: false })
          .limit(60),
        supabase
          .from("bookings" as any)
          .select("id,booking_reference,guest_name,phone,status,check_in")
          .eq("property_id", propertyId)
          .in("status", ["Confirmed", "Advance Paid", "Full Paid", "Pending"])
          .is("deleted_at", null)
          .lte("check_in", todayYmd)
          .gte("check_out", todayYmd)
          .order("check_in", { ascending: true })
          .limit(60),
        supabase.from("rooms" as any).select("id,room_number").eq("property_id", propertyId),
      ]);
      const seenIds = new Set<string>();
      const bkRows: any[] = [];
      for (const b of [...((checkedInRows ?? []) as any[]), ...((arrivalRows ?? []) as any[])]) {
        if (seenIds.has(b.id)) continue;
        seenIds.add(b.id);
        bkRows.push(b);
      }
      const bookingIds = bkRows.map((b) => b.id);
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
      return buildReceptionFoodBookingOptions(
        bkRows,
        (itemRows ?? []) as any[],
        (assignmentRows ?? []) as any[],
        (roomRows ?? []) as any[],
      );
    },
  });

  const kitchenById = useMemo(
    () => new Map((kitchensQ.data ?? []).map((k) => [k.id, k])),
    [kitchensQ.data],
  );

  const approvedDishes = useMemo(() => {
    const q = dishSearch.trim().toLowerCase();
    return (menuQ.data ?? []).filter((m) => {
      if (!m.in_stock || m.pricing_status !== "approved" || m.guest_price == null) return false;
      const k = kitchenById.get(m.kitchen_id);
      if (kitchensQ.data && (!k || !k.active)) return false;
      if (!q) return true;
      return `${m.name} ${m.category} ${k?.name ?? ""}`.toLowerCase().includes(q);
    });
  }, [menuQ.data, kitchensQ.data, kitchenById, dishSearch]);

  const filteredBookings = useMemo(() => {
    const q = bookingSearch.trim().toLowerCase();
    const list = bookingsQ.data ?? [];
    if (!q) return list;
    return list.filter((b) => {
      const allRooms = b.rooms.map((r) => r.roomNumber).join(" ");
      return `${b.room_number ?? ""} ${allRooms} ${b.guest_name} ${b.booking_reference} ${b.phone}`.toLowerCase().includes(q);
    });
  }, [bookingsQ.data, bookingSearch]);

  const selectedBooking = useMemo(
    () => (bookingsQ.data ?? []).find((b) => b.id === selectedBookingId) ?? null,
    [bookingsQ.data, selectedBookingId],
  );

  useEffect(() => {
    if (!open) {
      setCreatedResult(null);
      setCart({});
      setNotes("");
      setDishSearch("");
      setBookingSearch("");
      setGuestName("");
      setPhone("");
      setRoomNumber("");
      setSelectedItemId("");
      setSelectedBookingId(defaultBookingId ?? "");
      setIsWalkIn(false);
      return;
    }
    setCreatedResult(null);
    setCart({});
    setNotes("");
    setDishSearch("");
    if (defaultBookingId) {
      setIsWalkIn(false);
      setSelectedBookingId(defaultBookingId);
    } else {
      setIsWalkIn(false);
      setSelectedBookingId("");
      setBookingSearch("");
      setGuestName("");
      setPhone("");
      setRoomNumber("");
      setSelectedItemId("");
    }
  }, [open, defaultBookingId]);

  useEffect(() => {
    if (!isWalkIn && selectedBooking) {
      setGuestName(selectedBooking.guest_name);
      setPhone(selectedBooking.phone);
      const firstSlot = selectedBooking.rooms[0] ?? null;
      setRoomNumber(firstSlot?.roomNumber ?? selectedBooking.room_number ?? "");
      setSelectedItemId(firstSlot?.itemId ?? "");
    } else if (isWalkIn) {
      setSelectedItemId("");
    }
  }, [isWalkIn, selectedBooking]);

  const cartLines = Object.values(cart);
  const totals = useMemo(
    () =>
      computeGuestFoodTotals(
        cartLines.map((c) => ({ guest_unit_price: Number(c.item.guest_price ?? 0), quantity: c.qty })),
        DEFAULT_FOOD_GST_PERCENT / 100,
      ),
    [cartLines],
  );
  const kotsSplitCount = useMemo(
    () => new Set(cartLines.map((c) => c.item.kitchen_id)).size,
    [cartLines],
  );

  const adjustDish = (item: MenuItemRow, delta: number) => {
    setCart((prev) => {
      const existing = prev[item.id];
      const nextQty = (existing?.qty ?? 0) + delta;
      if (nextQty <= 0) {
        const copy = { ...prev };
        delete copy[item.id];
        return copy;
      }
      return { ...prev, [item.id]: { item, qty: nextQty, notes: existing?.notes } };
    });
  };

  const setDishNote = (item: MenuItemRow, itemNote: string) => {
    setCart((prev) => {
      const existing = prev[item.id];
      if (!existing) return prev;
      return { ...prev, [item.id]: { ...existing, notes: itemNote } };
    });
  };

  const actorName =
    (user?.user_metadata?.display_name as string) ||
    user?.email?.split("@")[0] ||
    "Reception";

  async function handleSubmit() {
    if (cartLines.length === 0) {
      toast.error("Add at least one dish to the order.");
      return;
    }
    const cleanName = guestName.trim();
    const cleanPhone = phone.trim();
    if (cleanName.length < 2) {
      toast.error("Guest name is required.");
      return;
    }
    if (cleanPhone.replace(/\D/g, "").length < 10) {
      toast.error("Valid 10-digit mobile number is required.");
      return;
    }

    setSubmitting(true);
    try {
      const res: any = await submitOrder({
        data: {
          property_id: propertyId,
          guest_name: cleanName,
          phone: cleanPhone,
          room_number: isWalkIn ? null : (roomNumber.trim() || null),
          booking_reference: !isWalkIn && selectedBooking ? selectedBooking.booking_reference : null,
          booking_item_id: !isWalkIn && selectedItemId ? selectedItemId : null,
          walk_in: isWalkIn,
          notes: notes.trim() || null,
          source: "reception",
          items: cartLines.map((c) => ({
            menu_item_id: c.item.id,
            quantity: c.qty,
            notes: c.notes?.trim() || null,
          })),
        },
      });
      const order: FoodOrderRow = res.order;
      const kots: FoodOrderKotRow[] = res.kots ?? [];
      const itemsByKot: Record<string, FoodOrderItemRow[]> = {};
      if (kots.length > 0) {
        const { data: orderItems } = await supabase
          .from("food_order_items" as any)
          .select("*")
          .eq("order_id", order.id);
        for (const it of (orderItems ?? []) as unknown as FoodOrderItemRow[]) {
          itemsByKot[it.kot_id] = [...(itemsByKot[it.kot_id] ?? []), it];
        }
      }
      setCreatedResult({ order, kots, itemsByKot });
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["food-orders"] }),
        qc.invalidateQueries({ queryKey: ["kitchen-kots"] }),
        qc.invalidateQueries({ queryKey: ["bookings"] }),
        selectedBooking?.id ? refreshAfterBookingMutation(qc, selectedBooking.id) : Promise.resolve(),
      ]);
      toast.success(
        order.folio_charge_id
          ? `Order #${order.order_reference} posted to Room Folio (${inr(order.total)})`
          : `Order #${order.order_reference} created (${inr(order.total)})`,
      );
      onCreated?.();
    } catch (err: any) {
      toast.error(err?.message || "Could not create food order");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDispatchKot(kot: FoodOrderKotRow) {
    if (!createdResult) return;
    const kitchen: KitchenRow | undefined = kitchenById.get(kot.kitchen_id);
    const kItems = createdResult.itemsByKot[kot.id] ?? [];
    const msg = buildKitchenKotMessage({
      hotelName,
      kitchenName: kitchen?.name || "Kitchen",
      kitchenType: kitchen?.kitchen_type || "in_house",
      kotReference: kot.kot_reference,
      orderReference: createdResult.order.order_reference,
      roomNumber: createdResult.order.room_number,
      guestName: createdResult.order.guest_name,
      orderTime: new Date(createdResult.order.created_at).toLocaleTimeString("en-IN", {
        hour: "2-digit",
        minute: "2-digit",
      }),
      notes: createdResult.order.notes,
      items: kItems.map((it) => ({
        quantity: it.quantity,
        item_name: it.item_name,
        vendor_line_total: it.vendor_line_total,
        notes: it.notes,
      })),
      vendorTotal: kot.vendor_total,
    });
    try {
      await markKotSentToKitchen(kot.id, actorName);
      qc.invalidateQueries({ queryKey: ["food-orders"] });
      qc.invalidateQueries({ queryKey: ["kitchen-kots"] });
    } catch {
      // non-fatal status stamp
    }
    if (kitchen?.whatsapp_phone?.trim()) {
      window.open(
        buildKitchenKotWhatsAppLink(kitchen.whatsapp_phone, msg),
        "_blank",
        "noopener,noreferrer",
      );
      toast.success(`Opened WhatsApp KOT for ${kitchen.name}`);
    } else {
      await navigator.clipboard?.writeText(msg).catch(() => {});
      toast.success(`KOT ${kot.kot_reference} copied (kitchen WhatsApp number not set)`);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-2xl max-h-[92vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 font-display text-lg">
            <UtensilsCrossed className="h-4 w-4 text-gold" />
            {createdResult ? `Order #${createdResult.order.order_reference} Dispatched` : "New Reception Food Order"}
          </DialogTitle>
        </DialogHeader>

        {createdResult ? (
          <div className="space-y-4 text-sm">
            <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 text-emerald-300 font-medium">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>
                  {createdResult.order.folio_charge_id
                    ? `Billed to Room Folio · ${inr(createdResult.order.total)}`
                    : `Walk-In / Unbilled · Collect ${inr(createdResult.order.total)} on delivery`}
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  const allOrderItems = Object.values(createdResult.itemsByKot)
                    .flat()
                    .map((it) => ({ quantity: it.quantity, item_name: it.item_name, notes: it.notes }));
                  const grpMsg = buildStaffGroupOrderSummaryMessage({
                    roomNumber: createdResult.order.room_number,
                    guestName: createdResult.order.guest_name,
                    phone: createdResult.order.phone,
                    items: allOrderItems,
                    total: createdResult.order.total,
                    folioPosted: Boolean(createdResult.order.folio_charge_id),
                    orderReference: createdResult.order.order_reference,
                    notes: createdResult.order.notes,
                  });
                  window.open(buildStaffGroupWhatsAppUrl(grpMsg), "_blank", "noopener,noreferrer");
                }}
                className="inline-flex items-center gap-1 rounded border border-border bg-card px-2.5 py-1 text-[11px] hover:border-gold/50"
              >
                <MessageCircle className="h-3 w-3 text-emerald-400" /> Share with Staff Group
              </button>
            </div>

            <div className="space-y-2">
              <div className="text-[11px] uppercase tracking-wider text-muted-foreground">
                Kitchen Tickets ({createdResult.kots.length}) — Zero-Price Dispatch
              </div>
              {createdResult.kots.map((kot) => {
                const kitchen = kitchenById.get(kot.kitchen_id);
                const kItems = createdResult.itemsByKot[kot.id] ?? [];
                return (
                  <div key={kot.id} className="rounded-lg border border-border bg-secondary/30 p-3 flex flex-wrap items-center justify-between gap-3">
                    <div className="space-y-0.5 text-xs">
                      <div className="font-medium flex items-center gap-1.5">
                        <ChefHat className="h-3.5 w-3.5 text-gold" />
                        <span>{kitchen?.name || "Kitchen"}</span>
                        <span className="font-mono text-[10px] text-muted-foreground">({kot.kot_reference})</span>
                      </div>
                      <div className="text-[11px] text-muted-foreground">
                        {kItems.map((it) => `${it.quantity}× ${it.item_name}`).join(", ")}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={async () => {
                          const txt = buildKitchenKotMessage({
                            hotelName,
                            kitchenName: kitchen?.name || "Kitchen",
                            kitchenType: kitchen?.kitchen_type || "in_house",
                            kotReference: kot.kot_reference,
                            orderReference: createdResult.order.order_reference,
                            roomNumber: createdResult.order.room_number,
                            guestName: createdResult.order.guest_name,
                            notes: createdResult.order.notes,
                            items: kItems.map((it) => ({
                              quantity: it.quantity,
                              item_name: it.item_name,
                              vendor_line_total: it.vendor_line_total,
                              notes: it.notes,
                            })),
                            vendorTotal: kot.vendor_total,
                          });
                          await navigator.clipboard?.writeText(txt).catch(() => {});
                          toast.success(`Copied KOT ${kot.kot_reference}`);
                        }}
                        className="inline-flex items-center gap-1 rounded border border-border bg-card px-2.5 py-1.5 text-[11px] hover:border-gold/50"
                      >
                        <Copy className="h-3 w-3" /> Copy KOT
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDispatchKot(kot)}
                        className="inline-flex items-center gap-1 rounded gold-gradient px-3 py-1.5 text-[11px] font-semibold text-charcoal"
                      >
                        <Send className="h-3 w-3" /> Send to {kitchen?.name || "Kitchen"} (WhatsApp)
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                onClick={onClose}
                className="rounded-md border border-border bg-card px-4 py-2 text-xs font-medium"
              >
                Done
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-4 text-xs">
            {/* Room / Booking vs Walk-In Selector */}
            <div className="rounded-lg border border-border bg-secondary/20 p-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] uppercase tracking-wider text-muted-foreground font-medium">
                  Guest & Room Selection
                </span>
                <label className="inline-flex items-center gap-1.5 cursor-pointer text-xs">
                  <input
                    type="checkbox"
                    checked={isWalkIn}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setIsWalkIn(next);
                      if (next) {
                        setSelectedBookingId("");
                        setRoomNumber("");
                      }
                    }}
                  />
                  <span>Walk-In (No Room Folio)</span>
                </label>
              </div>

              {!isWalkIn && (
                <div className="space-y-1.5">
                  <div className="relative">
                    <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      value={bookingSearch}
                      onChange={(e) => setBookingSearch(e.target.value)}
                      placeholder="Filter checked-in / confirmed stays by room, guest or ref…"
                      className="w-full rounded-md border border-border bg-input/60 pl-8 pr-3 py-1.5 text-xs"
                    />
                  </div>
                  <select
                    value={selectedBookingId}
                    onChange={(e) => setSelectedBookingId(e.target.value)}
                    className="w-full rounded-md border border-border bg-input/60 px-2.5 py-2 text-xs"
                  >
                    <option value="">Select active room / guest booking…</option>
                    {filteredBookings.map((b) => {
                      const roomLabel = b.rooms.length > 1
                        ? `Rooms ${b.rooms.map((r) => r.roomNumber).join(", ")}`
                        : b.room_number
                          ? `Room ${b.room_number}`
                          : "Unassigned";
                      return (
                        <option key={b.id} value={b.id}>
                          {roomLabel} · {b.guest_name} ({b.booking_reference} · {b.status})
                        </option>
                      );
                    })}
                  </select>
                  {selectedBooking && selectedBooking.rooms.length > 1 && (
                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      <span className="text-[10px] uppercase tracking-wider text-muted-foreground mr-1">
                        Charge to Room:
                      </span>
                      {selectedBooking.rooms.map((slot) => {
                        const active = selectedItemId === slot.itemId;
                        return (
                          <button
                            key={slot.itemId}
                            type="button"
                            onClick={() => {
                              setSelectedItemId(slot.itemId);
                              setRoomNumber(slot.roomNumber);
                            }}
                            className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium border transition ${
                              active
                                ? "border-gold bg-gold/15 text-gold"
                                : "border-border bg-background/60 text-muted-foreground hover:text-foreground"
                            }`}
                          >
                            Room {slot.roomNumber}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <label className="block space-y-1">
                  <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Guest Name *</span>
                  <input
                    value={guestName}
                    onChange={(e) => setGuestName(e.target.value)}
                    placeholder="Guest full name"
                    className="w-full rounded-md border border-border bg-input/60 px-2.5 py-1.5 text-xs"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Mobile *</span>
                  <input
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="10-digit mobile"
                    className="w-full rounded-md border border-border bg-input/60 px-2.5 py-1.5 text-xs"
                  />
                </label>
                {!isWalkIn && (
                  <label className="block space-y-1">
                    <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Room #</span>
                    <input
                      value={roomNumber}
                      onChange={(e) => setRoomNumber(e.target.value)}
                      placeholder="e.g. 204"
                      className="w-full rounded-md border border-border bg-input/60 px-2.5 py-1.5 text-xs"
                    />
                  </label>
                )}
              </div>
            </div>

            {/* Dish Search & Multi-Kitchen Catalog */}
            <div className="space-y-2">
              <div className="relative">
                <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  value={dishSearch}
                  onChange={(e) => setDishSearch(e.target.value)}
                  placeholder="Search approved dishes across all kitchens…"
                  className="w-full rounded-md border border-border bg-input/60 pl-8 pr-3 py-2 text-xs"
                />
              </div>

              <div className="max-h-56 overflow-y-auto rounded-lg border border-border divide-y divide-border/50">
                {menuQ.isLoading ? (
                  <div className="p-6 flex justify-center">
                    <Loader2 className="h-5 w-5 animate-spin text-gold" />
                  </div>
                ) : approvedDishes.length === 0 ? (
                  <div className="p-6 text-center text-muted-foreground">No matching approved dishes.</div>
                ) : (
                  approvedDishes.map((item) => {
                    const entry = cart[item.id];
                    const qty = entry?.qty ?? 0;
                    const kitchen = kitchenById.get(item.kitchen_id);
                    return (
                      <div key={item.id} className="px-3 py-2 space-y-1.5 hover:bg-muted/20">
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="font-medium text-foreground truncate">{item.name}</div>
                            <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-muted-foreground mt-0.5">
                              <span className="rounded border border-border px-1.5 py-0.2 bg-secondary/40">
                                {kitchen?.name || "Kitchen"}
                              </span>
                              <span>{item.category}</span>
                              <span className="font-semibold text-gold">{inr(Number(item.guest_price ?? 0))}</span>
                            </div>
                          </div>
                          <div className="shrink-0">
                            {qty === 0 ? (
                              <button
                                type="button"
                                onClick={() => adjustDish(item, 1)}
                                className="inline-flex items-center gap-1 rounded border border-gold/50 bg-gold-soft px-2.5 py-1 text-[11px] font-medium text-gold hover:bg-gold/20"
                              >
                                <Plus className="h-3 w-3" /> Add
                              </button>
                            ) : (
                              <div className="inline-flex items-center gap-1.5 rounded border border-gold/60 bg-gold-soft px-2 py-0.5 text-[11px] font-medium text-gold">
                                <button type="button" onClick={() => adjustDish(item, -1)} className="p-0.5">
                                  <Minus className="h-3 w-3" />
                                </button>
                                <span className="tabular-nums min-w-[16px] text-center">{qty}</span>
                                <button type="button" onClick={() => adjustDish(item, 1)} className="p-0.5">
                                  <Plus className="h-3 w-3" />
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                        {qty > 0 && (
                          <input
                            value={entry?.notes ?? ""}
                            onChange={(e) => setDishNote(item, e.target.value)}
                            placeholder={`Cooking note for ${item.name} (e.g. Extra sambar, less spicy)…`}
                            className="w-full rounded border border-border/70 bg-input/50 px-2 py-1 text-[11px]"
                          />
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* Special Instructions */}
            <label className="block space-y-1">
              <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Special Instructions</span>
              <textarea
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Spice preference, allergies, delivery instructions…"
                className="w-full rounded-md border border-border bg-input/60 px-2.5 py-1.5 text-xs"
              />
            </label>

            {/* Summary */}
            <div className="rounded-lg border border-border bg-secondary/30 p-3 space-y-1">
              <div className="flex justify-between text-muted-foreground">
                <span>Menu Subtotal ({cartLines.reduce((s, c) => s + c.qty, 0)} items)</span>
                <span>{inr(totals.subtotal)}</span>
              </div>
              <div className="flex justify-between text-muted-foreground">
                <span>Food GST ({DEFAULT_FOOD_GST_PERCENT}%, SAC {FOOD_SAC_CODE})</span>
                <span>{inr(totals.taxes)}</span>
              </div>
              <div className="flex justify-between pt-1.5 border-t border-border/60 font-semibold text-sm">
                <span>Grand Total</span>
                <span className="text-gold">{inr(totals.total)}</span>
              </div>
              {cartLines.length > 0 && (
                <div className="pt-1 text-[11px] text-muted-foreground">
                  {isWalkIn
                    ? `Walk-In order will split into ${kotsSplitCount} kitchen KOT${kotsSplitCount === 1 ? "" : "s"} (Collect on delivery).`
                    : `Will be posted to Room Folio and split into ${kotsSplitCount} kitchen KOT${kotsSplitCount === 1 ? "" : "s"}.`}
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                className="rounded-md border border-border bg-card px-3 py-2 text-xs"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={submitting || cartLines.length === 0}
                onClick={handleSubmit}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md gold-gradient px-4 py-2 text-xs font-semibold text-charcoal disabled:opacity-50",
                )}
              >
                {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {isWalkIn ? `Place Walk-In Order (${inr(totals.total)})` : `Place Order & Post ${inr(totals.total)} to Folio`}
              </button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
