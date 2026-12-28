/**
 * Notification Engine — single fan-out for in-app + push + email.
 *
 * Architecture
 * ────────────
 * 1. Caller invokes `emitNotification(event)`.
 * 2. Engine inserts one row into `public.notifications`.
 * 3. Database triggers fan out:
 *      • `notifications_dispatch_push_trg`  → /api/public/push-dispatch (Web Push)
 *      • `notifications_dispatch_email_trg` → /api/public/notification-email-dispatch (Resend)
 *    Both are best-effort and never block the in-app delivery.
 *
 * Adding a new notification type is a one-liner: declare it in
 * `NotificationEventType`, build the payload, and call `emitNotification`.
 * No new tables, routes, or triggers are required.
 */
import { supabase } from "@/integrations/supabase/client";
import { isSuperAdminPaymentEmail } from "@/lib/payment-ocr-validation";

export type NotificationEventType =
  | "lead_created"
  | "lead_abandoned"
  | "booking_created"
  | "booking_cancelled"
  | "booking_restored"
  | "payment_received"
  | "complaint_created"
  | "review_received"
  | "food_order_created"
  | "food_order_ready"
  | "food_order_cancelled"
  | "menu_price_changed"
  | "service_request_created"
  | "test";

export type NotificationPriority = "low" | "normal" | "high" | "urgent";

export interface NotificationEvent {
  type: NotificationEventType;
  title: string;
  body: string;
  entity_type?: string | null;
  entity_id?: string | null;
  entity_reference?: string | null;
  priority?: NotificationPriority;
  audience_role?: string | null;
  user_id?: string | null;
  propertyId?: string | null;
  metadata?: Record<string, any> | null;
}

function resolveNotificationPropertyId(
  propertyId?: string | null,
  metadata?: Record<string, any> | null,
): string {
  const direct = typeof propertyId === "string" ? propertyId.trim() : "";
  if (direct) return direct;
  const fromMeta = typeof metadata?.property_id === "string" ? metadata.property_id.trim() : "";
  if (fromMeta) return fromMeta;
  return "hotel-excella";
}

/**
 * Insert one notification row. Push + email fan-out happen via DB triggers,
 * so callers don't need to know which channels are enabled.
 *
 * NEVER throws — operational events must not break the primary user action.
 * Errors are logged and swallowed.
 */
export async function emitNotification(event: NotificationEvent): Promise<void> {
  try {
    const property_id = resolveNotificationPropertyId(event.propertyId, event.metadata);
    let actorUser: { id?: string | null; email?: string | null; role?: string | null } | null = null;
    try {
      const authRes = await supabase.auth?.getUser?.();
      actorUser = authRes?.data?.user ?? null;
    } catch {
      actorUser = null;
    }
    let actorRole: string | null = actorUser?.role ?? null;
    if (!actorRole && actorUser?.id) {
      try {
        const { data: roleRows } = await (supabase as any)
          .from("user_roles")
          .select("role")
          .eq("user_id", actorUser.id);
        const roles = ((roleRows ?? []) as Array<{ role?: string }>).map((r) => String(r.role ?? ""));
        actorRole = roles.find((r) => r.trim().toLowerCase() === "admin") ?? roles[0] ?? null;
      } catch {
        // best-effort role lookup
      }
    }
    const actorIsSuperAdmin = isSuperAdminPaymentEmail(actorUser?.email, actorRole);
    const audience_role = actorIsSuperAdmin
      ? "super_admin"
      : (event.audience_role ?? "operations");
    const user_id = actorIsSuperAdmin
      ? (event.user_id ?? actorUser?.id ?? null)
      : (event.user_id ?? null);
    const metadata = actorIsSuperAdmin
      ? { ...(event.metadata ?? {}), super_admin_only: true, actor_email: actorUser?.email ?? null }
      : (event.metadata ?? {});

    const row = {
      type: event.type,
      title: event.title,
      body: event.body,
      entity_type: event.entity_type ?? null,
      entity_id: event.entity_id ?? null,
      entity_reference: event.entity_reference ?? null,
      priority: event.priority ?? "normal",
      audience_role,
      user_id,
      property_id,
      status: "unread",
      metadata,
    };
    const { error } = await supabase.from("notifications" as any).insert(row as any);
    if (error) console.warn("[notification-engine] insert failed:", error.message);
  } catch (e: any) {
    console.warn("[notification-engine] emit error:", e?.message ?? e);
  }
}

// ─── Convenience builders (one per event type) ────────────────────────────

export function buildServiceRequestNotificationPayload(opts: {
  id: string | null;
  roomNumber: string;
  label: string;
  quantity?: number;
  department: "Housekeeping" | "Maintenance" | "Front Desk";
  slaMinutes: number;
  slaDueAt?: string | null;
  requestSource: string;
  serviceTable: "hk_restock_requests" | "housekeeping_tasks" | "complaints";
  propertyId: string;
  priority?: "normal" | "high" | "urgent";
}): NotificationEvent {
  const qty = Math.max(1, Math.round(opts.quantity ?? 1));
  const qtyPrefix = qty > 1 ? `${qty} × ` : "";
  const deepLink = opts.id
    ? `/operations/service-desk?requestId=${encodeURIComponent(opts.id)}`
    : "/operations/service-desk";

  return {
    type: opts.serviceTable === "complaints" ? "complaint_created" : "service_request_created",
    title: `Room ${opts.roomNumber}: ${qtyPrefix}${opts.label}`,
    body: `New ${opts.department} request · ${opts.slaMinutes}m SLA (${opts.requestSource})`,
    entity_type: "service_request",
    entity_id: opts.id,
    entity_reference: `Room ${opts.roomNumber}`,
    priority: opts.priority === "urgent" ? "urgent" : "high",
    audience_role: opts.department === "Housekeeping" ? "housekeeping" : "operations",
    user_id: null,
    propertyId: opts.propertyId,
    metadata: {
      property_id: opts.propertyId,
      room_number: opts.roomNumber,
      service_request_id: opts.id,
      table: opts.serviceTable,
      deep_link: deepLink,
      url: deepLink,
      sla_minutes: opts.slaMinutes,
      sla_due_at: opts.slaDueAt ?? null,
      request_source: opts.requestSource,
    },
  };
}

export function emitServiceRequestCreated(
  opts: Parameters<typeof buildServiceRequestNotificationPayload>[0],
) {
  return emitNotification(buildServiceRequestNotificationPayload(opts));
}

export function emitBookingCreated(b: {
  id: string;
  booking_reference?: string | null;
  guest_name?: string | null;
  phone?: string | null;
  check_in?: string | null;
  check_out?: string | null;
  rooms?: number | null;
  estimated_total?: number | null;
  source?: string | null;
  property_id?: string | null;
}) {
  const property_id = resolveNotificationPropertyId(b.property_id);
  const body = [
    `Guest: ${b.guest_name ?? "—"}`,
    `Phone: ${b.phone ?? "—"}`,
    `Check-In: ${b.check_in ?? "—"}`,
    `Check-Out: ${b.check_out ?? "—"}`,
    b.rooms ? `Rooms: ${b.rooms}` : null,
    b.estimated_total ? `Value: ₹${b.estimated_total}` : null,
    b.source ? `Source: ${b.source}` : null,
  ].filter(Boolean).join("\n");
  return emitNotification({
    type: "booking_created",
    title: "New Booking Created",
    body,
    entity_type: "booking",
    entity_id: b.id,
    entity_reference: b.booking_reference ?? null,
    priority: "normal",
    propertyId: property_id,
    metadata: { booking_id: b.id, property_id, source: b.source ?? null, origin: "pms" },
  });
}

export function emitBookingCancelled(b: {
  id: string;
  booking_reference?: string | null;
  guest_name?: string | null;
  reason?: string | null;
  property_id?: string | null;
}) {
  const property_id = resolveNotificationPropertyId(b.property_id);
  return emitNotification({
    type: "booking_cancelled",
    title: "Booking Cancelled",
    body: `${b.guest_name ?? "Guest"} · ${b.booking_reference ?? b.id}${b.reason ? `\nReason: ${b.reason}` : ""}`,
    entity_type: "booking",
    entity_id: b.id,
    entity_reference: b.booking_reference ?? null,
    priority: "high",
    propertyId: property_id,
    metadata: { booking_id: b.id, property_id, reason: b.reason ?? null },
  });
}

export function emitPaymentReceived(p: {
  payment_id: string;
  booking_id: string;
  booking_reference?: string | null;
  amount: number;
  payment_mode: string;
  collected_by: string;
  is_refund?: boolean;
  property_id?: string | null;
}) {
  const verb = p.is_refund ? "Refund" : "Payment";
  const property_id = resolveNotificationPropertyId(p.property_id);
  return emitNotification({
    type: "payment_received",
    title: `${verb} Recorded`,
    body: `₹${p.amount} · ${p.payment_mode} · by ${p.collected_by}${p.booking_reference ? `\nBooking: ${p.booking_reference}` : ""}`,
    entity_type: "booking",
    entity_id: p.booking_id,
    entity_reference: p.booking_reference ?? null,
    priority: "normal",
    propertyId: property_id,
    metadata: {
      booking_id: p.booking_id,
      payment_id: p.payment_id,
      property_id,
      amount: p.amount,
      payment_mode: p.payment_mode,
      is_refund: !!p.is_refund,
    },
  });
}

export function emitUnverifiedPaymentAlert(p: {
  payment_id: string;
  booking_id: string;
  booking_reference?: string | null;
  amount: number;
  payment_mode: string;
  collected_by: string;
  ocr_amount_unverified?: boolean;
  ocr_payee_unverified?: boolean;
  ocr_extracted_payee?: string | null;
  property_id?: string | null;
  target_user_id?: string | null;
}) {
  const property_id = resolveNotificationPropertyId(p.property_id);
  const bookingRef = p.booking_reference || p.booking_id.slice(0, 8);
  const flagReason = p.ocr_payee_unverified
    ? `mismatched payee${p.ocr_extracted_payee ? ` ("${p.ocr_extracted_payee}")` : ""}`
    : "unverified amount";

  return emitNotification({
    type: "payment_received",
    title: `⚠️ Unverified Payment Alert · ${bookingRef}`,
    body: `₹${p.amount} ${p.payment_mode} recorded by ${p.collected_by} with ${flagReason}. Tap to review.`,
    entity_type: "payment",
    entity_id: p.payment_id,
    entity_reference: bookingRef,
    priority: "high",
    audience_role: "super_admin",
    user_id: p.target_user_id ?? null,
    propertyId: property_id,
    metadata: {
      booking_id: p.booking_id,
      payment_id: p.payment_id,
      property_id,
      unverified: true,
      ocr_amount_unverified: !!p.ocr_amount_unverified,
      ocr_payee_unverified: !!p.ocr_payee_unverified,
      ocr_extracted_payee: p.ocr_extracted_payee ?? null,
      target_email: "shobhan.india@gmail.com",
    },
  });
}

export function emitComplaintCreated(c: {
  id: string;
  complaint_number?: string | null;
  priority: string;
  description: string;
  room_number?: string | null;
  category?: string | null;
  property_id?: string | null;
}) {
  const property_id = resolveNotificationPropertyId(c.property_id);
  return emitNotification({
    type: "complaint_created",
    title: `New Complaint (${c.priority})`,
    body: [
      c.complaint_number ? `Ref: ${c.complaint_number}` : null,
      c.room_number ? `Room: ${c.room_number}` : null,
      c.category ? `Category: ${c.category}` : null,
      c.description.slice(0, 240),
    ].filter(Boolean).join("\n"),
    entity_type: "complaint",
    entity_id: c.id,
    entity_reference: c.complaint_number ?? null,
    priority: c.priority === "Critical" ? "urgent" : c.priority === "High" ? "high" : "normal",
    propertyId: property_id,
    metadata: { complaint_id: c.id, property_id },
  });
}

export function emitReviewReceived(r: {
  booking_id: string;
  rating: number;
  guest_name?: string | null;
  comment?: string | null;
  routed_to_external?: boolean;
  property_id?: string | null;
}) {
  const property_id = resolveNotificationPropertyId(r.property_id);
  return emitNotification({
    type: "review_received",
    title: `New Guest Review · ${"★".repeat(Math.max(1, Math.min(5, r.rating)))}`,
    body: [
      `Guest: ${r.guest_name ?? "—"}`,
      `Rating: ${r.rating}/5`,
      r.comment ? `Comment: ${r.comment.slice(0, 240)}` : null,
      r.routed_to_external ? "Guest invited to Google review." : null,
    ].filter(Boolean).join("\n"),
    entity_type: "review",
    entity_id: null,
    entity_reference: String(r.rating),
    priority: r.rating <= 2 ? "high" : "normal",
    propertyId: property_id,
    metadata: { booking_id: r.booking_id, property_id, rating: r.rating },
  });
}

export function emitMenuPriceChangedAlert(input: {
  kitchen_id: string;
  kitchen_name: string;
  item_name: string;
  vendor_price: number;
  property_id?: string | null;
}) {
  const property_id = resolveNotificationPropertyId(input.property_id);
  return emitNotification({
    type: "menu_price_changed",
    title: `🔔 Menu Price Update · ${input.kitchen_name}`,
    body: `${input.kitchen_name} updated price for "${input.item_name}" (Vendor Cost: ₹${Math.round(input.vendor_price)}). Tap to review and set guest markup.`,
    entity_type: "kitchen",
    entity_id: input.kitchen_id,
    entity_reference: input.kitchen_name,
    priority: "high",
    audience_role: "owner",
    propertyId: property_id,
    metadata: {
      kitchen_id: input.kitchen_id,
      property_id,
      url: `/menu?kitchen=${input.kitchen_id}&status=pending`,
    },
  });
}
