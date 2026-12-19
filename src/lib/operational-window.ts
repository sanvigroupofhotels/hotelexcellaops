import { supabase } from "@/integrations/supabase/client";
import { scopedPropertyFilter } from "@/context/property-context";

// Smaller than the Data API cap, with stable ordering on every page.
export async function readWindowPages<T>(read: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += 500) {
    const { data, error } = await read(from, from + 499);
    if (error) throw error;
    const page = data ?? [];
    rows.push(...page);
    if (page.length < 500) return rows;
  }
}

export function operationalWindow(anchor: string, days = 7) {
  const shift = (n: number) => {
    const d = new Date(`${anchor}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };
  return { start: shift(-7), end: shift(days + 7) };
}

/** Caller-scoped, complete booking cohorts; never combine partial children with parents. */
export async function loadOperationalWindow(start: string, end: string, propertyId?: string) {
  const scopedProp = scopedPropertyFilter(propertyId);
  const overlap = `and(check_in.lte.${end},check_out.gte.${start})`;
  const [parents, items, assignments] = await Promise.all([
    readWindowPages<any>((from, to) => {
      let query = supabase.from("bookings" as any).select("id")
        .or(`${overlap},status.eq.Checked-In`).order("id").range(from, to);
      if (scopedProp) query = query.eq("property_id", scopedProp);
      return query;
    }),
    readWindowPages<any>((from, to) => {
      let query = supabase.from("booking_items" as any).select("booking_id,id")
        .or(`${overlap},item_status.eq.Checked-In`).order("id").range(from, to);
      if (scopedProp) query = query.eq("property_id", scopedProp);
      return query;
    }),
    readWindowPages<any>((from, to) => {
      let query = supabase.from("booking_room_assignments" as any)
        .select(scopedProp ? "booking_id,id,bookings!inner(property_id)" : "booking_id,id")
        .lte("start_date", end).gte("end_date", start).order("id").range(from, to);
      if (scopedProp) query = query.eq("bookings.property_id", scopedProp);
      return query;
    }),
  ]);
  const ids = [...new Set<string>([
    ...parents.map(r => String(r.id)), ...items.map(r => String(r.booking_id)),
    ...assignments.map(r => String(r.booking_id)),
  ])];
  const bookings: any[] = [], allItems: any[] = [], allAssignments: any[] = [], allCharges: any[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const batch = ids.slice(i, i + 100);
    const read = (table: string, column: string) => readWindowPages<any>((from, to) =>
      supabase.from(table as any).select("*").in(column, batch).order("id").range(from, to));
    const [b, it, a, c] = await Promise.all([
      read("bookings", "id"), read("booking_items", "booking_id"),
      read("booking_room_assignments", "booking_id"), read("booking_charges", "booking_id"),
    ]);
    const activeBookings = b.filter((row: any) => !row.deleted_at);
    const activeIds = new Set(activeBookings.map((row: any) => String(row.id)));
    bookings.push(...activeBookings);
    allItems.push(...it.filter((row: any) => activeIds.has(String(row.booking_id))));
    allAssignments.push(...a.filter((row: any) => activeIds.has(String(row.booking_id))));
    allCharges.push(...c.filter((row: any) => activeIds.has(String(row.booking_id))));
  }
  return { bookings, allItems, allAssignments, allCharges };
}