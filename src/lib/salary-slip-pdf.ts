import { jsPDF } from "jspdf";
import type { ComputedSalaryV2 } from "@/lib/payroll-engine";
import type { SalaryPaymentRow, StaffHrRow } from "@/lib/staff-hr-api";

export interface SlipBrandingInfo {
  name: string;
  legal_name?: string | null;
  address?: string | null;
  phone?: string | null;
  email?: string | null;
  logo_url?: string | null;
}

const clean = (s: string) =>
  String(s ?? "")
    .replace(/₹/g, "INR ")
    .replace(/[–—→]/g, "-")
    .replace(/×/g, "x")
    .replace(/−/g, "-")
    .replace(/[^\x20-\x7e\xb7\n]/g, " ");

const inr = (n: number) =>
  `INR ${(Number(n) || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

const inrUnicode = (n: number) =>
  `₹${(Number(n) || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

function maskBank(acc?: string | null): string {
  const s = (acc ?? "").trim();
  if (!s) return "-";
  if (s.length <= 4) return s;
  return `XXXX${s.slice(-4)}`;
}

export function renderSalarySlipPdf(opts: {
  computed: ComputedSalaryV2;
  staff?: Partial<StaffHrRow> | null;
  payment?: Partial<SalaryPaymentRow> | null;
  month: string;
  periodFrom: string;
  periodTo: string;
  branding: SlipBrandingInfo;
}): jsPDF {
  const { computed: r, staff, payment, month, periodFrom, periodTo, branding } = opts;
  const doc = new jsPDF({ unit: "pt", format: "a4", compress: true });
  const W = 595.28;
  const M = 36;
  const ink: [number, number, number] = [34, 34, 34];
  const muted: [number, number, number] = [105, 105, 105];
  const accent: [number, number, number] = [180, 138, 58];
  const band: [number, number, number] = [245, 242, 234];

  doc.setProperties({
    title: `Salary Slip - ${r.name} (${month})`,
    author: branding.legal_name || branding.name,
  });

  // Logo if present
  if (branding.logo_url?.startsWith("data:image/")) {
    try {
      const props = doc.getImageProperties(branding.logo_url);
      const factor = Math.min(72 / props.width, 44 / props.height);
      doc.addImage(branding.logo_url, props.fileType, M, 32, props.width * factor, props.height * factor);
    } catch { /* ignore invalid image */ }
  }

  const hx = branding.logo_url?.startsWith("data:image/") ? M + 84 : M;
  doc.setTextColor(...ink).setFont("helvetica", "bold").setFontSize(15);
  doc.text(clean(branding.legal_name || branding.name || "Hotel Excella"), hx, 46);
  doc.setFont("helvetica", "normal").setFontSize(8.5).setTextColor(...muted);
  if (branding.address) doc.text(clean(branding.address), hx, 60);
  const contactLine = [branding.phone && `Ph: ${branding.phone}`, branding.email].filter(Boolean).join("  |  ");
  if (contactLine) doc.text(clean(contactLine), hx, 72);

  doc.setTextColor(...accent).setFont("helvetica", "bold").setFontSize(16);
  doc.text("PAYSLIP", W - M, 46, { align: "right" });
  doc.setTextColor(...muted).setFont("helvetica", "normal").setFontSize(9);
  doc.text(clean(`Month: ${month}`), W - M, 60, { align: "right" });
  doc.text(clean(`Period: ${periodFrom} to ${periodTo}`), W - M, 72, { align: "right" });

  let y = 92;
  doc.setDrawColor(...accent).setLineWidth(1.2);
  doc.line(M, y, W - M, y);
  y += 18;

  // Employee Details Box
  doc.setFillColor(...band).setDrawColor(220, 220, 220).setLineWidth(0.5);
  doc.rect(M, y, W - M * 2, 74, "FD");
  doc.setTextColor(...ink).setFont("helvetica", "bold").setFontSize(10);
  doc.text(clean(r.name), M + 12, y + 18);
  doc.setFont("helvetica", "normal").setFontSize(8.5).setTextColor(...muted);
  doc.text(clean(`Emp Code: ${staff?.employee_code || "-"}   |   Designation: ${staff?.designation || "-"}`), M + 12, y + 34);
  doc.text(clean(`Department: ${staff?.department || "-"}   |   Pay Basis: ${r.pay_type.toUpperCase()}`), M + 12, y + 48);
  doc.text(clean(`Bank A/C: ${maskBank(staff?.bank_account_number)}   |   UPI: ${staff?.upi_id || "-"}`), M + 12, y + 62);

  doc.setTextColor(...ink).setFont("helvetica", "bold").setFontSize(9);
  doc.text(clean(`Status: ${payment?.status || "Pending"}`), W - M - 12, y + 18, { align: "right" });
  doc.setFont("helvetica", "normal").setFontSize(8.5).setTextColor(...muted);
  doc.text(clean(`Present: ${r.present_days}  |  Half: ${r.halfday_count}  |  Absent: ${r.absent_days}`), W - M - 12, y + 34, { align: "right" });
  doc.text(clean(`Paid Leave: ${r.paid_leave_days}  |  Week Off: ${r.week_off_days}  |  OT Hrs: ${r.overtime_hours}`), W - M - 12, y + 48, { align: "right" });
  doc.text(clean(`Payment Mode: ${payment?.payment_mode || "-"}`), W - M - 12, y + 62, { align: "right" });

  y += 94;

  // Earnings & Deductions side-by-side table
  const halfW = (W - M * 2 - 12) / 2;
  const rx = M + halfW + 12;

  const drawTableHeader = (x: number, title: string) => {
    doc.setFillColor(...band).setDrawColor(210, 210, 210);
    doc.rect(x, y, halfW, 22, "FD");
    doc.setTextColor(...ink).setFont("helvetica", "bold").setFontSize(9);
    doc.text(title, x + 8, y + 14);
    doc.text("Amount", x + halfW - 8, y + 14, { align: "right" });
  };
  drawTableHeader(M, "EARNINGS");
  drawTableHeader(rx, "DEDUCTIONS");
  y += 22;

  const earnings: Array<[string, number]> = [
    ["Basic / Base Pay", r.basic_component > 0 && r.pay_type === "monthly" ? r.basic_component : r.base_pay],
    ...(r.hra_component > 0 ? [["HRA", r.hra_component] as [string, number]] : []),
    ...(r.allowance_component > 0 ? [["Other Allowances", r.allowance_component] as [string, number]] : []),
    ...(r.overtime_pay > 0 ? [[`Overtime (${r.overtime_hours} hrs)`, r.overtime_pay] as [string, number]] : []),
    ...(r.bonus > 0 ? [["Bonus", r.bonus] as [string, number]] : []),
    ...(r.incentives > 0 ? [["Incentives", r.incentives] as [string, number]] : []),
  ];

  const deductions: Array<[string, number]> = [
    ...(r.absent_deduction > 0 ? [[`Absent (${r.absent_days + r.lwp_days}d)`, r.absent_deduction] as [string, number]] : []),
    ...(r.halfday_deduction > 0 ? [[`Half-Day (${r.halfday_count})`, r.halfday_deduction] as [string, number]] : []),
    ...(r.late_fine_deduction > 0 ? [["Late Fines", r.late_fine_deduction] as [string, number]] : []),
    ...(r.pf_deduction > 0 ? [["Provident Fund (PF)", r.pf_deduction] as [string, number]] : []),
    ...(r.esi_deduction > 0 ? [["ESI", r.esi_deduction] as [string, number]] : []),
    ...(r.pt_deduction > 0 ? [["Professional Tax (PT)", r.pt_deduction] as [string, number]] : []),
    ...(r.tds_deduction > 0 ? [["TDS", r.tds_deduction] as [string, number]] : []),
    ...(r.advance_recovery > 0 ? [["Advance Recovery", r.advance_recovery] as [string, number]] : []),
    ...(r.other_deductions > 0 ? [["Other Deductions", r.other_deductions] as [string, number]] : []),
  ];
  if (deductions.length === 0) deductions.push(["No Deductions", 0]);

  const rowsCount = Math.max(earnings.length, deductions.length);
  doc.setFont("helvetica", "normal").setFontSize(8.5);
  for (let i = 0; i < rowsCount; i++) {
    const rowY = y + i * 20;
    doc.setDrawColor(235, 235, 235);
    doc.rect(M, rowY, halfW, 20);
    doc.rect(rx, rowY, halfW, 20);
    const eItem = earnings[i];
    if (eItem) {
      doc.setTextColor(...ink).text(clean(eItem[0]), M + 8, rowY + 13);
      doc.text(inr(eItem[1]), M + halfW - 8, rowY + 13, { align: "right" });
    }
    const dItem = deductions[i];
    if (dItem) {
      doc.setTextColor(...ink).text(clean(dItem[0]), rx + 8, rowY + 13);
      doc.text(inr(dItem[1]), rx + halfW - 8, rowY + 13, { align: "right" });
    }
  }
  y += rowsCount * 20;

  // Totals row
  doc.setFillColor(...band).setDrawColor(210, 210, 210);
  doc.rect(M, y, halfW, 24, "FD");
  doc.rect(rx, y, halfW, 24, "FD");
  doc.setFont("helvetica", "bold").setFontSize(9).setTextColor(...ink);
  doc.text("Total Gross Earnings", M + 8, y + 15);
  doc.text(inr(r.gross), M + halfW - 8, y + 15, { align: "right" });
  doc.text("Total Deductions", rx + 8, y + 15);
  doc.text(inr(r.total_deductions), rx + halfW - 8, y + 15, { align: "right" });
  y += 38;

  // Net Payable Banner
  doc.setFillColor(34, 34, 34);
  doc.rect(M, y, W - M * 2, 44, "F");
  doc.setTextColor(238, 212, 138).setFont("helvetica", "bold").setFontSize(11);
  doc.text("NET PAYABLE SALARY", M + 14, y + 20);
  doc.setFontSize(14).text(inr(r.net), W - M - 14, y + 20, { align: "right" });
  doc.setTextColor(210, 210, 210).setFont("helvetica", "normal").setFontSize(8.5);
  const paidVal = Number(payment?.paid_amount ?? 0);
  doc.text(clean(`Paid: ${inr(paidVal)}   |   Balance Due: ${inr(Math.max(0, r.net - paidVal))}`), M + 14, y + 35);
  if (r.unrecovered_advance_total > 0) {
    doc.text(clean(`Remaining Advance Balance: ${inr(Math.max(0, r.unrecovered_advance_total - r.advance_recovery))}`), W - M - 14, y + 35, { align: "right" });
  }

  y += 72;
  doc.setTextColor(...muted).setFontSize(8);
  doc.text("This is a system-generated salary slip from HEOS.", M, y);
  doc.text(`Generated on ${new Date().toLocaleDateString("en-IN")}`, W - M, y, { align: "right" });

  return doc;
}

export function downloadSalarySlipPdf(opts: Parameters<typeof renderSalarySlipPdf>[0]): void {
  const doc = renderSalarySlipPdf(opts);
  const safeName = opts.computed.name.replace(/[^A-Za-z0-9_-]+/g, "_");
  doc.save(`Payslip_${safeName}_${opts.month}.pdf`);
}

export function buildWhatsAppSalaryMessage(opts: {
  computed: ComputedSalaryV2;
  payment?: Partial<SalaryPaymentRow> | null;
  month: string;
  hotelName: string;
}): string {
  const { computed: r, payment, month, hotelName } = opts;
  const paid = Number(payment?.paid_amount ?? 0);
  return [
    `*${hotelName}* — Salary Slip (${month})`,
    `Employee: *${r.name}*`,
    `Attendance: P ${r.present_days} · H ${r.halfday_count} · A ${r.absent_days} · Paid Leave ${r.paid_leave_days} · Week Off ${r.week_off_days}`,
    ...(r.overtime_hours > 0 ? [`Overtime: ${r.overtime_hours} hrs (+${inrUnicode(r.overtime_pay)})`] : []),
    `Gross Earnings: ${inrUnicode(r.gross)}`,
    `Total Deductions: -${inrUnicode(r.total_deductions)}`,
    `*Net Salary: ${inrUnicode(r.net)}*`,
    `Paid: ${inrUnicode(paid)} (${payment?.status || "Pending"}${payment?.payment_mode ? ` via ${payment.payment_mode}` : ""})`,
  ].join("\n");
}

export async function shareSalarySlipWhatsApp(opts: {
  computed: ComputedSalaryV2;
  staff?: Partial<StaffHrRow> | null;
  payment?: Partial<SalaryPaymentRow> | null;
  month: string;
  periodFrom: string;
  periodTo: string;
  branding: SlipBrandingInfo;
}): Promise<"shared_file" | "opened_whatsapp"> {
  const doc = renderSalarySlipPdf(opts);
  const msg = buildWhatsAppSalaryMessage({
    computed: opts.computed,
    payment: opts.payment,
    month: opts.month,
    hotelName: opts.branding.name,
  });
  const safeName = opts.computed.name.replace(/[^A-Za-z0-9_-]+/g, "_");
  const filename = `Payslip_${safeName}_${opts.month}.pdf`;

  const nav = typeof navigator !== "undefined" ? (navigator as any) : null;
  if (nav?.share && nav?.canShare) {
    try {
      const blob = doc.output("blob");
      const file = new File([blob], filename, { type: "application/pdf" });
      if (nav.canShare({ files: [file] })) {
        await nav.share({ files: [file], title: `${opts.branding.name} · Payslip ${opts.month}`, text: msg });
        return "shared_file";
      }
    } catch (e: any) {
      if (e?.name === "AbortError") return "shared_file";
    }
  }

  const rawPhone = (opts.staff?.mobile ?? "").replace(/\D/g, "");
  const phone = rawPhone.length === 10 ? `91${rawPhone}` : rawPhone;
  const url = phone
    ? `https://wa.me/${phone}?text=${encodeURIComponent(msg)}`
    : `https://wa.me/?text=${encodeURIComponent(msg)}`;
  window.open(url, "_blank", "noopener");
  return "opened_whatsapp";
}

export function downloadWageRegisterPdf(opts: {
  month: string;
  hotelName: string;
  rows: ComputedSalaryV2[];
  paymentsByStaffId: Map<string, SalaryPaymentRow>;
}): void {
  const { month, hotelName, rows, paymentsByStaffId } = opts;
  const doc = new jsPDF({ unit: "pt", format: "a4", orientation: "landscape", compress: true });
  const M = 28;
  doc.setFont("helvetica", "bold").setFontSize(13).text(clean(`${hotelName} - Wage Register (${month})`), M, 34);
  doc.setFont("helvetica", "normal").setFontSize(8).text(clean(`Generated ${new Date().toLocaleDateString("en-IN")}`), M, 48);

  const headers = ["Employee", "Type", "P/H/A/L/WO", "Base", "OT", "Gross", "Abs/Late", "PF/ESI/PT/TDS", "Adv Rec", "Net", "Paid", "Status"];
  const xs = [M, M + 115, M + 160, M + 245, M + 305, M + 355, M + 415, M + 475, M + 570, M + 630, M + 690, M + 745];

  let y = 66;
  doc.setFillColor(240, 236, 224).rect(M, y, 786, 20, "F");
  doc.setFont("helvetica", "bold").setFontSize(7.5);
  headers.forEach((h, i) => doc.text(h, xs[i] + 3, y + 13));
  y += 22;

  doc.setFont("helvetica", "normal").setFontSize(7.5);
  for (const r of rows) {
    if (y > 545) {
      doc.addPage();
      y = 36;
    }
    const p = paymentsByStaffId.get(r.staff_id);
    const statDed = r.pf_deduction + r.esi_deduction + r.pt_deduction + r.tds_deduction;
    const attDed = r.absent_deduction + r.halfday_deduction + r.late_fine_deduction;
    const cells = [
      r.name.slice(0, 20),
      r.pay_type.slice(0, 3).toUpperCase(),
      `${r.present_days}/${r.halfday_count}/${r.absent_days}/${r.paid_leave_days}/${r.week_off_days}`,
      String(Math.round(r.base_pay)),
      String(Math.round(r.overtime_pay)),
      String(Math.round(r.gross)),
      String(Math.round(attDed)),
      String(Math.round(statDed)),
      String(Math.round(r.advance_recovery)),
      String(Math.round(r.net)),
      String(Math.round(p?.paid_amount ?? 0)),
      p?.status ?? "Pending",
    ];
    cells.forEach((c, i) => doc.text(clean(c), xs[i] + 3, y + 11));
    doc.setDrawColor(235, 235, 235).line(M, y + 15, M + 786, y + 15);
    y += 17;
  }

  doc.save(`Wage_Register_${month}.pdf`);
}

export function downloadMusterRollPdf(opts: {
  month: string;
  hotelName: string;
  days: number[];
  staffNames: Array<{ id: string; name: string }>;
  cellMap: Map<string, string>;
}): void {
  const { month, hotelName, days, staffNames, cellMap } = opts;
  const doc = new jsPDF({ unit: "pt", format: "a4", orientation: "landscape", compress: true });
  const M = 24;
  doc.setFont("helvetica", "bold").setFontSize(12).text(clean(`${hotelName} - Attendance Muster Roll (${month})`), M, 30);
  let y = 48;
  const nameW = 110;
  const dayW = (794 - nameW - 45) / days.length;

  doc.setFillColor(240, 236, 224).rect(M, y, 794, 16, "F");
  doc.setFont("helvetica", "bold").setFontSize(6.5);
  doc.text("Employee", M + 3, y + 11);
  days.forEach((d, idx) => doc.text(String(d), M + nameW + idx * dayW + 3, y + 11));
  doc.text("P", M + 794 - 36, y + 11);
  y += 18;

  doc.setFont("helvetica", "normal").setFontSize(6.5);
  for (const s of staffNames) {
    if (y > 555) {
      doc.addPage();
      y = 30;
    }
    doc.text(clean(s.name.slice(0, 19)), M + 3, y + 10);
    let pCount = 0;
    days.forEach((d, idx) => {
      const dstr = `${month}-${String(d).padStart(2, "0")}`;
      const g = cellMap.get(`${s.id}|${dstr}`) || "-";
      if (g === "P") pCount++;
      doc.text(g, M + nameW + idx * dayW + 3, y + 10);
    });
    doc.text(String(pCount), M + 794 - 36, y + 10);
    doc.setDrawColor(238, 238, 238).line(M, y + 13, M + 794, y + 13);
    y += 14;
  }

  doc.save(`Muster_Roll_${month}.pdf`);
}
