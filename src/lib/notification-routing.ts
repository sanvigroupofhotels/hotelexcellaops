/**
 * Notification Routing — single source of truth.
 *
 * Every surface that opens a notification (in-app bell, Service Worker
 * click handler, Push dispatcher payload, BroadcastChannel mirrors,
 * future channels) MUST call `resolveNotificationRoute()` so the user
 * always lands on the most actionable destination.
 *
 * Preferred routing order (per product spec):
 *   1. Booking          → /bookings/:id
 *   2. Draft Booking    → /bookings/:id/edit
 *   3. Customer Profile → /customers/:id
 *   4. Follow-ups       → /follow-ups   (final fallback only)
 *
 * Specialized entity types (complaint, payment, review, night_audit)
 * are honoured first because they are themselves highly actionable.
 */
export interface NotificationLike {
  entity_type?: string | null;
  entity_id?: string | null;
  entity_reference?: string | null;
  metadata?: Record<string, any> | null;
}

const NULLISH = (v: unknown): v is string =>
  typeof v === "string" && v.length > 0;

export function resolveNotificationRoute(n: NotificationLike): string {
  const m = (n.metadata ?? {}) as Record<string, any>;
  if (m.unverified === true) {
    return "/reporting/payments?filter=unverified";
  }
  if (typeof m.url === "string" && m.url.startsWith("/")) {
    return m.url;
  }
  if (m.source_channel === "WhatsApp" && NULLISH(m.lead_id) && !NULLISH(m.booking_id) && !NULLISH(m.draft_booking_id)) {
    return `/whatsapp-inbox?leadId=${encodeURIComponent(m.lead_id)}`;
  }
  if (n.entity_type === "lead" && NULLISH(n.entity_id)) {
    return `/whatsapp-inbox?leadId=${encodeURIComponent(n.entity_id)}`;
  }
  if (NULLISH(m.lead_id) && !NULLISH(m.booking_id) && !NULLISH(m.draft_booking_id)) {
    return `/whatsapp-inbox?leadId=${encodeURIComponent(m.lead_id)}`;
  }

  // Food order / KOT notifications must route to food operations or KDS even when metadata.booking_id is set.
  if (n.entity_type === "food_order") {
    const ref = m.order_reference || m.orderReference || n.entity_reference;
    return NULLISH(ref)
      ? `/operations/food-orders?order=${encodeURIComponent(ref)}`
      : "/operations/food-orders";
  }
  if (n.entity_type === "food_kot") {
    return "/kitchen";
  }
  if (
    n.entity_type === "service_request" ||
    n.entity_type === "service_desk" ||
    n.entity_type === "housekeeping_request" ||
    NULLISH(m.service_request_id)
  ) {
    if (NULLISH(m.deep_link) && m.deep_link.startsWith("/")) return m.deep_link;
    const reqId = m.service_request_id || n.entity_id;
    return NULLISH(reqId)
      ? `/operations/service-desk?requestId=${encodeURIComponent(reqId)}`
      : "/operations/service-desk";
  }

  // 1. Booking — direct entity OR metadata reference
  if (n.entity_type === "booking" && NULLISH(n.entity_id)) {
    return `/bookings/${n.entity_id}`;
  }
  if (NULLISH(m.booking_id)) {
    return `/bookings/${m.booking_id}`;
  }

  // 2. Draft Booking
  if (NULLISH(m.draft_booking_id)) {
    return `/bookings/${m.draft_booking_id}/edit`;
  }

  // 3. Specialised entity types
  switch (n.entity_type) {
    case "customer":
      if (NULLISH(n.entity_id)) return `/customers/${n.entity_id}`;
      break;
    case "complaint":
      if (NULLISH(n.entity_id)) return `/complaints/${n.entity_id}`;
      break;
    case "payment":
      return "/reporting/payments";
    case "review":
      return "/reporting/crm-analytics";
    case "night_audit":
      return "/night-audit";
    case "food_order":
      return "/operations/food-orders";
    case "food_kot":
      return "/kitchen";
    case "kitchen":
      return NULLISH(n.entity_id)
        ? `/menu?kitchen=${n.entity_id}&status=pending`
        : "/menu";
  }

  // 4. Customer profile via metadata (e.g. abandoned lead with customer)
  if (NULLISH(m.customer_id)) {
    return `/customers/${m.customer_id}`;
  }

  // 5. Final fallback — Follow-ups workspace
  return "/follow-ups";
}
