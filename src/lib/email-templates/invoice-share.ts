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

export interface InvoiceShareEmailData {
  hotelName: string;
  invoiceTitle: string;
  invoiceNumber: string;
  bookingReference: string;
  guestName: string;
  checkIn: string;
  checkOut: string;
  subtotal: number;
  taxes: number;
  grandTotal: number;
  paidAmount: number;
  balanceDue: number;
  portalUrl?: string | null;
}

export function renderInvoiceShareEmail(d: InvoiceShareEmailData): {
  subject: string;
  html: string;
  text: string;
} {
  const subject = `${d.invoiceTitle} ${d.invoiceNumber} · ${d.bookingReference} — ${d.hotelName}`;
  const html = `<!doctype html>
<html>
<body style="margin:0;padding:0;background:#f5f3ee;font-family:Inter,Arial,sans-serif;color:#1c1917;">
  <div style="max-width:600px;margin:24px auto;background:#ffffff;border:1px solid #e5dcc8;border-radius:12px;overflow:hidden;">
    <div style="background:#121212;padding:22px 24px;border-bottom:3px solid #D4AF37;">
      <div style="color:#D4AF37;font-size:12px;letter-spacing:2px;text-transform:uppercase;font-weight:700;">${esc(d.hotelName)}</div>
      <h1 style="margin:6px 0 0;color:#ffffff;font-size:20px;font-weight:600;">${esc(d.invoiceTitle)} · ${esc(d.invoiceNumber)}</h1>
    </div>
    <div style="padding:24px;font-size:14px;line-height:1.6;">
      <p style="margin-top:0;">Dear <strong>${esc(d.guestName)}</strong>,</p>
      <p>Please find your stay folio summary for booking <strong>${esc(d.bookingReference)}</strong> (${esc(d.checkIn)} → ${esc(d.checkOut)}):</p>
      <table style="width:100%;border-collapse:collapse;margin:16px 0;background:#faf8f4;border:1px solid #e8e1d1;border-radius:8px;">
        <tr><td style="padding:10px 14px;color:#6b655c;">Taxable Subtotal</td><td style="padding:10px 14px;text-align:right;">${inr(d.subtotal)}</td></tr>
        <tr><td style="padding:10px 14px;color:#6b655c;border-top:1px solid #eee7d8;">GST / Taxes</td><td style="padding:10px 14px;text-align:right;border-top:1px solid #eee7d8;">${inr(d.taxes)}</td></tr>
        <tr><td style="padding:10px 14px;font-weight:700;border-top:1px solid #eee7d8;">Grand Total</td><td style="padding:10px 14px;font-weight:700;text-align:right;border-top:1px solid #eee7d8;">${inr(d.grandTotal)}</td></tr>
        <tr><td style="padding:10px 14px;color:#6b655c;border-top:1px solid #eee7d8;">Amount Paid</td><td style="padding:10px 14px;text-align:right;border-top:1px solid #eee7d8;">${inr(d.paidAmount)}</td></tr>
        <tr><td style="padding:10px 14px;font-weight:700;border-top:1px solid #d4af37;">Balance Due</td><td style="padding:10px 14px;font-weight:700;text-align:right;color:#8a6b12;border-top:1px solid #d4af37;">${inr(Math.max(0, d.balanceDue))}</td></tr>
      </table>
      ${
        d.portalUrl
          ? `<div style="margin:24px 0;text-align:center;">
               <a href="${esc(d.portalUrl)}" style="display:inline-block;background:#D4AF37;color:#121212;text-decoration:none;font-weight:700;padding:12px 24px;border-radius:8px;font-size:14px;">View &amp; Download Invoice</a>
             </div>`
          : ""
      }
      <p style="font-size:12px;color:#6b655c;margin-bottom:0;">Thank you for staying with ${esc(d.hotelName)}.</p>
    </div>
  </div>
</body>
</html>`;

  const text = `${d.invoiceTitle} ${d.invoiceNumber} — ${d.hotelName}
Booking: ${d.bookingReference} | Guest: ${d.guestName}
Subtotal: ${inr(d.subtotal)} | Taxes: ${inr(d.taxes)} | Grand Total: ${inr(d.grandTotal)}
Paid: ${inr(d.paidAmount)} | Balance Due: ${inr(Math.max(0, d.balanceDue))}`;

  return { subject, html, text };
}
