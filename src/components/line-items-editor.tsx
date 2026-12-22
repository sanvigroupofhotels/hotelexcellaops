import { useState } from "react";
import { Plus, Copy, Trash2, BedDouble, ChevronDown, ChevronUp } from "lucide-react";
import {
  roomTypes,
  getRoomRate,
  EARLY_CHECK_IN_SLOTS,
  LATE_CHECK_OUT_SLOTS,
  PET_OPTIONS,
  PET_RATES,
  EXTRA_ADULT_RATE,
  extraAdultRateOf,
  withExtraAdultRate,
  DRIVER_RATE,
  type EarlyCheckInSlot,
  type LateCheckOutSlot,
  type PetSize,
} from "@/lib/mock-data";
import { NumField } from "@/components/num-field";
import { useQuery } from "@tanstack/react-query";
import { useActivePropertyId } from "@/context/property-context";
import { listRateOverrides, listRoomRates } from "@/lib/rates-api";
import { resolveAverageRate } from "@/lib/rates";
import { usePropertyRoomTypes } from "@/hooks/use-property-room-types";
import { useRoomTypeAvailability, maxSelectableRooms } from "@/lib/room-inventory";
import { cn, toLocalYMD, localYMDOffset } from "@/lib/utils";
import { applyPerRoomGuests, deriveLineExtraAdults, getOccupancyConfig } from "@/lib/guest-allocation";
import { chargeFinancials } from "@/lib/expected-times";


export interface LineItem {
  room_type: string;
  rooms: number;
  adults: number;
  adults_per_room?: number;
  extra_adults_per_room?: number;
  children: number;
  check_in: string;
  check_out: string;
  breakfast_included: boolean;
  extra_bed: number;
  rate: number;
  early_check_in: boolean;
  early_check_in_slot: EarlyCheckInSlot | null;
  late_check_out: boolean;
  late_check_out_slot: LateCheckOutSlot | null;
  /**
   * Reception-negotiated per-room amount replacing the standard slot fee for
   * Early Check-In / Late Check-Out. null = automatic (standard) pricing.
   * Standard → Discount → Final is derived through `chargeFinancials`.
   */
  early_check_in_override?: number | null;
  late_check_out_override?: number | null;
  pet_size: PetSize;
  extra_adults: number;
  drivers: number;
  notes?: string | null;
}

export function emptyLine(): LineItem {
  const today = toLocalYMD();
  const tomorrow = localYMDOffset(1);
  return {
    room_type: roomTypes[0].name,
    rooms: 1,
    adults: 2,
    children: 0,
    check_in: today,
    check_out: tomorrow,
    breakfast_included: false,
    extra_bed: 0,
    rate: getRoomRate(roomTypes[0].name, false),
    early_check_in: false,
    early_check_in_slot: null,
    late_check_out: false,
    late_check_out_slot: null,
    early_check_in_override: null,
    late_check_out_override: null,
    pet_size: "none",
    extra_adults: 0,
    drivers: 0,
  };
}

export function nightsOf(item: { check_in: string; check_out: string }) {
  return Math.max(
    1,
    Math.round(
      (new Date(item.check_out).getTime() - new Date(item.check_in).getTime()) / 86400000,
    ),
  );
}

/** Full per-line subtotal including extras (rooms, early/late, pet, extra adults, drivers). */
export function lineSubtotal(item: LineItem) {
  const n = nightsOf(item);
  const rooms = Math.max(1, item.rooms || 1);
  const rate = Number(item.rate) || 0;
  let total = rate * n * rooms;
  if (item.early_check_in && item.early_check_in_slot) {
    const s = EARLY_CHECK_IN_SLOTS.find((x) => x.value === item.early_check_in_slot);
    // Early check-in is charged per room. `null` fee = full day room charge (already per-room).
    // A negotiated override replaces the standard per-room amount.
    const unit = item.early_check_in_override != null
      ? Math.max(0, Number(item.early_check_in_override) || 0)
      : (s?.fee != null ? s.fee : rate);
    total += unit * rooms;
  }
  if (item.late_check_out && item.late_check_out_slot) {
    const s = LATE_CHECK_OUT_SLOTS.find((x) => x.value === item.late_check_out_slot);
    const unit = item.late_check_out_override != null
      ? Math.max(0, Number(item.late_check_out_override) || 0)
      : (s?.fee != null ? s.fee : rate);
    total += unit * rooms;
  }
  total += (PET_RATES[item.pet_size] ?? 0) * n;
  total += (item.extra_adults || 0) * extraAdultRateOf(item) * n;
  total += (item.drivers || 0) * DRIVER_RATE * n;
  return total;
}

/**
 * Extra Adults implied by the room-type occupancy rules — derived through the
 * shared Guest Allocation Engine so the editor never re-implements the rule.
 * Any manual surplus the user added above the previously derived value (e.g. a
 * paid mattress) is carried over so editing Rooms / Adults never silently
 * removes that charge.
 */
function deriveExtra(item: LineItem, patch: Partial<LineItem>) {
  const prevDerived = Math.max(deriveLineExtraAdults(item), 0);
  const manualSurplus = Math.max(0, (item.extra_adults ?? 0) - prevDerived);
  const nextDerived = Math.max(deriveLineExtraAdults({ ...item, ...patch }), 0);
  return nextDerived + manualSurplus;
}


export function lineItemsTotal(items: LineItem[]) {
  return items.reduce((s, i) => s + lineSubtotal(i), 0);
}

const inputCls =
  "w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gold/40 focus:border-gold/50 transition";

export function LineItemsEditor({
  items,
  onChange,
  title = "Stay Schedule & Rooms",
  hint = "Add rooms or date segments for multi-room and multi-date stays.",
  addButtonLabel = "Add Room or Date Segment",
  startIndex = 1,
  minItems = 0,
  excludeBookingId,
  defaultNewLine,
  hideHeader = false,
  propertyId: propertyIdOverride,
}: {
  items: LineItem[];
  onChange: (items: LineItem[]) => void;
  title?: string;
  hint?: string;
  addButtonLabel?: string;
  /** Display number for the first line item (1 for unified schedule; 2 for legacy extras). */
  startIndex?: number;
  /** Minimum items required (e.g. 1 for unified booking schedule). */
  minItems?: number;
  /** Passed through to per-line inventory checks so the current booking's own
   *  rooms aren't double-counted in Edit Booking. */
  excludeBookingId?: string | null;
  defaultNewLine?: () => LineItem;
  hideHeader?: boolean;
  propertyId?: string | null;
}) {
  const activePropertyId = useActivePropertyId();
  const effectivePropertyId = propertyIdOverride || activePropertyId;
  const propertyRoomTypes = usePropertyRoomTypes();
  const { data: roomRates = [] } = useQuery({
    queryKey: ["room-rates", effectivePropertyId],
    queryFn: () => listRoomRates(effectivePropertyId),
    staleTime: 60_000,
  });
  const dateBounds = items.reduce(
    (acc, it) => {
      if (it.check_in && (!acc.from || it.check_in < acc.from)) acc.from = it.check_in;
      if (it.check_out && (!acc.to || it.check_out > acc.to)) acc.to = it.check_out;
      return acc;
    },
    { from: "", to: "" },
  );
  const { data: rateOverrides = [] } = useQuery({
    queryKey: ["rate-overrides", effectivePropertyId, dateBounds.from, dateBounds.to],
    queryFn: () =>
      listRateOverrides({
        from: dateBounds.from,
        to: dateBounds.to,
        propertyId: effectivePropertyId,
      }),
    enabled: Boolean(dateBounds.from && dateBounds.to && dateBounds.to >= dateBounds.from),
    staleTime: 30_000,
  });
  const resolveConfiguredRate = (roomType: string, checkIn: string, checkOut: string) => {
    if (!checkIn || !checkOut || checkOut < checkIn) return 0;
    return resolveAverageRate(roomType, checkIn, checkOut, roomRates, rateOverrides) ?? 0;
  };
  const update = (idx: number, patch: Partial<LineItem>) => {
    const next = items.map((it, i) => {
      if (i !== idx) return it;
      const merged = { ...it, ...patch };
      if (patch.check_in !== undefined && merged.check_out && merged.check_in > merged.check_out) {
        const d = new Date(`${merged.check_in}T00:00:00`);
        d.setDate(d.getDate() + 1);
        merged.check_out = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      }
      if (
        patch.room_type !== undefined ||
        patch.check_in !== undefined ||
        patch.check_out !== undefined
      ) {
        merged.rate = resolveConfiguredRate(merged.room_type, merged.check_in, merged.check_out);
      }
      return merged;
    });
    onChange(next);
  };
  const remove = (idx: number) => {
    if (items.length <= minItems) return;
    onChange(items.filter((_, i) => i !== idx));
  };
  const duplicate = (idx: number) => {
    const src = items[idx];
    const copy = [...items.slice(0, idx + 1), { ...src }, ...items.slice(idx + 1)];
    onChange(copy);
  };
  const add = () => {
    if (defaultNewLine) {
      onChange([...items, defaultNewLine()]);
      return;
    }
    const last = items[items.length - 1];
    if (last) {
      const nextOut = (() => {
        const d = new Date(`${last.check_out}T00:00:00`);
        d.setDate(d.getDate() + 1);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      })();
      onChange([
        ...items,
        {
          ...last,
          check_in: last.check_out || last.check_in,
          check_out: nextOut,
        },
      ]);
      return;
    }
    const base = emptyLine();
    if (propertyRoomTypes.length) {
      base.room_type = propertyRoomTypes[0].name;
    }
    base.rate = resolveConfiguredRate(base.room_type, base.check_in, base.check_out);
    onChange([...items, base]);
  };

  return (
    <div className="space-y-3">
      {!hideHeader && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="font-display text-lg flex items-center gap-2">
              <BedDouble className="h-4 w-4 text-gold" /> {title}
            </h4>
            <p className="text-[11px] text-muted-foreground mt-0.5">{hint}</p>
          </div>
        </div>
      )}

      {items.length === 0 && (
        <div className="rounded-md border border-dashed border-border bg-secondary/30 p-4 text-center text-xs text-muted-foreground">
          No room segments yet.
        </div>
      )}

      {items.map((it, idx) => (
        <LineItemRow
          key={idx}
          label={`Leg #${idx + startIndex}`}
          item={it}
          canRemove={items.length > minItems}
          onChange={(patch) => update(idx, patch)}
          onReplace={(next) => onChange(items.map((row, i) => (i === idx ? next : row)))}
          onDuplicate={() => duplicate(idx)}
          onRemove={() => remove(idx)}
          excludeBookingId={excludeBookingId ?? null}
        />
      ))}

      <button
        type="button"
        onClick={add}
        className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-dashed border-gold/50 bg-gold-soft/40 text-gold px-3 py-2.5 text-xs font-medium hover:bg-gold/15 transition"
      >
        <Plus className="h-3.5 w-3.5" /> {addButtonLabel}
      </button>
    </div>
  );
}

function LineItemRow({
  label,
  item,
  canRemove,
  onChange,
  onReplace,
  onDuplicate,
  onRemove,
  excludeBookingId,
}: {
  label: string;
  item: LineItem;
  canRemove: boolean;
  onChange: (patch: Partial<LineItem>) => void;
  onReplace: (next: LineItem) => void;
  onDuplicate: () => void;
  onRemove: () => void;
  excludeBookingId?: string | null;
}) {
  // Collapsed by default — most bookings don't need extra timing/pet overrides.
  const [extrasOpen, setExtrasOpen] = useState(false);
  const n = nightsOf(item);
  // Per-line inventory (shared helper — single source of truth).
  const { data: availability } = useRoomTypeAvailability(item.check_in, item.check_out, excludeBookingId ?? null);
  const cap = maxSelectableRooms(availability, item.room_type, item.rooms);
  const propertyRoomTypes = usePropertyRoomTypes();
  const cfg = getOccupancyConfig(item.room_type);
  const rooms = Math.max(1, item.rooms || 1);
  const guestsPerRoom = item.adults_per_room != null
    ? Math.max(1, item.adults_per_room)
    : Math.max(1, Math.round((item.adults || cfg.standardAdults * rooms) / rooms));
  const extraPerRoom = item.extra_adults_per_room != null
    ? item.extra_adults_per_room
    : Math.max(0, Math.round((item.extra_adults || 0) / rooms));
  const extraRatePerNight = extraAdultRateOf(item);

  return (
    <div className="rounded-lg border border-border bg-secondary/30 p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] uppercase tracking-wider text-gold font-medium">
          {label} · {n}N · {rooms} {rooms === 1 ? "Room" : "Rooms"} · ₹{lineSubtotal(item).toLocaleString("en-IN")}
        </span>
        <div className="flex gap-1">
          <button type="button" onClick={onDuplicate}
            className="p-1.5 rounded hover:bg-secondary text-muted-foreground hover:text-foreground" title="Duplicate segment">
            <Copy className="h-3.5 w-3.5" />
          </button>
          {canRemove && (
            <button type="button" onClick={onRemove}
              className="p-1.5 rounded hover:bg-destructive/10 text-muted-foreground hover:text-destructive" title="Remove segment">
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <label className="block">
          <span className="block text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Check-in</span>
          <input type="date" className={inputCls} value={item.check_in} onChange={(e) => onChange({ check_in: e.target.value })} />
        </label>
        <label className="block">
          <span className="block text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Check-out</span>
          <input type="date" min={item.check_in} className={inputCls} value={item.check_out} onChange={(e) => onChange({ check_out: e.target.value })} />
        </label>
        <label className="block col-span-2 sm:col-span-1">
          <span className="block text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Room Type</span>
          <select className={inputCls} value={item.room_type} onChange={(e) => onChange({ room_type: e.target.value })}>
            {propertyRoomTypes.map((r) => <option key={r.name}>{r.name}</option>)}
          </select>
        </label>
        <div>
          <NumField
            label="Rooms"
            value={item.rooms}
            min={1}
            max={availability ? Math.max(1, cap.max) : undefined}
            onChange={(v) => onReplace(applyPerRoomGuests(item, { rooms: v }))}
          />
          {availability && (
            <p className={cn(
              "text-[10px] mt-1",
              cap.available <= 0 ? "text-destructive" : cap.available < item.rooms ? "text-warning" : "text-muted-foreground",
            )}>
              {cap.label}
            </p>
          )}
        </div>

        {/* Guests Per Room multiplier selector (1, 2, 3, 4) */}
        <div className="col-span-2">
          <div className="flex items-center justify-between mb-1">
            <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Guests / Room</span>
            {extraPerRoom > 0 && (
              <span className="text-[10px] text-gold font-medium">
                +{extraPerRoom} Extra Adult{extraPerRoom === 1 ? "" : "s"} ₹{(extraPerRoom * extraRatePerNight).toLocaleString("en-IN")}/room/night
              </span>
            )}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
            {[1, 2, 3, 4].map((gp) => {
              const active = guestsPerRoom === gp;
              return (
                <button
                  key={gp}
                  type="button"
                  onClick={() => onReplace(applyPerRoomGuests(item, { adultsPerRoom: gp }))}
                  className={cn(
                    "rounded-md border px-2 py-1.5 text-xs font-medium transition",
                    active
                      ? "border-gold bg-gold-soft text-gold"
                      : "border-border bg-card/50 text-muted-foreground hover:text-foreground hover:border-gold/30",
                  )}
                >
                  {gp} {gp === 1 ? "Guest" : "Guests"}
                </button>
              );
            })}
          </div>
          <p className="text-[10px] text-muted-foreground mt-1 tabular-nums">
            Total: {item.adults} adults · {item.extra_adults} extra adult{item.extra_adults === 1 ? "" : "s"}
          </p>
        </div>

        <NumField label="Rate (₹/room/night)" value={item.rate} min={0} onChange={(v) => onChange({ rate: v })} prefix="₹" />
        <NumField label="Children (Line)" value={item.children} min={0} onChange={(v) => onChange({ children: v })} />
        <label className="col-span-2 sm:col-span-4 flex items-center gap-2 text-sm pt-1">
          <input type="checkbox" checked={item.breakfast_included}
            onChange={(e) => onChange({ breakfast_included: e.target.checked })}
            className="h-4 w-4 accent-gold" />
          <span>Breakfast included</span>
        </label>
      </div>

      <button
        type="button"
        onClick={() => setExtrasOpen((v) => !v)}
        className="w-full inline-flex items-center justify-between rounded-md border border-border bg-card/60 px-3 py-2 text-xs text-muted-foreground hover:text-foreground hover:border-gold/30 transition"
      >
        <span>Extras (Early / Late / Pet / Extra Adult Fee / Drivers)</span>
        {extrasOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
      </button>

      {extrasOpen && (
        <div className="space-y-3 pt-1">
          <SlotMini
            title="Early Check-in"
            options={EARLY_CHECK_IN_SLOTS}
            active={item.early_check_in}
            selectedValue={item.early_check_in_slot}
            onSelect={(v) => {
              if (v === null) onChange({ early_check_in: false, early_check_in_slot: null });
              else onChange({ early_check_in: true, early_check_in_slot: v as EarlyCheckInSlot });
            }}
          />
          {item.early_check_in && (
            <NegotiatedMini
              label="Early Check-In Amount (per room)"
              standard={
                (EARLY_CHECK_IN_SLOTS.find((x) => x.value === item.early_check_in_slot)?.fee)
                ?? (Number(item.rate) || 0)
              }
              value={item.early_check_in_override ?? null}
              onChange={(v) => onChange({ early_check_in_override: v })}
            />
          )}
          <SlotMini
            title="Late Check-out"
            options={LATE_CHECK_OUT_SLOTS}
            active={item.late_check_out}
            selectedValue={item.late_check_out_slot}
            onSelect={(v) => {
              if (v === null) onChange({ late_check_out: false, late_check_out_slot: null });
              else onChange({ late_check_out: true, late_check_out_slot: v as LateCheckOutSlot });
            }}
          />
          {item.late_check_out && (
            <NegotiatedMini
              label="Late Check-Out Amount (per room)"
              standard={
                (LATE_CHECK_OUT_SLOTS.find((x) => x.value === item.late_check_out_slot)?.fee)
                ?? (Number(item.rate) || 0)
              }
              value={item.late_check_out_override ?? null}
              onChange={(v) => onChange({ late_check_out_override: v })}
            />
          )}
          <div className="rounded-md bg-card/40 border border-border p-3">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-2">Pet</div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {PET_OPTIONS.map((p) => (
                <button
                  key={p.value}
                  type="button"
                  onClick={() => onChange({ pet_size: p.value as PetSize })}
                  className={cn(
                    "rounded-md border px-2 py-1.5 text-[11px]",
                    (item.pet_size === p.value || (item.pet_size === "small" && p.value === "medium"))
                      ? "border-gold/60 bg-gold-soft text-gold"
                      : "border-border bg-input/40 text-muted-foreground hover:text-foreground hover:border-gold/30",
                  )}
                >
                  <div className="font-medium">{p.label}</div>
                  <div className="text-[10px] opacity-80">{p.fee ? `₹${p.fee}/n` : "—"}</div>
                </button>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <NumField
              label={`Extra Adults / Room`}
              value={extraPerRoom}
              min={0}
              onChange={(v) => onReplace(applyPerRoomGuests(item, { extraAdultsPerRoom: v }))}
            />
            <NumField label={`Extra Adult Rate / Night (std ₹${EXTRA_ADULT_RATE})`} value={extraRatePerNight} min={0} onChange={(v) => onChange({ notes: withExtraAdultRate(item.notes, v) })} />
            <NumField label={`Drivers (₹${DRIVER_RATE}/n)`} value={item.drivers} min={0} onChange={(v) => onChange({ drivers: v })} />
          </div>
        </div>
      )}
    </div>
  );
}

function SlotMini({
  title, options, active, selectedValue, onSelect,
}: {
  title: string;
  options: { value: string; label: string; fee: number | null }[];
  active: boolean;
  selectedValue: string | null | undefined;
  onSelect: (v: string | null) => void;
}) {
  return (
    <div className="rounded-md bg-card/40 border border-border p-3">
      <div className="flex items-center justify-between mb-2">
        <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{title}</div>
        {active && (
          <button type="button" onClick={() => onSelect(null)} className="text-[10px] text-muted-foreground hover:text-gold">Clear</button>
        )}
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {options.map((o) => {
          const selected = active && selectedValue === o.value;
          return (
            <button
              key={o.value}
              type="button"
              onClick={() => onSelect(selected ? null : o.value)}
              className={cn(
                "rounded-md border px-2 py-1.5 text-[11px] text-left",
                selected
                  ? "border-gold/60 bg-gold-soft text-gold"
                  : "border-border bg-input/40 text-muted-foreground hover:text-foreground hover:border-gold/30",
              )}
            >
              <div className="font-medium leading-tight">{o.label}</div>
              <div className="text-[10px] opacity-80 mt-0.5">{o.fee === null ? "Full day" : `₹${o.fee}`}</div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function LineItemsReadOnly({ items }: { items: LineItem[] }) {
  if (items.length === 0) return null;
  return (
    <div className="space-y-2">
      {items.map((it, i) => (
        <div key={i} className={cn("grid grid-cols-[1fr_auto] gap-2 py-2 text-sm border-t border-border/40 first:border-0")}>
          <div>
            <div>{it.room_type}{it.rooms > 1 ? ` × ${it.rooms}` : ""} · {it.adults}A{it.children ? `+${it.children}C` : ""}{it.extra_bed ? ` · +${it.extra_bed} bed` : ""}</div>
            <div className="text-[11px] text-muted-foreground">
              {new Date(it.check_in).toLocaleDateString("en-IN")} – {new Date(it.check_out).toLocaleDateString("en-IN")} · {nightsOf(it)}N · {it.breakfast_included ? "Breakfast incl." : "No breakfast"}
            </div>
          </div>
          <div className="tabular-nums self-center">
            ₹{lineSubtotal(it).toLocaleString("en-IN")}
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * Per-room negotiated Early/Late amount for the Additional Rooms editor.
 * Same Standard → Discount → Final arithmetic as the primary room card.
 */
function NegotiatedMini({
  label, standard, value, onChange,
}: {
  label: string;
  standard: number;
  value: number | null;
  onChange: (v: number | null) => void;
}) {
  const fin = chargeFinancials(standard, value);
  return (
    <div className="rounded-md bg-card/40 border border-border p-3 space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</span>
        <label className="inline-flex items-center gap-2 text-[10px] text-muted-foreground">
          <input type="checkbox" checked={value != null} onChange={(e) => onChange(e.target.checked ? standard : null)} />
          <span>Negotiate</span>
        </label>
      </div>
      {value != null ? (
        <>
          <NumField value={value} min={0} decimal prefix="₹" onChange={(n) => onChange(Number.isFinite(n) ? n : 0)} />
          <div className="text-[10px] text-muted-foreground tabular-nums">
            Standard ₹{Math.round(fin.standard).toLocaleString("en-IN")}
            {fin.discount > 0 ? ` · Discount −₹${Math.round(fin.discount).toLocaleString("en-IN")}` : ""}
            {" · "}<span className="text-gold">Final ₹{Math.round(fin.final).toLocaleString("en-IN")}</span>
          </div>
        </>
      ) : (
        <div className="text-[10px] text-muted-foreground tabular-nums">
          Standard ₹{Math.round(standard).toLocaleString("en-IN")} — automatic pricing.
        </div>
      )}
    </div>
  );
}
