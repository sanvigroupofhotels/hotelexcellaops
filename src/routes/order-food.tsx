import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ClipboardList, Clock, Loader2, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { setBrowserTabBranding } from "@/lib/dynamic-favicon";
import { DEFAULT_PROPERTY_ID, getPropertyDomainConfig, getPublicFoodMenuUrl } from "@/lib/property-domain";
import {
  computeGuestFoodTotals,
  DEFAULT_FOOD_GST_PERCENT,
  getFoodOrderingWindowStatus,
  getGuestCancelRemainingSeconds,
  getKitchenAvailabilityStatus,
  matchesDietFilter,
  MEAL_SECTION_LABELS,
  MEAL_SECTIONS,
  resolveDiningTimelineStep,
  resolveItemMealSection,
  sortMenuItemsByPriceAsc,
  type KitchenAvailabilityStatus,
  type MealSection,
} from "@/lib/food-ordering-core";
import {
  cancelFoodOrderFn,
  createPublicFoodOrderFn,
  getPublicFoodMenuFn,
  getPublicFoodOrderStatusFn,
} from "@/lib/food-ordering.functions";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { foodOrderPhoneError } from "@/lib/food-ordering-validation";
import {
  resolveRepeatOrderItems,
  sortDiningCategories,
  suggestCartPairings,
  type LastOrderSnapshot,
} from "@/lib/food-ordering-dining";
import { DiningHeader } from "@/components/food-ordering/dining-header";
import { DiningCategoryNav } from "@/components/food-ordering/dining-category-nav";
import { DiningDishCard, type PublicMenuItem } from "@/components/food-ordering/dining-dish-card";
import { DishCustomizationSheet } from "@/components/food-ordering/dish-customization-sheet";
import {
  DiningDesktopCartTray,
  DiningMobileCartDock,
  type CartEntry,
} from "@/components/food-ordering/dining-cart-dock";
import { DiningCheckoutSheet } from "@/components/food-ordering/dining-checkout-sheet";
import { DiningOrderTracking, type PlacedFoodOrder } from "@/components/food-ordering/dining-order-tracking";
import {
  DiningEmptySearchState,
  DiningErrorState,
  DiningSkeletonState,
} from "@/components/food-ordering/dining-skeleton-states";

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
    links: [{ rel: "canonical", href: "https://foodmenu.hotelexcella.in" }],
    meta: [
      { title: "In-Room Dining Menu" },
      { name: "description", content: "Order freshly prepared in-room dining from Sanvi Group hotel kitchens." },
      { property: "og:title", content: "In-Room Dining Menu — Sanvi Group" },
      { property: "og:description", content: "Browse the live kitchen menu and order directly to your room." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex, nofollow" },
    ],
  }),
});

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
  const initialRoom = multiRooms.length <= 1 ? search.room?.trim() || "" : multiRooms[0] || "";
  const cartKey = foodCartStorageKey(propertyId);
  const submitLockRef = useRef(false);
  const clientOrderIdRef = useRef<string>(generateClientOrderUuid());
  const cartHydratedRef = useRef(false);

  const fetchMenu = useServerFn(getPublicFoodMenuFn);
  const submitOrder = useServerFn(createPublicFoodOrderFn);
  const cancelOrder = useServerFn(cancelFoodOrderFn);
  const fetchOrderStatus = useServerFn(getPublicFoodOrderStatusFn);

  const menuQ = useQuery({
    queryKey: ["public-food-menu", propertyId],
    queryFn: () => fetchMenu({ data: { property_id: propertyId } }),
  });

  const [queryText, setQueryText] = useState("");
  const [mealSection, setMealSection] = useState<"all" | MealSection>("all");
  const [dietFilter, setDietFilter] = useState<"all" | "veg" | "non_veg">("all");
  const [selectedCategory, setSelectedCategory] = useState<string>("All");
  const [detailItem, setDetailItem] = useState<PublicMenuItem | null>(null);
  const [cart, setCart] = useState<Record<string, CartEntry>>({});
  const [lastOrder, setLastOrder] = useState<LastOrderSnapshot | null>(null);
  const [checkoutOpen, setCheckoutOpen] = useState(false);

  const [guestName, setGuestName] = useState(search.name?.trim() || "");
  const [phone, setPhone] = useState(search.mobile?.trim() || "");
  const [roomNumber, setRoomNumber] = useState(initialRoom);
  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [confirmCancelOpen, setConfirmCancelOpen] = useState(false);
  const [cancelSecsLeft, setCancelSecsLeft] = useState(0);
  const [reconcileNotice, setReconcileNotice] = useState<string | null>(null);
  const [placedOrder, setPlacedOrder] = useState<PlacedFoodOrder | null>(null);
  const [savedActiveOrder, setSavedActiveOrder] = useState<PlacedFoodOrder | null>(null);
  const [refreshingStatus, setRefreshingStatus] = useState(false);
  const [statusLookupOpen, setStatusLookupOpen] = useState(false);
  const [lookupQuery, setLookupQuery] = useState(search.mobile?.trim() || "");
  const [lookupBusy, setLookupBusy] = useState(false);
  const [clockTickMs, setClockTickMs] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setClockTickMs(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);
  const orderingWindow = useMemo(() => getFoodOrderingWindowStatus(new Date(clockTickMs)), [clockTickMs]);

  const persistPlacedOrder = (ord: PlacedFoodOrder | null) => {
    if (typeof window === "undefined") return;
    try {
      const k = foodLastOrderStorageKey(propertyId);
      if (ord) {
        const raw = JSON.stringify(ord);
        window.localStorage.setItem(k, raw);
        window.sessionStorage.setItem(k, raw);
      } else {
        window.localStorage.removeItem(k);
        window.sessionStorage.removeItem(k);
      }
    } catch {
      // Ignore storage quota errors
    }
  };

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const k = foodLastOrderStorageKey(propertyId);
      const raw = window.localStorage.getItem(k) || window.sessionStorage.getItem(k);
      if (raw) {
        const parsed = JSON.parse(raw) as PlacedFoodOrder;
        if (parsed?.id && parsed?.created_at && Date.now() - new Date(parsed.created_at).getTime() < 24 * 3600_000) {
          setSavedActiveOrder(parsed);
          setPlacedOrder(parsed);
        }
      }
    } catch {
      // Ignore corrupt storage
    }
  }, [propertyId]);

  useEffect(() => {
    persistPlacedOrder(placedOrder);
    if (placedOrder) setSavedActiveOrder(placedOrder);
  }, [placedOrder, propertyId]);

  async function refreshPlacedOrderStatus(target: PlacedFoodOrder, silent = false) {
    if (!target?.id || !target?.order_reference) return;
    setRefreshingStatus(true);
    try {
      const live = await fetchOrderStatus({
        data: {
          property_id: propertyId,
          order_id: target.id,
          order_reference: target.order_reference,
        },
      });
      const updated: PlacedFoodOrder = {
        id: live.id,
        order_reference: live.order_reference,
        created_at: live.created_at,
        status: live.status,
        kot_statuses: live.kot_statuses,
        items: live.items,
        total: live.total,
        subtotal: live.subtotal,
        taxes: live.taxes,
        room_number: live.room_number,
        folio_charge_id: live.folio_charge_id,
        guestWhatsappUrl: live.guestWhatsappUrl,
        cancelled: live.cancelled,
      };
      setPlacedOrder(updated);
      setSavedActiveOrder(updated);
      persistPlacedOrder(updated);
    } catch (err: any) {
      if (!silent) toast.error(err?.message || "Could not refresh order status");
    } finally {
      setRefreshingStatus(false);
    }
  }

  useEffect(() => {
    if (!placedOrder || placedOrder.cancelled) return;
    if (resolveDiningTimelineStep(placedOrder.status, placedOrder.kot_statuses) >= 3) return;
    void refreshPlacedOrderStatus(placedOrder, true);
    const id = window.setInterval(() => {
      void refreshPlacedOrderStatus(placedOrder, true);
    }, 15_000);
    return () => window.clearInterval(id);
  }, [placedOrder?.id, placedOrder?.order_reference, placedOrder?.cancelled, placedOrder?.status]);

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
    if (search.room?.trim()) {
      setRoomNumber(search.room.trim());
    } else if (multiRooms.length > 0 && !multiRooms.includes(roomNumber)) {
      setRoomNumber(multiRooms[0]);
    }
  }, [search.room, multiRooms]);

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
      const rawLast = window.localStorage.getItem(`heos_last_food_order_${propertyId}`);
      if (rawLast) {
        const parsedLast = JSON.parse(rawLast) as LastOrderSnapshot;
        if (parsedLast && Array.isArray(parsedLast.items) && parsedLast.items.length > 0) {
          setLastOrder(parsedLast);
        }
      }
    } catch {
      // Ignore corrupt cart storage
    } finally {
      cartHydratedRef.current = true;
    }
  }, [cartKey, propertyId]);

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
    if (typeof document !== "undefined") {
      const canonical = document.querySelector('link[rel="canonical"]');
      if (canonical) canonical.setAttribute("href", getPublicFoodMenuUrl(propertyId));
    }
  }, [menuQ.data?.property, propertyId]);

  const rawItems = useMemo(() => (menuQ.data?.items ?? []) as PublicMenuItem[], [menuQ.data?.items]);
  const kitchens = useMemo(() => (menuQ.data?.kitchens ?? []) as any[], [menuQ.data?.kitchens]);
  const kitchenMap = useMemo(() => new Map(kitchens.map((k) => [k.id, k])), [kitchens]);

  const kitchenStatuses = useMemo(() => {
    const now = new Date(clockTickMs);
    return kitchens.map((k) => ({
      kitchen: k,
      status: getKitchenAvailabilityStatus(k, now) as KitchenAvailabilityStatus,
    }));
  }, [kitchens, clockTickMs]);

  const openKitchenIds = useMemo(
    () => new Set(kitchenStatuses.filter((x) => x.status.isOpen).map((x) => x.kitchen.id)),
    [kitchenStatuses],
  );
  const closedKitchenStatuses = useMemo(
    () => kitchenStatuses.filter((x) => !x.status.isOpen),
    [kitchenStatuses],
  );
  const allKitchensClosed = kitchens.length > 0 && openKitchenIds.size === 0;

  const items = useMemo(() => {
    if (kitchens.length === 0) return sortMenuItemsByPriceAsc(rawItems);
    return sortMenuItemsByPriceAsc(rawItems.filter((it) => openKitchenIds.has(it.kitchen_id)));
  }, [rawItems, kitchens.length, openKitchenIds]);

  const getItemSection = (it: any): MealSection =>
    it.resolved_meal_section ?? resolveItemMealSection(it, kitchenMap.get(it.kitchen_id));

  const mealSectionTabs = useMemo(() => {
    if (items.length === 0) return [];
    const counts = new Map<MealSection, number>();
    for (const it of items) {
      const sec = getItemSection(it);
      counts.set(sec, (counts.get(sec) ?? 0) + 1);
    }
    const tabs: Array<{ key: "all" | MealSection; label: string; count: number }> = [
      { key: "all", label: "All", count: items.length },
    ];
    for (const sec of MEAL_SECTIONS) {
      const count = counts.get(sec) ?? 0;
      if (count > 0) {
        tabs.push({ key: sec, label: MEAL_SECTION_LABELS[sec], count });
      }
    }
    return tabs;
  }, [items, kitchenMap]);

  useEffect(() => {
    if (mealSection !== "all" && !mealSectionTabs.some((t) => t.key === mealSection)) {
      setMealSection("all");
    }
  }, [mealSection, mealSectionTabs]);

  const sectionItems = useMemo(() => {
    if (mealSection === "all") return items;
    return items.filter((it) => getItemSection(it) === mealSection);
  }, [items, mealSection, kitchenMap]);

  const reconcileCartWithLiveMenu = (liveItems: PublicMenuItem[]) => {
    const liveMap = new Map(liveItems.map((it) => [it.id, it]));
    setCart((prev) => {
      const entries = Object.entries(prev);
      if (entries.length === 0) return prev;
      let changed = false;
      let removedAny = false;
      const repricedNames: string[] = [];
      const next: typeof prev = {};
      for (const [id, entry] of entries) {
        const live = liveMap.get(id);
        if (!live || !live.in_stock) {
          changed = true;
          removedAny = true;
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
      if (removedAny) {
        msgs.push(
          "Some items were removed from your cart because their availability changed. Please review your cart before continuing.",
        );
      }
      if (repricedNames.length > 0) msgs.push(`Updated price(s): ${repricedNames.join(", ")}`);
      const summary = msgs.join(" · ");
      setReconcileNotice(summary);
      toast.warning(summary);
      return next;
    });
  };

  useEffect(() => {
    if (menuQ.data) {
      reconcileCartWithLiveMenu(items);
    }
  }, [items, menuQ.data]);

  const categories = useMemo(() => {
    const seen = new Set<string>();
    for (const it of sectionItems) {
      if (!matchesDietFilter(dietFilter, it.dietary_type, it.name)) continue;
      seen.add(it.category);
    }
    return ["All", ...sortDiningCategories(Array.from(seen))];
  }, [sectionItems, dietFilter]);

  useEffect(() => {
    if (selectedCategory !== "All" && !categories.includes(selectedCategory)) {
      setSelectedCategory("All");
    }
  }, [categories, selectedCategory]);

  const filteredItems = useMemo(() => {
    const q = queryText.trim().toLowerCase();
    const list = sectionItems.filter((it) => {
      if (!matchesDietFilter(dietFilter, it.dietary_type, it.name)) return false;
      if (q) {
        const hay = `${it.name} ${it.category} ${it.description}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    return sortMenuItemsByPriceAsc(list);
  }, [sectionItems, dietFilter, queryText]);

  const groupedByCategory = useMemo(() => {
    const map = new Map<string, PublicMenuItem[]>();
    for (const it of filteredItems) {
      const cat = (it.category ?? "").trim();
      if (!cat) continue;
      const arr = map.get(cat) ?? [];
      arr.push(it);
      map.set(cat, arr);
    }
    const orderedKeys = sortDiningCategories(
      Array.from(map.keys()).filter((cat) => cat && cat.trim() !== "" && (map.get(cat)?.length ?? 0) > 0),
    );
    return orderedKeys.map((cat) => [cat, sortMenuItemsByPriceAsc(map.get(cat) ?? [])] as const);
  }, [filteredItems]);

  const slugCategory = (cat: string) => `cat-${cat.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;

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
      { rootMargin: "-160px 0px -65% 0px", threshold: 0.05 },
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
    () => sectionItems.filter((i) => matchesDietFilter("veg", i.dietary_type, i.name)).length,
    [sectionItems],
  );
  const nonVegCount = useMemo(
    () => sectionItems.filter((i) => matchesDietFilter("non_veg", i.dietary_type, i.name)).length,
    [sectionItems],
  );
  const upsellItems = useMemo(
    () => suggestCartPairings(cartLines.map((c) => c.item), items, 3),
    [cartLines, items],
  );
  const repeatPreview = useMemo(
    () => resolveRepeatOrderItems(lastOrder, items),
    [lastOrder, items],
  );

  function handleRepeatLastOrder() {
    if (repeatPreview.matched.length === 0) {
      toast.info("Items from your last order are currently unavailable.");
      return;
    }
    setCart((prev) => {
      const next = { ...prev };
      for (const entry of repeatPreview.matched) {
        const existing = next[entry.item.id];
        next[entry.item.id] = {
          item: entry.item,
          qty: (existing?.qty ?? 0) + entry.qty,
          notes: entry.notes ?? existing?.notes,
        };
      }
      return next;
    });
    toast.success(
      `Added ${repeatPreview.matched.reduce((s, m) => s + m.qty, 0)} item(s) from your last order`,
    );
  }

  function addItem(item: PublicMenuItem, qty = 1, itemNote?: string) {
    if (!orderingWindow.isOpen) {
      toast.error(orderingWindow.closedMessage);
      return;
    }
    setCart((prev) => {
      const existing = prev[item.id];
      return {
        ...prev,
        [item.id]: {
          item,
          qty: (existing?.qty ?? 0) + qty,
          notes: itemNote !== undefined ? itemNote.trim() || undefined : existing?.notes,
        },
      };
    });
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
    if (!orderingWindow.isOpen) {
      toast.error(orderingWindow.closedMessage);
      return;
    }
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
        search.source === "portal" ? "portal" : search.room?.trim() ? "qr" : "order_food";
      const res = await submitOrder({
        data: {
          property_id: propertyId,
          guest_name: guestName.trim(),
          phone: phone.trim(),
          room_number: roomNumber.trim() || null,
          notes: notes.trim() || null,
          source: src,
          booking_reference: search.ref?.trim() || null,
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
      const nextPlacedOrder: PlacedFoodOrder = {
        id: created.id,
        order_reference: created.order_reference,
        created_at: created.created_at || new Date().toISOString(),
        status: created.status || "received",
        kot_statuses: ((res as any).kots ?? []).map((k: any) => String(k.status ?? "new")),
        items: cartLines.map((c) => ({
          item_name: c.item.name,
          quantity: c.qty,
          notes: c.notes ?? null,
        })),
        total: created.total,
        subtotal: created.subtotal,
        taxes: created.taxes,
        room_number: created.room_number,
        folio_charge_id: created.folio_charge_id ?? null,
        guestWhatsappUrl: (res as any).guestWhatsappUrl ?? null,
        cancelled: created.status === "cancelled",
      };
      // Save locally BEFORE navigating so returning from WhatsApp lands on live status
      persistPlacedOrder(nextPlacedOrder);
      setSavedActiveOrder(nextPlacedOrder);
      setPlacedOrder(nextPlacedOrder);
      const nextLastOrder: LastOrderSnapshot = {
        orderReference: created.order_reference,
        savedAt: new Date().toISOString(),
        items: cartLines.map((c) => ({
          id: c.item.id,
          name: c.item.name,
          qty: c.qty,
          notes: c.notes,
        })),
      };
      setLastOrder(nextLastOrder);
      setCart({});
      if (typeof window !== "undefined") {
        try {
          window.localStorage.removeItem(cartKey);
          window.localStorage.setItem(`heos_last_food_order_${propertyId}`, JSON.stringify(nextLastOrder));
        } catch {
          // Ignore
        }
      }
      clientOrderIdRef.current = generateClientOrderUuid();
      setCheckoutOpen(false);
      toast.success(`Order #${created.order_reference} sent to reception & kitchen!`);
      if (!nextPlacedOrder.cancelled && nextPlacedOrder.guestWhatsappUrl && typeof window !== "undefined") {
        window.location.href = nextPlacedOrder.guestWhatsappUrl;
      }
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
    return <DiningSkeletonState />;
  }

  if (menuQ.isError) {
    const fallbackTel = menuQ.data?.property?.phone || getPropertyDomainConfig(propertyId).defaultPhone || "";
    return <DiningErrorState phone={fallbackTel} onRetry={() => void menuQ.refetch()} />;
  }

  const prop = menuQ.data?.property;
  const hotelName = prop?.name || getPropertyDomainConfig(propertyId).name;
  const deskPhone = prop?.phone || getPropertyDomainConfig(propertyId).defaultPhone || "";

  return (
    <div className="min-h-screen bg-[#FBF9F6] text-[#1E1B19] pb-24 lg:pb-12 overflow-x-clip">
      <DiningHeader
        hotelName={hotelName}
        logoUrl={prop?.logoUrl}
        roomNumber={roomNumber}
        multiRooms={multiRooms}
        deskPhone={deskPhone}
        onChangeRoom={setRoomNumber}
      />

      {placedOrder ? (
        <DiningOrderTracking
          order={placedOrder}
          propertyId={propertyId}
          cancelSecsLeft={cancelSecsLeft}
          cancelling={cancelling}
          confirmCancelOpen={confirmCancelOpen}
          onPromptCancel={() => setConfirmCancelOpen(true)}
          onDismissCancel={() => setConfirmCancelOpen(false)}
          onConfirmCancel={() => void handleGuestCancelOrder()}
          onOrderMore={() => setPlacedOrder(null)}
          onRefreshStatus={() => void refreshPlacedOrderStatus(placedOrder)}
          refreshing={refreshingStatus}
        />
      ) : (
        <>
          <div className="border-b border-[#EAE6DF]/70 bg-[#FBF9F6]">
            <div className="mx-auto max-w-6xl px-4 md:px-6 py-2">
              <button
                type="button"
                onClick={() => {
                  if (savedActiveOrder) {
                    setPlacedOrder(savedActiveOrder);
                    void refreshPlacedOrderStatus(savedActiveOrder, true);
                  } else {
                    setLookupQuery(roomNumber || lastOrder?.orderReference || "");
                    setStatusLookupOpen(true);
                  }
                }}
                className="w-full sm:w-auto min-h-[40px] rounded-xl border border-[#EAE6DF] bg-white px-4 py-2 text-xs font-semibold text-[#1E1B19] hover:border-[#D0A54E] inline-flex items-center justify-center gap-2 shadow-xs transition-colors"
              >
                <ClipboardList className="h-4 w-4 text-[#7B5802] shrink-0" />
                <span>Check Previous Order Status</span>
              </button>
            </div>
          </div>

          <DiningCategoryNav
            categories={categories}
            selectedCategory={selectedCategory}
            mealSection={mealSection}
            mealSectionTabs={mealSectionTabs}
            onChangeMealSection={setMealSection}
            dietFilter={dietFilter}
            totalItemsCount={sectionItems.length}
            vegCount={vegCount}
            nonVegCount={nonVegCount}
            queryText={queryText}
            onChangeQuery={setQueryText}
            onChangeDietFilter={setDietFilter}
            onSelectCategory={(cat) => {
              setSelectedCategory(cat);
              if (cat === "All") {
                window.scrollTo({ top: 0, behavior: "smooth" });
              } else {
                document.getElementById(slugCategory(cat))?.scrollIntoView({ behavior: "smooth", block: "start" });
              }
            }}
          />

          <main className="mx-auto max-w-6xl px-4 md:px-6 py-6">
            {!orderingWindow.isOpen ? (
              <div
                role="status"
                className="mb-4 flex items-start gap-2.5 rounded-xl border border-amber-400/70 bg-amber-50 px-4 py-3 text-xs sm:text-sm text-amber-950"
              >
                <Clock className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold">
                    Kitchen Closed ({orderingWindow.cutoffLabel} – {orderingWindow.reopenLabel} IST)
                  </p>
                  <p className="text-amber-900/80 mt-0.5">
                    We are not accepting new food orders right now. Ordering reopens at {orderingWindow.reopenLabel}. You can still browse the menu or check a previous order&apos;s status above.
                  </p>
                </div>
              </div>
            ) : allKitchensClosed ? (
              <div
                role="status"
                className="mb-4 flex items-start gap-2.5 rounded-xl border border-amber-400/70 bg-amber-50 px-4 py-3 text-xs sm:text-sm text-amber-950"
              >
                <Clock className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="font-semibold">Menu items are not available right now</p>
                  <p className="text-amber-900/85">
                    {(() => {
                      const nextOpens = closedKitchenStatuses
                        .map((x) => x.status.nextOpenLabel)
                        .filter((v): v is string => Boolean(v));
                      if (nextOpens.length > 0) {
                        return `Next available at ${nextOpens[0]}.`;
                      }
                      return "All items are temporarily unavailable right now.";
                    })()}
                  </p>
                </div>
              </div>
            ) : closedKitchenStatuses.length > 0 ? (
              <div
                role="status"
                className="mb-4 flex items-start gap-2.5 rounded-xl border border-[#EAE6DF] bg-white px-4 py-2.5 text-xs text-[#1E1B19]/80"
              >
                <Clock className="h-4 w-4 text-[#7B5802] shrink-0 mt-0.5" />
                <div className="space-y-0.5">
                  {(() => {
                    const grouped = new Map<string, { section: MealSection | null; nextOpen: string | null }>();
                    for (const { kitchen, status } of closedKitchenStatuses) {
                      const kitchenItems = rawItems.filter((it: any) => it.kitchen_id === kitchen.id);
                      const sections = new Set<MealSection>();
                      for (const it of kitchenItems) {
                        sections.add(getItemSection(it));
                      }
                      if (sections.size === 0) {
                        const secKey = kitchen.default_meal_section as MealSection | null | undefined;
                        if (secKey && secKey in MEAL_SECTION_LABELS) {
                          sections.add(secKey);
                        }
                      }
                      if (sections.size === 0) {
                        const key = `none|${status.nextOpenLabel ?? ""}`;
                        if (!grouped.has(key)) grouped.set(key, { section: null, nextOpen: status.nextOpenLabel });
                      } else {
                        for (const sec of sections) {
                          const key = `${sec}|${status.nextOpenLabel ?? ""}`;
                          if (!grouped.has(key)) grouped.set(key, { section: sec, nextOpen: status.nextOpenLabel });
                        }
                      }
                    }
                    return Array.from(grouped.entries()).map(([key, info]) => {
                      const hasOpenInSection =
                        info.section != null && mealSectionTabs.some((t) => t.key === info.section);
                      const secLabel = info.section
                        ? hasOpenInSection
                          ? `Some ${MEAL_SECTION_LABELS[info.section]} items`
                          : `${MEAL_SECTION_LABELS[info.section]} items`
                        : "Some menu items";
                      return (
                        <p key={key}>
                          {info.nextOpen
                            ? `${secLabel} are not available right now — next available at ${info.nextOpen}.`
                            : `${secLabel} are temporarily unavailable right now.`}
                        </p>
                      );
                    });
                  })()}
                </div>
              </div>
            ) : null}

            {reconcileNotice && (
              <div className="mb-4 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-xs text-amber-900">
                {reconcileNotice}
              </div>
            )}

            {totalCount === 0 && repeatPreview.matched.length > 0 && (
              <div className="mb-4 flex items-center justify-between gap-3 rounded-2xl border border-[#D0A54E]/45 bg-white px-4 py-2.5 shadow-xs">
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-[#1E1B19]">
                    Repeat Last Order{lastOrder?.orderReference ? ` · #${lastOrder.orderReference}` : ""}
                  </p>
                  <p className="text-[11px] text-[#1E1B19]/65 truncate">
                    {repeatPreview.matched.map((m) => `${m.qty}× ${m.item.name}`).join(", ")}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleRepeatLastOrder}
                  className="shrink-0 inline-flex items-center gap-1.5 rounded-full bg-[#1E1B19] px-3.5 py-1.5 text-xs font-semibold text-[#FBF9F6] hover:bg-[#312d2a] transition-colors"
                >
                  <RotateCcw className="h-3.5 w-3.5 text-[#D0A54E]" />
                  <span>Repeat</span>
                </button>
              </div>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              <div className="lg:col-span-8 space-y-8">
                {groupedByCategory.length === 0 ? (
                  allKitchensClosed && orderingWindow.isOpen ? null : (
                    <DiningEmptySearchState
                      onClearFilters={() => {
                        setQueryText("");
                        setMealSection("all");
                        setDietFilter("all");
                        setSelectedCategory("All");
                      }}
                    />
                  )
                ) : (
                  groupedByCategory.map(([cat, catItems]) => (
                    <section key={cat} id={slugCategory(cat)} data-category={cat} className="scroll-mt-44 space-y-3">
                      <div className="flex items-baseline justify-between border-b border-[#EAE6DF] pb-1.5">
                        <h2 className="font-serif text-xl sm:text-2xl font-semibold text-[#1E1B19]">{cat}</h2>
                        <span className="text-xs font-medium text-[#7B5802]">
                          {catItems.length} {catItems.length === 1 ? "dish" : "dishes"}
                        </span>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                        {catItems.map((it) => {
                          const entry = cart[it.id];
                          return (
                            <DiningDishCard
                              key={it.id}
                              item={it}
                              qty={entry?.qty ?? 0}
                              note={entry?.notes}
                              onInstantAdd={() => addItem(it, 1)}
                              onUpdateQty={(delta) => updateQty(it.id, delta)}
                              onCustomize={() => setDetailItem(it)}
                            />
                          );
                        })}
                      </div>
                    </section>
                  ))
                )}
              </div>

              <DiningDesktopCartTray
                cartLines={cartLines}
                subtotal={totals.subtotal}
                taxes={totals.taxes}
                grandTotal={totals.total}
                foodTaxPercent={foodTaxPercent}
                roomNumber={roomNumber}
                onUpdateQty={updateQty}
                onCustomizeItem={setDetailItem}
                onOpenCheckout={() => setCheckoutOpen(true)}
              />
            </div>
          </main>

          <DiningMobileCartDock
            totalCount={totalCount}
            grandTotal={totals.total}
            onOpenCheckout={() => setCheckoutOpen(true)}
          />

          <DishCustomizationSheet
            item={detailItem}
            initialQty={detailItem ? cart[detailItem.id]?.qty ?? 1 : 1}
            initialRawNote={detailItem ? cart[detailItem.id]?.notes : ""}
            onClose={() => setDetailItem(null)}
            onSave={(qty, formattedNote) => {
              if (!detailItem) return;
              setCart((prev) => ({
                ...prev,
                [detailItem.id]: {
                  item: detailItem,
                  qty: Math.max(1, qty),
                  notes: formattedNote.trim() || undefined,
                },
              }));
              toast.success(`Updated ${detailItem.name} (${qty})`);
              setDetailItem(null);
            }}
          />

          <DiningCheckoutSheet
            open={checkoutOpen}
            cartLines={cartLines}
            subtotal={totals.subtotal}
            taxes={totals.taxes}
            grandTotal={totals.total}
            foodTaxPercent={foodTaxPercent}
            guestName={guestName}
            phone={phone}
            roomNumber={roomNumber}
            multiRooms={multiRooms}
            notes={notes}
            submitting={submitting}
            upsellItems={upsellItems}
            onAddUpsell={(item) => addItem(item, 1)}
            onChangeGuestName={setGuestName}
            onChangePhone={setPhone}
            onChangeRoomNumber={setRoomNumber}
            onChangeNotes={setNotes}
            onUpdateQty={updateQty}
            onSubmit={handleSubmitOrder}
            onClose={() => setCheckoutOpen(false)}
          />
        </>
      )}

      <Dialog open={statusLookupOpen} onOpenChange={setStatusLookupOpen}>
        <DialogContent className="max-w-sm bg-white text-[#1E1B19]">
          <DialogHeader>
            <DialogTitle className="font-serif text-xl">Check Previous Order Status</DialogTitle>
            <DialogDescription className="text-xs text-[#1E1B19]/70">
              Enter any one detail — Order ID, mobile number, room number, or booking ref — to pull up your latest food order.
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!lookupQuery.trim()) return;
              setLookupBusy(true);
              try {
                const live = await fetchOrderStatus({
                  data: {
                    property_id: propertyId,
                    query: lookupQuery.trim(),
                  },
                });
                const found: PlacedFoodOrder = {
                  id: live.id,
                  order_reference: live.order_reference,
                  created_at: live.created_at,
                  status: live.status,
                  kot_statuses: live.kot_statuses,
                  items: live.items,
                  total: live.total,
                  subtotal: live.subtotal,
                  taxes: live.taxes,
                  room_number: live.room_number,
                  folio_charge_id: live.folio_charge_id,
                  guestWhatsappUrl: live.guestWhatsappUrl,
                  cancelled: live.cancelled,
                };
                persistPlacedOrder(found);
                setSavedActiveOrder(found);
                setPlacedOrder(found);
                setStatusLookupOpen(false);
              } catch (err: any) {
                toast.error(err?.message || "Order not found");
              } finally {
                setLookupBusy(false);
              }
            }}
            className="space-y-3"
          >
            <div className="space-y-1.5">
              <label className="text-[11px] font-medium uppercase tracking-wider text-[#7B5802]">
                Order ID, Mobile, Room #, or Booking Ref
              </label>
              <Input
                value={lookupQuery}
                onChange={(e) => setLookupQuery(e.target.value)}
                placeholder="e.g. 103, 9876543210, FO-HEX-102, or HEXB-..."
                className="h-11 text-base sm:text-sm"
                autoFocus
                required
              />
            </div>
            <Button
              type="submit"
              disabled={lookupBusy || !lookupQuery.trim()}
              className="w-full h-11 bg-[#1E1B19] hover:bg-[#312d2a] text-[#FBF9F6]"
            >
              {lookupBusy && <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />}
              Find Latest Order
            </Button>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
