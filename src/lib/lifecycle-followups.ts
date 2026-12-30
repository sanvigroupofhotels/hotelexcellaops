import type { CustomerRow } from "@/lib/customers-api";
import type { GuestSegmentProfile } from "@/lib/guest-segments";
import type { LifecycleFollowupEventRow } from "@/lib/lifecycle-followups.functions";
import { isManualOutreachAllowed } from "@/lib/marketing-consent";
import { buildPostStayFollowupMessage, type PostStayFollowupRow } from "@/lib/post-stay-followups-core";
import type { PromoCodeRule } from "@/lib/promo-codes";
import { phoneToWaDigits } from "@/lib/phone";
import {
  getPublicBookingUrl,
  getGuestPortalUrl,
  getPropertyDisplayName,
  normalizePropertyId,
} from "@/lib/property-domain";
import { toLocalYMD } from "@/lib/utils";

export type LifecycleStageId =
  | "abandoned_enquiry"
  | "pre_arrival"
  | "post_stay_review"
  | "win_back_90d";

export const LIFECYCLE_STAGES: ReadonlyArray<{
  id: LifecycleStageId;
  label: string;
  description: string;
}> = [
  { id: "abandoned_enquiry", label: "Abandoned Enquiry", description: "Dropped-off booking engine or WhatsApp enquiries" },
  { id: "pre_arrival", label: "Pre-Arrival (24–48h)", description: "Confirmed check-ins arriving today through next 2 days" },
  { id: "post_stay_review", label: "Post-Stay Review", description: "Checked-out guests ready for a Google review invite" },
  { id: "win_back_90d", label: "90-Day Win-Back", description: "Lapsed past guests with no upcoming stay" },
];

export interface LifecycleQueueItem {
  id: string;
  stage: LifecycleStageId;
  entityKey: string;
  propertyId: string;
  propertyName: string;
  guestName: string;
  phone: string;
  referenceLabel: string;
  contextSummary: string;
  messageText: string;
  whatsappUrl: string;
  postStayFollowupId?: string;
  customerId?: string;
  bookingId?: string;
  leadId?: string;
}

function addDaysYmd(ymd: string, days: number): string {
  const dt = new Date(`${ymd.slice(0, 10)}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

export function buildLifecycleFollowupMessages(params: {
  stage: LifecycleStageId;
  propertyId: string;
  guestName?: string | null;
  reference?: string;
  checkIn?: string | null;
  checkOut?: string | null;
  roomType?: string | null;
  preferredRoom?: string | null;
  promoCode?: PromoCodeRule | null;
}): string {
  const pid = normalizePropertyId(params.propertyId);
  const hotelName = getPropertyDisplayName(pid);
  const cleanName = (params.guestName ?? "").trim();
  const greeting = cleanName ? `Dear ${cleanName},` : "Dear Guest,";
  const bookingUrl = getPublicBookingUrl(pid);
  const prefRoom = (params.preferredRoom ?? "").trim();
  const promoLine = params.promoCode
    ? `Use direct code ${params.promoCode.code} (${params.promoCode.discountType === "percent" ? `${params.promoCode.discountValue}% off` : `₹${params.promoCode.discountValue} off`}) when booking online.`
    : null;

  if (params.stage === "abandoned_enquiry") {
    const stayInfo = params.checkIn && params.checkOut ? ` (${params.checkIn} to ${params.checkOut})` : "";
    const roomInfo = params.roomType ? ` for ${params.roomType}` : prefRoom ? ` (including ${prefRoom})` : "";
    return [
      greeting,
      `We noticed your recent room enquiry${roomInfo}${stayInfo} at ${hotelName}.`,
      [
        `Would you like us to share our best direct tariff or hold a room for you? You can also check live availability directly here: ${bookingUrl}`,
        promoLine,
      ]
        .filter(Boolean)
        .join(" "),
      `Warm regards,\n${hotelName} Reception`,
    ].join("\n\n");
  }

  if (params.stage === "pre_arrival") {
    const portalUrl = params.reference ? getGuestPortalUrl(pid, params.reference) : bookingUrl;
    const arrivalText = params.checkIn ? ` on ${params.checkIn}` : "";
    return [
      greeting,
      `We look forward to welcoming you to ${hotelName}${arrivalText} (Ref: ${params.reference ?? "Confirmed"}).`,
      `You can share your arrival time or complete quick check-in details anytime via your Guest Portal: ${portalUrl}`,
      `Warm regards,\n${hotelName} Reception`,
    ].join("\n\n");
  }

  if (params.stage === "post_stay_review") {
    return buildPostStayFollowupMessage({
      guestName: params.guestName,
      propertyId: pid,
      bookingReference: params.reference ?? "Stay",
    });
  }

  const prefSentence = prefRoom ? ` Your preferred ${prefRoom} awaits!` : "";
  return [
    greeting,
    `It has been a while since your last stay with ${hotelName}. We would love to welcome you back!${prefSentence}`,
    [
      `Book directly on ${bookingUrl} for our best available direct rates and priority room support.`,
      promoLine,
    ]
      .filter(Boolean)
      .join(" "),
    `Warm regards,\n${hotelName}`,
  ].join("\n\n");
}

function makeWhatsappUrl(phone: string, text: string): string {
  const digits = phoneToWaDigits(phone);
  return digits ? `https://wa.me/${digits}?text=${encodeURIComponent(text)}` : "";
}

export function buildLifecycleFollowupQueue(input: {
  propertyId: string;
  leads: any[];
  bookings: any[];
  postStayFollowups?: PostStayFollowupRow[];
  persistedEvents?: LifecycleFollowupEventRow[];
  customers?: CustomerRow[];
  lapsedProfiles: GuestSegmentProfile[];
  featuredPromoCode?: PromoCodeRule | null;
  todayYmd?: string;
}): LifecycleQueueItem[] {
  const pid = normalizePropertyId(input.propertyId);
  const hotelName = getPropertyDisplayName(pid);
  const today = input.todayYmd ?? toLocalYMD();
  const inTwoDays = addDaysYmd(today, 2);
  const sevenDaysAgo = addDaysYmd(today, -7);
  const items: LifecycleQueueItem[] = [];

  const customerById = new Map<string, CustomerRow>();
  for (const c of input.customers ?? []) {
    if (c?.id) customerById.set(c.id, c);
  }
  const isOptedOut = (customerId?: string | null) => {
    if (!customerId) return false;
    const cust = customerById.get(customerId);
    return cust ? !isManualOutreachAllowed(cust.whatsapp_marketing_opt_in) : false;
  };

  const completedEventKeys = new Set<string>();
  for (const ev of input.persistedEvents ?? []) {
    if (normalizePropertyId(ev.property_id) !== pid) continue;
    completedEventKeys.add(`${ev.stage}:${ev.entity_key}`);
  }

  // 1. Abandoned Enquiries
  for (const l of input.leads ?? []) {
    if (!l || l.status !== "Abandoned") continue;
    const leadPid = normalizePropertyId(l.property_id ?? pid);
    if (leadPid !== pid) continue;
    if (isOptedOut(l.customer_id)) continue;
    const entityKey = String(l.id);
    if (completedEventKeys.has(`abandoned_enquiry:${entityKey}`)) continue;
    const phone = String(l.phone ?? "").trim();
    if (!phoneToWaDigits(phone)) continue;
    const cust = l.customer_id ? customerById.get(l.customer_id) : undefined;
    const messageText = buildLifecycleFollowupMessages({
      stage: "abandoned_enquiry",
      propertyId: pid,
      guestName: l.guest_name,
      checkIn: l.check_in,
      checkOut: l.check_out,
      roomType: l.room_type_name,
      preferredRoom: cust?.preferred_room,
      promoCode: input.featuredPromoCode ?? null,
    });
    items.push({
      id: `abandoned:${l.id}`,
      stage: "abandoned_enquiry",
      entityKey,
      propertyId: pid,
      propertyName: hotelName,
      guestName: l.guest_name ?? "Guest",
      phone,
      referenceLabel: l.room_type_name ?? "Enquiry",
      contextSummary: l.check_in && l.check_out ? `${l.check_in} → ${l.check_out}` : "Abandoned checkout",
      messageText,
      whatsappUrl: makeWhatsappUrl(phone, messageText),
      leadId: l.id,
      customerId: l.customer_id ?? undefined,
    });
  }

  // 2. Pre-Arrival (Confirmed / Booked arriving within 48h)
  for (const b of input.bookings ?? []) {
    if (!b || b.deleted_at) continue;
    if (normalizePropertyId(b.property_id) !== pid) continue;
    if (!["Confirmed", "Booked", "Pending"].includes(String(b.status ?? ""))) continue;
    if (isOptedOut(b.customer_id)) continue;
    const entityKey = String(b.id);
    if (completedEventKeys.has(`pre_arrival:${entityKey}`)) continue;
    const ci = String(b.check_in ?? "").slice(0, 10);
    if (!ci || ci < today || ci > inTwoDays) continue;
    const phone = String(b.phone ?? "").trim();
    if (!phoneToWaDigits(phone)) continue;
    const messageText = buildLifecycleFollowupMessages({
      stage: "pre_arrival",
      propertyId: pid,
      guestName: b.guest_name,
      reference: b.booking_reference,
      checkIn: ci,
      checkOut: b.check_out,
    });
    items.push({
      id: `pre_arrival:${b.id}`,
      stage: "pre_arrival",
      entityKey,
      propertyId: pid,
      propertyName: hotelName,
      guestName: b.guest_name ?? "Guest",
      phone,
      referenceLabel: b.booking_reference ?? "Booking",
      contextSummary: `Check-in ${ci}${b.room_details ? ` · ${b.room_details}` : ""}`,
      messageText,
      whatsappUrl: makeWhatsappUrl(phone, messageText),
      bookingId: b.id,
      customerId: b.customer_id ?? undefined,
    });
  }

  // 3. Post-Stay Review (persisted drafts first, fallback to recent checked-out stays)
  const bookingById = new Map<string, any>();
  for (const b of input.bookings ?? []) {
    if (b?.id) bookingById.set(b.id, b);
  }
  const seenPostStayBookingIds = new Set<string>();

  for (const draft of input.postStayFollowups ?? []) {
    if (normalizePropertyId(draft.property_id) !== pid) continue;
    if (!["Pending Approval", "Approved"].includes(draft.status)) continue;
    if (isOptedOut(draft.customer_id)) continue;
    const b = draft.booking_id ? bookingById.get(draft.booking_id) : null;
    const phone = String(b?.phone ?? "").trim();
    if (!phoneToWaDigits(phone)) continue;
    if (draft.booking_id) seenPostStayBookingIds.add(draft.booking_id);
    items.push({
      id: `post_stay:${draft.id}`,
      stage: "post_stay_review",
      entityKey: String(draft.id),
      propertyId: pid,
      propertyName: hotelName,
      guestName: b?.guest_name ?? "Guest",
      phone,
      referenceLabel: draft.booking_reference,
      contextSummary: `Checked out · ${draft.status}`,
      messageText: draft.message_text,
      whatsappUrl: makeWhatsappUrl(phone, draft.message_text),
      postStayFollowupId: draft.id,
      bookingId: draft.booking_id ?? undefined,
      customerId: draft.customer_id,
    });
  }

  for (const b of input.bookings ?? []) {
    if (!b || b.deleted_at || seenPostStayBookingIds.has(b.id)) continue;
    if (normalizePropertyId(b.property_id) !== pid) continue;
    if (!["Checked-Out", "Stay Completed"].includes(String(b.status ?? ""))) continue;
    if (isOptedOut(b.customer_id)) continue;
    const co = String(b.check_out ?? "").slice(0, 10);
    if (!co || co < sevenDaysAgo || co > today) continue;
    const phone = String(b.phone ?? "").trim();
    if (!phoneToWaDigits(phone)) continue;
    const messageText = buildLifecycleFollowupMessages({
      stage: "post_stay_review",
      propertyId: pid,
      guestName: b.guest_name,
      reference: b.booking_reference,
    });
    items.push({
      id: `post_stay_booking:${b.id}`,
      stage: "post_stay_review",
      entityKey: String(b.id),
      propertyId: pid,
      propertyName: hotelName,
      guestName: b.guest_name ?? "Guest",
      phone,
      referenceLabel: b.booking_reference ?? "Stay",
      contextSummary: `Checked out ${co}`,
      messageText,
      whatsappUrl: makeWhatsappUrl(phone, messageText),
      bookingId: b.id,
      customerId: b.customer_id ?? undefined,
    });
  }

  // 4. 90-Day Win-Back
  for (const profile of input.lapsedProfiles ?? []) {
    if (!profile.segments.has("lapsed_90d")) continue;
    if (!isManualOutreachAllowed(profile.customer.whatsapp_marketing_opt_in)) continue;
    const entityKey = String(profile.customer.id);
    if (completedEventKeys.has(`win_back_90d:${entityKey}`)) continue;
    const phone = String(profile.customer.phone ?? "").trim();
    if (!phoneToWaDigits(phone)) continue;
    const messageText = buildLifecycleFollowupMessages({
      stage: "win_back_90d",
      propertyId: pid,
      guestName: profile.customer.guest_name,
      preferredRoom: profile.customer.preferred_room,
      promoCode: input.featuredPromoCode ?? null,
    });
    items.push({
      id: `win_back:${profile.customer.id}`,
      stage: "win_back_90d",
      entityKey,
      propertyId: pid,
      propertyName: hotelName,
      guestName: profile.customer.guest_name,
      phone,
      referenceLabel: profile.customer.customer_reference,
      contextSummary: `Last stay ${profile.lastStayDate ?? "90+ days ago"} (${profile.staysCount} stay${profile.staysCount === 1 ? "" : "s"})`,
      messageText,
      whatsappUrl: makeWhatsappUrl(phone, messageText),
      customerId: profile.customer.id,
    });
  }

  return items;
}
