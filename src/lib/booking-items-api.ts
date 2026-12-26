import { supabase } from "@/integrations/supabase/client";
import { toLocalYMD, localYMDOffset } from "@/lib/utils";
import { getRoomRate, type EarlyCheckInSlot, type LateCheckOutSlot, type PetSize } from "@/lib/mock-data";
import { lineSubtotal, nightsOf, type LineItem } from "@/components/line-items-editor";
import type { QuoteItemRow } from "@/lib/quote-items-api";
import { expandLineToRooms } from "@/lib/guest-allocation";
import { planBookingItemEdit } from "@/lib/booking-item-edit-plan";

export interface BookingItemRow {
  id: string;
  booking_id: string;
  position: number;
  room_type: string;
  rooms: number;
  adults: number;
  children: number;
  check_in: string;
  check_out: string;
  nights: number;
  breakfast_included: boolean;
  extra_bed: number;
  rate: number;
  subtotal: number;
  notes: string | null;
  early_check_in: boolean;
  early_check_in_slot: EarlyCheckInSlot | null;
  late_check_out: boolean;
  late_check_out_slot: LateCheckOutSlot | null;
  early_check_in_override?: number | null;
  late_check_out_override?: number | null;
  pet_size: PetSize;
  extra_adults: number;
  drivers: number;
  assigned_room_id?: string | null;
  primary_occupant_name?: string | null;
  primary_phone?: string | null;
  item_status?: "Confirmed" | "Checked-In" | "Checked-Out" | "Cancelled" | "No-Show" | "Removed";
  removed_at?: string | null;
  removed_reason?: string | null;
  added_during_stay?: boolean;
  checked_in_at?: string | null;
  checked_out_at?: string | null;
  created_at: string;
  updated_at: string;
}

export type BookingItemInput = LineItem;

export function emptyBookingItem(): BookingItemInput {
  const today = toLocalYMD();
  const tomorrow = localYMDOffset(1);
  return {
    room_type: "Oak Room",
    rooms: 1,
    adults: 2,
    children: 0,
    check_in: today,
    check_out: tomorrow,
    breakfast_included: false,
    extra_bed: 0,
    rate: getRoomRate("Oak Room", false),
    early_check_in: false,
    early_check_in_slot: null,
    late_check_out: false,
    late_check_out_slot: null,
    pet_size: "none",
    extra_adults: 0,
    drivers: 0,
  };
}

export function computeNights(check_in: string, check_out: string) {
  return nightsOf({ check_in, check_out });
}

export function computeBookingItemSubtotal(item: BookingItemInput) {
  return lineSubtotal(item);
}

export function rowToLineItem(it: BookingItemRow): LineItem {
  return {
    room_type: it.room_type,
    rooms: it.rooms ?? 1,
    adults: it.adults,
    children: it.children,
    check_in: it.check_in,
    check_out: it.check_out,
    breakfast_included: it.breakfast_included,
    extra_bed: it.extra_bed,
    rate: Number(it.rate),
    adults_per_room: it.adults,
    extra_adults_per_room: it.extra_adults ?? 0,
    early_check_in: it.early_check_in ?? false,
    early_check_in_slot: (it.early_check_in_slot ?? null) as EarlyCheckInSlot | null,
    late_check_out: it.late_check_out ?? false,
    late_check_out_slot: (it.late_check_out_slot ?? null) as LateCheckOutSlot | null,
    early_check_in_override: it.early_check_in_override ?? null,
    late_check_out_override: it.late_check_out_override ?? null,
    pet_size: (it.pet_size ?? "none") as PetSize,
    extra_adults: it.extra_adults ?? 0,
    drivers: it.drivers ?? 0,
    notes: it.notes ?? null,
  };
}

export async function listBookingItems(booking_id: string) {
  const { data, error } = await supabase
    .from("booking_items" as any)
    .select("*")
    .eq("booking_id", booking_id)
    .order("position", { ascending: true });
  if (error) throw error;
  return (data ?? []) as unknown as BookingItemRow[];
}

function toPersistedItemFields(line: BookingItemInput, position: number) {
  return {
    position,
    room_type: line.room_type,
    rooms: 1,
    adults: line.adults,
    children: line.children,
    check_in: line.check_in,
    check_out: line.check_out,
    breakfast_included: line.breakfast_included,
    extra_bed: line.extra_bed,
    rate: line.rate,
    subtotal: computeBookingItemSubtotal(line),
    notes: line.notes ?? null,
    early_check_in: line.early_check_in,
    early_check_in_slot: line.early_check_in ? line.early_check_in_slot : null,
    late_check_out: line.late_check_out,
    late_check_out_slot: line.late_check_out ? line.late_check_out_slot : null,
    early_check_in_override: line.early_check_in ? (line.early_check_in_override ?? null) : null,
    late_check_out_override: line.late_check_out ? (line.late_check_out_override ?? null) : null,
    pet_size: line.pet_size,
    extra_adults: line.extra_adults,
    drivers: line.drivers,
  };
}

export async function addBookingItems(booking_id: string, items: BookingItemInput[]) {
  if (items.length === 0) return [];
  let position = 0;
  // Guest distribution is owned by the Guest Allocation Engine — every
  // creation path (Quick / Detailed / Clone / quote → booking / API) reaches
  // `booking_items` through here, so per-room adults, children and derived
  // Extra Adults are always consistent with the room-type occupancy rules.
  const rows = items.flatMap((it) =>
    expandLineToRooms(it).map((perRoom) => ({
      booking_id,
      ...toPersistedItemFields(perRoom, position++),
    })),
  );
  const { data, error } = await supabase.from("booking_items" as any).insert(rows as any).select();
  if (error) throw error;
  return (data ?? []) as unknown as BookingItemRow[];
}

/** Update priced fields in place so room-history foreign keys never detach. */
export async function replaceBookingItems(booking_id: string, items: BookingItemInput[]) {
  const { error: linkError } = await supabase.rpc("reconcile_checkin_room_links", { p_booking_id: booking_id });
  if (linkError) throw linkError;
  const previous = await listBookingItems(booking_id);
  const { data: segments, error: segmentError } = await supabase.from("booking_room_assignments" as any)
    .select("item_id").eq("booking_id", booking_id);
  if (segmentError) throw segmentError;
  const linkedIds = new Set<string>((segments ?? []).flatMap((segment: any) => segment.item_id ? [String(segment.item_id)] : []));
  const expanded = items.flatMap((item) => expandLineToRooms(item));
  const plan = planBookingItemEdit(previous, expanded.map((item) => item.room_type), linkedIds);
  for (let position = 0; position < expanded.length; position++) {
    const line = expanded[position];
    const existing = plan.matched[position];
    if (!existing) {
      const added = await addBookingItems(booking_id, [line]);
      for (const row of added) {
        const { error } = await supabase.from("booking_items" as any).update({ position } as any).eq("id", row.id);
        if (error) throw error;
      }
      continue;
    }
    const { error } = await supabase.from("booking_items" as any)
      .update(toPersistedItemFields(line, position) as any)
      .eq("id", existing.id)
      .eq("booking_id", booking_id);
    if (error) throw error;
  }
  if (plan.removableIds.length) {
    const { error } = await supabase.from("booking_items" as any).delete().in("id", plan.removableIds).eq("booking_id", booking_id);
    if (error) throw error;
  }
  return listBookingItems(booking_id);
}

export function normTimestampIso(value: unknown): string {
  if (!value) return "";
  const ms = new Date(String(value)).getTime();
  return Number.isFinite(ms) ? new Date(ms).toISOString() : String(value);
}

/**
 * Pure diff helper for `booking_activities` audit logging in Edit Booking.
 * Compares scalar booking fields plus `expected_arrival_at`,
 * `expected_departure_at`, and `room_details`.
 */
export function buildBookingUpdateDiff(
  existing: Record<string, any>,
  next: {
    check_in: string;
    check_out: string;
    guest_name: string;
    phone: string;
    email: string;
    lead_source: string;
    guests: number;
    amount: number;
    expected_arrival_at: string | null;
    expected_departure_at: string | null;
    room_details: string;
  },
): Record<string, { from: any; to: any }> {
  const changes: Record<string, { from: any; to: any }> = {};
  const cmp: [string, any, any][] = [
    ["check_in", existing.check_in, next.check_in],
    ["check_out", existing.check_out, next.check_out],
    ["guest_name", existing.guest_name, next.guest_name],
    ["phone", existing.phone, next.phone],
    ["email", existing.email, next.email],
    ["lead_source", existing.lead_source, next.lead_source],
    ["guests", existing.guests, next.guests],
    ["amount", Number(existing.amount), next.amount],
    ["room_details", existing.room_details, next.room_details],
  ];
  for (const [k, f, t] of cmp) {
    if ((f ?? "") !== (t ?? "")) changes[k] = { from: f ?? null, to: t ?? null };
  }
  if (normTimestampIso(existing.expected_arrival_at) !== normTimestampIso(next.expected_arrival_at)) {
    changes.expected_arrival_at = { from: existing.expected_arrival_at ?? null, to: next.expected_arrival_at };
  }
  if (normTimestampIso(existing.expected_departure_at) !== normTimestampIso(next.expected_departure_at)) {
    changes.expected_departure_at = { from: existing.expected_departure_at ?? null, to: next.expected_departure_at };
  }
  return changes;
}

/**
 * Pure guard to skip unnecessary `replaceBookingItems` / `syncBookingRoomDetails`
 * writes when an edit only changed booking-level fields (e.g. `expected_arrival_at`).
 */
export function haveBookingItemsChanged(
  existingItems: ReadonlyArray<BookingItemRow>,
  nextLines: ReadonlyArray<BookingItemInput>,
): boolean {
  const activeExisting = existingItems.filter(
    (it) => it.item_status !== "Removed" && it.item_status !== "Cancelled",
  );
  const expandedNext = nextLines.flatMap((it) => expandLineToRooms(it));
  if (activeExisting.length !== expandedNext.length) return true;

  for (let i = 0; i < activeExisting.length; i++) {
    const a = activeExisting[i];
    const b = expandedNext[i];
    if (String(a.room_type ?? "") !== String(b.room_type ?? "")) return true;
    if (Number(a.rooms ?? 1) !== Number(b.rooms ?? 1)) return true;
    if (String(a.check_in ?? "") !== String(b.check_in ?? "")) return true;
    if (String(a.check_out ?? "") !== String(b.check_out ?? "")) return true;
    if (Number(a.adults ?? 0) !== Number(b.adults ?? 0)) return true;
    if (Number(a.children ?? 0) !== Number(b.children ?? 0)) return true;
    if (Number(a.extra_adults ?? 0) !== Number(b.extra_adults ?? 0)) return true;
    if (Number(a.extra_bed ?? 0) !== Number(b.extra_bed ?? 0)) return true;
    if (Boolean(a.breakfast_included) !== Boolean(b.breakfast_included)) return true;
    if (String(a.pet_size ?? "none") !== String(b.pet_size ?? "none")) return true;
    if (Number(a.rate ?? 0) !== Number(b.rate ?? 0)) return true;
    if ((a.notes ?? "") !== (b.notes ?? "")) return true;
    if (Boolean(a.early_check_in) !== Boolean(b.early_check_in)) return true;
    if (
      (a.early_check_in ? (a.early_check_in_slot ?? null) : null) !==
      (b.early_check_in ? (b.early_check_in_slot ?? null) : null)
    ) return true;
    if (
      (a.early_check_in ? (a.early_check_in_override ?? null) : null) !==
      (b.early_check_in ? (b.early_check_in_override ?? null) : null)
    ) return true;
    if (Boolean(a.late_check_out) !== Boolean(b.late_check_out)) return true;
    if (
      (a.late_check_out ? (a.late_check_out_slot ?? null) : null) !==
      (b.late_check_out ? (b.late_check_out_slot ?? null) : null)
    ) return true;
    if (
      (a.late_check_out ? (a.late_check_out_override ?? null) : null) !==
      (b.late_check_out ? (b.late_check_out_override ?? null) : null)
    ) return true;
    if (Number(a.drivers ?? 0) !== Number(b.drivers ?? 0)) return true;
    if (
      (a.primary_occupant_name ?? "") !==
      ((b as any).occupant_name ?? (b as any).primary_occupant_name ?? "")
    ) return true;
    if (
      (a.primary_phone ?? "") !==
      ((b as any).occupant_phone ?? (b as any).primary_phone ?? "")
    ) return true;
    if (
      ((a as any).occupant_relation ?? "") !==
      ((b as any).occupant_relation ?? "")
    ) return true;
  }
  return false;
}


/** Convert quote items (snapshot) → booking item inputs. */
export function quoteItemsToBookingInputs(items: QuoteItemRow[]): BookingItemInput[] {
  return items.map((i) => ({
    room_type: i.room_type,
    rooms: i.rooms ?? 1,
    adults: i.adults,
    children: i.children,
    check_in: i.check_in,
    check_out: i.check_out,
    breakfast_included: i.breakfast_included,
    extra_bed: i.extra_bed,
    rate: Number(i.rate),
    early_check_in: i.early_check_in ?? false,
    early_check_in_slot: (i.early_check_in_slot ?? null) as EarlyCheckInSlot | null,
    late_check_out: i.late_check_out ?? false,
    late_check_out_slot: (i.late_check_out_slot ?? null) as LateCheckOutSlot | null,
    pet_size: (i.pet_size ?? "none") as PetSize,
    extra_adults: i.extra_adults ?? 0,
    drivers: i.drivers ?? 0,
    notes: i.notes ?? null,
  }));
}
