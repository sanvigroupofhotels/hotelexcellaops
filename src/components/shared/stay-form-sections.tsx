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
import { User, Phone, Mail, Users, CalendarDays, ChevronDown, ChevronRight } from "lucide-react";
import {
  roomTypes,
  LEAD_SOURCES,
  type EarlyCheckInSlot,
  type LateCheckOutSlot,
  type PetSize,
} from "@/lib/mock-data";
import {
  LineItemsEditor,
  lineItemsTotal,
  lineSubtotal,
  type LineItem,
} from "@/components/line-items-editor";
import { useMasterData } from "@/hooks/use-master-data";
import { cn, toLocalYMD, localYMDOffset } from "@/lib/utils";
import { normalizeLineGuests } from "@/lib/guest-allocation";
import { aggregateGuests, computeBookingDatesFromItems } from "@/lib/pricing";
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

  // 3. Room & Schedule fields (Line 1 adapter)
  room_type: string;
  rooms: number;
  rate?: number | null;
  adults_per_room?: number;
  extra_adults_per_room?: number;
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
  line1_check_in?: string;
  line1_check_out?: string;
  line1_adults?: number;
  line1_children?: number;
  line1_notes?: string | null;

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
    room_type: roomTypes[0].name, rooms: 1, rate: null,
    adults_per_room: 2, extra_adults_per_room: 0, extra_bed: 0,
    breakfast_included: false, extra_breakfast_guests: 0,
    early_check_in: false, early_check_in_slot: null,
    late_check_out: false, late_check_out_slot: null,
    early_check_in_override: null, late_check_out_override: null,
    pet_size: "none", pet_charges: false,
    extra_adults: 0, drivers: 0,
    line1_check_in: today, line1_check_out: tomorrow, line1_adults: 2, line1_children: 0, line1_notes: null,
    discount: 0, internal_notes: "",
  };
}

/** Convert SharedStayValue's primary-room fields into a LineItem (for booking_items[0]). */
export function primaryToLineItem(v: SharedStayValue, rate: number): LineItem {
  // Normalised through the Guest Allocation Engine so the primary line's Extra
  // Adults match what will be persisted per room — no post-save total jump.
  const effectiveRate = v.rate != null && Number.isFinite(v.rate) ? v.rate : rate;
  const lineCheckIn = v.line1_check_in || v.check_in;
  const lineCheckOut = v.line1_check_out || v.check_out;
  const line1Adults = v.line1_adults ?? v.adults;
  const line1Children = v.line1_children ?? v.children;
  return normalizeLineGuests({
    room_type: v.room_type,
    rooms: v.rooms,
    adults: line1Adults,
    adults_per_room: v.adults_per_room,
    extra_adults_per_room: v.extra_adults_per_room,
    children: line1Children,
    check_in: lineCheckIn,
    check_out: lineCheckOut,
    breakfast_included: v.breakfast_included,
    extra_bed: v.extra_bed,
    rate: effectiveRate,
    early_check_in: v.early_check_in,
    early_check_in_slot: v.early_check_in ? v.early_check_in_slot : null,
    late_check_out: v.late_check_out,
    late_check_out_slot: v.late_check_out ? v.late_check_out_slot : null,
    early_check_in_override: v.early_check_in ? v.early_check_in_override : null,
    late_check_out_override: v.late_check_out ? v.late_check_out_override : null,
    pet_size: v.pet_size,
    extra_adults: v.extra_adults,
    drivers: v.drivers,
    notes: v.line1_notes ?? null,
  });
}

/** Adopt a primary-room LineItem back into SharedStayValue (for editing a booking). */
export function lineItemToPrimary(it: LineItem): Partial<SharedStayValue> {
  const rooms = Math.max(1, it.rooms || 1);
  return {
    room_type: it.room_type,
    rooms,
    rate: Number.isFinite(it.rate) ? it.rate : null,
    adults: it.adults,
    adults_per_room: it.adults_per_room ?? Math.max(1, Math.round((it.adults || 2 * rooms) / rooms)),
    extra_adults_per_room: it.extra_adults_per_room ?? Math.max(0, Math.round((it.extra_adults || 0) / rooms)),
    children: it.children,
    check_in: it.check_in,
    check_out: it.check_out,
    line1_check_in: it.check_in,
    line1_check_out: it.check_out,
    line1_adults: it.adults,
    line1_children: it.children,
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
    line1_notes: it.notes ?? null,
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
  /** Legacy prop kept for backwards compatibility; schedule is unified in StayFormSections. */
  hideExtras?: boolean;
  /** Resolved nightly rate for Line #1 when not manually overridden on the line. */
  primaryRate?: number;
  /** When editing an existing booking, exclude it from the live inventory check. */
  excludeBookingId?: string | null;
}

/**
 * Pure schedule-change reducer for StayFormSections.
 * Keeps first-line guest counts (`line1_adults` / `line1_children`) isolated
 * from whole-booking totals (`adults` / `children` / `guests`) so multi-room
 * edits never feed aggregate totals back into Line 1.
 */
export function applyScheduleChange(
  value: SharedStayValue,
  defaultLineRate: number,
  nextLines: LineItem[],
  mode?: "quote" | "booking",
): { nextValue: SharedStayValue; nextExtras: LineItem[] } {
  const fallbackLine0 = primaryToLineItem(value, defaultLineRate);
  const safeLines = nextLines.length > 0 ? nextLines : [fallbackLine0];
  const [first, ...rest] = safeLines;
  const dates = computeBookingDatesFromItems(safeLines, { check_in: value.check_in, check_out: value.check_out });
  const totals = aggregateGuests(safeLines, value);
  const firstPatch = lineItemToPrimary(first);
  const earlySlotTimeMap: Record<string, string> = {
    "10-13": "10:00",
    "8-10": "08:00",
    "6-8": "06:00",
    "before-6": "05:00",
  };
  const lateSlotTimeMap: Record<string, string> = {
    "upto-2pm": "14:00",
    "2-4pm": "15:00",
    "after-4pm": "17:00",
  };

  let nextArrivalTime = value.expected_arrival_time;
  if (
    first.early_check_in &&
    first.early_check_in_slot &&
    (first.early_check_in_slot !== value.early_check_in_slot || !value.early_check_in)
  ) {
    nextArrivalTime = earlySlotTimeMap[first.early_check_in_slot] ?? nextArrivalTime;
  } else if (!first.early_check_in && value.early_check_in) {
    nextArrivalTime = "";
  }

  let nextDepartureTime = mode === "booking"
    ? departureAfterDateChange(
        dates.check_in,
        dates.check_out,
        value.expected_departure_time,
        value.check_in,
        value.check_out,
      )
    : value.expected_departure_time;
  if (
    first.late_check_out &&
    first.late_check_out_slot &&
    (first.late_check_out_slot !== value.late_check_out_slot || !value.late_check_out)
  ) {
    nextDepartureTime = lateSlotTimeMap[first.late_check_out_slot] ?? nextDepartureTime;
  } else if (!first.late_check_out && value.late_check_out) {
    nextDepartureTime = "";
  }

  return {
    nextValue: {
      ...value,
      ...firstPatch,
      check_in: dates.check_in,
      check_out: dates.check_out,
      adults: totals.adults,
      children: totals.children,
      guests: totals.guests,
      expected_arrival_time: nextArrivalTime,
      expected_departure_time: nextDepartureTime,
    },
    nextExtras: rest,
  };
}

export function StayFormSections({
  value, onChange, extras, onExtrasChange, customerSlot, nightsLabel, hideAdditional, excludeBookingId, mode, primaryRate,
}: StayFormSectionsProps) {

  const update = <K extends keyof SharedStayValue>(k: K, v: SharedStayValue[K]) =>
    onChange({ ...value, [k]: v });

  // Single source of truth: Master Data → lead_source. Hardcoded LEAD_SOURCES used only as fallback.
  const { values: leadSources, labels: leadLabels } = useMasterData("lead_source", [...LEAD_SOURCES]);
  const leadOptions = Array.from(
    new Set([value.lead_source, ...leadSources, "Shobhan", "Dilip"].filter(Boolean)),
  );

  const propertyRoomTypes = usePropertyRoomTypes();
  const roomTypeKey = propertyRoomTypes.map((r) => r.name).join("|");
  useEffect(() => {
    // Switching hotels must never keep the other hotel's category selected.
    if (propertyRoomTypes.length && !propertyRoomTypes.some((r) => r.name === value.room_type)) {
      onChange({
        ...value,
        room_type: propertyRoomTypes[0].name,
        rate: propertyRoomTypes[0].rate,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomTypeKey, value.room_type]);

  const defaultLineRate = primaryRate ?? propertyRoomTypes.find((r) => r.name === value.room_type)?.rate ?? 2500;
  const line0 = primaryToLineItem(value, defaultLineRate);
  const allLines: LineItem[] = [line0, ...extras];
  const derivedDates = computeBookingDatesFromItems(allLines, { check_in: value.check_in, check_out: value.check_out });
  const dayUse = mode === "booking" && isDayUse(derivedDates.check_in, derivedDates.check_out);
  const partyTotals = aggregateGuests(allLines, value);
  const totalRoomCount = allLines.reduce((s, l) => s + Math.max(1, l.rooms || 1), 0);

  const handleScheduleChange = (nextLines: LineItem[]) => {
    const { nextValue, nextExtras } = applyScheduleChange(value, defaultLineRate, nextLines, mode);
    onChange(nextValue);
    onExtrasChange(nextExtras);
  };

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

        <div className="mt-5 rounded-lg border border-border bg-secondary/30 p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-gold" />
            <span className="font-medium text-foreground">Party Total (derived from schedule):</span>
          </div>
          <div className="tabular-nums text-muted-foreground">
            <span className="text-foreground font-semibold">{partyTotals.adults} Adults</span>
            {partyTotals.children > 0 && <> · <span className="text-foreground font-semibold">{partyTotals.children} Children</span></>}
            {" · "}
            <span>{totalRoomCount} {totalRoomCount === 1 ? "Room" : "Rooms"}</span>
          </div>
        </div>
      </Card>

      {/* 2. Unified Stay Schedule & Rooms */}
      <Card
        title="Stay Schedule & Rooms"
        subtitle="Master booking dates & totals derive automatically from your room lines. Add extra lines for split dates or mixed room categories."
      >
        <div className="mb-4 rounded-lg border border-gold/30 bg-gold-soft/30 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2">
            <CalendarDays className="h-3.5 w-3.5 text-gold" />
            <span className="text-muted-foreground">Master Stay Span:</span>
            <span className="font-medium text-foreground tabular-nums">
              {derivedDates.check_in} → {derivedDates.check_out}
            </span>
          </div>
          <div className="flex items-center gap-2">
            {dayUse && (
              <span className="rounded border border-gold/40 bg-gold-soft px-2 py-0.5 text-[10px] font-medium text-gold">
                Day-Use / Transit
              </span>
            )}
            <span className="text-gold font-medium tabular-nums">
              {nightsLabel || `${derivedDates.nights} night${derivedDates.nights === 1 ? "" : "s"}`}
            </span>
          </div>
        </div>

        <LineItemsEditor
          items={allLines}
          onChange={handleScheduleChange}
          minItems={1}
          startIndex={1}
          hideHeader
          excludeBookingId={excludeBookingId ?? null}
        />

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-5 pt-4 border-t border-border/60">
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
      </Card>

      {/* 3. Additional */}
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

