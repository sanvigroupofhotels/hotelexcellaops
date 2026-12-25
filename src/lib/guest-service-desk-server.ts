import { computeSlaDueAt, getGuestServiceItem } from "@/lib/guest-service-desk";
import { getBusinessDate } from "@/lib/night-audit-api";

export function isAssignmentActiveOnBusinessDate(
  assignment:
    | {
        ended_reason?: string | null;
        start_date?: string | null;
        end_date?: string | null;
      }
    | null
    | undefined,
  businessDate: string,
): boolean {
  if (!assignment || assignment.ended_reason != null) return false;
  if (!assignment.start_date || !assignment.end_date) return false;
  return assignment.start_date <= businessDate && businessDate < assignment.end_date;
}

export async function listActiveRoomAssignmentsForBusinessDate(
  client: any,
  opts: {
    roomId: string;
    propertyId: string;
    select: string;
    limit?: number;
  },
): Promise<{ businessDate: string; assignments: any[] }> {
  const businessDate = await getBusinessDate(client, opts.propertyId);
  const { data, error } = await client
    .from("booking_room_assignments")
    .select(opts.select)
    .eq("room_id", opts.roomId)
    .is("ended_reason", null)
    .lte("start_date", businessDate)
    .gt("end_date", businessDate)
    .limit(opts.limit ?? 10);
  if (error) throw error;
  const assignments = ((data ?? []) as any[]).filter((a) =>
    isAssignmentActiveOnBusinessDate(a, businessDate),
  );
  return { businessDate, assignments };
}

export interface CreatePropertyScopedServiceTicketInput {
  propertyId: string;
  roomId: string;
  roomNumber: string;
  booking?: {
    id?: string | null;
    user_id?: string | null;
    customer_id?: string | null;
  } | null;
  itemKey: string;
  quantity?: number;
  notes?: string;
  requestSource?: "guest_qr" | "guest_chat" | "guest_voice";
  priority?: "normal" | "high" | "urgent";
  claimId?: string;
  fencedClaim?: {
    claimId: string;
    callId: string;
    leaseToken: string;
  };
}

export type CreatePropertyScopedServiceTicketResult =
  | {
      ok: true;
      id: string | null;
      serviceTable: "hk_restock_requests" | "housekeeping_tasks" | "complaints";
      label: string;
      department: "Housekeeping" | "Maintenance" | "Front Desk";
      slaMinutes: number;
      slaDueAt: string;
    }
  | {
      ok: false;
      leaseLost: true;
    };

/**
 * Canonical server-side guest service ticket creation shared by the Guest Portal
 * (`submitRoomServiceRequest`) and Voice AI (`voiceToolCreateGuestServiceRequest`).
 * Writes to `hk_restock_requests`, `housekeeping_tasks`, or `complaints` and emits
 * an operational notification.
 */
export async function createPropertyScopedServiceTicket(
  db: any,
  input: CreatePropertyScopedServiceTicketInput,
): Promise<CreatePropertyScopedServiceTicketResult> {
  const item = getGuestServiceItem(input.itemKey);
  if (!item) throw new Error("Unknown service request item.");

  const propertyId = String(input.propertyId);
  const roomNo = String(input.roomNumber);
  const qty = Math.max(1, Math.min(10, Math.round(input.quantity ?? 1)));
  const requestSource = input.requestSource ?? "guest_qr";
  const priority = input.priority ?? "normal";
  const booking = input.booking ?? null;

  const sourceTag =
    requestSource === "guest_voice"
      ? "Guest Voice"
      : requestSource === "guest_chat"
        ? "Guest Chat"
        : "Guest QR";
  const guestLabel = `Room ${roomNo} (${sourceTag})`;
  const qtyPrefix = qty > 1 ? `${qty} × ` : "";
  const noteSuffix = input.notes?.trim() ? ` — ${input.notes.trim()}` : "";
  const claimTag = input.claimId ? ` [Claim:${input.claimId}]` : "";
  const slaDueAt = computeSlaDueAt(item.slaMinutes);
  const todayYmd = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());

  let insertedId: string | null = null;
  let serviceTable: "hk_restock_requests" | "housekeeping_tasks" | "complaints" =
    item.target === "hk_restock"
      ? "hk_restock_requests"
      : item.target === "hk_cleaning"
        ? "housekeeping_tasks"
        : "complaints";

  if (input.fencedClaim) {
    let ownerUserId: string | null = booking?.user_id ?? null;
    if (serviceTable === "complaints" && !ownerUserId) {
      const { data: adminRole } = await db
        .from("user_roles")
        .select("user_id")
        .in("role", ["admin", "owner", "fo_staff"])
        .limit(1)
        .maybeSingle();
      ownerUserId = (adminRole as any)?.user_id ?? null;
      if (!ownerUserId) throw new Error("Unable to route service request — please contact reception.");
    }
    const description =
      serviceTable === "hk_restock_requests"
        ? `[${sourceTag} · ${item.slaMinutes}m SLA] ${qtyPrefix}${item.label}${noteSuffix}${claimTag}`
        : serviceTable === "housekeeping_tasks"
          ? `[${sourceTag} · ${item.slaMinutes}m SLA] ${item.label}${noteSuffix}${claimTag}`
          : `[Room ${roomNo} · ${sourceTag} · ${item.slaMinutes}m SLA] ${item.label}${noteSuffix}${claimTag}`;

    const { data: rpcRes, error: rpcErr } = await db.rpc("create_fenced_voice_service_ticket", {
      p_claim_id: input.fencedClaim.claimId,
      p_call_id: input.fencedClaim.callId,
      p_property_id: propertyId,
      p_lease_token: input.fencedClaim.leaseToken,
      p_service_table: serviceTable,
      p_room_id: input.roomId,
      p_booking_id: booking?.id ?? null,
      p_customer_id: booking?.customer_id ?? null,
      p_owner_user_id: ownerUserId,
      p_item_name: item.label,
      p_quantity: qty,
      p_priority: priority,
      p_requested_by_name: guestLabel,
      p_description: description,
      p_category: item.category,
      p_business_date: todayYmd,
      p_sla_minutes: item.slaMinutes,
      p_sla_due_at: slaDueAt,
      p_request_source: requestSource,
    });
    if (rpcErr) throw rpcErr;
    if (!rpcRes || typeof rpcRes.ok !== "boolean") {
      throw new Error("Fenced service ticket RPC returned an invalid response.");
    }
    if (!rpcRes.ok) {
      return { ok: false, leaseLost: true };
    }
    insertedId = (rpcRes.ticket_id as string | null) ?? null;
  } else if (item.target === "hk_restock") {
    serviceTable = "hk_restock_requests";
    const baseRow: Record<string, any> = {
      property_id: propertyId,
      room_id: input.roomId,
      item_name: item.label,
      quantity: qty,
      priority: "normal",
      status: "pending",
      requested_by_name: guestLabel,
      notes: `[${sourceTag} · ${item.slaMinutes}m SLA] ${qtyPrefix}${item.label}${noteSuffix}${claimTag}`,
    };
    const res = await db
      .from("hk_restock_requests" as any)
      .insert({ ...baseRow, sla_minutes: item.slaMinutes, sla_due_at: slaDueAt, request_source: requestSource } as any)
      .select("id")
      .single();
    if (res.error && (res.error as any).code === "42703") {
      const retry = await db.from("hk_restock_requests" as any).insert(baseRow as any).select("id").single();
      if (retry.error) throw retry.error;
      insertedId = (retry.data as any)?.id ?? null;
    } else {
      if (res.error) throw res.error;
      insertedId = (res.data as any)?.id ?? null;
    }
  } else if (item.target === "hk_cleaning") {
    serviceTable = "housekeeping_tasks";
    const baseRow: Record<string, any> = {
      room_id: input.roomId,
      booking_id: booking?.id ?? null,
      business_date: todayYmd,
      type: "continue_service",
      state: "open",
      remarks: `[${sourceTag} · ${item.slaMinutes}m SLA] ${item.label}${noteSuffix}${claimTag}`,
    };
    const res = await db
      .from("housekeeping_tasks" as any)
      .insert({ ...baseRow, sla_minutes: item.slaMinutes, sla_due_at: slaDueAt, request_source: requestSource } as any)
      .select("id")
      .single();
    if (res.error && (res.error as any).code === "42703") {
      const retry = await db.from("housekeeping_tasks" as any).insert(baseRow as any).select("id").single();
      if (retry.error) throw retry.error;
      insertedId = (retry.data as any)?.id ?? null;
    } else {
      if (res.error) throw res.error;
      insertedId = (res.data as any)?.id ?? null;
    }
  } else {
    serviceTable = "complaints";
    let ownerUserId: string | null = booking?.user_id ?? null;
    if (!ownerUserId) {
      const { data: adminRole } = await db
        .from("user_roles")
        .select("user_id")
        .in("role", ["admin", "owner", "fo_staff"])
        .limit(1)
        .maybeSingle();
      ownerUserId = (adminRole as any)?.user_id ?? null;
    }
    if (!ownerUserId) throw new Error("Unable to route service request — please contact reception.");

    const complaintPriority =
      priority === "urgent" ? "Urgent" : priority === "high" ? "High" : "Medium";
    const baseRow: Record<string, any> = {
      user_id: ownerUserId,
      property_id: propertyId,
      complaint_type: "General",
      booking_id: booking?.id ?? null,
      customer_id: booking?.customer_id ?? null,
      category: item.category,
      priority: complaintPriority,
      status: "Open",
      entered_by_name: guestLabel,
      description: `[Room ${roomNo} · ${sourceTag} · ${item.slaMinutes}m SLA] ${item.label}${noteSuffix}${claimTag}`,
      issue_type: "Guest Complaint",
      guest_impacted: true,
    };
    const res = await db
      .from("complaints" as any)
      .insert({ ...baseRow, sla_minutes: item.slaMinutes, sla_due_at: slaDueAt, request_source: requestSource } as any)
      .select("id")
      .single();
    if (res.error && (res.error as any).code === "42703") {
      const retry = await db.from("complaints" as any).insert(baseRow as any).select("id").single();
      if (retry.error) throw retry.error;
      insertedId = (retry.data as any)?.id ?? null;
    } else {
      if (res.error) throw res.error;
      insertedId = (res.data as any)?.id ?? null;
    }
  }

  try {
    const { buildServiceRequestNotificationPayload } = await import("@/lib/notification-engine");
    const evt = buildServiceRequestNotificationPayload({
      id: insertedId,
      roomNumber: roomNo,
      label: item.label,
      quantity: qty,
      department: item.department,
      slaMinutes: item.slaMinutes,
      slaDueAt,
      requestSource,
      serviceTable,
      propertyId,
      priority,
    });
    await db.from("notifications" as any).insert({
      type: evt.type,
      title: evt.title,
      body: evt.body,
      entity_type: evt.entity_type,
      entity_id: evt.entity_id,
      entity_reference: evt.entity_reference,
      priority: priority === "urgent" ? "urgent" : evt.priority,
      audience_role: evt.audience_role,
      user_id: null,
      property_id: propertyId,
      status: "unread",
      metadata: evt.metadata,
    });
  } catch { /* non-blocking notification */ }

  return {
    ok: true,
    id: insertedId,
    serviceTable,
    label: `${qtyPrefix}${item.label}`,
    department: item.department,
    slaMinutes: item.slaMinutes,
    slaDueAt,
  };
}
