import { loadBookingEngineAvailability } from "@/lib/booking-engine-availability-core";
import { getOccupancyConfig } from "@/lib/guest-allocation";
import { resolvePropertyBranding } from "@/lib/branding";
import { DEFAULT_PROPERTY_ID, scopedSettingKey } from "@/lib/property-domain";
import { formatHotelTime } from "@/lib/time-format";

async function getAdminDb(db?: any) {
  if (db) return db;
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin;
}

export interface VerifiedVoiceCallSession {
  id: string;
  property_id: string;
  agent_id: string;
  config_id: string;
  status: string;
}

/**
 * Resolve property scope strictly from the verified call session in `voice_calls`.
 * Never accepts `property_id` from caller speech or LLM tool arguments.
 */
async function loadVerifiedCallSession(callSessionId: string, db?: any): Promise<VerifiedVoiceCallSession> {
  const client = await getAdminDb(db);
  const id = String(callSessionId ?? "").trim();
  if (!id) throw new Error("Missing callSessionId.");
  const { data, error } = await client
    .from("voice_calls")
    .select("id,property_id,agent_id,config_id,status")
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  if (!data || !data.property_id) {
    throw new Error("Call session not found.");
  }
  return data as VerifiedVoiceCallSession;
}

export async function voiceToolGetPropertyInfo(callSessionId: string, db?: any) {
  const client = await getAdminDb(db);
  const session = await loadVerifiedCallSession(callSessionId, client);
  const propertyId = session.property_id;
  const isSecondary = propertyId !== DEFAULT_PROPERTY_ID;
  const settingKeys = isSecondary
    ? [scopedSettingKey("branding", propertyId), scopedSettingKey("ops", propertyId)]
    : ["branding", "ops"];

  const [{ data: prop }, { data: settingsRows }, { data: knowledgeRows }] = await Promise.all([
    client.from("properties").select("id,name,address,phone,email").eq("id", propertyId).maybeSingle(),
    client.from("app_settings").select("key,value").in("key", settingKeys),
    client
      .from("voice_knowledge_sources")
      .select("id,title,content,language")
      .eq("property_id", propertyId)
      .eq("status", "verified")
      .order("updated_at", { ascending: false }),
  ]);

  const settingsMap: Record<string, any> = {};
  for (const r of (settingsRows ?? []) as any[]) settingsMap[r.key] = r.value ?? {};
  const branding = resolvePropertyBranding(
    propertyId,
    settingsMap[scopedSettingKey("branding", propertyId)],
    undefined,
    prop,
  );
  const ops = settingsMap[scopedSettingKey("ops", propertyId)] ?? {};

  return {
    propertyId,
    propertyName: prop?.name || branding.name,
    address: prop?.address || branding.address || "",
    phone: prop?.phone || branding.phone || "",
    email: prop?.email || branding.email || "",
    checkInTime: formatHotelTime(String(ops.check_in_time || "13:00")),
    checkOutTime: formatHotelTime(String(ops.check_out_time || "11:00")),
    knowledgeSources: (knowledgeRows ?? []) as Array<{
      id: string;
      title: string;
      content: string;
      language: string;
    }>,
  };
}

export async function voiceToolGetRoomTypes(callSessionId: string, db?: any) {
  const client = await getAdminDb(db);
  const session = await loadVerifiedCallSession(callSessionId, client);
  const propertyId = session.property_id;

  const [{ data: rates, error: rateErr }, { data: rooms, error: roomErr }] = await Promise.all([
    client
      .from("room_rates")
      .select("room_type,default_rate,weekday_rate,weekend_rate")
      .eq("property_id", propertyId),
    client.from("rooms").select("id,room_type").eq("property_id", propertyId).eq("active", true),
  ]);
  if (rateErr) throw rateErr;
  if (roomErr) throw roomErr;

  const counts = new Map<string, number>();
  for (const r of (rooms ?? []) as any[]) {
    const k = String(r.room_type ?? "").trim();
    if (k) counts.set(k, (counts.get(k) ?? 0) + 1);
  }

  const roomTypes = ((rates ?? []) as any[]).map((r) => {
    const name = String(r.room_type);
    const occ = getOccupancyConfig(name);
    return {
      roomType: name,
      defaultRate: Number(r.default_rate ?? 0),
      weekdayRate: Number(r.weekday_rate ?? r.default_rate ?? 0),
      weekendRate: Number(r.weekend_rate ?? r.default_rate ?? 0),
      maxAdults: occ.maxAdults,
      maxChildren: occ.maxChildren,
      totalRooms: counts.get(name) ?? counts.get(name.replace(/\s+Room$/i, "")) ?? 0,
    };
  });

  return { propertyId, roomTypes };
}

export async function voiceToolCheckAvailabilityAndRates(
  callSessionId: string,
  input: { checkIn: string; checkOut: string; adults?: number; children?: number },
  db?: any,
) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.checkIn) || !/^\d{4}-\d{2}-\d{2}$/.test(input.checkOut)) {
    throw new Error("Please provide valid YYYY-MM-DD check-in and check-out dates.");
  }
  if (input.checkOut <= input.checkIn) {
    throw new Error("Check-out date must be after check-in date.");
  }
  const client = await getAdminDb(db);
  const session = await loadVerifiedCallSession(callSessionId, client);
  const guests = Math.min(10, Math.max(1, (input.adults ?? 2) + (input.children ?? 0)));

  const availability = await loadBookingEngineAvailability(
    {
      property_id: session.property_id,
      check_in: input.checkIn,
      check_out: input.checkOut,
      guests,
    },
    client,
  );

  return {
    propertyId: session.property_id,
    propertyName: availability.property.name,
    checkIn: input.checkIn,
    checkOut: input.checkOut,
    availableCategories: availability.results.map((r) => ({
      roomType: r.type,
      available: r.available,
      nights: r.nights,
      subtotal: r.subtotal,
      taxRate: r.tax_rate,
      totalWithGst: Math.round(r.subtotal * (1 + r.tax_rate)),
      nightly: r.nightly,
    })),
  };
}

export async function voiceToolGetTransferTarget(
  callSessionId: string,
  input?: { department?: string },
  db?: any,
) {
  const client = await getAdminDb(db);
  const session = await loadVerifiedCallSession(callSessionId, client);
  const propertyId = session.property_id;

  const { data: contacts, error } = await client
    .from("voice_transfer_contacts")
    .select("id,label,destination_e164,priority,active,is_fallback")
    .eq("property_id", propertyId)
    .eq("active", true)
    .order("priority", { ascending: true });
  if (error) throw error;

  const activeList = (contacts ?? []) as Array<{
    id: string;
    label: string;
    destination_e164: string;
    priority: number;
    is_fallback: boolean;
  }>;

  const dept = (input?.department ?? "").trim().toLowerCase();
  const matched =
    (dept ? activeList.find((c) => c.label.toLowerCase().includes(dept)) : null) ??
    activeList.find((c) => !c.is_fallback) ??
    activeList[0] ??
    null;

  await client.from("voice_transfer_logs").insert({
    call_id: session.id,
    property_id: propertyId,
    contact_id: matched?.id ?? null,
    status: matched ? "initiated" : "no_contact",
  });

  if (!matched) {
    return {
      propertyId,
      contactId: null,
      label: null,
      destinationE164: null,
      instructions: "No active transfer contact is configured for this property.",
    };
  }

  return {
    propertyId,
    contactId: matched.id,
    label: matched.label,
    destinationE164: matched.destination_e164,
    instructions: `Transfer caller to ${matched.label} at ${matched.destination_e164}.`,
  };
}

export interface VoiceBookingSearchInput {
  bookingRef?: string;
  guestPhone?: string;
  checkInDate?: string;
}

const NOT_FOUND_BOOKING_MESSAGE =
  "No matching reservation found for this property with the provided verification details.";

function normalizeDigits(value: string | null | undefined): string {
  return String(value ?? "").replace(/\D/g, "");
}

function firstNameOnly(fullName: string | null | undefined): string {
  const trimmed = String(fullName ?? "").trim();
  if (!trimmed) return "Guest";
  return trimmed.split(/\s+/)[0] || "Guest";
}

function computeVoiceBalanceDue(row: {
  amount?: number | null;
  advance_paid?: number | null;
  status?: string | null;
  deleted_at?: string | null;
}): number {
  if (row.deleted_at) return 0;
  const st = String(row.status ?? "").toLowerCase();
  if (st === "cancelled" || st === "no-show" || st === "no show") return 0;
  return Math.max(0, Number(row.amount ?? 0) - Number(row.advance_paid ?? 0));
}

export async function voiceToolSearchGuestBooking(
  callSessionId: string,
  input: VoiceBookingSearchInput,
  db?: any,
) {
  const client = await getAdminDb(db);
  const session = await loadVerifiedCallSession(callSessionId, client);
  const propertyId = session.property_id;

  const bookingRef = (input.bookingRef ?? "").trim().toUpperCase();
  const phoneDigits = normalizeDigits(input.guestPhone);
  const checkInDate = (input.checkInDate ?? "").trim();

  type BookingRow = {
    booking_reference: string;
    guest_name: string | null;
    phone: string | null;
    check_in: string;
    check_out: string;
    room_details: string | null;
    status: string | null;
    amount: number | null;
    advance_paid: number | null;
    deleted_at: string | null;
  };

  let matched: BookingRow | null = null;

  if (bookingRef) {
    const { data, error } = await client
      .from("bookings")
      .select(
        "booking_reference,guest_name,phone,check_in,check_out,room_details,status,amount,advance_paid,deleted_at",
      )
      .eq("property_id", propertyId)
      .is("deleted_at", null)
      .ilike("booking_reference", bookingRef)
      .maybeSingle();
    if (error) throw error;
    matched = (data as BookingRow | null) ?? null;
  } else if (phoneDigits.length >= 4 && /^\d{4}-\d{2}-\d{2}$/.test(checkInDate)) {
    const { data, error } = await client
      .from("bookings")
      .select(
        "booking_reference,guest_name,phone,check_in,check_out,room_details,status,amount,advance_paid,deleted_at",
      )
      .eq("property_id", propertyId)
      .is("deleted_at", null)
      .eq("check_in", checkInDate)
      .order("created_at", { ascending: false })
      .limit(50);
    if (error) throw error;
    const suffixLen = Math.min(10, phoneDigits.length);
    const targetSuffix = phoneDigits.slice(-suffixLen);
    matched =
      ((data ?? []) as BookingRow[]).find((row) => {
        const rowDigits = normalizeDigits(row.phone);
        return rowDigits.length >= suffixLen && rowDigits.slice(-suffixLen) === targetSuffix;
      }) ?? null;
  }

  if (!matched) {
    return {
      verified: false as const,
      message: NOT_FOUND_BOOKING_MESSAGE,
    };
  }

  return {
    verified: true as const,
    bookingReference: matched.booking_reference,
    guestFirstName: firstNameOnly(matched.guest_name),
    checkIn: matched.check_in,
    checkOut: matched.check_out,
    roomType: matched.room_details ?? "",
    status: matched.status ?? "Confirmed",
    balanceDue: computeVoiceBalanceDue(matched),
  };
}
