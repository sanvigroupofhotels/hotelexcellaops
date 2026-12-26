import type { GuestDocumentRow } from "@/lib/guest-documents-api";

export const FABHOTELS_MANUAL_CHECKIN_FROM_EMAIL = "hotelexcellavizag@gmail.com";
export const FABHOTELS_MANUAL_CHECKIN_FROM = "Hotel Excella <hotelexcellavizag@gmail.com>";
export const FABHOTELS_MANUAL_CHECKIN_TO = "inventory@fabhotels.com";
export const FABHOTELS_MANUAL_CHECKIN_CC = [
  "pratibha.tiwari@fabhotels.com",
] as const;

const FABHOTELS_PRE_CHECKIN_STATUSES = new Set([
  "Pending",
  "Confirmed",
  "Advance Paid",
  "Full Paid",
]);

export function isFabHotelsBooking(
  booking: { lead_source?: string | null } | null | undefined,
): boolean {
  return String(booking?.lead_source ?? "").trim().toLowerCase() === "fabhotels";
}

export function canRequestFabHotelsMobileNumber(
  booking: { lead_source?: string | null; status?: string | null } | null | undefined,
): boolean {
  if (!isFabHotelsBooking(booking)) return false;
  return FABHOTELS_PRE_CHECKIN_STATUSES.has(String(booking?.status ?? ""));
}

export function isGuestDocumentUsableForManualCheckin(
  doc: Pick<GuestDocumentRow, "deleted_at" | "expires_at" | "front_path" | "back_path">,
  now: Date = new Date(),
): boolean {
  if (doc.deleted_at) return false;
  if (doc.expires_at) {
    const exp = new Date(doc.expires_at);
    if (!Number.isNaN(exp.getTime()) && exp.getTime() <= now.getTime()) {
      return false;
    }
  }
  return Boolean(doc.front_path || doc.back_path);
}

export function defaultSideForDocument(
  doc: Pick<GuestDocumentRow, "front_path" | "back_path"> | null | undefined,
): "front" | "back" | null {
  if (!doc) return null;
  if (doc.front_path) return "front";
  if (doc.back_path) return "back";
  return null;
}

export function sanitizeHeaderValue(value: string): string {
  const str = String(value ?? "");
  if (/[\r\n\0]/.test(str)) {
    throw new Error("Invalid header value: CR/LF characters are not permitted.");
  }
  return str.trim();
}

export function sanitizeAttachmentFilename(value: string): string {
  const cleaned = String(value ?? "guest-id.jpg")
    .replace(/[\r\n\0"\\/:*?<>|]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return cleaned || "guest-id.jpg";
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function buildFabHotelsManualCheckinEmail(externalRef: string, guestName?: string | null) {
  const ref = sanitizeHeaderValue(externalRef);
  if (!ref) {
    throw new Error("FabHotels booking ID (external_ref) is missing.");
  }
  const guest = sanitizeHeaderValue(guestName ?? "");
  const subject = sanitizeHeaderValue(
    guest ? `Please provide checkin - ${ref} (${guest})` : `Please provide checkin - ${ref}`,
  );
  const text = [
    "Dear FabHotels Team,",
    "",
    "Please provide check-in for the following booking.",
    "",
    `Booking ID: ${ref}`,
    ...(guest ? [`Guest Name: ${guest}`] : []),
    "",
    "Guest ID document is attached for verification.",
    "",
    "Kindly confirm once the check-in has been completed.",
    "",
    "Regards,",
    "Shobhan",
    "Hotel Excella",
    "Visakhapatnam",
  ].join("\n");

  const safeRefHtml = escapeHtml(ref);
  const safeGuestHtml = guest ? escapeHtml(guest) : "";
  const html = [
    `<p>Dear FabHotels Team,</p>`,
    `<p>Please provide check-in for the following booking.</p>`,
    `<p><strong>Booking ID:</strong> ${safeRefHtml}${safeGuestHtml ? `<br/><strong>Guest Name:</strong> ${safeGuestHtml}` : ""}</p>`,
    `<p>Guest ID document is attached for verification.</p>`,
    `<p>Kindly confirm once the check-in has been completed.</p>`,
    `<p>Regards,<br/>Shobhan<br/>Hotel Excella<br/>Visakhapatnam</p>`,
  ].join("\n");

  return {
    from: FABHOTELS_MANUAL_CHECKIN_FROM,
    fromEmail: FABHOTELS_MANUAL_CHECKIN_FROM_EMAIL,
    to: FABHOTELS_MANUAL_CHECKIN_TO,
    cc: [...FABHOTELS_MANUAL_CHECKIN_CC],
    subject,
    text,
    html,
  };
}

export function buildFabHotelsMobileRequestEmail(externalRef: string, guestName?: string | null) {
  const ref = sanitizeHeaderValue(externalRef);
  if (!ref) {
    throw new Error("FabHotels booking ID (external_ref) is missing.");
  }
  const guest = sanitizeHeaderValue(guestName ?? "");
  const subject = sanitizeHeaderValue(
    guest
      ? `Request for guest mobile number (${ref}) (${guest})`
      : `Request for guest mobile number (${ref})`,
  );
  const text = [
    "Dear FabHotels Team,",
    "",
    "Please provide the guest mobile number for the following booking.",
    "",
    `Booking ID: ${ref}`,
    ...(guest ? [`Guest Name: ${guest}`] : []),
    "",
    "Kindly share the guest contact number so we can coordinate check-in.",
    "",
    "Regards,",
    "Shobhan",
    "Hotel Excella",
    "Visakhapatnam",
  ].join("\n");

  const safeRefHtml = escapeHtml(ref);
  const safeGuestHtml = guest ? escapeHtml(guest) : "";
  const html = [
    `<p>Dear FabHotels Team,</p>`,
    `<p>Please provide the guest mobile number for the following booking.</p>`,
    `<p><strong>Booking ID:</strong> ${safeRefHtml}${safeGuestHtml ? `<br/><strong>Guest Name:</strong> ${safeGuestHtml}` : ""}</p>`,
    `<p>Kindly share the guest contact number so we can coordinate check-in.</p>`,
    `<p>Regards,<br/>Shobhan<br/>Hotel Excella<br/>Visakhapatnam</p>`,
  ].join("\n");

  return {
    from: FABHOTELS_MANUAL_CHECKIN_FROM,
    fromEmail: FABHOTELS_MANUAL_CHECKIN_FROM_EMAIL,
    to: FABHOTELS_MANUAL_CHECKIN_TO,
    cc: [...FABHOTELS_MANUAL_CHECKIN_CC],
    subject,
    text,
    html,
  };
}

export interface FabHotelsBulkMobileRequestItem {
  bookingId?: string;
  externalRef: string;
  guestName?: string | null;
  checkIn: string;
}

export function formatFabHotelsCheckInDate(ymd: string): string {
  const clean = String(ymd ?? "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return clean || "TBD";
  const d = new Date(`${clean}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return clean;
  return d.toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

export function buildFabHotelsBulkMobileRequestEmail(items: FabHotelsBulkMobileRequestItem[]) {
  if (!items || items.length === 0) {
    throw new Error("Select at least one FabHotels booking.");
  }

  const normalized = items.map((item) => {
    const ref = sanitizeHeaderValue(item.externalRef);
    if (!ref) {
      throw new Error("FabHotels booking ID (external_ref) is missing.");
    }
    const guest = sanitizeHeaderValue(item.guestName ?? "") || "Guest";
    const checkIn = String(item.checkIn ?? "").slice(0, 10);
    return { ref, guest, checkIn };
  });

  normalized.sort((a, b) => a.checkIn.localeCompare(b.checkIn) || a.ref.localeCompare(b.ref));

  const count = normalized.length;
  const subject = sanitizeHeaderValue(
    `Request for guest mobile numbers (${count} upcoming booking${count === 1 ? "" : "s"})`,
  );

  const lines = normalized.map(
    (item) => `${item.ref} - ${item.guest} (Check-in: ${formatFabHotelsCheckInDate(item.checkIn)})`,
  );

  const text = [
    "Dear FabHotels Team,",
    "",
    "Please share the guest mobile numbers for the following upcoming bookings so our hotel team can get in touch with each guest and confirm their arrival time:",
    "",
    ...lines,
    "",
    "Kindly reply with the guest contact numbers at your earliest convenience.",
    "",
    "Regards,",
    "Shobhan",
    "Hotel Excella",
    "Visakhapatnam",
  ].join("\n");

  const htmlListItems = normalized
    .map(
      (item) =>
        `<li><strong>${escapeHtml(item.ref)}</strong> - ${escapeHtml(item.guest)} (Check-in: ${escapeHtml(formatFabHotelsCheckInDate(item.checkIn))})</li>`,
    )
    .join("\n");

  const html = [
    `<p>Dear FabHotels Team,</p>`,
    `<p>Please share the guest mobile numbers for the following upcoming bookings so our hotel team can get in touch with each guest and confirm their arrival time:</p>`,
    `<ul>\n${htmlListItems}\n</ul>`,
    `<p>Kindly reply with the guest contact numbers at your earliest convenience.</p>`,
    `<p>Regards,<br/>Shobhan<br/>Hotel Excella<br/>Visakhapatnam</p>`,
  ].join("\n");

  return {
    from: FABHOTELS_MANUAL_CHECKIN_FROM,
    fromEmail: FABHOTELS_MANUAL_CHECKIN_FROM_EMAIL,
    to: FABHOTELS_MANUAL_CHECKIN_TO,
    cc: [...FABHOTELS_MANUAL_CHECKIN_CC],
    subject,
    text,
    html,
    lines,
  };
}

export function hasValidGuestPhone(phone: string | null | undefined): boolean {
  const digits = String(phone ?? "").replace(/\D/g, "");
  return digits.length >= 7;
}

export interface BulkMobileRequestCandidate<T extends {
  id: string;
  external_ref?: string | null;
  guest_name?: string | null;
  phone?: string | null;
  check_in: string;
  status?: string | null;
  lead_source?: string | null;
  booking_reference?: string | null;
  deleted_at?: string | null;
}> {
  booking: T;
  externalRef: string;
  missingExternalRef: boolean;
  hasPhone: boolean;
  priorSentAt: string | null;
  recommended: boolean;
  selectable: boolean;
}

export function classifyBulkMobileRequestCandidates<T extends {
  id: string;
  external_ref?: string | null;
  guest_name?: string | null;
  phone?: string | null;
  check_in: string;
  status?: string | null;
  lead_source?: string | null;
  booking_reference?: string | null;
  deleted_at?: string | null;
}>(
  bookings: readonly T[],
  priorSentByBookingId: ReadonlyMap<string, string>,
  opts?: { fromDate?: string; toDate?: string },
): { candidates: BulkMobileRequestCandidate<T>[]; recommendedIds: string[] } {
  const fromDate = opts?.fromDate?.trim() || "";
  const toDate = opts?.toDate?.trim() || "";

  const eligible = bookings
    .filter((b) => {
      if (b.deleted_at) return false;
      if (!canRequestFabHotelsMobileNumber(b)) return false;
      const checkIn = String(b.check_in ?? "").slice(0, 10);
      if (fromDate && checkIn < fromDate) return false;
      if (toDate && checkIn > toDate) return false;
      return true;
    })
    .slice()
    .sort((a, b) => {
      const dateCmp = String(a.check_in ?? "").slice(0, 10).localeCompare(String(b.check_in ?? "").slice(0, 10));
      if (dateCmp !== 0) return dateCmp;
      return String(a.external_ref ?? a.booking_reference ?? "").localeCompare(
        String(b.external_ref ?? b.booking_reference ?? ""),
      );
    });

  const candidates: BulkMobileRequestCandidate<T>[] = eligible.map((booking) => {
    const externalRef = String(booking.external_ref ?? "").trim();
    const missingExternalRef = !externalRef;
    const hasPhone = hasValidGuestPhone(booking.phone);
    const priorSentAt = priorSentByBookingId.get(booking.id) ?? null;
    const selectable = !missingExternalRef;
    const recommended = selectable && !hasPhone && !priorSentAt;
    return {
      booking,
      externalRef,
      missingExternalRef,
      hasPhone,
      priorSentAt,
      recommended,
      selectable,
    };
  });

  const recommendedIds = candidates.filter((c) => c.recommended).map((c) => c.booking.id);
  return { candidates, recommendedIds };
}

function foldBase64(b64: string, lineLength = 76): string {
  const lines: string[] = [];
  for (let i = 0; i < b64.length; i += lineLength) {
    lines.push(b64.slice(i, i + lineLength));
  }
  return lines.join("\r\n");
}

function toBase64Url(input: string): string {
  return Buffer.from(input, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

export function buildMimeMessage(opts: {
  from: string;
  to: string;
  cc?: string[];
  subject: string;
  text: string;
  html: string;
  attachment?: {
    filename: string;
    contentType: string;
    bytes: Uint8Array;
  };
}): { rawMime: string; rawBase64Url: string } {
  const from = sanitizeHeaderValue(opts.from);
  const to = sanitizeHeaderValue(opts.to);
  const ccList = (opts.cc ?? []).map(sanitizeHeaderValue).filter(Boolean);
  const subject = sanitizeHeaderValue(opts.subject);
  const altBoundary = `alt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

  const altParts = [
    `--${altBoundary}`,
    `Content-Type: text/plain; charset="UTF-8"`,
    `Content-Transfer-Encoding: 7bit`,
    ``,
    opts.text.replace(/\r?\n/g, "\r\n"),
    ``,
    `--${altBoundary}`,
    `Content-Type: text/html; charset="UTF-8"`,
    `Content-Transfer-Encoding: 7bit`,
    ``,
    opts.html.replace(/\r?\n/g, "\r\n"),
    ``,
    `--${altBoundary}--`,
  ];

  const baseHeaders = [
    `From: ${from}`,
    `To: ${to}`,
    ...(ccList.length > 0 ? [`Cc: ${ccList.join(", ")}`] : []),
    `Subject: ${subject}`,
    `MIME-Version: 1.0`,
  ];

  if (!opts.attachment) {
    const headers = [
      ...baseHeaders,
      `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
    ];
    const rawMime = `${headers.join("\r\n")}\r\n\r\n${altParts.join("\r\n")}`;
    return { rawMime, rawBase64Url: toBase64Url(rawMime) };
  }

  const filename = sanitizeAttachmentFilename(opts.attachment.filename);
  const contentType = sanitizeHeaderValue(opts.attachment.contentType || "application/octet-stream");
  const mixedBoundary = `mixed_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const attachmentB64 = foldBase64(Buffer.from(opts.attachment.bytes).toString("base64"));

  const headers = [
    ...baseHeaders,
    `Content-Type: multipart/mixed; boundary="${mixedBoundary}"`,
  ];

  const parts = [
    `--${mixedBoundary}`,
    `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
    ``,
    ...altParts,
    ``,
    `--${mixedBoundary}`,
    `Content-Type: ${contentType}; name="${filename}"`,
    `Content-Disposition: attachment; filename="${filename}"`,
    `Content-Transfer-Encoding: base64`,
    ``,
    attachmentB64,
    ``,
    `--${mixedBoundary}--`,
  ];

  const rawMime = `${headers.join("\r\n")}\r\n\r\n${parts.join("\r\n")}`;
  return {
    rawMime,
    rawBase64Url: toBase64Url(rawMime),
  };
}

export function buildMimeMessageWithAttachment(opts: {
  from: string;
  to: string;
  cc?: string[];
  subject: string;
  text: string;
  html: string;
  attachment: {
    filename: string;
    contentType: string;
    bytes: Uint8Array;
  };
}): { rawMime: string; rawBase64Url: string } {
  return buildMimeMessage(opts);
}
