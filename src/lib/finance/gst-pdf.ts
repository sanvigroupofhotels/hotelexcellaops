import { jsPDF } from "jspdf";
import { invoiceMoney } from "@/lib/invoice-document";
import { buildGstr3BSummaryRows } from "@/lib/finance/exports";
import type { GstPeriodSummary } from "@/lib/finance/types";

const W = 595.28;
const M = 36;
const inr = (n: number) => `INR ${invoiceMoney(n)}`;
const clean = (s: string) =>
  s
    .replace(/₹/g, "INR ")
    .replace(/[–—→]/g, "-")
    .replace(/×/g, "x")
    .replace(/−/g, "-")
    .replace(/[^\x20-\x7e\n]/g, " ");

export function renderGstr3BSummaryPdf(summary: GstPeriodSummary): jsPDF {
  const doc = new jsPDF({ unit: "pt", format: "a4", compress: true });
  const entityName = summary.property.legalName || summary.property.propertyName;
  doc.setProperties({
    title: `GSTR-3B Summary ${summary.periodMonth} - ${summary.property.propertyName}`,
    subject: "Monthly GSTR-3B & GSTR-1 Tax Summary",
    author: entityName,
  });

  const ink: [number, number, number] = [30, 32, 36];
  const muted: [number, number, number] = [100, 105, 115];
  const rule: [number, number, number] = [215, 218, 224];

  const write = (
    text: string,
    x: number,
    y: number,
    size = 9,
    bold = false,
    align: "left" | "right" = "left",
    color = ink,
  ) => {
    doc.setTextColor(...color).setFont("helvetica", bold ? "bold" : "normal").setFontSize(size);
    doc.text(clean(text), x, y, { align });
  };

  let y = 44;
  write(entityName, M, y, 15, true);
  write("GSTR-3B & TAX SUMMARY", W - M, y, 13, true, "right");
  y += 16;
  write(
    `Property: ${summary.property.propertyName}  |  GSTIN: ${summary.property.gstin || "Not configured"}  |  PoS: ${summary.property.stateCode || "37"}`,
    M,
    y,
    9,
    false,
    "left",
    muted,
  );
  y += 14;
  write(
    `Period: ${summary.periodMonth} (${summary.periodStart} to ${summary.periodEnd})  |  Status: ${summary.status.toUpperCase()}  |  Basis: ${summary.recognitionBasis}`,
    M,
    y,
    9,
    false,
    "left",
    muted,
  );
  y += 14;
  doc.setDrawColor(...rule).setLineWidth(0.7).line(M, y, W - M, y);
  y += 22;

  // Table header
  write("Table", M, y, 8.5, true, "left", muted);
  write("Particulars", M + 52, y, 8.5, true, "left", muted);
  write("Taxable", 335, y, 8.5, true, "right", muted);
  write("CGST", 395, y, 8.5, true, "right", muted);
  write("SGST", 455, y, 8.5, true, "right", muted);
  write("IGST", 505, y, 8.5, true, "right", muted);
  write("Total", W - M, y, 8.5, true, "right", muted);
  y += 8;
  doc.setDrawColor(...rule).line(M, y, W - M, y);
  y += 16;

  const rows = buildGstr3BSummaryRows(summary);
  for (const r of rows) {
    const isHighlight = r.Table === "Payable" || r.Table === "Net";
    write(r.Table, M, y, 8.5, isHighlight);
    write(r.Particulars, M + 52, y, 8.5, isHighlight);
    write(r["Taxable Value"] ? inr(r["Taxable Value"]) : "-", 335, y, 8.5, isHighlight, "right");
    write(r.CGST ? inr(r.CGST) : "-", 395, y, 8.5, isHighlight, "right");
    write(r.SGST ? inr(r.SGST) : "-", 455, y, 8.5, isHighlight, "right");
    write(r.IGST ? inr(r.IGST) : "-", 505, y, 8.5, isHighlight, "right");
    write(inr(r.Total), W - M, y, 8.5, isHighlight, "right");
    y += 18;
  }

  y += 8;
  doc.setDrawColor(...rule).line(M, y, W - M, y);
  y += 20;

  // SAC summary block
  write("HSN / SAC Summary (Table 12)", M, y, 10, true);
  y += 16;
  if (summary.sacSummary.length === 0) {
    write("No finalized Tax Invoices in this period.", M, y, 8.5, false, "left", muted);
    y += 14;
  } else {
    for (const sac of summary.sacSummary) {
      write(`${sac.sacCode} - ${sac.description} (${sac.taxRatePercent}%)`, M, y, 8.5);
      write(
        `Taxable ${inr(sac.taxableValue)} | Tax ${inr(sac.cgst + sac.sgst + sac.igst)}`,
        W - M,
        y,
        8.5,
        false,
        "right",
      );
      y += 15;
    }
  }

  y += 10;
  write(
    `Finalized Invoices: ${summary.finalizedBookingCount} (B2B: ${summary.b2bInvoices.length})  |  Credit Notes: ${summary.creditNotes.length}  |  Input Bills (ITC): ${summary.inputItcEligibleCount}/${summary.inputExpensesCount}`,
    M,
    y,
    8.5,
    false,
    "left",
    muted,
  );
  return doc;
}

export function downloadGstr3BSummaryPdf(summary: GstPeriodSummary): void {
  const doc = renderGstr3BSummaryPdf(summary);
  doc.save(`GSTR-3B-${summary.property.propertyId}-${summary.periodMonth}.pdf`);
}
