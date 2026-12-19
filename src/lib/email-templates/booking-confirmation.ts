function esc(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function inr(n: number): string {
  return `₹${Math.round(Number(n) || 0).toLocaleString("en-IN")}`;
}

export interface BookingConfirmationEmailData {
  hotelName: string;
  hotelAddress: string;
  receptionPhone: string;
  guestName: string;
  bookingReference: string;
  roomCategory: string;
  checkIn: string;
  checkOut: string;
  nights: number;
  guestSummary: string;
  totalAmount: number;
  advancePaid: number;
  balanceDue: number;
  portalUrl?: string | null;
}

export function renderBookingConfirmationEmail(d: BookingConfirmationEmailData): {
  subject: string;
  html: string;
  text: string;
} {
  const subject = `Booking Confirmation · ${d.bookingReference} — ${d.hotelName}`;
  const portalCta = d.portalUrl
    ? `<div style="margin:24px 0;text-align:center;">
         <a href="${esc(d.portalUrl)}" style="display:inline-block;background:#D4AF37;color:#121212;text-decoration:none;font-weight:700;padding:12px 24px;border-radius:8px;font-size:14px;">Open Guest Portal</a>
       </div>`
    : "";

  const html = `<!doctype html>
<html>
<body style="margin:0;padding:0;background:#f5f3ee;font-family:Inter,Arial,sans-serif;color:#1c1917;">
  <div style="max-width:600px;margin:24px auto;background:#ffffff;border:1px solid #e5dcc8;border-radius:12px;overflow:hidden;">
    <div style="background:#121212;padding:22px 24px;border-bottom:3px solid #D4AF37;">
      <div style="color:#D4AF37;font-size:12px;letter-spacing:2px;text-transform:uppercase;font-weight:700;">${esc(d.hotelName)}</div>
      <h1 style="margin:6px 0 0;color:#ffffff;font-size:20px;font-weight:600;">Reservation Confirmed</h1>
    </div>
    <div style="padding:24px;font-size:14px;line-height:1.6;">
      <p style="margin-top:0;">Dear <strong>${esc(d.guestName)}</strong>,</p>
      <p>Thank you for choosing <strong>${esc(d.hotelName)}</strong>. Your reservation details are below:</p>
      <table style="width:100%;border-collapse:collapse;margin:16px 0;background:#faf8f4;border:1px solid #e8e1d1;border-radius:8px;">
        <tr><td style="padding:10px 14px;color:#6b655c;">Booking Reference</td><td style="padding:10px 14px;font-weight:700;text-align:right;color:#121212;">${esc(d.bookingReference)}</td></tr>
        <tr><td style="padding:10px 14px;color:#6b655c;border-top:1px solid #eee7d8;">Room Category</td><td style="padding:10px 14px;text-align:right;border-top:1px solid #eee7d8;">${esc(d.roomCategory)}</td></tr>
        <tr><td style="padding:10px 14px;color:#6b655c;border-top:1px solid #eee7d8;">Check-in</td><td style="padding:10px 14px;text-align:right;border-top:1px solid #eee7d8;">${esc(d.checkIn)}</td></tr>
        <tr><td style="padding:10px 14px;color:#6b655c;border-top:1px solid #eee7d8;">Check-out</td><td style="padding:10px 14px;text-align:right;border-top:1px solid #eee7d8;">${esc(d.checkOut)} (${d.nights} night${d.nights === 1 ? "" : "s"})</td></tr>
        <tr><td style="padding:10px 14px;color:#6b655c;border-top:1px solid #eee7d8;">Guests</td><td style="padding:10px 14px;text-align:right;border-top:1px solid #eee7d8;">${esc(d.guestSummary)}</td></tr>
        <tr><td style="padding:10px 14px;color:#6b655c;border-top:1px solid #eee7d8;">Total Tariff (incl. taxes)</td><td style="padding:10px 14px;font-weight:700;text-align:right;border-top:1px solid #eee7d8;">${inr(d.totalAmount)}</td></tr>
        <tr><td style="padding:10px 14px;color:#6b655c;border-top:1px solid #eee7d8;">Advance Paid</td><td style="padding:10px 14px;text-align:right;border-top:1px solid #eee7d8;">${inr(d.advancePaid)}</td></tr>
        <tr><td style="padding:10px 14px;color:#121212;font-weight:700;border-top:1px solid #d4af37;">Balance Due</td><td style="padding:10px 14px;font-weight:700;text-align:right;color:#8a6b12;border-top:1px solid #d4af37;">${inr(Math.max(0, d.balanceDue))}</td></tr>
      </table>
      ${portalCta}
      <p style="font-size:12px;color:#6b655c;margin-bottom:0;">
        <strong>${esc(d.hotelName)}</strong><br/>
        ${esc(d.hotelAddress)}<br/>
        Reception: ${esc(d.receptionPhone)}
      </p>
    </div>
  </div>
</body>
</html>`;

  const text = `Reservation Confirmed — ${d.hotelName}
Booking Reference: ${d.bookingReference}
Guest: ${d.guestName}
Room: ${d.roomCategory}
Check-in: ${d.checkIn} | Check-out: ${d.checkOut} (${d.nights} nights)
Total: ${inr(d.totalAmount)} | Advance: ${inr(d.advancePaid)} | Balance: ${inr(Math.max(0, d.balanceDue))}
${d.portalUrl ? `Guest Portal: ${d.portalUrl}\n` : ""}Reception: ${d.receptionPhone}`;

  return { subject, html, text };
}
