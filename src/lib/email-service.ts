import { normalizePropertyId } from "@/lib/property-domain";

export interface SendEmailOptions {
  to: string | string[];
  subject: string;
  html: string;
  text?: string;
  propertyId: string;
  replyTo?: string;
  attachments?: Array<{ filename: string; content: string | Buffer; contentType?: string }>;
}

export interface SendEmailResult {
  success: boolean;
  simulated: boolean;
  id: string;
  from: string;
}

export function resolvePropertyEmailSender(propertyId?: string | null): {
  name: string;
  email: string;
  from: string;
} {
  const pid = normalizePropertyId(propertyId);
  if (pid === "hotel-the-sunrise-inn") {
    const name = "The Sunrise Inn Reservations";
    const email = "reservations@notify.thesunriseinn.in";
    return { name, email, from: `${name} <${email}>` };
  }
  const name = "Hotel Excella Reservations";
  const email = "reservations@notify.hotelexcella.in";
  return { name, email, from: `${name} <${email}>` };
}

export async function sendTransactionalEmail(opts: SendEmailOptions): Promise<SendEmailResult> {
  const recipients = (Array.isArray(opts.to) ? opts.to : [opts.to])
    .map((e) => String(e || "").trim())
    .filter(Boolean);
  if (recipients.length === 0) {
    throw new Error("At least one recipient email address is required.");
  }
  const sender = resolvePropertyEmailSender(opts.propertyId);
  const resendKey = typeof process !== "undefined" ? process.env?.RESEND_API_KEY : undefined;

  if (!resendKey) {
    const simId = `sim_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    console.info("[Email Simulated]", {
      id: simId,
      from: sender.from,
      to: recipients,
      subject: opts.subject,
      propertyId: opts.propertyId,
      hasAttachments: Boolean(opts.attachments?.length),
    });
    return { success: true, simulated: true, id: simId, from: sender.from };
  }

  const body: Record<string, unknown> = {
    from: sender.from,
    to: recipients,
    subject: opts.subject,
    html: opts.html,
    ...(opts.text ? { text: opts.text } : {}),
    ...(opts.replyTo ? { reply_to: opts.replyTo } : {}),
    ...(opts.attachments?.length
      ? {
          attachments: opts.attachments.map((a) => ({
            filename: a.filename,
            content:
              typeof a.content === "string"
                ? Buffer.from(a.content).toString("base64")
                : a.content.toString("base64"),
            ...(a.contentType ? { content_type: a.contentType } : {}),
          })),
        }
      : {}),
  };

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${resendKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(json?.message || `Email provider failed (${res.status})`);
  }
  return {
    success: true,
    simulated: false,
    id: String(json?.id || `resend_${Date.now()}`),
    from: sender.from,
  };
}
