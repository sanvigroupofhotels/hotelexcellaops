import { sendTransactionalEmail, type SendEmailOptions, type SendEmailResult } from "@/lib/email-service";
import { isManualOutreachAllowed } from "@/lib/marketing-consent";
import {
  DEFAULT_PROPERTY_ID,
  getGuestPortalUrl,
  getPropertyDisplayName,
  normalizePropertyId,
} from "@/lib/property-domain";
import { buildPropertyReviewTagUrl } from "@/lib/review-assistant-core";

export interface EmailAutomationSettings {
  enabled: boolean;
  preArrivalEnabled: boolean;
  postStayReviewEnabled: boolean;
  verifiedSenderEmail?: string;
}

export const EMAIL_AUTOMATION_SETTINGS_KEY = "lifecycle_email_automation";

export const DEFAULT_EMAIL_AUTOMATION_SETTINGS: EmailAutomationSettings = {
  enabled: false,
  preArrivalEnabled: true,
  postStayReviewEnabled: true,
  verifiedSenderEmail: "",
};

export function sanitizeEmailAutomationSettings(raw: unknown): EmailAutomationSettings {
  const obj = (raw && typeof raw === "object" ? raw : {}) as Record<string, any>;
  return {
    enabled: Boolean(obj.enabled),
    preArrivalEnabled: obj.preArrivalEnabled !== false,
    postStayReviewEnabled: obj.postStayReviewEnabled !== false,
    verifiedSenderEmail: String(obj.verifiedSenderEmail ?? "").trim().slice(0, 160),
  };
}

export function hasVerifiedPropertyEmailSender(
  propertyId: string,
  settings: EmailAutomationSettings,
): boolean {
  const pid = normalizePropertyId(propertyId);
  if (pid === DEFAULT_PROPERTY_ID) return true;
  return Boolean((settings.verifiedSenderEmail ?? "").trim());
}

export function buildLifecycleEmailContent(params: {
  stage: "pre_arrival" | "post_stay_review";
  propertyId: string;
  guestName?: string | null;
  bookingReference: string;
  checkIn?: string | null;
}): { subject: string; text: string; html: string } {
  const pid = normalizePropertyId(params.propertyId);
  const hotelName = getPropertyDisplayName(pid);
  const cleanName = (params.guestName ?? "").trim() || "Guest";

  if (params.stage === "pre_arrival") {
    const portalUrl = getGuestPortalUrl(pid, params.bookingReference);
    const subject = `Looking forward to welcoming you at ${hotelName} (${params.bookingReference})`;
    const text = [
      `Dear ${cleanName},`,
      `We look forward to welcoming you to ${hotelName}${params.checkIn ? ` on ${params.checkIn}` : ""} (Ref: ${params.bookingReference}).`,
      `Share your arrival time or view stay details anytime via your Guest Portal: ${portalUrl}`,
      `Warm regards,\n${hotelName}`,
    ].join("\n\n");
    const html = `<p>Dear ${escapeHtml(cleanName)},</p><p>We look forward to welcoming you to <strong>${escapeHtml(hotelName)}</strong>${params.checkIn ? ` on <strong>${escapeHtml(params.checkIn)}</strong>` : ""} (Ref: <code>${escapeHtml(params.bookingReference)}</code>).</p><p>Share your arrival time or view stay details anytime via your <a href="${portalUrl}">Guest Portal</a>.</p><p>Warm regards,<br/>${escapeHtml(hotelName)}</p>`;
    return { subject, text, html };
  }

  const reviewUrl = buildPropertyReviewTagUrl(pid);
  const subject = `Thank you for staying at ${hotelName} (${params.bookingReference})`;
  const text = [
    `Dear ${cleanName},`,
    `Thank you for staying with ${hotelName} (Ref: ${params.bookingReference}). We hope you had a comfortable stay!`,
    `If you have a moment, we would love your quick feedback here: ${reviewUrl}`,
    `Warm regards,\n${hotelName}`,
  ].join("\n\n");
  const html = `<p>Dear ${escapeHtml(cleanName)},</p><p>Thank you for staying with <strong>${escapeHtml(hotelName)}</strong> (Ref: <code>${escapeHtml(params.bookingReference)}</code>). We hope you had a comfortable stay!</p><p>If you have a moment, please share your quick feedback <a href="${reviewUrl}">here</a>.</p><p>Warm regards,<br/>${escapeHtml(hotelName)}</p>`;
  return { subject, text, html };
}

export async function sendAutomatedLifecycleEmail(input: {
  stage: "pre_arrival" | "post_stay_review";
  propertyId: string;
  recipientEmail?: string | null;
  emailMarketingOptIn: boolean | null | undefined;
  guestName?: string | null;
  bookingReference: string;
  checkIn?: string | null;
  settings: EmailAutomationSettings;
  sendEmailImpl?: (opts: SendEmailOptions) => Promise<SendEmailResult>;
}): Promise<{ sent: boolean; skipped?: boolean; reason?: string; messageId?: string; from?: string }> {
  const pid = normalizePropertyId(input.propertyId);
  if (!input.settings.enabled) {
    return { sent: false, skipped: true, reason: "email_automation_disabled" };
  }
  if (input.stage === "pre_arrival" && !input.settings.preArrivalEnabled) {
    return { sent: false, skipped: true, reason: "pre_arrival_email_disabled" };
  }
  if (input.stage === "post_stay_review" && !input.settings.postStayReviewEnabled) {
    return { sent: false, skipped: true, reason: "post_stay_email_disabled" };
  }
  if (!hasVerifiedPropertyEmailSender(pid, input.settings)) {
    return { sent: false, skipped: true, reason: "sender_not_configured_for_property" };
  }
  const email = String(input.recipientEmail ?? "").trim();
  if (!email || !email.includes("@")) {
    return { sent: false, skipped: true, reason: "missing_guest_email" };
  }
  if (!isManualOutreachAllowed(input.emailMarketingOptIn)) {
    return { sent: false, skipped: true, reason: "guest_opted_out_email" };
  }

  const content = buildLifecycleEmailContent({
    stage: input.stage,
    propertyId: pid,
    guestName: input.guestName,
    bookingReference: input.bookingReference,
    checkIn: input.checkIn,
  });

  const senderFn = input.sendEmailImpl ?? sendTransactionalEmail;
  const res = await senderFn({
    to: email,
    subject: content.subject,
    html: content.html,
    text: content.text,
    propertyId: pid,
  });

  return {
    sent: true,
    messageId: res.id,
    from: res.from,
  };
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
