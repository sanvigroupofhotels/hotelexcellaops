import { loadBookingEngineAvailability } from "@/lib/booking-engine-availability-core";
import { validateCheckout } from "@/lib/checkout-validation";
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
  ended_at?: string | null;
  enabled_tools?: string[];
}

const ACTIVE_SESSION_STATUSES = new Set(["initiated", "ringing", "in_progress", "active"]);

/**
 * Resolve property scope strictly from the verified, active call session in `voice_calls`.
 * Never accepts `property_id` from caller speech or LLM tool arguments.
 */
async function loadVerifiedCallSession(callSessionId: string, db?: any): Promise<VerifiedVoiceCallSession> {
  const client = await getAdminDb(db);
  const id = String(callSessionId ?? "").trim();
  if (!id) throw new Error("Missing callSessionId.");
  const { data, error } = await client
    .from("voice_calls")
    .select("id,property_id,agent_id,config_id,status,ended_at")
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  if (!data || !data.property_id) {
    throw new Error("Call session not found.");
  }
  const status = String(data.status ?? "").trim().toLowerCase();
  if (data.ended_at || !ACTIVE_SESSION_STATUSES.has(status) || !data.agent_id || !data.config_id) {
    throw new Error("Call session is closed or inactive.");
  }
  const [{ data: agent, error: agentErr }, { data: config, error: cfgErr }] = await Promise.all([
    client
      .from("voice_agents")
      .select("id,property_id,enabled,active_config_id")
      .eq("id", data.agent_id)
      .maybeSingle(),
    client
      .from("voice_agent_configs")
      .select("id,property_id,agent_id,enabled_tools")
      .eq("id", data.config_id)
      .maybeSingle(),
  ]);
  if (agentErr) throw agentErr;
  if (cfgErr) throw cfgErr;
  if (
    !agent ||
    !agent.enabled ||
    agent.property_id !== data.property_id ||
    !config ||
    config.property_id !== data.property_id ||
    config.agent_id !== agent.id ||
    agent.active_config_id !== config.id
  ) {
    throw new Error("Call session is closed or inactive.");
  }
  return {
    ...(data as VerifiedVoiceCallSession),
    enabled_tools: Array.isArray((config as any).enabled_tools)
      ? ((config as any).enabled_tools as string[])
      : [],
  };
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
    checkInTime: ops.check_in_time ? formatHotelTime(String(ops.check_in_time)) : null,
    checkOutTime: ops.check_out_time ? formatHotelTime(String(ops.check_out_time)) : null,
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

export async function voiceToolGetRoomRates(callSessionId: string, db?: any) {
  const client = await getAdminDb(db);
  const session = await loadVerifiedCallSession(callSessionId, client);
  if (session.enabled_tools && !session.enabled_tools.includes("get_room_rates")) {
    throw new Error("get_room_rates is not enabled for this Voice AI configuration.");
  }

  const { data: rates, error } = await client
    .from("room_rates")
    .select("room_type,default_rate,weekday_rate,weekend_rate,extra_adult_rate,extra_child_rate")
    .eq("property_id", session.property_id)
    .order("room_type", { ascending: true });
  if (error) throw error;

  return {
    propertyId: session.property_id,
    roomRates: ((rates ?? []) as any[]).map((r) => ({
      roomType: String(r.room_type),
      defaultRate: Number(r.default_rate ?? 0),
      weekdayRate: Number(r.weekday_rate ?? r.default_rate ?? 0),
      weekendRate: Number(r.weekend_rate ?? r.default_rate ?? 0),
      extraAdultRate: Number(r.extra_adult_rate ?? 0),
      extraChildRate: Number(r.extra_child_rate ?? 0),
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
    status: matched ? "target_identified" : "no_contact",
  });

  if (!matched) {
    return {
      propertyId,
      targetIdentified: false,
      contactId: null,
      label: null,
      destinationE164: null,
      status: "no_contact" as const,
      instructions: "No active transfer contact is configured for this property.",
    };
  }

  return {
    propertyId,
    targetIdentified: true,
    contactId: matched.id,
    label: matched.label,
    destinationE164: matched.destination_e164,
    status: "target_identified" as const,
    instructions: `Transfer target identified: ${matched.label} (${matched.destination_e164}). No actual call transfer performed.`,
  };
}

export interface VoiceBookingSearchInput {
  bookingRef?: string;
  guestPhone?: string;
  checkInDate?: string;
}

const NOT_FOUND_BOOKING_MESSAGE =
  "No verified reservation found matching the provided details.";
const RATE_LIMITED_BOOKING_MESSAGE =
  "Too many failed verification attempts for this call session. Please transfer to reception.";
const MAX_FAILED_BOOKING_VERIFICATIONS = 5;
const RATE_LIMIT_WINDOW_MINUTES = 15;

function normalizeDigits(value: string | null | undefined): string {
  return String(value ?? "").replace(/\D/g, "");
}

function isValidCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function firstNameOnly(fullName: string | null | undefined): string {
  const trimmed = String(fullName ?? "").trim();
  if (!trimmed) return "Guest";
  return trimmed.split(/\s+/)[0] || "Guest";
}

export async function voiceToolSearchGuestBooking(
  callSessionId: string,
  input: VoiceBookingSearchInput,
  db?: any,
) {
  const client = await getAdminDb(db);
  const session = await loadVerifiedCallSession(callSessionId, client);
  const propertyId = session.property_id;

  const { data: rateRes, error: rateErr } = await client.rpc(
    "consume_voice_booking_verification_attempt",
    {
      p_call_id: session.id,
      p_property_id: propertyId,
      p_window_minutes: RATE_LIMIT_WINDOW_MINUTES,
      p_max_attempts: MAX_FAILED_BOOKING_VERIFICATIONS,
    },
  );
  if (rateErr) throw rateErr;
  if (!rateRes || typeof rateRes.allowed !== "boolean") {
    throw new Error("Rate limit check failed.");
  }
  if (!rateRes.allowed) {
    return {
      verified: false as const,
      rateLimited: true as const,
      message: RATE_LIMITED_BOOKING_MESSAGE,
    };
  }

  const bookingRef = (input.bookingRef ?? "").trim().toUpperCase();
  const phoneDigits = normalizeDigits(input.guestPhone);
  const checkInDate = (input.checkInDate ?? "").trim();
  const hasFullPhone = phoneDigits.length >= 10;
  const hasValidDate = isValidCalendarDate(checkInDate);

  type BookingRow = {
    id: string;
    booking_reference: string;
    guest_name: string | null;
    phone: string | null;
    check_in: string;
    check_out: string;
    room_details: string | null;
    status: string | null;
    deleted_at: string | null;
  };

  let matched: BookingRow | null = null;

  if (bookingRef && hasFullPhone) {
    const { data, error } = await client
      .from("bookings")
      .select(
        "id,booking_reference,guest_name,phone,check_in,check_out,room_details,status,deleted_at",
      )
      .eq("property_id", propertyId)
      .is("deleted_at", null)
      .ilike("booking_reference", bookingRef)
      .maybeSingle();
    if (error) throw error;
    const candidate = (data as BookingRow | null) ?? null;
    if (candidate) {
      const targetLast10 = phoneDigits.slice(-10);
      const rowDigits = normalizeDigits(candidate.phone);
      if (rowDigits.length >= 10 && rowDigits.slice(-10) === targetLast10) {
        matched = candidate;
      }
    }
  } else if (!bookingRef && hasFullPhone && hasValidDate) {
    const { data, error } = await client
      .from("bookings")
      .select(
        "id,booking_reference,guest_name,phone,check_in,check_out,room_details,status,deleted_at",
      )
      .eq("property_id", propertyId)
      .is("deleted_at", null)
      .eq("check_in", checkInDate)
      .order("created_at", { ascending: false })
      .limit(50);
    if (error) throw error;
    const targetLast10 = phoneDigits.slice(-10);
    matched =
      ((data ?? []) as BookingRow[]).find((row) => {
        const rowDigits = normalizeDigits(row.phone);
        return rowDigits.length >= 10 && rowDigits.slice(-10) === targetLast10;
      }) ?? null;
  }

  if (!matched) {
    return {
      verified: false as const,
      message: NOT_FOUND_BOOKING_MESSAGE,
    };
  }

  if (rateRes.action_id) {
    const { error: markErr } = await client
      .from("voice_actions")
      .update({
        action_type: "booking_verification_succeeded",
        status: "succeeded",
      })
      .eq("id", rateRes.action_id);
    if (markErr) throw markErr;
  }

  let balanceDue: number | null = null;
  let balanceUnavailable = false;
  try {
    const folio = await validateCheckout(matched.id, client);
    balanceDue = Math.max(0, Number(folio.balance));
  } catch {
    balanceDue = null;
    balanceUnavailable = true;
  }

  return {
    verified: true as const,
    bookingReference: matched.booking_reference,
    guestFirstName: firstNameOnly(matched.guest_name),
    checkIn: matched.check_in,
    checkOut: matched.check_out,
    roomType: matched.room_details ?? "",
    status: matched.status ?? "Confirmed",
    balanceDue,
    ...(balanceUnavailable ? { balanceUnavailable: true, escalateToReception: true } : {}),
  };
}

export interface VoiceGuestServiceRequestInput {
  roomNumber: string;
  guestPhone?: string;
  bookingRef?: string;
  itemKey: string;
  quantity?: number;
  notes?: string;
  priority?: "normal" | "high" | "urgent";
  idempotencyKey?: string;
  isSafetyOrMedicalEmergency?: boolean;
}

const SAFETY_OR_MEDICAL_EMERGENCY_PATTERN =
  /\b(medical|doctor|ambulance|hospital|chest\s*pain|bleeding|unconscious|faint|seizure|breathing|fire|smoke|gas\s*leak|burning|spark|electrocution|violence|assault|intruder|break[\s-]*in|theft|stolen|weapon|threat|trapped|emergency)\b/i;

export async function voiceToolCreateGuestServiceRequest(
  callSessionId: string,
  input: VoiceGuestServiceRequestInput,
  db?: any,
  options?: { dryRun?: boolean },
) {
  const isDryRun = options?.dryRun === true;
  const client = await getAdminDb(db);
  const session = await loadVerifiedCallSession(callSessionId, client);

  if (!(session.enabled_tools ?? []).includes("create_guest_service_request")) {
    throw new Error("Guest service request tool is not enabled for this agent configuration.");
  }

  const combinedText = `${input.itemKey ?? ""} ${input.notes ?? ""}`;
  if (
    input.isSafetyOrMedicalEmergency === true ||
    SAFETY_OR_MEDICAL_EMERGENCY_PATTERN.test(combinedText)
  ) {
    if (isDryRun) {
      return {
        dryRun: true as const,
        created: false as const,
        escalated: true as const,
        reason: "safety_or_medical_escalation",
        staffAlertSent: false as const,
        transferStatus: "simulated_target_identified" as const,
        message:
          "[Dry-Run] Safety or medical emergency detected. Would alert Front Desk and request a Reception transfer without creating a service ticket.",
      };
    }

    const transfer = await voiceToolGetTransferTarget(
      callSessionId,
      { department: "Front Desk" },
      client,
    );

    let staffAlertSent = false;
    try {
      const { error: notifErr } = await client.from("notifications").insert({
        type: "safety_escalation",
        title: "URGENT: Voice AI Safety / Medical Escalation",
        body: `Active voice call ${session.id} reported an urgent safety or medical concern. Immediate Front Desk attention required.`,
        entity_type: "voice_call",
        entity_id: session.id,
        entity_reference: session.id,
        priority: "urgent",
        audience_role: "fo_staff",
        user_id: null,
        property_id: session.property_id,
        status: "unread",
        metadata: {
          call_id: session.id,
          property_id: session.property_id,
          transfer_target_id: transfer.contactId ?? null,
        },
      });
      staffAlertSent = !notifErr;
    } catch {
      staffAlertSent = false;
    }

    try {
      await client.from("voice_actions").insert({
        call_id: session.id,
        property_id: session.property_id,
        action_type: "safety_escalation",
        status: staffAlertSent ? "escalated" : "escalation_alert_failed",
        idempotency_key: `safety_${session.id}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      });
    } catch { /* non-blocking audit */ }

    return {
      created: false as const,
      escalated: true as const,
      reason: "safety_or_medical_escalation",
      staffAlertSent,
      transferStatus: transfer.targetIdentified ? ("target_identified" as const) : ("no_contact" as const),
      transferTarget: transfer,
      message: staffAlertSent
        ? "Front Desk staff have been alerted urgently. Please hold while we request a Reception transfer, or dial local emergency services if this is life-threatening."
        : "I could not send an automated alert right now. Please contact Reception or local emergency services immediately.",
    };
  }

  const roomNo = String(input.roomNumber ?? "").trim();
  const phoneDigits = normalizeDigits(input.guestPhone);
  const bookingRef = String(input.bookingRef ?? "").trim().toUpperCase();
  const hasFullPhone = phoneDigits.length >= 10;

  // Room number + bookingRef alone are insufficient; require full 10-digit registered guest phone
  // (never trust masked caller_masked on voice_calls).
  if (!roomNo || !hasFullPhone) {
    return {
      created: false as const,
      verified: false as const,
      escalateToReception: true as const,
      message:
        "I could not verify an active in-house stay for that room. Would you like me to request a transfer to Reception?",
    };
  }

  if (!isDryRun) {
    const { data: rateRes, error: rateErr } = await client.rpc(
      "consume_voice_booking_verification_attempt",
      {
        p_call_id: session.id,
        p_property_id: session.property_id,
        p_window_minutes: RATE_LIMIT_WINDOW_MINUTES,
        p_max_attempts: MAX_FAILED_BOOKING_VERIFICATIONS,
      },
    );
    if (rateErr) throw rateErr;
    if (!rateRes || typeof rateRes.allowed !== "boolean") {
      throw new Error("Rate limit check failed.");
    }
    if (!rateRes.allowed) {
      return {
        created: false as const,
        verified: false as const,
        rateLimited: true as const,
        escalateToReception: true as const,
        message: RATE_LIMITED_BOOKING_MESSAGE,
      };
    }
    var rateActionId = rateRes.action_id as string | undefined;
  }

  const { data: roomRow, error: roomErr } = await client
    .from("rooms")
    .select("id,property_id,room_number,active")
    .eq("property_id", session.property_id)
    .eq("room_number", roomNo)
    .eq("active", true)
    .maybeSingle();
  if (roomErr) throw roomErr;

  let matchedBooking: {
    id: string;
    user_id?: string | null;
    customer_id?: string | null;
    booking_reference?: string | null;
    phone?: string | null;
    status?: string | null;
    property_id?: string | null;
  } | null = null;

  if (roomRow) {
    const { listActiveRoomAssignmentsForBusinessDate } = await import("@/lib/guest-service-desk-server");
    const { assignments } = await listActiveRoomAssignmentsForBusinessDate(client, {
      roomId: roomRow.id,
      propertyId: session.property_id,
      select:
        "booking_id, start_date, end_date, ended_reason, bookings!inner(id, user_id, customer_id, booking_reference, phone, status, property_id)",
      limit: 10,
    });

    const targetLast10 = phoneDigits.slice(-10);
    for (const a of assignments) {
      const b = a.bookings;
      if (!b || b.status !== "Checked-In" || b.property_id !== session.property_id) continue;
      const rowDigits = normalizeDigits(b.phone);
      const phoneMatches = rowDigits.length >= 10 && rowDigits.slice(-10) === targetLast10;
      const refMatches = !bookingRef || String(b.booking_reference ?? "").trim().toUpperCase() === bookingRef;
      if (phoneMatches && refMatches) {
        matchedBooking = b;
        break;
      }
    }
  }

  if (!roomRow || !matchedBooking) {
    return {
      created: false as const,
      verified: false as const,
      escalateToReception: true as const,
      message:
        "I could not verify an active in-house stay for that room. Would you like me to request a transfer to Reception?",
    };
  }

  if (!isDryRun && typeof rateActionId === "string" && rateActionId) {
    const { error: markErr } = await client
      .from("voice_actions")
      .update({
        action_type: "booking_verification_succeeded",
        status: "succeeded",
      })
      .eq("id", rateActionId);
    if (markErr) throw markErr;
  }

  const { getGuestServiceItem } = await import("@/lib/guest-service-desk");
  const item = getGuestServiceItem(input.itemKey);
  if (!item) {
    return {
      created: false as const,
      escalateToReception: true as const,
      message: "That service item is not available in the catalog. Let me offer to connect you to Reception.",
    };
  }

  if (isDryRun) {
    const targetTable: "hk_restock_requests" | "housekeeping_tasks" | "complaints" =
      item.target === "hk_restock"
        ? "hk_restock_requests"
        : item.target === "hk_cleaning"
          ? "housekeeping_tasks"
          : "complaints";
    return {
      dryRun: true as const,
      created: false as const,
      simulatedCreated: true as const,
      verified: true as const,
      serviceTable: targetTable,
      label: item.label,
      department: item.department,
      slaMinutes: item.slaMinutes,
      message: `[Dry-Run] Validated active stay for Room ${roomRow.room_number} and item "${item.label}". No ticket or notification was created.`,
    };
  }

  const idemKey = input.idempotencyKey?.trim()
    ? `svc_${session.id}_${input.idempotencyKey.trim()}`
    : `svc_${session.id}_${roomRow.id}_${item.key}`;

  // Atomic idempotency claim BEFORE creating any service ticket, with a per-worker lease fencing token.
  const leaseToken = `lease:${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  let activeClaimId: string | null = null;
  const { data: claimedAction, error: claimErr } = await client
    .from("voice_actions")
    .insert({
      call_id: session.id,
      property_id: session.property_id,
      action_type: "create_guest_service_request",
      status: "pending",
      error_code: leaseToken,
      idempotency_key: idemKey,
    })
    .select("id")
    .single();

  if (claimErr) {
    const isDuplicate =
      (claimErr as { code?: string }).code === "23505" ||
      String((claimErr as { message?: string }).message ?? "").toLowerCase().includes("duplicate key");
    if (!isDuplicate) throw claimErr;

    const { data: existing, error: existErr } = await client
      .from("voice_actions")
      .select("id,status,entity_type,entity_id,created_at")
      .eq("idempotency_key", idemKey)
      .maybeSingle();
    if (existErr) throw existErr;

    if (existing?.status === "succeeded" && existing.entity_id) {
      return {
        created: true as const,
        deduplicated: true as const,
        ticketId: existing.entity_id as string,
        serviceTable: existing.entity_type as "hk_restock_requests" | "housekeeping_tasks" | "complaints",
        label: item.label,
        department: item.department,
        slaMinutes: item.slaMinutes,
      };
    }

    // Reconcile pending claims using the unique [Claim:<id>] marker (works even under 42703 fallback).
    if (existing?.status === "pending") {
      const targetTable: "hk_restock_requests" | "housekeeping_tasks" | "complaints" =
        item.target === "hk_restock"
          ? "hk_restock_requests"
          : item.target === "hk_cleaning"
            ? "housekeeping_tasks"
            : "complaints";
      const claimMarker = `[Claim:${existing.id}]`;
      const textColumn =
        targetTable === "hk_restock_requests"
          ? "notes"
          : targetTable === "housekeeping_tasks"
            ? "remarks"
            : "description";
      const { data: found, error: findErr } = await client
        .from(targetTable)
        .select("id")
        .ilike(textColumn, `%${claimMarker}%`)
        .limit(1)
        .maybeSingle();
      if (findErr) {
        return {
          created: false as const,
          inProgress: true as const,
          lookupError: true as const,
          message: "Your service request is already being processed.",
        };
      }
      const existingTicketId = (found as any)?.id ?? null;

      if (existingTicketId) {
        try {
          await client
            .from("voice_actions")
            .update({
              status: "succeeded",
              entity_type: targetTable,
              entity_id: existingTicketId,
            })
            .eq("id", existing.id);
        } catch { /* best-effort reconciliation */ }
        return {
          created: true as const,
          deduplicated: true as const,
          recovered: true as const,
          ticketId: existingTicketId,
          serviceTable: targetTable,
          label: item.label,
          department: item.department,
          slaMinutes: item.slaMinutes,
        };
      }

      // Only reclaim a pending claim if it is stale (>= 30s old) via atomic CAS on created_at.
      const STALE_PENDING_CLAIM_MS = 30_000;
      const createdMs = Date.parse(String(existing.created_at ?? ""));
      const isStalePending = Number.isFinite(createdMs) && Date.now() - createdMs >= STALE_PENDING_CLAIM_MS;
      if (!isStalePending) {
        return {
          created: false as const,
          inProgress: true as const,
          message: "Your service request is already being processed.",
        };
      }

      const staleBeforeIso = new Date(Date.now() - STALE_PENDING_CLAIM_MS).toISOString();
      const { data: reclaimedPending, error: reclaimPendingErr } = await client
        .from("voice_actions")
        .update({
          status: "pending",
          created_at: new Date().toISOString(),
          error_code: leaseToken,
        })
        .eq("id", existing.id)
        .eq("status", "pending")
        .lte("created_at", staleBeforeIso)
        .select("id")
        .maybeSingle();
      if (reclaimPendingErr) throw reclaimPendingErr;
      if (!reclaimedPending) {
        return {
          created: false as const,
          inProgress: true as const,
          message: "Your service request is already being processed.",
        };
      }
      activeClaimId = reclaimedPending.id;
    } else if (existing?.status === "failed") {
      const { data: reclaimed, error: reclaimErr } = await client
        .from("voice_actions")
        .update({ status: "pending", error_code: leaseToken })
        .eq("id", existing.id)
        .eq("status", "failed")
        .select("id")
        .maybeSingle();
      if (reclaimErr) throw reclaimErr;
      if (!reclaimed) {
        return {
          created: false as const,
          inProgress: true as const,
          message: "Your service request is already being processed.",
        };
      }
      activeClaimId = reclaimed.id;
    } else {
      return {
        created: false as const,
        inProgress: true as const,
        message: "Your service request is already being processed.",
      };
    }
  } else {
    activeClaimId = claimedAction.id;
  }

  // Fencing check: verify this worker still holds the active lease before creating the ticket.
  if (activeClaimId) {
    const { data: leaseRow, error: leaseErr } = await client
      .from("voice_actions")
      .select("id")
      .eq("id", activeClaimId)
      .eq("status", "pending")
      .eq("error_code", leaseToken)
      .maybeSingle();
    if (leaseErr || !leaseRow) {
      return {
        created: false as const,
        inProgress: true as const,
        leaseLost: true as const,
        message: "Your service request is already being processed.",
      };
    }
  }

  const { createPropertyScopedServiceTicket } = await import("@/lib/guest-service-desk-server");
  let ticket: Awaited<ReturnType<typeof createPropertyScopedServiceTicket>>;
  try {
    ticket = await createPropertyScopedServiceTicket(client, {
      propertyId: session.property_id,
      roomId: roomRow.id,
      roomNumber: roomRow.room_number,
      booking: matchedBooking,
      itemKey: item.key,
      quantity: input.quantity,
      notes: input.notes,
      requestSource: "guest_voice",
      priority: input.priority,
      claimId: activeClaimId ?? undefined,
      fencedClaim: activeClaimId
        ? { claimId: activeClaimId, callId: session.id, leaseToken }
        : undefined,
    });
  } catch (err) {
    if (activeClaimId) {
      try {
        await client
          .from("voice_actions")
          .update({ status: "failed", error_code: "ticket_create_failed" })
          .eq("id", activeClaimId)
          .eq("status", "pending")
          .eq("error_code", leaseToken);
      } catch { /* best-effort fenced failure update */ }
    }
    return {
      created: false as const,
      error: true as const,
      escalateToReception: true as const,
      message:
        "I could not complete that service request right now. Would you like me to request a transfer to Reception?",
    };
  }

  if (!ticket.ok) {
    return {
      created: false as const,
      inProgress: true as const,
      leaseLost: true as const,
      message: "Your service request is already being processed.",
    };
  }

  return {
    created: true as const,
    ticketId: ticket.id,
    serviceTable: ticket.serviceTable,
    label: ticket.label,
    department: ticket.department,
    slaMinutes: ticket.slaMinutes,
    slaDueAt: ticket.slaDueAt,
  };
}
