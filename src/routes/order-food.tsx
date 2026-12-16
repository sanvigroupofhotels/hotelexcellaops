import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  ArrowLeft,
  CheckCircle2,
  Clock,
  Loader2,
  Lock,
  Menu,
  MessageCircle,
  Minus,
  Phone,
  Plus,
  RefreshCw,
  Search,
  ShoppingBag,
  UtensilsCrossed,
  X,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { setBrowserTabBranding } from "@/lib/dynamic-favicon";
import { DEFAULT_PROPERTY_ID, getPropertyDomainConfig } from "@/lib/property-domain";
import {
  computeGuestFoodTotals,
  DEFAULT_FOOD_GST_PERCENT,
  FOOD_SAC_CODE,
  getGuestCancelRemainingSeconds,
  classifyMenuItemDiet,
  matchesDietFilter,
  resolveMenuImageUrl,
  type MenuItemRow,
} from "@/lib/food-ordering-core";
import {
  cancelFoodOrderFn,
  createPublicFoodOrderFn,
  getPublicFoodMenuFn,
} from "@/lib/food-ordering.functions";
import { PhoneField } from "@/components/phone-field";
import { foodOrderPhoneError } from "@/lib/food-ordering-validation";
import { cn } from "@/lib/utils";

type OrderFoodSearch = {
  property?: string;
  room?: string;
  rooms?: string;
  ref?: string;
  name?: string;
  mobile?: string;
  source?: string;
  token?: string;
};

export function foodCartStorageKey(propertyId: string): string {
  return `excella_food_cart_${propertyId || DEFAULT_PROPERTY_ID}`;
}

export function foodLastOrderStorageKey(propertyId: string): string {
  return `excella_food_last_order_${propertyId || DEFAULT_PROPERTY_ID}`;
}

function generateClientOrderUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `ord-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export const Route = createFileRoute("/order-food")({
  validateSearch: (search: Record<string, unknown>): OrderFoodSearch => ({
    property: typeof search.property === "string" ? search.property : undefined,
    room: typeof search.room === "string" ? search.room : undefined,
    rooms: typeof search.rooms === "string" ? search.rooms : undefined,
    ref: typeof search.ref === "string" ? search.ref : undefined,
    name: typeof search.name === "string" ? search.name : undefined,
    mobile: typeof search.mobile === "string" ? search.mobile : undefined,
    source: typeof search.source === "string" ? search.source : undefined,
    token: typeof search.token === "string" ? search.token : undefined,
  }),
  component: PublicOrderFoodPage,
  head: () => ({
    meta: [
      { title: "Order Food — In-Room Dining" },
      { name: "description", content: "Order freshly prepared in-room dining from Sanvi Group hotel kitchens." },
      { property: "og:title", content: "Order Food — Sanvi Group In-Room Dining" },
      { property: "og:description", content: "Choose dishes from your hotel's kitchen and submit your room service order." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex, nofollow" },
    ],
  }),
});

type PublicMenuItem = Omit<MenuItemRow, "vendor_price">;

function inr(n: number) {
  return `₹${Math.round(Number(n) || 0).toLocaleString("en-IN")}`;
}

function isVegType(t: string, name?: string): boolean {
  return classifyMenuItemDiet(t, name) === "veg";
}

function isNonVegType(t: string, name?: string): boolean {
  return classifyMenuItemDiet(t, name) === "non_veg";
}

function PublicOrderFoodPage() {
  const search = Route.useSearch();
  const propertyId = search.property?.trim() || DEFAULT_PROPERTY_ID;
  const multiRooms = useMemo<string[]>(
    () =>
      Array.from(
        new Set<string>(
          String(search.rooms ?? "")
            .split(",")
            .map((r: string) => r.trim())
            .filter(Boolean),
        ),
      ),
    [search.rooms],
  );
  const lockedRoom = multiRooms.length <= 1 ? (search.room?.trim() || "") : "";
  const isRoomLocked = Boolean(lockedRoom);
  const cartKey = foodCartStorageKey(propertyId);
  const submitLockRef = useRef(false);
  const clientOrderIdRef = useRef<string>(generateClientOrderUuid());
  const cartHydratedRef = useRef(false);

  const fetchMenu = useServerFn(getPublicFoodMenuFn);
  const submitOrder = useServerFn(createPublicFoodOrderFn);
  const cancelOrder = useServerFn(cancelFoodOrderFn);

  const menuQ = useQuery({
    queryKey: ["public-food-menu", propertyId],
    queryFn: () => fetchMenu({ data: { property_id: propertyId } }),
  });

  const [queryText, setQueryText] = useState("");
  const [dietFilter, setDietFilter] = useState<"all" | "veg" | "non_veg">("all");
  const [selectedCategory, setSelectedCategory] = useState<string>("All");
  const [detailItem, setDetailItem] = useState<PublicMenuItem | null>(null);
  const [detailQty, setDetailQty] = useState<number>(1);
  const [detailNote, setDetailNote] = useState<string>("");
  const [cart, setCart] = useState<Record<string, { item: PublicMenuItem; qty: number; notes?: string }>>({});
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [browseMenuOpen, setBrowseMenuOpen] = useState(false);

  const [guestName, setGuestName] = useState(search.name?.trim() || "");
  const [phone, setPhone] = useState(search.mobile?.trim() || "");
  const [roomNumber, setRoomNumber] = useState(lockedRoom || multiRooms[0] || search.room?.trim() || "");
  const [bookingReference, setBookingReference] = useState(search.ref?.trim() || "");
  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [confirmCancelOpen, setConfirmCancelOpen] = useState(false);
  const [cancelSecsLeft, setCancelSecsLeft] = useState(0);
  const [reconcileNotice, setReconcileNotice] = useState<string | null>(null);
  const [placedOrder, setPlacedOrder] = useState<{
    id: string;
    order_reference: string;
    created_at: string;
    total: number;
    subtotal: number;
    taxes: number;
    room_number: string | null;
    folio_charge_id: string | null;
    guestWhatsappUrl: string | null;
    cancelled: boolean;
  } | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const raw = window.sessionStorage.getItem(foodLastOrderStorageKey(propertyId));
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed?.id && parsed?.created_at && Date.now() - new Date(parsed.created_at).getTime() < 2 * 3600_000) {
          setPlacedOrder(parsed);
        }
      }
    } catch {}
  }, [propertyId]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const k = foodLastOrderStorageKey(propertyId);
      if (placedOrder) window.sessionStorage.setItem(k, JSON.stringify(placedOrder));
      else window.sessionStorage.removeItem(k);
    } catch {}
  }, [placedOrder, propertyId]);

  useEffect(() => {
    if (!placedOrder || placedOrder.cancelled) {
      setCancelSecsLeft(0);
      return;
    }
    const tick = () => {
      setCancelSecsLeft(getGuestCancelRemainingSeconds(placedOrder.created_at));
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [placedOrder]);

  useEffect(() => {
    if (lockedRoom) {
      setRoomNumber(lockedRoom);
    } else if (multiRooms.length > 0 && !multiRooms.includes(roomNumber)) {
      setRoomNumber((search.room?.trim() && multiRooms.includes(search.room.trim())) ? search.room.trim() : multiRooms[0]);
    }
  }, [lockedRoom, multiRooms, search.room]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    cartHydratedRef.current = false;
    try {
      const raw = window.localStorage.getItem(cartKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") {
          setCart(parsed);
        }
      }
    } catch {
      // Ignore corrupt cart storage
    } finally {
      cartHydratedRef.current = true;
    }
  }, [cartKey]);

  useEffect(() => {
    if (typeof window === "undefined" || !cartHydratedRef.current) return;
    const t = window.setTimeout(() => {
      try {
        if (Object.keys(cart).length === 0) {
          window.localStorage.removeItem(cartKey);
        } else {
          window.localStorage.setItem(cartKey, JSON.stringify(cart));
        }
      } catch {
        // Ignore storage quota errors
      }
    }, 200);
    return () => window.clearTimeout(t);
  }, [cart, cartKey]);

  useEffect(() => {
    const p = menuQ.data?.property;
    if (p) {
      setBrowserTabBranding(p.id, `${p.name} · In-Room Dining`, p.logoUrl);
    }
  }, [menuQ.data?.property]);

  const items = useMemo(() => (menuQ.data?.items ?? []) as PublicMenuItem[], [menuQ.data?.items]);

  const reconcileCartWithLiveMenu = (liveItems: PublicMenuItem[]) => {
    if (liveItems.length === 0) return;
    const liveMap = new Map(liveItems.map((it) => [it.id, it]));
    setCart((prev) => {
      const entries = Object.entries(prev);
      if (entries.length === 0) return prev;
      let changed = false;
      const removedNames: string[] = [];
      const repricedNames: string[] = [];
      const next: typeof prev = {};
      for (const [id, entry] of entries) {
        const live = liveMap.get(id);
        if (!live || !live.in_stock) {
          changed = true;
          removedNames.push(entry.item.name);
          continue;
        }
        if (Number(live.guest_price ?? 0) !== Number(entry.item.guest_price ?? 0)) {
          changed = true;
          repricedNames.push(`${live.name} (₹${Math.round(Number(live.guest_price ?? 0))})`);
        }
        next[id] = { ...entry, item: live };
      }
      if (!changed) return prev;
      const msgs: string[] = [];
      if (removedNames.length > 0) msgs.push(`Removed out-of-stock item(s): ${removedNames.join(", ")}`);
      if (repricedNames.length > 0) msgs.push(`Updated price(s): ${repricedNames.join(", ")}`);
      const summary = msgs.join(" · ");
      setReconcileNotice(summary);
      toast.warning(summary);
      return next;
    });
  };

  useEffect(() => {
    if (items.length > 0) {
      reconcileCartWithLiveMenu(items);
    }
  }, [items]);
  const categories = useMemo(() => {
    const seen = new Map<string, number>();
    for (const it of items) {
      if (!matchesDietFilter(dietFilter, it.dietary_type, it.name)) continue;
      const prev = seen.get(it.category);
      if (prev == null || it.sort_order < prev) seen.set(it.category, it.sort_order);
    }
    return ["All", ...Array.from(seen.entries()).sort((a, b) => a[1] - b[1]).map(([c]) => c)];
  }, [items, dietFilter]);

  useEffect(() => {
    if (selectedCategory !== "All" && !categories.includes(selectedCategory)) {
      setSelectedCategory("All");
    }
  }, [categories, selectedCategory]);

  const filteredItems = useMemo(() => {
    const q = queryText.trim().toLowerCase();
    return items.filter((it) => {
      if (!matchesDietFilter(dietFilter, it.dietary_type, it.name)) return false;
      if (q) {
        const hay = `${it.name} ${it.category} ${it.description}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, dietFilter, queryText]);

  const groupedByCategory = useMemo(() => {
    const map = new Map<string, PublicMenuItem[]>();
    for (const it of filteredItems) {
      const arr = map.get(it.category) ?? [];
      arr.push(it);
      map.set(it.category, arr);
    }
    return Array.from(map.entries());
  }, [filteredItems]);

  const slugCategory = (cat: string) =>
    `cat-${cat.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;

  useEffect(() => {
    if (typeof window === "undefined" || typeof IntersectionObserver === "undefined") return;
    if (groupedByCategory.length === 0) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
        const cat = visible?.target.getAttribute("data-category");
        if (cat) setSelectedCategory(cat);
      },
      { rootMargin: "-140px 0px -65% 0px", threshold: 0.05 },
    );
    for (const [cat] of groupedByCategory) {
      const el = document.getElementById(slugCategory(cat));
      if (el) observer.observe(el);
    }
    return () => observer.disconnect();
  }, [groupedByCategory]);

  const cartLines = Object.values(cart);
  const totalCount = cartLines.reduce((s, c) => s + c.qty, 0);
  const foodTaxRate = menuQ.data?.property?.foodTaxRate ?? DEFAULT_FOOD_GST_PERCENT / 100;
  const foodTaxPercent = menuQ.data?.property?.foodTaxPercent ?? DEFAULT_FOOD_GST_PERCENT;

  const totals = useMemo(
    () =>
      computeGuestFoodTotals(
        cartLines.map((c) => ({ guest_unit_price: Number(c.item.guest_price ?? 0), quantity: c.qty })),
        foodTaxRate,
      ),
    [cartLines, foodTaxRate],
  );
  const vegCount = useMemo(
    () => items.filter((i) => matchesDietFilter("veg", i.dietary_type, i.name)).length,
    [items],
  );
  const nonVegCount = useMemo(
    () => items.filter((i) => matchesDietFilter("non_veg", i.dietary_type, i.name)).length,
    [items],
  );

  function addItem(item: PublicMenuItem, qty = 1, itemNote?: string) {
    setCart((prev) => {
      const existing = prev[item.id];
      return {
        ...prev,
        [item.id]: {
          item,
          qty: (existing?.qty ?? 0) + qty,
          notes: itemNote !== undefined ? (itemNote.trim() || undefined) : existing?.notes,
        },
      };
    });
  }

  function openDishDetail(item: PublicMenuItem) {
    const inCart = cart[item.id];
    setDetailItem(item);
    setDetailQty(inCart?.qty ?? 1);
    setDetailNote(inCart?.notes ?? "");
  }

  function commitDishDetail() {
    if (!detailItem) return;
    setCart((prev) => ({
      ...prev,
      [detailItem.id]: {
        item: detailItem,
        qty: Math.max(1, detailQty),
        notes: detailNote.trim() || undefined,
      },
    }));
    toast.success(`Updated ${detailItem.name} (${detailQty})`);
    setDetailItem(null);
  }

  function updateQty(itemId: string, delta: number) {
    setCart((prev) => {
      const existing = prev[itemId];
      if (!existing) return prev;
      const next = existing.qty + delta;
      if (next <= 0) {
        const copy = { ...prev };
        delete copy[itemId];
        return copy;
      }
      return { ...prev, [itemId]: { ...existing, qty: next } };
    });
  }

  async function handleSubmitOrder(e: React.FormEvent) {
    e.preventDefault();
    if (submitLockRef.current || submitting) return;
    if (cartLines.length === 0) {
      toast.error("Please add at least one item to your cart.");
      return;
    }
    if (guestName.trim().length < 2) {
      toast.error("Please enter your full name.");
      return;
    }
    const phoneErr = foodOrderPhoneError(phone);
    if (phoneErr) {
      toast.error(phoneErr);
      return;
    }
    submitLockRef.current = true;
    setSubmitting(true);
    try {
      const src: "order_food" | "portal" | "qr" =
        search.source === "portal" ? "portal" : isRoomLocked ? "qr" : "order_food";
      const res = await submitOrder({
        data: {
          property_id: propertyId,
          guest_name: guestName.trim(),
          phone: phone.trim(),
          room_number: (lockedRoom || roomNumber).trim() || null,
          notes: notes.trim() || null,
          source: src,
          booking_reference: bookingReference.trim() || search.ref?.trim() || null,
          external_order_id: clientOrderIdRef.current,
          items: cartLines.map((c) => ({
            menu_item_id: c.item.id,
            quantity: c.qty,
            notes: c.notes?.trim() || null,
          })),
        },
      });
      const created = (res as any).order;
      setConfirmCancelOpen(false);
      setPlacedOrder({
        id: created.id,
        order_reference: created.order_reference,
        created_at: created.created_at || new Date().toISOString(),
        total: created.total,
        subtotal: created.subtotal,
        taxes: created.taxes,
        room_number: created.room_number,
        folio_charge_id: created.folio_charge_id ?? null,
        guestWhatsappUrl: (res as any).guestWhatsappUrl ?? null,
        cancelled: created.status === "cancelled",
      });
      setCart({});
      if (typeof window !== "undefined") {
        try { window.localStorage.removeItem(cartKey); } catch {}
      }
      clientOrderIdRef.current = generateClientOrderUuid();
      setCheckoutOpen(false);
      toast.success(`Order #${(res as any).order.order_reference} sent to reception & kitchen!`);
    } catch (err: any) {
      toast.error(err?.message || "Could not place food order");
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  }

  async function handleGuestCancelOrder() {
    if (!placedOrder || placedOrder.cancelled) return;
    setCancelling(true);
    try {
      await cancelOrder({
        data: {
          order_id: placedOrder.id,
          order_reference: placedOrder.order_reference,
        },
      });
      setPlacedOrder((prev) => (prev ? { ...prev, cancelled: true, folio_charge_id: null } : prev));
      setConfirmCancelOpen(false);
      toast.success("Order cancelled and any room folio charge has been removed.");
    } catch (err: any) {
      toast.error(err?.message || "Could not cancel order");
    } finally {
      setCancelling(false);
    }
  }

  if (menuQ.isLoading) {
    return (
      <div className="min-h-screen bg-background flex flex-col items-center justify-center gap-3 p-6">
        <Loader2 className="h-7 w-7 animate-spin text-gold" />
        <p className="text-xs uppercase tracking-[0.22em] text-muted-foreground">Loading Dining Menu</p>
      </div>
    );
  }

  if (menuQ.isError) {
    const fallbackTel = menuQ.data?.property?.phone || getPropertyDomainConfig(propertyId).defaultPhone || "";
    return (
      <div className="min-h-screen bg-background flex items-center justify-center p-6">
        <div className="luxe-card rounded-2xl max-w-md w-full p-6 text-center space-y-4">
          <div className="mx-auto h-12 w-12 rounded-full bg-rose-500/15 border border-rose-500/40 flex items-center justify-center">
            <XCircle className="h-6 w-6 text-rose-400" />
          </div>
          <div className="space-y-1">
            <h1 className="font-display text-xl">Unable to Load Dining Menu</h1>
            <p className="text-xs text-muted-foreground">
              We had trouble reaching the kitchen menu due to a network drop. Please try again.
            </p>
          </div>
          <div className="flex flex-col gap-2">
            <button
              type="button"
              onClick={() => void menuQ.refetch()}
              className="w-full inline-flex items-center justify-center gap-2 rounded-lg gold-gradient px-4 py-2.5 text-sm font-medium text-charcoal"
            >
              <RefreshCw className="h-4 w-4" /> Retry Loading Menu
            </button>
            {fallbackTel && (
              <a
                href={`tel:${fallbackTel}`}
                className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-border bg-card px-4 py-2.5 text-xs font-medium hover:bg-muted/50"
              >
                <Phone className="h-3.5 w-3.5" /> Call Reception ({fallbackTel})
              </a>
            )}
          </div>
        </div>
      </div>
    );
  }

  const prop = menuQ.data?.property;

  if (placedOrder) {
    const mins = Math.floor(cancelSecsLeft / 60);
    const secs = cancelSecsLeft % 60;
    const countdownLabel = `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;

    return (
      <div className="min-h-screen bg-background px-4 py-10 flex items-center justify-center">
        <div className="luxe-card rounded-2xl max-w-md w-full p-6 text-center space-y-4">
          {placedOrder.cancelled ? (
            <>
              <div className="mx-auto h-14 w-14 rounded-full bg-rose-500/15 border border-rose-500/40 flex items-center justify-center">
                <XCircle className="h-7 w-7 text-rose-400" />
              </div>
              <div className="space-y-1">
                <div className="text-[11px] uppercase tracking-[0.2em] text-rose-400">Order Cancelled</div>
                <h1 className="font-display text-2xl">{prop?.name}</h1>
                <p className="text-xs text-muted-foreground">
                  Order <span className="font-mono text-foreground">#{placedOrder.order_reference}</span> has been cancelled
                  and any room folio charge has been reversed.
                </p>
              </div>
            </>
          ) : (
            <>
              <div className="mx-auto h-14 w-14 rounded-full bg-emerald-500/15 border border-emerald-500/40 flex items-center justify-center">
                <CheckCircle2 className="h-7 w-7 text-emerald-400" />
              </div>
              <div className="space-y-1">
                <div className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-0.5 text-[10px] uppercase tracking-[0.18em] text-emerald-400">
                  Order Confirmed · Sent to Kitchen
                </div>
                <h1 className="font-display text-2xl">{prop?.name}</h1>
                <p className="text-xs text-muted-foreground">
                  Order <span className="font-mono text-foreground">#{placedOrder.order_reference}</span>
                  {placedOrder.room_number ? ` · Room ${placedOrder.room_number}` : " · Walk-In / Dining"}
                </p>
                <p className="text-[11px] text-gold font-medium">
                  Estimated Prep Time: ~20–30 mins
                </p>
              </div>
              <div className="rounded-xl border border-border bg-card/60 p-4 text-xs space-y-1.5">
                <div className="flex justify-between text-muted-foreground">
                  <span>Food Subtotal</span>
                  <span>{inr(placedOrder.subtotal)}</span>
                </div>
                <div className="flex justify-between text-muted-foreground">
                  <span>Food GST ({foodTaxPercent}%, SAC {FOOD_SAC_CODE})</span>
                  <span>{inr(placedOrder.taxes)}</span>
                </div>
                <div className="flex justify-between pt-2 border-t border-border/60 font-medium text-sm text-foreground">
                  <span>Grand Total</span>
                  <span className="text-gold">{inr(placedOrder.total)}</span>
                </div>
                {placedOrder.folio_charge_id && (
                  <div className="pt-1.5 text-[11px] text-emerald-400">
                    ✓ Posted to your room folio automatically
                  </div>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                Our kitchen & front desk have received your order immediately.
              </p>

              {/* Guest 2-Minute Cancellation Grace Period */}
              {cancelSecsLeft > 0 ? (
                <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 space-y-2 text-xs">
                  <div className="flex items-center justify-between text-amber-300">
                    <span className="inline-flex items-center gap-1 font-medium">
                      <Clock className="h-3.5 w-3.5" /> Free cancellation window
                    </span>
                    <span className="font-mono font-semibold tabular-nums">{countdownLabel}</span>
                  </div>
                  {!confirmCancelOpen ? (
                    <button
                      type="button"
                      onClick={() => setConfirmCancelOpen(true)}
                      className="w-full rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-2 text-xs font-medium text-rose-300 hover:bg-rose-500/25"
                    >
                      Cancel Order
                    </button>
                  ) : (
                    <div className="space-y-2 pt-1">
                      <p className="text-[11px] text-amber-200">Confirm cancelling order #{placedOrder.order_reference}?</p>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => setConfirmCancelOpen(false)}
                          className="flex-1 rounded-md border border-border bg-card px-2 py-1.5 text-[11px]"
                        >
                          Keep Order
                        </button>
                        <button
                          type="button"
                          disabled={cancelling}
                          onClick={handleGuestCancelOrder}
                          className="flex-1 rounded-md bg-rose-600 px-2 py-1.5 text-[11px] font-medium text-white disabled:opacity-50"
                        >
                          {cancelling ? "Cancelling…" : "Yes, Cancel"}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="rounded-xl border border-border bg-card/50 p-3 text-[11px] text-muted-foreground">
                  Cancellation window closed (2 mins). Please call Reception for order modifications.
                </div>
              )}
            </>
          )}

          <div className="flex flex-col gap-2 pt-2">
            {!placedOrder.cancelled && placedOrder.guestWhatsappUrl && (
              <a
                href={placedOrder.guestWhatsappUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full inline-flex items-center justify-center gap-2 rounded-lg gold-gradient px-4 py-2.5 text-sm font-medium text-charcoal"
              >
                <MessageCircle className="h-4 w-4" /> WhatsApp Reception
              </a>
            )}
            {(prop?.phone || getPropertyDomainConfig(propertyId).defaultPhone) && (
              <a
                href={`tel:${prop?.phone || getPropertyDomainConfig(propertyId).defaultPhone}`}
                className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-border bg-card px-4 py-2 text-xs font-medium hover:bg-muted/50"
              >
                <Phone className="h-3.5 w-3.5 text-gold" /> Call Reception
              </a>
            )}
            {search.source === "portal" && (
              search.token ? (
                <Link
                  to="/portal/$token"
                  params={{ token: search.token }}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-gold/40 bg-gold-soft px-4 py-2 text-xs font-medium text-gold"
                >
                  <ArrowLeft className="h-3.5 w-3.5" /> Back to Guest Portal
                </Link>
              ) : (
                <button
                  type="button"
                  onClick={() => window.history.back()}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-gold/40 bg-gold-soft px-4 py-2 text-xs font-medium text-gold"
                >
                  <ArrowLeft className="h-3.5 w-3.5" /> Back to Guest Portal
                </button>
              )
            )}
            <button
              type="button"
              onClick={() => {
                setConfirmCancelOpen(false);
                setNotes("");
                setPlacedOrder(null);
              }}
              className="w-full rounded-lg border border-border bg-card px-4 py-2.5 text-xs font-medium hover:bg-muted/50"
            >
              {placedOrder.cancelled ? "Return to Menu" : "Order More Items"}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const isDefaultHotel = propertyId === DEFAULT_PROPERTY_ID;

  return (
    <div className="min-h-screen bg-background pb-32">
      {/* Juice AI Hospitality Hero Banner */}
      <section className="relative overflow-hidden bg-[#1e1d1a] text-white border-b border-gold/25">
        {isDefaultHotel && (
          <>
            <img
              src="/og-stay-preview.jpg"
              alt={prop?.name || "Hotel Excella"}
              className="absolute inset-0 h-full w-full object-cover opacity-40"
            />
            <div
              className="absolute inset-0 bg-gradient-to-b from-black/75 via-black/55 to-background"
              aria-hidden="true"
            />
          </>
        )}
        <div className="relative max-w-4xl mx-auto px-4 pt-4 pb-6 space-y-5">
          {/* Top Bar: Room Indicator · Brand · Live Cart Pill */}
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-2 min-w-0">
              {search.source === "portal" && (
                search.token ? (
                  <Link
                    to="/portal/$token"
                    params={{ token: search.token }}
                    title="Back to Guest Portal"
                    className="rounded-lg border border-white/20 bg-black/40 p-2 text-white/85 hover:text-white backdrop-blur shrink-0"
                  >
                    <ArrowLeft className="h-4 w-4" />
                  </Link>
                ) : (
                  <button
                    type="button"
                    onClick={() => window.history.back()}
                    title="Back to Guest Portal"
                    className="rounded-lg border border-white/20 bg-black/40 p-2 text-white/85 hover:text-white backdrop-blur shrink-0"
                  >
                    <ArrowLeft className="h-4 w-4" />
                  </button>
                )
              )}
              {(lockedRoom || roomNumber) ? (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-gold/50 bg-black/50 backdrop-blur px-3 py-1 text-xs font-medium text-[#f4e4c3]">
                  {isRoomLocked && <Lock className="h-3 w-3 text-gold" />}
                  Room {lockedRoom || roomNumber} · {prop?.name || "Hotel Excella"}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-gold/40 bg-black/45 backdrop-blur px-3 py-1 text-xs font-medium text-[#f4e4c3]">
                  {prop?.name || "In-Room Dining"}
                </span>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {prop?.phone && (
                <a
                  href={`tel:${prop.phone}`}
                  title="Call Reception"
                  className="inline-flex items-center gap-1 rounded-full border border-white/20 bg-black/45 backdrop-blur px-2.5 py-1.5 text-xs text-white/90 hover:border-gold/60"
                >
                  <Phone className="h-3 w-3 text-gold" />
                  <span className="hidden sm:inline">Reception</span>
                </a>
              )}
              <button
                type="button"
                onClick={() => {
                  reconcileCartWithLiveMenu(items);
                  setCheckoutOpen(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-full gold-gradient px-3 py-1.5 text-xs font-semibold text-charcoal shadow-md"
              >
                <ShoppingBag className="h-3.5 w-3.5" />
                <span>
                  {totalCount > 0 ? `${totalCount} · ${inr(totals.total)}` : "Cart · 0"}
                </span>
              </button>
            </div>
          </div>

          {/* Editorial Hero Title & ETA Badge */}
          <div className="flex items-end justify-between gap-4">
            <div className="space-y-2 max-w-xl">
              <div className="flex items-center gap-3">
                {prop?.logoUrl ? (
                  <img src={prop.logoUrl} alt={prop.name} className="h-10 w-auto max-w-[100px] object-contain rounded bg-black/30 p-0.5" />
                ) : (
                  <div className="h-10 w-10 rounded-lg gold-gradient flex items-center justify-center text-charcoal shrink-0 shadow">
                    <UtensilsCrossed className="h-5 w-5" />
                  </div>
                )}
                <span className="inline-flex items-center gap-1.5 rounded-full border border-gold/40 bg-black/45 backdrop-blur px-2.5 py-1 text-[11px] font-medium text-[#f4e4c3]">
                  <Clock className="h-3 w-3 text-gold" />
                  Est. delivery: 20–30 mins
                </span>
              </div>
              <h1 className="font-display text-2xl sm:text-4xl font-medium tracking-tight text-white drop-shadow-sm">
                Fresh In-Room Dining, Delivered to Your Door
              </h1>
              <p className="text-xs sm:text-sm text-white/80">
                Freshly prepared room service · Prices excl. {foodTaxPercent}% GST (SAC {FOOD_SAC_CODE})
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Sticky Controls Bar (Search, Veg/Non-Veg Filter & Category Scroll Spy) */}
      <header className="sticky top-0 z-30 border-b border-border/80 bg-background/95 backdrop-blur-md">
        <div className="max-w-4xl mx-auto px-4 py-2.5 space-y-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[180px]">
              <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                value={queryText}
                onChange={(e) => setQueryText(e.target.value)}
                placeholder="Search biryani, dosa, curries, beverages…"
                className="w-full rounded-lg border border-border bg-input/60 pl-8 pr-8 py-2 text-base md:text-xs focus:outline-none focus:ring-2 focus:ring-gold/40"
              />
              {queryText && (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => setQueryText("")}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            <div className="inline-flex rounded-lg border border-border bg-card/80 p-0.5 text-[11px] shrink-0">
              {(["all", "veg", "non_veg"] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setDietFilter(k)}
                  className={cn(
                    "inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md transition",
                    dietFilter === k ? "bg-gold-soft text-gold font-medium" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {k === "veg" && <span className="h-2 w-2 rounded-full bg-emerald-500" />}
                  {k === "non_veg" && <span className="h-2 w-2 rounded-full bg-rose-500" />}
                  <span>
                    {k === "all"
                      ? `All (${items.length})`
                      : k === "veg"
                        ? `Veg (${vegCount})`
                        : `Non-Veg (${nonVegCount})`}
                  </span>
                </button>
              ))}
            </div>
          </div>

          {/* Horizontal Category Pills (Sticky & Smooth Scroll) */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 no-scrollbar">
            {categories.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => {
                  setSelectedCategory(cat);
                  if (cat === "All") {
                    window.scrollTo({ top: 0, behavior: "smooth" });
                  } else {
                    const target = document.getElementById(slugCategory(cat));
                    target?.scrollIntoView({ behavior: "smooth", block: "start" });
                  }
                }}
                className={cn(
                  "shrink-0 rounded-full px-3 py-1 text-xs border transition",
                  selectedCategory === cat
                    ? "border-gold/50 bg-gold-soft text-gold font-medium"
                    : "border-border bg-card/60 text-muted-foreground hover:text-foreground",
                )}
              >
                {cat}
              </button>
            ))}
          </div>
        </div>
      </header>

      {/* Menu Grid */}
      <main className="max-w-4xl mx-auto px-4 py-5 space-y-7">
        {groupedByCategory.length === 0 ? (
          <div className="luxe-card rounded-xl p-10 text-center space-y-2">
            <UtensilsCrossed className="h-8 w-8 text-muted-foreground/40 mx-auto" />
            <div className="text-sm font-medium">No dishes match your filter</div>
            <p className="text-xs text-muted-foreground">Try clearing your search or switching back to All categories.</p>
          </div>
        ) : (
          groupedByCategory.map(([cat, dishes]) => (
            <section
              key={cat}
              id={slugCategory(cat)}
              data-category={cat}
              className="space-y-3 scroll-mt-44"
            >
              <div className="flex items-center justify-between border-b border-border/60 pb-1.5">
                <h2 className="font-display text-lg text-foreground">{cat}</h2>
                <span className="text-[11px] text-muted-foreground">{dishes.length} items</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {dishes.map((item) => {
                  const inCartQty = cart[item.id]?.qty ?? 0;
                  const imgSrc = resolveMenuImageUrl(item.image_url);
                  const veg = isVegType(item.dietary_type);
                  return (
                    <div
                      key={item.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => openDishDetail(item)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          openDishDetail(item);
                        }
                      }}
                      className="luxe-card rounded-xl p-3.5 flex gap-3 justify-between cursor-pointer hover:border-gold/50 transition text-left"
                    >
                      <div className="flex-1 min-w-0 flex flex-col justify-between gap-2">
                        <div className="space-y-1">
                          <div className="flex items-start gap-1.5">
                            <span className="mt-0.5"><DietaryBadge dietaryType={item.dietary_type} name={item.name} /></span>
                            <h3 className="text-sm sm:text-[15px] font-medium leading-snug line-clamp-2">{item.name}</h3>
                          </div>
                          <div className="flex items-baseline gap-1.5">
                            <span className="text-sm font-semibold text-foreground tabular-nums">
                              {inr(Number(item.guest_price ?? 0))}
                            </span>
                            <span className="text-[10px] text-muted-foreground">
                              Excl. {foodTaxPercent}% GST
                            </span>
                          </div>
                          {item.description && (
                            <p className="text-[11px] text-muted-foreground line-clamp-2">{item.description}</p>
                          )}
                        </div>
                      </div>

                      {/* Swiggy-Style Thumbnail + Anchored + ADD / Stepper */}
                      <div className="relative shrink-0 pb-3">
                        <MenuDishThumb src={imgSrc} alt={item.name} category={item.category} />
                        <div
                          className="absolute left-1/2 -translate-x-1/2 bottom-0 z-10"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {inCartQty === 0 ? (
                            <button
                              type="button"
                              onClick={() => addItem(item)}
                              className="inline-flex min-w-[74px] items-center justify-center gap-0.5 rounded-lg border border-gold/70 bg-card px-2.5 py-1 text-[11px] font-bold uppercase tracking-wide text-gold shadow-md hover:bg-gold-soft transition"
                            >
                              <Plus className="h-3 w-3" /> Add
                            </button>
                          ) : (
                            <div className="inline-flex min-w-[78px] items-center justify-between gap-1 rounded-lg gold-gradient px-1.5 py-1 text-[11px] font-bold text-charcoal shadow-md">
                              <button
                                type="button"
                                aria-label={`Remove one ${item.name}`}
                                onClick={() => updateQty(item.id, -1)}
                                className="p-0.5"
                              >
                                <Minus className="h-3 w-3" />
                              </button>
                              <span className="tabular-nums min-w-[14px] text-center">{inCartQty}</span>
                              <button
                                type="button"
                                aria-label={`Add one more ${item.name}`}
                                onClick={() => updateQty(item.id, 1)}
                                className="p-0.5"
                              >
                                <Plus className="h-3 w-3" />
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          ))
        )}
      </main>

      {/* Floating Quick-Jump "Browse Menu" FAB */}
      {groupedByCategory.length > 1 && (
        <button
          type="button"
          onClick={() => setBrowseMenuOpen(true)}
          aria-label="Browse menu categories"
          className={cn(
            "fixed right-4 z-40 inline-flex items-center gap-2 rounded-full border border-gold/60 bg-charcoal/95 text-[#f4e4c3] px-4 py-2.5 text-xs font-semibold shadow-xl backdrop-blur hover:scale-105 transition",
            totalCount > 0 ? "bottom-24" : "bottom-5",
          )}
        >
          <Menu className="h-4 w-4 text-gold" />
          <span>Menu ({items.length})</span>
        </button>
      )}

      {/* Quick-Jump Category Bottom Sheet */}
      {browseMenuOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setBrowseMenuOpen(false)}
        >
          <div
            className="w-full sm:max-w-sm rounded-t-2xl sm:rounded-2xl border border-gold/40 bg-card p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-3 shadow-2xl max-h-[80vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-border/60 pb-2.5">
              <h3 className="font-display text-lg">Browse Menu</h3>
              <button
                type="button"
                onClick={() => setBrowseMenuOpen(false)}
                aria-label="Close browse menu"
                className="rounded-md p-1 text-muted-foreground hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-1">
              {groupedByCategory.map(([cat, dishes]) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => {
                    setSelectedCategory(cat);
                    setBrowseMenuOpen(false);
                    const target = document.getElementById(slugCategory(cat));
                    target?.scrollIntoView({ behavior: "smooth", block: "start" });
                  }}
                  className={cn(
                    "w-full flex items-center justify-between rounded-lg px-3 py-2.5 text-sm transition",
                    selectedCategory === cat
                      ? "bg-gold-soft text-gold font-medium"
                      : "hover:bg-muted/60 text-foreground",
                  )}
                >
                  <span>{cat}</span>
                  <span className="text-xs text-muted-foreground tabular-nums">{dishes.length}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Sticky Floating Bottom Cart Pill */}
      {totalCount > 0 && (
        <div className="fixed bottom-0 inset-x-0 z-40 p-3 bg-gradient-to-t from-background via-background/95 to-transparent">
          <div className="max-w-4xl mx-auto">
            <button
              type="button"
              onClick={() => {
                reconcileCartWithLiveMenu(items);
                setCheckoutOpen(true);
              }}
              className="w-full rounded-xl gold-gradient px-4 py-3 flex items-center justify-between text-charcoal shadow-xl"
            >
              <div className="flex items-center gap-2.5 text-left">
                <ShoppingBag className="h-5 w-5" />
                <div>
                  <div className="text-xs font-semibold">
                    {totalCount} {totalCount === 1 ? "Item" : "Items"} · {inr(totals.total)}
                  </div>
                  <div className="text-[10px] opacity-80">
                    Incl. {foodTaxPercent}% GST ({inr(totals.subtotal)} + {inr(totals.taxes)})
                  </div>
                </div>
              </div>
              <span className="text-xs font-semibold uppercase tracking-wider">View Cart →</span>
            </button>
          </div>
        </div>
      )}

      {/* Swiggy-Style Dish Detail Modal */}
      {detailItem && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setDetailItem(null)}
        >
          <div
            className="w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl border border-border bg-card overflow-hidden max-h-[90vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            {resolveMenuImageUrl(detailItem.image_url) && (
              <div className="relative h-56 w-full bg-muted/40">
                <img
                  src={resolveMenuImageUrl(detailItem.image_url)!}
                  alt={detailItem.name}
                  className="h-full w-full object-cover"
                />
                <button
                  type="button"
                  onClick={() => setDetailItem(null)}
                  className="absolute top-3 right-3 rounded-full bg-black/70 p-1.5 text-white hover:bg-black"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            )}
            <div className="p-5 space-y-4 overflow-y-auto">
              <div className="flex items-start justify-between gap-2">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <DietaryBadge dietaryType={detailItem.dietary_type} name={detailItem.name} />
                    <span className="text-[11px] uppercase tracking-wider text-muted-foreground">
                      {detailItem.category}
                    </span>
                  </div>
                  <h3 className="font-display text-xl text-foreground">{detailItem.name}</h3>
                </div>
                {!resolveMenuImageUrl(detailItem.image_url) && (
                  <button
                    type="button"
                    onClick={() => setDetailItem(null)}
                    className="rounded-md p-1 text-muted-foreground hover:text-foreground"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>

              {detailItem.description && (
                <p className="text-xs text-muted-foreground leading-relaxed">{detailItem.description}</p>
              )}

              <label className="block space-y-1">
                <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
                  Dish Preference / Cooking Note (optional)
                </span>
                <input
                  value={detailNote}
                  onChange={(e) => setDetailNote(e.target.value)}
                  placeholder="e.g. Less spicy, extra raita, no onion…"
                  className="w-full rounded-md border border-border bg-input/60 px-3 py-2 text-base md:text-xs"
                />
              </label>

              <div className="flex items-center gap-3 pt-1">
                <div className="inline-flex items-center gap-3 rounded-lg border border-border bg-secondary/40 px-3 py-2 text-sm">
                  <button
                    type="button"
                    onClick={() => setDetailQty((q) => Math.max(1, q - 1))}
                    className="p-0.5 hover:text-gold"
                  >
                    <Minus className="h-4 w-4" />
                  </button>
                  <span className="tabular-nums font-semibold min-w-[20px] text-center">{detailQty}</span>
                  <button
                    type="button"
                    onClick={() => setDetailQty((q) => Math.min(50, q + 1))}
                    className="p-0.5 hover:text-gold"
                  >
                    <Plus className="h-4 w-4" />
                  </button>
                </div>
                <button
                  type="button"
                  onClick={commitDishDetail}
                  className="flex-1 rounded-lg gold-gradient px-4 py-2.5 text-sm font-semibold text-charcoal"
                >
                  Add to Order · {inr(Number(detailItem.guest_price ?? 0) * detailQty)}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Checkout Drawer / Modal */}
      {checkoutOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
          <form
            onSubmit={handleSubmitOrder}
            className="w-full sm:max-w-lg rounded-t-2xl sm:rounded-2xl border border-border bg-card p-5 max-h-[92vh] overflow-y-auto space-y-4"
          >
            <div className="flex items-center justify-between border-b border-border pb-3">
              <div>
                <h3 className="font-display text-lg">Confirm Room Order</h3>
                <p className="text-[11px] text-muted-foreground">{prop?.name}</p>
              </div>
              <button
                type="button"
                onClick={() => setCheckoutOpen(false)}
                className="rounded-md p-1.5 text-muted-foreground hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {reconcileNotice && (
              <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-300">
                {reconcileNotice}
              </div>
            )}

            <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
              {cartLines.map(({ item, qty }) => (
                <div key={item.id} className="flex items-center justify-between gap-2 text-xs py-1 border-b border-border/40">
                  <div className="min-w-0 flex-1">
                    <div className="font-medium truncate">{item.name}</div>
                    <div className="text-[11px] text-muted-foreground">
                      {inr(Number(item.guest_price ?? 0))} × {qty}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <div className="inline-flex items-center gap-1.5 rounded border border-border px-1.5 py-0.5">
                      <button type="button" onClick={() => updateQty(item.id, -1)}><Minus className="h-3 w-3" /></button>
                      <span className="tabular-nums">{qty}</span>
                      <button type="button" onClick={() => updateQty(item.id, 1)}><Plus className="h-3 w-3" /></button>
                    </div>
                    <span className="font-medium w-16 text-right">
                      {inr(Number(item.guest_price ?? 0) * qty)}
                    </span>
                  </div>
                </div>
              ))}
            </div>

            <div className="rounded-lg border border-border bg-background/50 p-3 text-xs space-y-1">
              <div className="flex justify-between text-muted-foreground">
                <span>Menu Subtotal (Tax-Exclusive)</span>
                <span>{inr(totals.subtotal)}</span>
              </div>
              <div className="flex justify-between text-muted-foreground">
                <span>Food GST ({foodTaxPercent}%, SAC {FOOD_SAC_CODE})</span>
                <span>{inr(totals.taxes)}</span>
              </div>
              <div className="flex justify-between pt-1.5 border-t border-border/60 font-semibold text-sm">
                <span>Payable Total</span>
                <span className="text-gold">{inr(totals.total)}</span>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="text-[11px] uppercase tracking-wider text-muted-foreground">Guest Name *</span>
                <input
                  required
                  value={guestName}
                  onChange={(e) => setGuestName(e.target.value)}
                  placeholder="Your full name"
                  className="w-full rounded-md border border-border bg-input/60 px-3 py-2 text-base md:text-sm"
                />
              </label>

              <div className="space-y-1">
                <span className="text-[11px] uppercase tracking-wider text-muted-foreground flex items-center gap-1">
                  Room Number {isRoomLocked && <Lock className="h-3 w-3 text-gold" />}
                </span>
                {multiRooms.length > 1 ? (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {multiRooms.map((rn) => {
                      const active = (roomNumber || multiRooms[0]) === rn;
                      return (
                        <button
                          key={rn}
                          type="button"
                          onClick={() => setRoomNumber(rn)}
                          className={cn(
                            "rounded-full px-3 py-1 text-xs font-medium border transition",
                            active
                              ? "border-gold bg-gold-soft text-gold"
                              : "border-border bg-input/60 text-muted-foreground hover:text-foreground",
                          )}
                        >
                          Room {rn}
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <input
                    value={lockedRoom || roomNumber}
                    readOnly={isRoomLocked}
                    onChange={(e) => { if (!isRoomLocked) setRoomNumber(e.target.value); }}
                    placeholder="e.g. 204 (or Walk-in)"
                    className={cn(
                      "w-full rounded-md border border-border px-3 py-2 text-base md:text-sm",
                      isRoomLocked ? "bg-muted/50 text-gold font-medium cursor-not-allowed" : "bg-input/60",
                    )}
                  />
                )}
              </div>
            </div>

            <div className="space-y-1">
              <span className="text-[11px] uppercase tracking-wider text-muted-foreground">Mobile Number *</span>
              <PhoneField value={phone} onChange={setPhone} showError />
            </div>

            <label className="block space-y-1">
              <span className="text-[11px] uppercase tracking-wider text-muted-foreground">Booking Reference (Optional)</span>
              <input
                value={bookingReference}
                onChange={(e) => setBookingReference(e.target.value.toUpperCase())}
                placeholder="e.g. HEXB-DEDA7A"
                className="w-full rounded-md border border-border bg-input/60 px-3 py-2 text-base md:text-sm uppercase"
              />
              <p className="text-[11px] text-muted-foreground">
                If left blank, please ensure your Room Number and WhatsApp Mobile match your check-in details.
              </p>
            </label>

            <label className="block space-y-1">
              <span className="text-[11px] uppercase tracking-wider text-muted-foreground">Special Instructions</span>
              <textarea
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Spice preference, allergies, cutlery request…"
                className="w-full rounded-md border border-border bg-input/60 px-3 py-2 text-base md:text-xs"
              />
            </label>

            <button
              type="submit"
              disabled={submitting || cartLines.length === 0}
              className="w-full inline-flex items-center justify-center gap-2 rounded-lg gold-gradient px-4 py-3 text-sm font-semibold text-charcoal disabled:opacity-50"
            >
              {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
              {submitting ? "Placing Order…" : `Place Order · ${inr(totals.total)}`}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}

function DietaryBadge({ dietaryType, name }: { dietaryType: string; name?: string }) {
  const veg = isVegType(dietaryType, name);
  const nonVeg = isNonVegType(dietaryType, name);
  if (veg) {
    return (
      <span
        className="h-3.5 w-3.5 rounded-[2px] border border-emerald-500 flex items-center justify-center shrink-0"
        title="Vegetarian"
      >
        <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
      </span>
    );
  }
  if (nonVeg) {
    return (
      <span
        className="h-3.5 w-3.5 rounded-[2px] border border-rose-600 flex items-center justify-center shrink-0"
        title="Non-Vegetarian"
      >
        <svg viewBox="0 0 10 10" className="h-2 w-2 fill-rose-600" aria-hidden="true">
          <polygon points="5,1.5 9,8.5 1,8.5" />
        </svg>
      </span>
    );
  }
  return (
    <span
      className="h-3.5 w-3.5 rounded-[2px] border border-muted-foreground/60 bg-muted/40 flex items-center justify-center shrink-0"
      title={dietaryType || "General"}
    >
      <span className="h-1.5 w-1.5 rounded-full bg-muted-foreground/80" />
    </span>
  );
}

function MenuDishThumb({ src, alt, category }: { src: string | null | undefined; alt: string; category?: string }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) {
    return (
      <div
        className="h-[88px] w-[88px] rounded-xl border border-gold/25 bg-gradient-to-br from-gold-soft/70 via-card to-muted/60 flex flex-col items-center justify-center gap-1 shrink-0 px-1 text-center"
        aria-label={alt}
      >
        <UtensilsCrossed className="h-5 w-5 text-gold/80" />
        {category && (
          <span className="text-[9px] font-medium uppercase tracking-wider text-muted-foreground line-clamp-1">
            {category}
          </span>
        )}
      </div>
    );
  }
  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
      className="h-[88px] w-[88px] rounded-xl object-cover border border-border/60 shrink-0 bg-muted/30"
    />
  );
}
