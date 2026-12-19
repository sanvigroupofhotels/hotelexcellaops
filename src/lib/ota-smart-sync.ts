export type OtaMatchType = "ref" | "phone_overlap" | "name_dates" | null;

export interface ExistingOtaBookingRow {
  id: string;
  phone: string | null;
  email: string | null;
  customer_id: string | null;
  advance_paid: number | null;
  status: string;
  property_id: string;
  external_ref?: string | null;
  integration_id?: string | null;
}

export function phoneKey(input: string | null | undefined): string {
  const digits = String(input ?? "").replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : "";
}

const BOOKING_SELECT =
  "id, phone, email, customer_id, advance_paid, status, property_id, external_ref, integration_id";

export async function findExistingBookingForOtaSync(
  supabaseAdmin: any,
  opts: {
    integrationId: string;
    propertyId: string;
    externalRef: string;
    phone?: string | null;
    guestName?: string | null;
    checkIn: string;
    checkOut: string;
  },
): Promise<{ booking: ExistingOtaBookingRow | null; matchType: OtaMatchType }> {
  // Step A: Match by external_ref + integration_id
  const { data: byRef, error: refErr } = await supabaseAdmin
    .from("bookings")
    .select(BOOKING_SELECT)
    .eq("external_ref", opts.externalRef)
    .eq("integration_id", opts.integrationId)
    .is("deleted_at", null)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (refErr) throw refErr;
  if (byRef) return { booking: byRef as ExistingOtaBookingRow, matchType: "ref" };

  // Step B: Match by phone (last 10 digits) + overlapping stay dates in same property
  const pKey = phoneKey(opts.phone);
  if (pKey) {
    const { data: byPhone, error: phoneErr } = await supabaseAdmin
      .from("bookings")
      .select(BOOKING_SELECT)
      .eq("property_id", opts.propertyId)
      .is("deleted_at", null)
      .not("status", "in", "(Cancelled,No-Show)")
      .ilike("phone", `%${pKey}%`)
      .lt("check_in", opts.checkOut)
      .gt("check_out", opts.checkIn)
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle();
    if (phoneErr) throw phoneErr;
    if (byPhone) return { booking: byPhone as ExistingOtaBookingRow, matchType: "phone_overlap" };
  }

  // Step C: Match by guest_name + exact check_in/check_out in same property
  const cleanName = (opts.guestName ?? "").trim();
  if (cleanName) {
    const { data: byName, error: nameErr } = await supabaseAdmin
      .from("bookings")
      .select(BOOKING_SELECT)
      .eq("property_id", opts.propertyId)
      .is("deleted_at", null)
      .not("status", "in", "(Cancelled,No-Show)")
      .ilike("guest_name", cleanName)
      .eq("check_in", opts.checkIn)
      .eq("check_out", opts.checkOut)
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle();
    if (nameErr) throw nameErr;
    if (byName) return { booking: byName as ExistingOtaBookingRow, matchType: "name_dates" };
  }

  return { booking: null, matchType: null };
}

export function buildOtaSmartLinkPatch(
  existing: Pick<ExistingOtaBookingRow, "external_ref" | "integration_id" | "status">,
  opts: { externalRef: string; integrationId: string; incomingStatus: string },
): Record<string, string> {
  const patch: Record<string, string> = {};
  if (!existing.external_ref) patch.external_ref = opts.externalRef;
  if (!existing.integration_id) patch.integration_id = opts.integrationId;
  if (
    opts.incomingStatus === "Confirmed" &&
    ["Pending", "Draft"].includes(String(existing.status ?? ""))
  ) {
    patch.status = "Confirmed";
  }
  return patch;
}
