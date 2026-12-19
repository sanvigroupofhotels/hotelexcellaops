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

export interface NightAuditSummaryEmailData {
  hotelName: string;
  businessDate: string;
  occupancyPct: number;
  occupiedRooms: number;
  totalRooms: number;
  totalRevenue: number;
  cashCollected: number;
  upiCollected: number;
  pendingDues: number;
  openUrgentTickets: number;
}

export function renderNightAuditSummaryEmail(d: NightAuditSummaryEmailData): {
  subject: string;
  html: string;
  text: string;
} {
  const subject = `Night Audit EOD Summary · ${d.businessDate} — ${d.hotelName}`;
  const html = `<!doctype html>
<html>
<body style="margin:0;padding:0;background:#f5f3ee;font-family:Inter,Arial,sans-serif;color:#1c1917;">
  <div style="max-width:600px;margin:24px auto;background:#ffffff;border:1px solid #e5dcc8;border-radius:12px;overflow:hidden;">
    <div style="background:#121212;padding:22px 24px;border-bottom:3px solid #D4AF37;">
      <div style="color:#D4AF37;font-size:12px;letter-spacing:2px;text-transform:uppercase;font-weight:700;">${esc(d.hotelName)}</div>
      <h1 style="margin:6px 0 0;color:#ffffff;font-size:20px;font-weight:600;">Night Audit Summary · ${esc(d.businessDate)}</h1>
    </div>
    <div style="padding:24px;font-size:14px;line-height:1.6;">
      <table style="width:100%;border-collapse:collapse;background:#faf8f4;border:1px solid #e8e1d1;border-radius:8px;">
        <tr><td style="padding:10px 14px;color:#6b655c;">Occupancy</td><td style="padding:10px 14px;font-weight:700;text-align:right;">${d.occupancyPct}% (${d.occupiedRooms}/${d.totalRooms} rooms)</td></tr>
        <tr><td style="padding:10px 14px;color:#6b655c;border-top:1px solid #eee7d8;">Total Revenue</td><td style="padding:10px 14px;font-weight:700;text-align:right;border-top:1px solid #eee7d8;">${inr(d.totalRevenue)}</td></tr>
        <tr><td style="padding:10px 14px;color:#6b655c;border-top:1px solid #eee7d8;">Cash Collected</td><td style="padding:10px 14px;text-align:right;border-top:1px solid #eee7d8;">${inr(d.cashCollected)}</td></tr>
        <tr><td style="padding:10px 14px;color:#6b655c;border-top:1px solid #eee7d8;">UPI Collected</td><td style="padding:10px 14px;text-align:right;border-top:1px solid #eee7d8;">${inr(d.upiCollected)}</td></tr>
        <tr><td style="padding:10px 14px;color:#6b655c;border-top:1px solid #eee7d8;">Pending Dues</td><td style="padding:10px 14px;text-align:right;border-top:1px solid #eee7d8;">${inr(d.pendingDues)}</td></tr>
        <tr><td style="padding:10px 14px;color:#6b655c;border-top:1px solid #eee7d8;">High-Priority Open Tickets</td><td style="padding:10px 14px;font-weight:700;text-align:right;border-top:1px solid #eee7d8;">${d.openUrgentTickets}</td></tr>
      </table>
    </div>
  </div>
</body>
</html>`;

  const text = `Night Audit EOD Summary (${d.businessDate}) — ${d.hotelName}
Occupancy: ${d.occupancyPct}% (${d.occupiedRooms}/${d.totalRooms})
Revenue: ${inr(d.totalRevenue)} | Cash: ${inr(d.cashCollected)} | UPI: ${inr(d.upiCollected)}
Pending Dues: ${inr(d.pendingDues)} | Open Urgent Tickets: ${d.openUrgentTickets}`;

  return { subject, html, text };
}
