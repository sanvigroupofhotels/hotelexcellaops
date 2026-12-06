/**
 * SHARED stay-form sections used identically by:
 *   - New Quote  (src/routes/_authenticated/generate.tsx)
 *   - Edit Quote (src/routes/_authenticated/quote.$id_.edit.tsx)
 *   - New Booking  (src/routes/_authenticated/bookings_.new.tsx)
 *   - Edit Booking (src/routes/_authenticated/bookings_.$id_.edit.tsx)
 *
 * Renders, in this exact order, on all four screens:
 *   1. Guest Details
 *   2. Stay Details (dates + nights)
 *   3. Room & Extras (primary room — incl. PolicyFields)
 *   4. Additional Rooms / Split Stay (LineItemsEditor)
 *   5. Additional (Discount + Internal Notes)
 *
 * It is a presentational, controlled component. Hosts own persistence and
 * convert to/from their own DB shapes via the small adapter helpers exported
 * at the bottom of this file.
 */
import { motion } from "framer-motion";
import { useEffect, useState } from "react";
import { User, Phone, Mail, Users, CalendarDays, Bed, ChevronDown, ChevronRight } from "lucide-react";
import {
  roomTypes,
  LEAD_SOURCES,
  type EarlyCheckInSlot,
  type LateCheckOutSlot,
  type PetSize,
} from "@/lib/mock-data";
import { NumField } from "@/components/num-field";
import { RoomStepper } from "@/components/room-stepper";
import { PolicyFields } from "@/components/policy-fields";
import {
  LineItemsEditor,
  lineItemsTotal,
  lineSubtotal,
  type LineItem,
} from "@/components/line-items-editor";
import { useMasterData } from "@/hooks/use-master-data";
import { useRoomTypeAvailability, maxSelectableRooms } from "@/lib/room-inventory";
import { cn, toLocalYMD, localYMDOffset } from "@/lib/utils";
import { normalizeLineGuests } from "@/lib/guest-allocation";
import { PhoneField } from "@/components/phone-field";
import { resolveEarlyCheckInWindow, resolveLateCheckOutWindow } from "@/lib/expected-times";
import { departureAfterDateChange, isDayUse } from "@/lib/day-use";
import { usePropertyRoomTypes } from "@/hooks/use-property-room-types";


const inputCls =
  "w-full bg-input/60 border border-border rounded-md px-3 py-2.5 text-sm text-foreground placeholder:text-muted-foreground/50 focus:outline-none focus:ring-2 focus:ring-gold/40 focus:border-gold/50 transition";

/**
 * The unified in-memory shape rendered by the shared sections.
 * Both Quote (which flattens these on `quotes`) and Booking (which represents
 * them as the first `booking_items` row + `bookings.discount` / `internal_notes`)
 * can be adapted to/from this shape with the helpers below.
 */
export interface SharedStayValue {
  // 1. Guest Details
  guest_name: string;
  phone: string;
  email: string;
  lead_source: string;
  special_requests: string;
  adults: number;
  children: number;
  guests: number;

  // 2. Stay Details
  check_in: string;
  check_out: string;
  /**
   * ACTUAL expected times (HH:mm, local). Independent from the pricing
   * windows below — the shared expected-time engine derives the Early
   * Check-In / Late Check-Out window (and its fee) from these.
   */
  expected_arrival_time: string;
  expected_departure_time: string;

  // 3. Room & Extras (primary room)
  room_type: string;
  rooms: number;
  extra_bed: number;
  breakfast_included: boolean;
  extra_breakfast_guests: number;
  early_check_in: boolean;
  early_check_in_slot: EarlyCheckInSlot | null;
  late_check_out: boolean;
  late_check_out_slot: LateCheckOutSlot | null;
  /** Negotiated per-room amounts overriding the standard Early/Late slot fee. */
  early_check_in_override: number | null;
  late_check_out_override: number | null;
  pet_size: PetSize;
  pet_charges: boolean;
  extra_adults: number;
  drivers: number;

  // 5. Additional
  discount: number;
  internal_notes: string;
}

export function emptyStayValue(): SharedStayValue {
  const today = toLocalYMD();
  const tomorrow = localYMDOffset(1);
  return {
    guest_name: "", phone: "", email: "",
    lead_source: "Direct", special_requests: "",
    adults: 2, children: 0, guests: 2,
    check_in: today, check_out: tomorrow,
    expected_arrival_time: "", expected_departure_time: "",
    room_type: roomTypes[0].name, rooms: 1, extra_bed: 0,
    breakfast_included: false, extra_breakfast_guests: 0,
    early_check_in: false, early_check_in_slot: null,
    late_check_out: false, late_check_out_slot: null,
    early_check_in_override: null, late_check_out_override: null,
    pet_size: "none", pet_charges: false,
    extra_adults: 0, drivers: 0,
    discount: 0, internal_notes: "",
  };
}

/** Convert SharedStayValue's primary-room fields into a LineItem (for booking_items[0]). */
export function primaryToLineItem(v: SharedStayValue, rate: number): LineItem {
  // Normalised through the Guest Allocation Engine so the primary line's Extra
  // Adults match what will be persisted per room — no post-save total jump.
  return normalizeLineGuests({
    room_type: v.room_type,
    rooms: v.rooms,
    adults: v.adults,
    children: v.children,
    check_in: v.check_in,
    check_out: v.check_out,
    breakfast_included: v.breakfast_included,
    extra_bed: v.extra_bed,
    rate,
    early_check_in: v.early_check_in,
    early_check_in_slot: v.early_check_in ? v.early_check_in_slot : null,
    late_check_out: v.late_check_out,
    late_check_out_slot: v.late_check_out ? v.late_check_out_slot : null,
    early_check_in_override: v.early_check_in ? v.early_check_in_override : null,
    late_check_out_override: v.late_check_out ? v.late_check_out_override : null,
    pet_size: v.pet_size,
    extra_adults: v.extra_adults,
    drivers: v.drivers,
  });
}

/** Adopt a primary-room LineItem back into SharedStayValue (for editing a booking). */
export function lineItemToPrimary(it: LineItem): Partial<SharedStayValue> {
  return {
    room_type: it.room_type,
    rooms: it.rooms,
    adults: it.adults,
    children: it.children,
    check_in: it.check_in,
    check_out: it.check_out,
    breakfast_included: it.breakfast_included,
    extra_bed: it.extra_bed,
    early_check_in: it.early_check_in,
    early_check_in_slot: it.early_check_in_slot,
    late_check_out: it.late_check_out,
    late_check_out_slot: it.late_check_out_slot,
    early_check_in_override: it.early_check_in_override ?? null,
    late_check_out_override: it.late_check_out_override ?? null,
    pet_size: it.pet_size,
    pet_charges: it.pet_size !== "none",
    extra_adults: it.extra_adults,
    drivers: it.drivers,
  };
}

/** Sum primary + extras for live totals. */
export function stayItemsSubtotal(v: SharedStayValue, extras: LineItem[], primaryRate: number) {
  return lineSubtotal(primaryToLineItem(v, primaryRate)) + lineItemsTotal(extras);
}

export interface StayFormSectionsProps {
  value: SharedStayValue;
  onChange: (next: SharedStayValue) => void;
  extras: LineItem[];
  onExtrasChange: (items: LineItem[]) => void;
  /** Mounted under Guest Details — used for existing-customer banner / autocomplete. */
  customerSlot?: React.ReactNode;
  /** Optional hint shown next to the nights readout in the Stay Details card. */
  nightsLabel?: string;
  /** "quote" | "booking" — only used for tiny copy nuances. */
  mode?: "quote" | "booking";
  /** Hide the trailing Additional (discount + internal notes) card. Hosts can render their own. */
  hideAdditional?: boolean;
  /** Hide the Additional Rooms / Split Stay card. Hosts can render <AdditionalRoomsCollapsibleCard /> in their own slot. */
  hideExtras?: boolean;
  /** When editing an existing booking, exclude it from the live inventory check. */
  excludeBookingId?: string | null;
}

export function StayFormSections({
  value, onChange, extras, onExtrasChange, customerSlot, nightsLabel, hideAdditional, hideExtras, excludeBookingId, mode,
}: StayFormSectionsProps) {

  const update = <K extends keyof SharedStayValue>(k: K, v: SharedStayValue[K]) =>
    onChange({ ...value, [k]: v });
  // Atomic multi-field write — prevents the closure-based clobber that
  // occurred when PolicyFields called `update(...)` twice in a row for paired
  // fields (e.g. early_check_in + early_check_in_slot, pet_size + pet_charges).
  const apply = (patch: Partial<SharedStayValue>) => onChange({ ...value, ...patch });
  const dayUse = mode === "booking" && isDayUse(value.check_in, value.check_out);
  const updateDate = (key: "check_in" | "check_out", date: string) => {
    const next = { ...value, [key]: date };
    if (mode === "booking") next.expected_departure_time = departureAfterDateChange(next.check_in, next.check_out, value.expected_departure_time);
    onChange(next);
  };

  // Single source of truth: Master Data → lead_source. Hardcoded LEAD_SOURCES used only as fallback.
  const { values: leadSources, labels: leadLabels } = useMasterData("lead_source", [...LEAD_SOURCES]);
  // Ensure the currently-selected value is always visible even if it has been deactivated.
  const leadOptions = leadSources.includes(value.lead_source) ? leadSources : [value.lead_source, ...leadSources].filter(Boolean);

  // Live inventory — same helper used by Quick Booking + any future widget.
  // Auto-refreshes on date change AND on any mutation that invalidates the
  // bookings/assignments/maintenance keys (Create/Edit/Cancel/Delete/Extend).
  const { data: availability } = useRoomTypeAvailability(value.check_in, value.check_out, excludeBookingId ?? null);
  const cap = maxSelectableRooms(availability, value.room_type, 0);
  const propertyRoomTypes = usePropertyRoomTypes();
  const roomTypeKey = propertyRoomTypes.map((r) => r.name).join("|");
  useEffect(() => {
    // Switching hotels must never keep the other hotel's category selected.
    if (propertyRoomTypes.length && !propertyRoomTypes.some((r) => r.name === value.room_type)) {
      onChange({ ...value, room_type: propertyRoomTypes[0].name });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomTypeKey, value.room_type]);


  // Live preview of the derived Early/Late window (pricing itself is applied
  // by the shared expected-time engine once the booking is saved).
  const earlyWin = dayUse ? null : resolveEarlyCheckInWindow(value.expected_arrival_time);
  const lateWin = dayUse ? null : resolveLateCheckOutWindow(value.expected_departure_time);
  const earlyPreview = earlyWin
    ? `Early Check-In · ${earlyWin.label}${earlyWin.fee != null ? ` · ₹${earlyWin.fee.toLocaleString("en-IN")}` : " · full day charge"}`
    : null;
  const latePreview = lateWin
    ? `Late Check-Out · ${lateWin.label}${lateWin.fee != null ? ` · ₹${lateWin.fee.toLocaleString("en-IN")}` : " · full day charge"}`
    : null;

  return (
    <div className="space-y-6">
      {/* 1. Guest Details */}
      <Card title="Guest Details">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Guest Name" icon={User} required>
            <input className={inputCls} value={value.guest_name} onChange={(e) => update("guest_name", e.target.value)} />
          </Field>
          <Field label="Phone" icon={Phone} required>
            <PhoneField value={value.phone} onChange={(v) => update("phone", v)} showError />
          </Field>
        </div>

        {customerSlot}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-4">
          <Field label="Email" icon={Mail}>
            <input className={inputCls} value={value.email} onChange={(e) => update("email", e.target.value)} />
          </Field>
          <Field label="Lead Source">
            <select className={inputCls} value={value.lead_source} onChange={(e) => update("lead_source", e.target.value)}>
              {leadOptions.map((o) => <option key={o} value={o}>{leadLabels[o] ?? o}</option>)}
            </select>
          </Field>
          <Field label="Special Requests (visible to guest)">
            <input className={inputCls} value={value.special_requests} onChange={(e) => update("special_requests", e.target.value)} placeholder="Any specific guest requests…" />
          </Field>
        </div>

        <div className="mt-5 rounded-lg border border-border bg-secondary/30 p-4">
          <div className="flex items-center gap-2 mb-3">
            <Users className="h-4 w-4 text-gold" />
            <span className="text-sm font-medium">Group Size</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <NumField label="# of Guests" hint="Primary count" value={value.guests} min={1}
              onChange={(v) => {
                const next = { ...value, guests: v };
                if (value.adults > v) next.adults = v;
                onChange(next);
              }} />
            <NumField label="# of Adults" value={value.adults} min={0} onChange={(v) => update("adults", v)} />
            <NumField label="# of Children" hint="Age below 8 years" value={value.children} min={0} onChange={(v) => update("children", v)} />
          </div>
          {value.adults > 0 && value.adults + value.children !== value.guests && (
            <p className="mt-2 text-[11px] text-warning">
              Adults ({value.adults}) + Children ({value.children}) ≠ Total Guests ({value.guests}).
            </p>
          )}
        </div>
      </Card>

      {/* 2. Stay Details */}
      <Card title="Stay Details">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Check-in" icon={CalendarDays} required>
            <input type="date" className={inputCls} value={value.check_in} onChange={(e) => updateDate("check_in", e.target.value)} />
          </Field>
          <Field label="Check-out" icon={CalendarDays} required>
            <input type="date" min={value.check_in} className={inputCls} value={value.check_out} onChange={(e) => updateDate("check_out", e.target.value)} />
          </Field>
        </div>
        {dayUse && <div className="mt-3 inline-flex rounded-md border border-gold/40 bg-gold-soft px-2 py-1 text-xs font-medium text-gold">Day-Use / Transit</div>}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-4">
          <Field label="Expected Arrival Time" icon={CalendarDays}>
            <input type="time" className={inputCls} value={value.expected_arrival_time}
              onChange={(e) => update("expected_arrival_time", e.target.value)} />
            <p className="mt-1 text-[10.5px] text-muted-foreground">
              {dayUse ? "Day-use arrival" : earlyPreview ?? "Standard check-in 1:00 PM"}
            </p>
          </Field>
          <Field label="Expected Departure Time" icon={CalendarDays}>
            <input type="time" className={inputCls} value={value.expected_departure_time}
              onChange={(e) => update("expected_departure_time", e.target.value)} />
            <p className="mt-1 text-[10.5px] text-muted-foreground">
              {dayUse ? "Day-use departure" : latePreview ?? "Standard check-out 11:00 AM"}
            </p>
          </Field>
        </div>
        {nightsLabel && <div className="mt-2 text-right text-xs text-gold">{nightsLabel}</div>}
      </Card>

      {/* 3. Rooms & Extras */}
      <Card title="Rooms & Extras">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Room Type" icon={Bed}>
            <select className={inputCls} value={value.room_type} onChange={(e) => update("room_type", e.target.value)}>
              {propertyRoomTypes.map((r) => <option key={r.name}>{r.name}</option>)}
            </select>
          </Field>
          <Field label="Rooms">
            <RoomStepper
              value={value.rooms}
              min={1}
              max={availability ? Math.max(1, cap.available) : undefined}
              onChange={(v) => {
                // Clamp against live inventory (single source of truth — see room-inventory.ts).
                const clamped = availability ? Math.min(v, Math.max(1, cap.available)) : v;
                update("rooms", Math.max(1, clamped));
              }}
            />
            {availability && (
              <p className={cn(
                "text-[10px] mt-1.5",
                cap.available <= 0 ? "text-destructive" : cap.available < value.rooms ? "text-warning" : "text-muted-foreground",
              )}>
                {cap.label}
              </p>
            )}
          </Field>
        </div>
        <div className="mt-4">
          <PolicyFields form={value as any} update={update as any} apply={apply as any} allowNegotiatedExtras />
        </div>
      </Card>


      {/* 4. Additional Rooms / Split Stay — collapsed by default.
          Hosts may opt-out (hideExtras) and render <AdditionalRoomsCollapsibleCard /> in a custom slot
          (e.g. the very end of the form, after Guest Portal Overrides). */}
      {!hideExtras && (
        <AdditionalRoomsCollapsibleCard extras={extras} onExtrasChange={onExtrasChange} excludeBookingId={excludeBookingId ?? null} />
      )}

      {/* 5. Additional */}
      {!hideAdditional && (
        <Card title="Internal Notes">
          <textarea rows={3} className={cn(inputCls, "resize-none")} placeholder="Never shared with guest" value={value.internal_notes} onChange={(e) => update("internal_notes", e.target.value)} />
        </Card>
      )}
    </div>
  );
}

/** Additional Rooms / Split Stay — exported so hosts can mount it at the end of the form. */
export function AdditionalRoomsCollapsibleCard({
  extras, onExtrasChange, excludeBookingId,
}: { extras: LineItem[]; onExtrasChange: (items: LineItem[]) => void; excludeBookingId?: string | null }) {
  return (
    <CollapsibleCard
      title="Additional Rooms / Split Stay"
      subtitle="Only needed for multi-room bookings or split date ranges. The main room above stays the primary segment."
      badge={extras.length > 0 ? `${extras.length} added` : "Optional"}
      defaultOpen={extras.length > 0}
    >
      <LineItemsEditor items={extras} onChange={onExtrasChange} excludeBookingId={excludeBookingId ?? null} />
    </CollapsibleCard>
  );
}

function CollapsibleCard({
  title, subtitle, badge, defaultOpen = false, children,
}: { title: string; subtitle?: string; badge?: string; defaultOpen?: boolean; children: React.ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <motion.section initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
      className="luxe-card rounded-xl">
      <button type="button" onClick={() => setOpen((o) => !o)}
        className="w-full flex items-center justify-between gap-3 p-5 md:p-6 text-left">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h4 className="font-display text-lg">{title}</h4>
            {badge && <span className="text-[10px] uppercase tracking-wider text-muted-foreground">{badge}</span>}
          </div>
          {subtitle && <p className="text-[11px] text-muted-foreground mt-0.5">{subtitle}</p>}
        </div>
        {open ? <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" /> : <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />}
      </button>
      {open && <div className="px-5 md:px-6 pb-5 md:pb-6">{children}</div>}
    </motion.section>
  );
}

/* ---------- tiny shared atoms ---------- */

function Card({ title, subtitle, children }: { title: string; subtitle?: string; children: React.ReactNode }) {
  return (
    <motion.section initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
      className="luxe-card rounded-xl p-5 md:p-6">
      <h4 className="font-display text-lg">{title}</h4>
      {subtitle && <p className="text-[11px] text-muted-foreground mt-0.5 mb-3">{subtitle}</p>}
      {!subtitle && <div className="mb-4" />}
      {children}
    </motion.section>
  );
}

function Field({ label, icon: Icon, children, required }: any) {
  return (
    <label className="block">
      <span className="flex items-center gap-1.5 text-[11px] uppercase tracking-wider text-muted-foreground mb-1.5">
        {Icon && <Icon className="h-3 w-3" />}
        {label}
        {required && <span className="text-gold">*</span>}
      </span>
      {children}
    </label>
  );
}

