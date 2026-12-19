import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Plus, Trash2, Pencil, Loader2, Receipt, DoorOpen, UtensilsCrossed } from "lucide-react";
import { ReceptionFoodOrderDialog } from "@/components/kitchen/reception-food-order-dialog";
import {
  listBookingCharges, createBookingCharge, updateBookingCharge,
  deleteBookingCharge, chargesTotal, type BookingChargeRow,
} from "@/lib/booking-charges-api";
import { listBookingItems } from "@/lib/booking-items-api";
import { listRooms } from "@/lib/rooms-api";
import { useChargeCategories } from "@/hooks/use-charge-categories";
import { useUserRole } from "@/hooks/use-role";
import { useCurrentStaff } from "@/hooks/use-current-staff";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { NumField } from "@/components/num-field";
import { refreshAfterBookingMutation } from "@/lib/booking-pricing-sync";
import {
  EARLY_CHECK_IN_CATEGORY, LATE_CHECK_OUT_CATEGORY,
  resolveEarlyCheckInWindow, resolveLateCheckOutWindow, windowFee, to12h,
  chargeFinancials, parseExpectedFromNotes,
} from "@/lib/expected-times";
import { syncExpectedTimes } from "@/lib/expected-time-charges";
import { EXTRA_ADULT_RATE } from "@/lib/mock-data";
import { parseExtraAdultTag, withExtraAdultTag, stayNights } from "@/lib/extra-adult-charge";


const inr = (n: number) => `₹${Math.round(Number(n) || 0).toLocaleString("en-IN")}`;
/**
 * UAT-032 — Every In-house Charge line displays date AND time using the
 * exact same formatter used by the Payments list (see bookings_.$id.tsx)
 * so the entire booking timeline is visually consistent.
 */
const fmtDateTime = (s: string) =>
  new Date(s).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "short" });

export function InHouseChargesSection({
  bookingId,
  propertyId,
}: {
  bookingId: string;
  propertyId?: string | null;
}) {
  const qc = useQueryClient();
  const { isAdmin } = useUserRole();
  // Single source of truth: Charge Catalog (Operations → Charge Catalog).
  const { values: categories } = useChargeCategories();
  const [openForm, setOpenForm] = useState(false);
  const [foodModalOpen, setFoodModalOpen] = useState(false);
  const [editing, setEditing] = useState<BookingChargeRow | null>(null);
  const [defaultItemId, setDefaultItemId] = useState<string | null>(null);

  const q = useQuery({
    queryKey: ["booking-charges", bookingId],
    queryFn: () => listBookingCharges(bookingId),
  });
  // Milestone 3 — load booking items + rooms so charges can be attributed to
  // a specific operational room. Attribution is stored on booking_charges.item_id
  // (nullable). Financial totals still aggregate at booking level.
  const itemsQ = useQuery({
    queryKey: ["booking-items", bookingId],
    queryFn: () => listBookingItems(bookingId),
    enabled: !!bookingId,
  });
  const roomsQ = useQuery({ queryKey: ["rooms"], queryFn: () => listRooms() });
  const items = itemsQ.data ?? [];
  const rooms = roomsQ.data ?? [];
  const itemLabel = (itemId: string | null): string => {
    if (!itemId) return "Booking-level";
    const it = items.find((i: any) => i.id === itemId);
    if (!it) return "Booking-level";
    const room = rooms.find((r: any) => r.id === (it as any).assigned_room_id);
    const idx = items.findIndex((i: any) => i.id === itemId) + 1;
    return room ? `Room ${room.room_number}` : `Room Item ${idx}`;
  };

  const delMut = useMutation({
    mutationFn: (id: string) => deleteBookingCharge(id),
    onSuccess: async () => {
      toast.success("Charge deleted");
      // UAT-034: every financial mutation flows through the shared booking
      // totals engine so Balance Due / Total Payable never drift.
      await refreshAfterBookingMutation(qc, bookingId);
      qc.invalidateQueries({ queryKey: ["all-charge-totals"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Could not delete"),
  });

  const rows = q.data ?? [];
  const total = chargesTotal(rows);

  // Milestone 3 — group displayed charges by attributed operational room, with
  // an "Unattributed / Booking-level" bucket at the top. Aggregation stays
  // booking-level (Balance Due, invoice, taxes) — this is a presentation-only
  // grouping to prepare for future per-room folios.
  const grouped = useMemo(() => {
    const groups = new Map<string, BookingChargeRow[]>();
    for (const r of rows) {
      const key = r.item_id ?? "__booking__";
      const list = groups.get(key) ?? [];
      list.push(r);
      groups.set(key, list);
    }
    const ordered: Array<{ key: string; label: string; rows: BookingChargeRow[] }> = [];
    if (groups.has("__booking__")) {
      ordered.push({ key: "__booking__", label: "Booking-level", rows: groups.get("__booking__")! });
    }
    for (const it of items as any[]) {
      if (groups.has(it.id)) {
        ordered.push({ key: it.id, label: itemLabel(it.id), rows: groups.get(it.id)! });
      }
    }
    // Any orphan item_ids (item deleted after charge posted) fall through last.
    for (const [k, v] of groups.entries()) {
      if (k === "__booking__") continue;
      if (!ordered.some((g) => g.key === k)) ordered.push({ key: k, label: "Unlinked room", rows: v });
    }
    return ordered;
  }, [rows, items, rooms]);

  return (
    <div className="luxe-card rounded-xl p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Receipt className="h-4 w-4 text-gold" />
          <h3 className="font-display text-base">In-House Charges</h3>
        </div>
        <div className="ml-auto grid grid-cols-2 gap-2 shrink-0 w-full sm:w-auto sm:min-w-[260px]">
          <button
            type="button"
            onClick={() => setFoodModalOpen(true)}
            className="inline-flex h-10 sm:h-9 w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-md border border-gold/50 bg-gold-soft px-3 text-xs font-medium text-gold hover:bg-gold/20"
          >
            <UtensilsCrossed className="h-3.5 w-3.5 shrink-0" /> Order Food
          </button>
          <button
            onClick={() => { setEditing(null); setDefaultItemId(null); setOpenForm(true); }}
            className="inline-flex h-10 sm:h-9 w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-md gold-gradient px-3 text-xs font-medium text-charcoal"
          >
            <Plus className="h-3.5 w-3.5 shrink-0" /> Add Charge
          </button>
        </div>
      </div>

      {q.isLoading ? (
        <div className="flex justify-center py-4"><Loader2 className="h-4 w-4 animate-spin text-gold" /></div>
      ) : rows.length === 0 ? (
        <div className="text-center text-xs text-muted-foreground py-3">No in-house charges yet.</div>
      ) : (
        <div className="space-y-3">
          {grouped.map((g) => (
            <div key={g.key} className="space-y-1.5">
              <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-muted-foreground">
                <span className="inline-flex items-center gap-1.5">
                  <DoorOpen className="h-3 w-3 text-gold" /> {g.label}
                </span>
                {items.length > 0 && g.key === "__booking__" && (
                  <button
                    onClick={() => { setEditing(null); setDefaultItemId(null); setOpenForm(true); }}
                    className="text-[10px] normal-case tracking-normal text-muted-foreground hover:text-gold"
                  >+ add</button>
                )}
                {items.length > 0 && g.key !== "__booking__" && (
                  <button
                    onClick={() => { setEditing(null); setDefaultItemId(g.key); setOpenForm(true); }}
                    className="text-[10px] normal-case tracking-normal text-muted-foreground hover:text-gold"
                  >+ add to this room</button>
                )}
              </div>
              {g.rows.map((r) => {
                // UAT-025: system-generated charges (Razorpay convenience fee auto-split)
                // must be visually distinct from staff-added charges.
                const isSystem = (r.added_by ?? "").toLowerCase() === "system"
                  || (r.added_by ?? "").toLowerCase().startsWith("system ")
                  || String(r.notes ?? "").toLowerCase().includes("[system-generated]");
                const sacCode = (r as any).sac_code as string | null | undefined;
                const taxAmt = Number((r as any).tax_amount ?? 0);
                return (
                <div
                  key={r.id}
                  className={`flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 py-2.5 px-3 rounded-md text-sm ${isSystem ? "bg-gold-soft/30 border border-gold/30" : "bg-secondary/40"}`}
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="font-medium flex flex-wrap items-center gap-1.5 leading-snug">
                      <span className="break-words">
                        {r.category}{(r.category === "Other" || r.category === "Food") && r.other_description ? ` · ${r.other_description}` : ""}
                      </span>
                      {sacCode && (
                        <span className="inline-flex items-center rounded-sm border border-border bg-card px-1.5 py-0 text-[9px] font-mono text-muted-foreground shrink-0">
                          SAC {sacCode}
                        </span>
                      )}
                      {isSystem && (
                        <span className="inline-flex items-center rounded-sm border border-gold/50 bg-gold-soft px-1.5 py-0 text-[9px] uppercase tracking-wider text-gold-dark shrink-0">
                          Auto
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
                      <span className="tabular-nums">{Number(r.quantity)} × {inr(r.unit_price)}</span>
                      {taxAmt > 0 && <span className="tabular-nums text-gold">· GST {inr(taxAmt)}</span>}
                      <span>· {r.added_by ?? "—"}</span>
                      <span>· {fmtDateTime(r.occurred_at)}</span>
                    </div>
                    {r.notes && (
                      <div className="text-[11px] text-muted-foreground/90 break-words">{r.notes}</div>
                    )}
                  </div>
                  <div className="flex items-center justify-between sm:justify-end gap-2 pt-1.5 sm:pt-0 border-t sm:border-t-0 border-border/40 sm:ml-3 shrink-0">
                    <span className="font-semibold text-sm tabular-nums text-foreground">{inr(r.amount)}</span>
                    <div className="flex items-center gap-1">
                      <button
                        onClick={() => { setEditing(r); setDefaultItemId(r.item_id ?? null); setOpenForm(true); }}
                        className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded text-muted-foreground hover:text-gold" title="Edit" aria-label="Edit charge"
                      >
                        <Pencil className="h-4 w-4" />
                      </button>
                      {isAdmin && (
                        <button
                          onClick={() => { if (confirm("Delete this charge?")) delMut.mutate(r.id); }}
                          className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded text-muted-foreground hover:text-destructive" title="Delete (Admin)" aria-label="Delete charge"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );})}
            </div>
          ))}
          <div className="flex justify-end pt-2 border-t border-border/40 text-sm font-medium">
            Total Charges: <span className="ml-2 text-gold">{inr(total)}</span>
          </div>
        </div>
      )}

      <ChargeFormDialog
        key={editing?.id ?? `new-${defaultItemId ?? "booking"}`}
        open={openForm}
        onOpenChange={(v) => { setOpenForm(v); if (!v) { setEditing(null); setDefaultItemId(null); } }}
        bookingId={bookingId}
        categories={categories}
        editing={editing}
        items={items as any[]}
        rooms={rooms as any[]}
        defaultItemId={defaultItemId}
      />
      <ReceptionFoodOrderDialog
        open={foodModalOpen}
        onClose={() => setFoodModalOpen(false)}
        propertyId={propertyId}
        defaultBookingId={bookingId}
        onCreated={() => {
          qc.invalidateQueries({ queryKey: ["booking-charges", bookingId] });
          void refreshAfterBookingMutation(qc, bookingId);
        }}
      />
    </div>
  );
}


/**
 * Shared Add/Edit Charge dialog — ONE implementation for every surface
 * (Booking Detail, House View popup, Home quick actions, Quick Booking).
 *
 * Callers may pass `items`/`rooms` when they already have them, but they are
 * no longer required: the dialog resolves the booking's operational rooms and
 * occupants itself so the experience is identical everywhere. `defaultItemId`
 * preselects the room the staff member came from (e.g. the House View chip for
 * Surya Kumari · Room 101).
 */
export function ChargeFormDialog(props: {
  open: boolean; onOpenChange: (v: boolean) => void;
  bookingId: string; categories: string[]; editing: BookingChargeRow | null;
  items?: any[]; rooms?: any[]; defaultItemId?: string | null;
}) {
  const { open, bookingId, items: itemsProp, rooms: roomsProp } = props;
  const needsFetch = open && !!bookingId && !itemsProp;
  const itemsQ = useQuery({
    queryKey: ["booking-items", bookingId],
    queryFn: () => listBookingItems(bookingId),
    enabled: needsFetch,
  });
  const roomsQ = useQuery({
    queryKey: ["rooms"],
    queryFn: () => listRooms(),
    enabled: open && !roomsProp,
  });
  const items = (itemsProp ?? itemsQ.data ?? []) as any[];
  const rooms = (roomsProp ?? roomsQ.data ?? []) as any[];
  const loading = (needsFetch && itemsQ.isLoading) || (open && !roomsProp && roomsQ.isLoading);

  if (!open) return null;
  if (loading) {
    return (
      <Dialog open onOpenChange={props.onOpenChange}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Add In-House Charge</DialogTitle></DialogHeader>
          <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-gold" /></div>
        </DialogContent>
      </Dialog>
    );
  }
  const activeItems = useMemo(
    () => items.filter((it: any) => it.item_status !== "Removed"),
    [items],
  );
  return (
    <ChargeFormBody
      key={`${props.editing?.id ?? "new"}-${props.defaultItemId ?? "any"}-${activeItems.length}`}
      {...props}
      items={activeItems}
      rooms={rooms}
    />
  );
}

function ChargeFormBody({
  open, onOpenChange, bookingId, categories, editing,
  items = [], rooms = [], defaultItemId = null,
}: {
  open: boolean; onOpenChange: (v: boolean) => void;
  bookingId: string; categories: string[]; editing: BookingChargeRow | null;
  items?: any[]; rooms?: any[]; defaultItemId?: string | null;
}) {
  const qc = useQueryClient();
  // Auto-attribution: the signed-in staff member is the source of truth for
  // "Added By". No manual picker — one staff cannot post charges under another.
  const currentStaff = useCurrentStaff();
  // Application-mode lookup drives per-room fan-out for the shared charge
  // workflow (Early Check-In × N rooms vs single Airport Transfer).
  const { modeFor } = useChargeCategories();
  const [category, setCategory] = useState(editing?.category ?? categories[0] ?? "Food Order");
  const [otherDesc, setOtherDesc] = useState(editing?.other_description ?? "");
  const [quantity, setQuantity] = useState<number>(editing?.quantity ?? 1);
  const [unitPrice, setUnitPrice] = useState<number>(editing?.unit_price ?? 0);

  // Multi-room aware "Charge To" behaviour.
  //   • Single-room booking → Charge-To is hidden and the sole item is
  //     auto-attributed.
  //   • Multi-room + per_booking category → booking-level (room optional).
  //   • Multi-room + per_room category → room chips. Default = the room the
  //     staff member came from, else nothing preselected (an explicit choice
  //     avoids silently charging one guest's food to every room).
  const isSingleRoom = items.length === 1;
  const isMultiRoom = items.length > 1;
  const applicationMode = modeFor(category);
  const isPerRoom = applicationMode === "per_room";
  const isEditing = !!editing;

  // Single-room "Charge To" (kept for per_booking & Other in multi-room).
  const [itemId, setItemId] = useState<string | null>(
    editing?.item_id
      ?? defaultItemId
      ?? (isSingleRoom ? (items[0]?.id ?? null) : null),
  );

  const [selectedItemIds, setSelectedItemIds] = useState<string[]>(() => {
    if (isEditing) return editing?.item_id ? [editing.item_id] : [];
    if (defaultItemId) return [defaultItemId];
    if (isSingleRoom) return items.map((it: any) => it.id);
    return [];

  });
  const toggleItem = (id: string) =>
    setSelectedItemIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]);

  const addedBy = editing?.added_by ?? currentStaff.name;
  const [occurredAt, setOccurredAt] = useState<string>(
    editing?.occurred_at ? new Date(editing.occurred_at).toISOString().slice(0, 16) : new Date().toISOString().slice(0, 16),
  );
  const [notes, setNotes] = useState(editing?.notes ?? "");

  // ---- Expected Arrival / Departure driven services -----------------------
  // Early Check-In / Late Check-Out are priced by the shared expected-time
  // engine: reception enters the actual expected time and the pricing window
  // (and therefore the fee) is derived — never picked by hand.
  const isEarlyCategory = category.toLowerCase() === EARLY_CHECK_IN_CATEGORY.toLowerCase();
  const isLateCategory = category.toLowerCase() === LATE_CHECK_OUT_CATEGORY.toLowerCase();
  const isExpectedTimeCategory = isEarlyCategory || isLateCategory;
  const [expectedTime, setExpectedTime] = useState<string>(
    () => parseExpectedFromNotes(editing?.notes) ?? "",
  );
  // Reception-negotiated final amount for this service. `null` = automatic
  // (system-calculated) pricing. Editing an already-overridden charge starts
  // from its stored final amount.
  const [negotiated, setNegotiated] = useState<number | null>(
    editing?.price_overridden ? Number(editing.unit_price) : null,
  );
  const targetItemIds = isEditing
    ? (itemId ? [itemId] : [])
    : (isMultiRoom && isPerRoom ? selectedItemIds : items.map((it: any) => it.id));
  const fullDayRate = Number(
    (items.find((it: any) => targetItemIds.includes(it.id)) ?? items[0])?.rate ?? 0,
  );
  const resolvedWindow = isEarlyCategory
    ? resolveEarlyCheckInWindow(expectedTime)
    : isLateCategory
      ? resolveLateCheckOutWindow(expectedTime)
      : null;
  const derivedUnitPrice = resolvedWindow
    ? windowFee(resolvedWindow, fullDayRate)
    : Number(editing?.standard_unit_price ?? 0);
  // Standard → Discount → Final through the shared engine (same arithmetic as
  // the Booking Extras editor and the invoice).
  const expectedFin = chargeFinancials(derivedUnitPrice, negotiated);

  const effectiveUnitPrice = isExpectedTimeCategory ? expectedFin.final : unitPrice;

  // ---- Extra Adult: adults × nights × rate/night (posted on top of room rent)
  const isExtraAdultCategory = category.toLowerCase() === "extra adult";
  const parsedEa = parseExtraAdultTag(editing?.notes);
  const targetStay = items.find((it: any) => targetItemIds.includes(it.id)) ?? items[0];
  const [eaAdults, setEaAdults] = useState<number>(parsedEa?.adults ?? 1);
  const [eaNights, setEaNights] = useState<number>(
    parsedEa?.nights ?? Math.max(1, stayNights(targetStay?.check_in, targetStay?.check_out)),
  );
  const [eaRateInit, setEaRateInit] = useState(false);
  if (isExtraAdultCategory && !isEditing && !eaRateInit) {
    setEaRateInit(true);
    if (!unitPrice) setUnitPrice(EXTRA_ADULT_RATE);
  }
  const effQuantity = isExtraAdultCategory ? eaAdults * eaNights : quantity;
  const lineAmount = Number((effQuantity * effectiveUnitPrice).toFixed(2));
  // Multi-room per-room fan-out multiplies the line by number of selected rooms
  // in the preview total ONLY (each posted row still shows Qty × Unit).
  const fanOutRooms = !isEditing && isMultiRoom && isPerRoom ? selectedItemIds.length : 1;
  const previewTotal = Number((lineAmount * Math.max(fanOutRooms, 1)).toFixed(2));

  // Per-room categories require an explicit room. Per-booking categories are
  // allowed to be booking-level (item_id = null) but still honour an explicit
  // selection when the user makes one.
  const chargeToMissing = isMultiRoom && isPerRoom && isEditing && !itemId;
  const perRoomMissing =
    !isEditing && isMultiRoom && isPerRoom && selectedItemIds.length === 0;

  const mut = useMutation({
    mutationFn: async () => {
      // Expected-time services go through the shared engine so the charge is
      // created OR reconciled in place (never duplicated) and fans out per room.
      if (isExpectedTimeCategory) {
        if (!expectedTime) throw new Error(
          isEarlyCategory ? "Enter the guest's expected arrival time." : "Enter the guest's expected departure time.");
        if (!resolvedWindow) throw new Error(
          isEarlyCategory
            ? "Expected arrival is at or after the standard check-in time — no early check-in applies."
            : "Expected departure is at or before the standard check-out time — no late check-out applies.");
        const stayItem = items.find((it: any) => targetItemIds.includes(it.id)) ?? items[0];
        const dateBase = isEarlyCategory ? stayItem?.check_in : stayItem?.check_out;
        const iso = new Date(`${dateBase}T${expectedTime}`).toISOString();
        return syncExpectedTimes(bookingId, {
          ...(isEarlyCategory ? { expectedArrivalAt: iso } : { expectedDepartureAt: iso }),
          applyItemIds: targetItemIds.length > 0 ? targetItemIds : null,
          syncEarly: isEarlyCategory,
          syncLate: isLateCategory,
          addedBy: addedBy || null,
          overrides: targetItemIds.map((id) => ({
            itemId: id,
            category,
            unitPrice: negotiated,
          })),
        });
      }
      const isFoodCategory = category === "Food" || category === "Food Order";
      const lineGross = Number((effQuantity * unitPrice).toFixed(2));
      const foodTaxable = isFoodCategory ? Number((lineGross / 1.05).toFixed(2)) : null;
      const foodTax = isFoodCategory && foodTaxable != null ? Number((lineGross - foodTaxable).toFixed(2)) : 0;
      const base = {
        booking_id: bookingId,
        category,
        other_description: category === "Other" ? otherDesc : null,
        quantity: effQuantity, unit_price: unitPrice,
        ...(isFoodCategory
          ? { sac_code: "996331", tax_rate: 0.05, taxable_amount: foodTaxable, tax_amount: foodTax }
          : {}),
        added_by: addedBy || null,
        occurred_at: new Date(occurredAt).toISOString(),
        notes: isExtraAdultCategory
          ? withExtraAdultTag(notes, eaAdults, eaNights)
          : (notes || null),
      };
      if (isEditing) {
        return updateBookingCharge(editing!.id, { ...base, item_id: itemId });
      }
      // Per-room fan-out: one row per selected operational room.
      if (isMultiRoom && isPerRoom) {
        if (selectedItemIds.length === 0)
          throw new Error("Select at least one room for this per-room charge.");
        const results = [];
        for (const iid of selectedItemIds) {
          results.push(await createBookingCharge({ ...base, item_id: iid }));
        }
        return results;
      }
      // Single-room → auto-attributed to the sole item.
      // Multi-room + per_booking → honour the "Charge To" selection when the
      // user picked a room; otherwise stay booking-level (item_id = null).
      const resolvedItemId = isSingleRoom
        ? (items[0]?.id ?? null)
        : (itemId ?? null);
      return createBookingCharge({ ...base, item_id: resolvedItemId });
    },


    onSuccess: async (result: any) => {
      // Surface the engine's warning when a re-derived standard price is now
      // BELOW a deliberate override (the override is kept, never overwritten).
      for (const w of (result?.overrideWarnings ?? [])) {
        toast.warning(
          `Negotiated ${w.category} amount ${inr(w.final)} is above the standard ${inr(w.standard)} for the selected time.`,
        );
      }
      const created = !isEditing && isMultiRoom && isPerRoom
        ? `${selectedItemIds.length} charges added`
        : (isEditing ? "Charge updated" : "Charge added");
      toast.success(created);
      // UAT-034: shared recalc engine keeps booking.amount / Balance Due /
      // House View pills in sync across every surface — no manual Save.
      await refreshAfterBookingMutation(qc, bookingId);
      qc.invalidateQueries({ queryKey: ["all-charge-totals"] });
      onOpenChange(false);
    },
    onError: (e: any) => toast.error(e?.message ?? "Save failed"),
  });

  const itemOptionLabel = (it: any, idx: number) => {
    const room = rooms.find((r: any) => r.id === it.assigned_room_id);
    const roomPart = room ? `Room ${room.room_number}` : "Unassigned";
    const occ = it.primary_occupant_name ? it.primary_occupant_name : `Guest ${idx + 1}`;
    return `${occ} · ${roomPart}`;
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[calc(100vw-1.5rem)] sm:w-full max-w-md max-h-[92dvh] overflow-y-auto p-4 sm:p-6">
        <DialogHeader>
          <DialogTitle>{editing ? "Edit Charge" : "Add In-House Charge"}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 py-2">

          {/* Category is picked first so per-room fan-out UI knows which mode to render. */}
          <Field label="Category *">
            <select value={category} onChange={(e) => setCategory(e.target.value)}
              className="w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm">
              {categories.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            {isMultiRoom && !isEditing && (
              <span className="mt-1 block text-[10.5px] text-muted-foreground">
                {isPerRoom
                  ? "Per-room charge — one line will be posted for each selected room."
                  : "Per-booking charge — a single booking-level line will be posted."}
              </span>
            )}
          </Field>
          {isExpectedTimeCategory && (
            <Field label={isEarlyCategory ? "Expected Arrival Time *" : "Expected Departure Time *"}>
              <input type="time" value={expectedTime} onChange={(e) => setExpectedTime(e.target.value)}
                className="w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm" />
              <span className="mt-1 block text-[10.5px] text-muted-foreground">
                {expectedTime
                  ? resolvedWindow
                    ? `${to12h(expectedTime)} → ${resolvedWindow.label} · ${resolvedWindow.fee == null ? `Full day (${inr(fullDayRate)})` : inr(resolvedWindow.fee)}`
                    : isEarlyCategory
                      ? "At or after standard check-in (1:00 PM) — no early check-in charge."
                      : "At or before standard check-out (11:00 AM) — no late check-out charge."
                  : "Pricing window and fee are derived from this time."}
              </span>
            </Field>
          )}
          {isExpectedTimeCategory && (
            <div className="rounded-md border border-border bg-secondary/30 p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] uppercase tracking-wider text-muted-foreground">
                  Amount (per room)
                </span>
                <label className="inline-flex items-center gap-2 text-[11px] text-muted-foreground">
                  <input
                    type="checkbox"
                    checked={negotiated != null}
                    onChange={(e) => setNegotiated(e.target.checked ? derivedUnitPrice : null)}
                  />
                  <span>Negotiate amount</span>
                </label>
              </div>
              {negotiated != null ? (
                <NumField
                  value={negotiated}
                  min={0}
                  decimal
                  prefix="₹"
                  onChange={(n) => setNegotiated(Number.isFinite(n) ? n : 0)}
                  hint="Editable. ₹0 is allowed; negative amounts are not."
                />
              ) : (
                <div className="text-[11px] text-muted-foreground">
                  Automatic pricing from the expected time. Tick “Negotiate amount” to override.
                </div>
              )}
              <div className="text-[11px] text-muted-foreground tabular-nums">
                Standard {inr(expectedFin.standard)}
                {expectedFin.discount > 0 ? ` · Discount −${inr(expectedFin.discount)}` : ""}
                {" · "}
                <span className="text-gold font-medium">Final {inr(expectedFin.final)}</span>
              </div>
              {expectedFin.overridden && expectedFin.final > expectedFin.standard && (
                <div className="text-[11px] text-destructive">
                  The standard amount for this time is {inr(expectedFin.standard)} — the negotiated amount is higher.
                </div>
              )}
            </div>
          )}
          {category === "Other" && (
            <Field label="Description *">
              <input value={otherDesc} onChange={(e) => setOtherDesc(e.target.value)}
                placeholder="e.g. Spa booking"
                className="w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm" />
            </Field>
          )}

          {/* Multi-room + per_room + new charge → tap-friendly room chips. */}
          {isMultiRoom && isPerRoom && !isEditing && (
            <Field label="Charge To Room(s) *">
              <div className={`rounded-md border ${perRoomMissing ? "border-destructive" : "border-border"} bg-input/40 p-2 space-y-2`}>
                <div className="flex items-center justify-between text-[10.5px] text-muted-foreground">
                  <span>{selectedItemIds.length} of {items.length} rooms selected</span>
                  <button type="button" className="underline hover:text-gold"
                    onClick={() => setSelectedItemIds(
                      selectedItemIds.length === items.length ? [] : items.map((it: any) => it.id))}>
                    {selectedItemIds.length === items.length ? "Clear all" : "Select all"}
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {items.map((it: any, idx: number) => {
                    const checked = selectedItemIds.includes(it.id);
                    return (
                      <button
                        key={it.id}
                        type="button"
                        aria-pressed={checked}
                        onClick={() => toggleItem(it.id)}
                        className={`flex items-center gap-2 rounded-md border px-3 py-2.5 text-left text-sm min-h-11 transition-colors ${
                          checked
                            ? "border-gold bg-gold-soft/60 text-foreground"
                            : "border-border bg-card text-muted-foreground hover:border-gold/40"
                        }`}
                      >
                        <span className={`h-4 w-4 shrink-0 rounded-sm border grid place-items-center text-[10px] ${checked ? "border-gold bg-gold text-charcoal" : "border-border"}`}>
                          {checked ? "✓" : ""}
                        </span>
                        <span className="flex-1 truncate">{itemOptionLabel(it, idx)}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
              {perRoomMissing && (
                <span className="mt-1 block text-[10.5px] text-destructive">
                  Select at least one room.
                </span>
              )}
            </Field>
          )}


          {/* Multi-room + per_booking OR editing a multi-room line → single select. */}
          {isMultiRoom && (!isPerRoom || isEditing) && (
            <Field label={isPerRoom ? "Charge To *" : "Charge To (booking-level allowed)"}>
              <select
                value={itemId ?? ""}
                onChange={(e) => setItemId(e.target.value || null)}
                className={`w-full bg-input/60 border rounded-md px-3 py-2 text-sm ${chargeToMissing ? "border-destructive" : "border-border"}`}
              >
                <option value="">{isPerRoom ? "Select room…" : "Booking-level (no specific room)"}</option>
                {items.map((it: any, idx: number) => (
                  <option key={it.id} value={it.id}>{itemOptionLabel(it, idx)}</option>
                ))}
              </select>
              {chargeToMissing && (
                <span className="mt-1 block text-[10.5px] text-destructive">
                  This is a per-room charge — please select the room it belongs to.
                </span>
              )}
              {!isPerRoom && (
                <span className="mt-1 block text-[10.5px] text-muted-foreground">
                  Leave as booking-level, or pick a room to attribute this charge to it.
                </span>
              )}
            </Field>
          )}

          {isSingleRoom && (
            <div className="rounded-md border border-border bg-secondary/30 px-3 py-2 text-[11px] text-muted-foreground">
              Charging: <span className="text-foreground font-medium">{itemOptionLabel(items[0], 0)}</span>
            </div>
          )}
          {isExtraAdultCategory && (
            <div className="space-y-1">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <NumField label="Extra Adults *" value={eaAdults} min={1} onChange={(n) => setEaAdults(Math.max(1, Math.round(n || 0)))} />
                <NumField label="Nights *" value={eaNights} min={1} onChange={(n) => setEaNights(Math.max(1, Math.round(n || 0)))} />
                <NumField label="Rate / Night *" value={unitPrice} min={0} decimal onChange={setUnitPrice} prefix="₹" />
              </div>
              <div className="text-[11px] text-muted-foreground tabular-nums">
                {eaAdults} adult{eaAdults === 1 ? "" : "s"} × {eaNights} night{eaNights === 1 ? "" : "s"} @ {inr(unitPrice)}/n = <span className="text-gold font-medium">{inr(eaAdults * eaNights * unitPrice)}</span>
              </div>
            </div>
          )}
          {!isExpectedTimeCategory && !isExtraAdultCategory && (
            <div className="grid grid-cols-2 gap-2">
              <NumField label="Quantity *" value={quantity} min={0} decimal onChange={setQuantity} />
              <NumField label="Unit Price * (tax incl.)" value={unitPrice} min={0} decimal onChange={setUnitPrice} prefix="₹" />
            </div>
          )}
          <div className="text-sm">
            {fanOutRooms > 1 ? (
              <>
                Line: <span className="font-medium">{inr(lineAmount)}</span>
                <span className="text-muted-foreground"> × {fanOutRooms} rooms</span>
                {" = "}
                <span className="font-medium text-gold">{inr(previewTotal)}</span>
              </>
            ) : (
              <>Amount: <span className="font-medium text-gold">{inr(lineAmount)}</span></>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <Field label="Added By">
              <div className="w-full bg-input/40 border border-border rounded-md px-3 py-2 text-sm text-muted-foreground">
                {addedBy || <span className="italic">Signed-in user</span>}
              </div>
            </Field>
            <Field label="Date & Time">
              <input type="datetime-local" value={occurredAt}
                onChange={(e) => setOccurredAt(e.target.value)}
                className="w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm" />
            </Field>
          </div>
          <Field label="Notes">
            <textarea value={notes} onChange={(e) => setNotes(e.target.value)}
              rows={2}
              className="w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm" />
          </Field>
        </div>
        <DialogFooter className="sticky bottom-0 -mx-4 sm:-mx-6 px-4 sm:px-6 pt-3 pb-1 bg-background/95 backdrop-blur border-t border-border/60 flex-col-reverse sm:flex-row gap-2">
          <button onClick={() => onOpenChange(false)}
            className="w-full sm:w-auto rounded-md border border-border px-4 py-2.5 text-sm text-muted-foreground hover:text-foreground">Cancel</button>
          <button
            disabled={
              mut.isPending
              || !category
              || !(quantity > 0)
              || (category === "Other" && !otherDesc.trim())
              || (isExpectedTimeCategory && !resolvedWindow)
              || !addedBy.trim()
              || chargeToMissing
              || perRoomMissing
            }
            onClick={() => mut.mutate()}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-md gold-gradient px-4 py-2.5 text-sm font-medium text-charcoal disabled:opacity-50"
          >
            {mut.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {editing
              ? "Update"
              : (fanOutRooms > 1 ? `Add ${fanOutRooms} Charges` : "Add")}
          </button>
        </DialogFooter>

      </DialogContent>
    </Dialog>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="block text-[10px] uppercase tracking-wider text-muted-foreground mb-1">{label}</span>
      {children}
    </label>
  );
}
