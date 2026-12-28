import { getPropertyDisplayName, normalizePropertyId } from "@/lib/property-domain";
import { buildPropertyReviewTagUrl } from "@/lib/review-assistant-core";

export const POST_STAY_FOLLOWUP_STATUSES = [
  "Pending Approval",
  "Approved",
  "Dismissed",
  "Sent",
] as const;

export type PostStayFollowupStatus = (typeof POST_STAY_FOLLOWUP_STATUSES)[number];

export interface PostStayFollowupRow {
  id: string;
  property_id: string;
  booking_id: string | null;
  booking_reference: string;
  customer_id: string;
  status: PostStayFollowupStatus;
  message_text: string;
  approved_by: string | null;
  approved_at: string | null;
  sent_at: string | null;
  created_at: string;
  updated_at: string;
}

const ALLOWED_TRANSITIONS: Record<PostStayFollowupStatus, ReadonlySet<PostStayFollowupStatus>> = {
  "Pending Approval": new Set(["Pending Approval", "Approved", "Dismissed", "Sent"]),
  Approved: new Set(["Approved", "Sent", "Dismissed"]),
  Dismissed: new Set(["Dismissed", "Pending Approval", "Approved"]),
  Sent: new Set(["Sent"]),
};

export function canTransitionPostStayFollowup(
  from: PostStayFollowupStatus,
  to: PostStayFollowupStatus,
): boolean {
  return ALLOWED_TRANSITIONS[from]?.has(to) ?? false;
}

export function buildPostStayFollowupMessage(params: {
  guestName?: string | null;
  propertyId: string;
  bookingReference: string;
}): string {
  const pid = normalizePropertyId(params.propertyId);
  const hotelName = getPropertyDisplayName(pid);
  const reviewUrl = buildPropertyReviewTagUrl(pid);
  const cleanName = (params.guestName ?? "").trim();
  const greeting = cleanName ? `Dear ${cleanName},` : "Dear Guest,";

  return [
    greeting,
    `Thank you for staying with ${hotelName} (Ref: ${params.bookingReference}). We hope you had a comfortable stay!`,
    `If you have a moment, we would love your quick feedback here: ${reviewUrl}`,
    `Warm regards,\n${hotelName}`,
  ].join("\n\n");
}
