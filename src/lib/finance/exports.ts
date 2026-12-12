import { roundMoney } from "@/lib/finance/expenses-core";
import type { FinanceExpenseRow, GstPeriodSummary, ItrPnlReport } from "@/lib/finance/types";

export interface Gstr1UnifiedExportRow {
  Section: string;
  "Invoice / Note No": string;
  Date: string;
  "Booking Ref": string;
  "Party / Company": string;
  "Customer GSTIN": string;
  "Place of Supply": string;
  "SAC Code": string;
  "Description": string;
  "Tax Rate (%)": number;
  "Taxable Value": number;
  CGST: number;
  SGST: number;
  IGST: number;
  Total: number;
}

export function buildGstr1B2BRows(summary: GstPeriodSummary) {
  return summary.b2bInvoices.map((inv) => ({
    "Invoice No": inv.invoiceNumber,
    "Invoice Date": inv.invoiceDate,
    "Booking Ref": inv.bookingReference,
    "Company / Guest": inv.companyName,
    "Guest Name": inv.customerName,
    "Customer GSTIN": inv.customerGstin,
    "Place of Supply": inv.placeOfSupplyCode,
    "Tax Rate (%)": inv.taxRatePercent,
    "Taxable Value": inv.taxableValue,
    CGST: inv.cgst,
    SGST: inv.sgst,
    IGST: inv.igst,
    "Invoice Total": inv.invoiceTotal,
  }));
}

export function buildGstr1B2CRows(summary: GstPeriodSummary) {
  return summary.b2cSummary.map((row) => ({
    "Place of Supply": row.placeOfSupplyCode,
    "Tax Rate (%)": row.taxRatePercent,
    "Stay Count": row.bookingCount,
    "Taxable Value": row.taxableValue,
    CGST: row.cgst,
    SGST: row.sgst,
    IGST: row.igst,
    Total: row.invoiceTotal,
  }));
}

export function buildGstr1CreditNoteRows(summary: GstPeriodSummary) {
  return summary.creditNotes.map((cn) => ({
    "Booking Ref": cn.bookingReference,
    "Guest Name": cn.guestName,
    "Customer GSTIN": cn.customerGstin ?? "",
    "Note Date": cn.noteDate,
    "Taxable Value": cn.taxableValue,
    CGST: cn.cgst,
    SGST: cn.sgst,
    IGST: cn.igst,
    "Refund Total": cn.refundTotal,
    Reason: cn.reason,
  }));
}

export function buildGstr1SacRows(summary: GstPeriodSummary) {
  return summary.sacSummary.map((sac) => {
    const rate = sac.taxRatePercent;
    const isInter = sac.igst > 0 && sac.cgst === 0 && sac.sgst === 0;
    const halfRate = roundMoney(rate / 2);
    return {
      "SAC Code": sac.sacCode,
      Description: sac.description,
      "Total Value": sac.totalValue,
      "Taxable Value": sac.taxableValue,
      "GST Rate (%)": rate,
      "CGST Rate (%)": isInter ? 0 : halfRate,
      "CGST (2.5%)": sac.cgst,
      "SGST Rate (%)": isInter ? 0 : halfRate,
      "SGST (2.5%)": sac.sgst,
      "IGST Rate (%)": isInter ? rate : 0,
      "IGST (5%)": sac.igst,
    };
  });
}

export function buildGstr1ExcelSheets(summary: GstPeriodSummary) {
  return [
    {
      name: "Table 4A - B2B",
      rows: buildGstr1B2BRows(summary),
      columns: [
        "Invoice No",
        "Invoice Date",
        "Booking Ref",
        "Company / Guest",
        "Guest Name",
        "Customer GSTIN",
        "Place of Supply",
        "Tax Rate (%)",
        "Taxable Value",
        "CGST",
        "SGST",
        "IGST",
        "Invoice Total",
      ],
    },
    {
      name: "Table 7 - B2CS",
      rows: buildGstr1B2CRows(summary),
      columns: [
        "Place of Supply",
        "Tax Rate (%)",
        "Stay Count",
        "Taxable Value",
        "CGST",
        "SGST",
        "IGST",
        "Total",
      ],
    },
    {
      name: "Table 9B - Credit Notes",
      rows: buildGstr1CreditNoteRows(summary),
      columns: [
        "Booking Ref",
        "Guest Name",
        "Customer GSTIN",
        "Note Date",
        "Taxable Value",
        "CGST",
        "SGST",
        "IGST",
        "Refund Total",
        "Reason",
      ],
    },
    {
      name: "Table 12 - HSN SAC",
      rows: buildGstr1SacRows(summary),
      columns: [
        "SAC Code",
        "Description",
        "Total Value",
        "Taxable Value",
        "GST Rate (%)",
        "CGST Rate (%)",
        "CGST (2.5%)",
        "SGST Rate (%)",
        "SGST (2.5%)",
        "IGST Rate (%)",
        "IGST (5%)",
      ],
    },
  ];
}

export function buildGstr1UnifiedRows(summary: GstPeriodSummary): Gstr1UnifiedExportRow[] {
  const rows: Gstr1UnifiedExportRow[] = [];

  for (const b2b of summary.b2bInvoices) {
    rows.push({
      Section: "4A-B2B",
      "Invoice / Note No": b2b.invoiceNumber,
      Date: b2b.invoiceDate,
      "Booking Ref": b2b.bookingReference,
      "Party / Company": b2b.companyName,
      "Customer GSTIN": b2b.customerGstin,
      "Place of Supply": b2b.placeOfSupplyCode,
      "SAC Code": "996311",
      Description: "B2B Taxable Stay & Charges",
      "Tax Rate (%)": b2b.taxRatePercent,
      "Taxable Value": b2b.taxableValue,
      CGST: b2b.cgst,
      SGST: b2b.sgst,
      IGST: b2b.igst,
      Total: b2b.invoiceTotal,
    });
  }

  for (const b2c of summary.b2cSummary) {
    rows.push({
      Section: "7-B2CS",
      "Invoice / Note No": "",
      Date: summary.periodMonth,
      "Booking Ref": `${b2c.bookingCount} stays`,
      "Party / Company": "Unregistered Consumers (B2C)",
      "Customer GSTIN": "",
      "Place of Supply": b2c.placeOfSupplyCode,
      "SAC Code": "996311",
      Description: `Consolidated B2C @ ${b2c.taxRatePercent}%`,
      "Tax Rate (%)": b2c.taxRatePercent,
      "Taxable Value": b2c.taxableValue,
      CGST: b2c.cgst,
      SGST: b2c.sgst,
      IGST: b2c.igst,
      Total: b2c.invoiceTotal,
    });
  }

  for (const cn of summary.creditNotes) {
    rows.push({
      Section: "9B-CDNR",
      "Invoice / Note No": `CN-${cn.bookingReference}`,
      Date: cn.noteDate,
      "Booking Ref": cn.bookingReference,
      "Party / Company": cn.guestName,
      "Customer GSTIN": cn.customerGstin ?? "",
      "Place of Supply": summary.property.stateCode ?? "37",
      "SAC Code": "996311",
      Description: cn.reason,
      "Tax Rate (%)": 0,
      "Taxable Value": -cn.taxableValue,
      CGST: -cn.cgst,
      SGST: -cn.sgst,
      IGST: -cn.igst,
      Total: -cn.refundTotal,
    });
  }

  for (const sac of summary.sacSummary) {
    rows.push({
      Section: "12-HSN/SAC",
      "Invoice / Note No": "",
      Date: summary.periodMonth,
      "Booking Ref": "",
      "Party / Company": summary.property.propertyName,
      "Customer GSTIN": summary.property.gstin ?? "",
      "Place of Supply": summary.property.stateCode ?? "37",
      "SAC Code": sac.sacCode,
      Description: sac.description,
      "Tax Rate (%)": sac.taxRatePercent,
      "Taxable Value": sac.taxableValue,
      CGST: sac.cgst,
      SGST: sac.sgst,
      IGST: sac.igst,
      Total: sac.totalValue,
    });
  }

  return rows;
}

export interface Gstr3BExportRow {
  Table: string;
  Particulars: string;
  "Taxable Value": number;
  CGST: number;
  SGST: number;
  IGST: number;
  Total: number;
}

export function buildGstr3BSummaryRows(summary: GstPeriodSummary): Gstr3BExportRow[] {
  const g = summary.gstr3b;
  return [
    {
      Table: "3.1(a)",
      Particulars: "Outward Taxable Supplies — Total Turnover (5% Accomm + Food)",
      "Taxable Value": g.totalTurnover,
      CGST: g.outputCgst,
      SGST: g.outputSgst,
      IGST: g.outputIgst,
      Total: g.outputTotalTax,
    },
    {
      Table: "3.1(d)",
      Particulars: "Inward Supplies Liable to Reverse Charge (RCM)",
      "Taxable Value": 0,
      CGST: g.rcmCgst,
      SGST: g.rcmSgst,
      IGST: g.rcmIgst,
      Total: g.rcmTotal,
    },
    {
      Table: "4(A)",
      Particulars: "Eligible Input Tax Credit (ITC)",
      "Taxable Value": 0,
      CGST: g.eligibleItcCgst,
      SGST: g.eligibleItcSgst,
      IGST: g.eligibleItcIgst,
      Total: g.eligibleItcTotal,
    },
    {
      Table: "4(B)",
      Particulars: "ITC Reversal",
      "Taxable Value": 0,
      CGST: roundMoney(g.itcReversal / 2),
      SGST: roundMoney(g.itcReversal - roundMoney(g.itcReversal / 2)),
      IGST: 0,
      Total: g.itcReversal,
    },
    {
      Table: "4(D)(1)",
      Particulars: "Blocked / Ineligible ITC u/s 17(2) & 17(5) (5% Hotel & F&B Regime)",
      "Taxable Value": 0,
      CGST: g.blockedItcCgst,
      SGST: g.blockedItcSgst,
      IGST: g.blockedItcIgst,
      Total: g.blockedItcTotal,
    },
    {
      Table: "Adj",
      Particulars: "GSTR-2B Reconciliation Adjustment",
      "Taxable Value": 0,
      CGST: 0,
      SGST: 0,
      IGST: 0,
      Total: g.gstr2bAdjustment,
    },
    {
      Table: "Net",
      Particulars: "Net Tax Payable (Before OTA TCS)",
      "Taxable Value": 0,
      CGST: g.netCgstPayable,
      SGST: g.netSgstPayable,
      IGST: g.netIgstPayable,
      Total: g.netTaxPayableBeforeTcs,
    },
    {
      Table: "TCS",
      Particulars: "Less: OTA TCS Credit (1%)",
      "Taxable Value": 0,
      CGST: 0,
      SGST: 0,
      IGST: 0,
      Total: -g.otaTcsCredit,
    },
    {
      Table: "Payable",
      Particulars: "Net Cash Tax Payable to Government",
      "Taxable Value": 0,
      CGST: g.netCgstPayable,
      SGST: g.netSgstPayable,
      IGST: g.netIgstPayable,
      Total: g.netCashTaxPayable,
    },
    {
      Table: "Non-GST",
      Particulars: "Excluded Security Deposits Held (Liability)",
      "Taxable Value": summary.nonGstSecurityDepositsHeld,
      CGST: 0,
      SGST: 0,
      IGST: 0,
      Total: summary.nonGstSecurityDepositsHeld,
    },
  ];
}

export function buildExpensesExportRows(expenses: FinanceExpenseRow[]) {
  return expenses.map((e) => ({
    Date: e.expense_date,
    Vendor: e.vendor_name ?? "",
    "Vendor GSTIN": e.vendor_gstin ?? "",
    "ITR Head": e.itr_head,
    Category: e.category_name,
    Description: e.description ?? "",
    "Invoice No": e.invoice_number ?? "",
    "Invoice Date": e.invoice_date ?? "",
    "Payment Mode": e.payment_mode,
    "Supply Type": e.supply_type,
    "GST Rate (%)": e.gst_rate_percent,
    "Taxable Base": e.base_amount,
    CGST: e.cgst_amount,
    SGST: e.sgst_amount,
    IGST: e.igst_amount,
    Total: e.total_amount,
    "ITC Eligible": e.itc_eligible ? "Yes" : "No",
    RCM: e.is_rcm ? "Yes" : "No",
    Capex: e.is_capex ? "Yes" : "No",
    "TDS Deducted": e.tds_amount,
    "Source Cash Tx ID": e.source_cash_tx_id ?? "",
  }));
}

export interface ItrPnlExportRow {
  Section: string;
  "Scope / Entity": string;
  PAN: string;
  Particulars: string;
  Cash: number;
  "Non-Cash": number;
  Total: number;
  "ITC Claimed": number;
}

export function buildItrPnlExportRows(report: ItrPnlReport): ItrPnlExportRow[] {
  const rows: ItrPnlExportRow[] = [];
  const scopeLabel =
    report.scope === "consolidated"
      ? "Sanvi Group Consolidated"
      : report.byProperty[0]?.propertyName ?? "Single Property";
  const singlePan = report.scope === "single" ? report.byProperty[0]?.pan ?? "" : "GROUP";

  rows.push(
    {
      Section: "Revenue",
      "Scope / Entity": scopeLabel,
      PAN: singlePan,
      Particulars: "Accommodation Revenue (Net of GST)",
      Cash: 0,
      "Non-Cash": 0,
      Total: report.totals.accommodationRevenueNet,
      "ITC Claimed": 0,
    },
    {
      Section: "Revenue",
      "Scope / Entity": scopeLabel,
      PAN: singlePan,
      Particulars: "Food & In-House Charges (Net of GST)",
      Cash: 0,
      "Non-Cash": 0,
      Total: report.totals.foodAndChargesRevenueNet,
      "ITC Claimed": 0,
    },
    {
      Section: "Revenue",
      "Scope / Entity": scopeLabel,
      PAN: singlePan,
      Particulars: "Less: Cancellations & Refunds (Net)",
      Cash: 0,
      "Non-Cash": 0,
      Total: -report.totals.discountsAndRefunds,
      "ITC Claimed": 0,
    },
    {
      Section: "Revenue",
      "Scope / Entity": scopeLabel,
      PAN: singlePan,
      Particulars: "Gross Operating Revenue (Net of GST)",
      Cash: 0,
      "Non-Cash": 0,
      Total: report.totals.grossRevenueNetOfGst,
      "ITC Claimed": 0,
    },
  );

  for (const h of report.expenseHeads) {
    rows.push({
      Section: "Operating Expense",
      "Scope / Entity": scopeLabel,
      PAN: singlePan,
      Particulars: h.itrHead,
      Cash: h.cashAmount,
      "Non-Cash": h.nonCashAmount,
      Total: h.totalAmount,
      "ITC Claimed": h.gstClaimedAsItc,
    });
  }

  rows.push(
    {
      Section: "Summary",
      "Scope / Entity": scopeLabel,
      PAN: singlePan,
      Particulars: "Total Operating Expenses",
      Cash: 0,
      "Non-Cash": 0,
      Total: report.totals.operatingExpenses,
      "ITC Claimed": report.totals.inputItcClaimed,
    },
    {
      Section: "Summary",
      "Scope / Entity": scopeLabel,
      PAN: singlePan,
      Particulars: "Operating Profit (EBITDA)",
      Cash: 0,
      "Non-Cash": 0,
      Total: report.totals.netOperatingProfit,
      "ITC Claimed": 0,
    },
    {
      Section: "Balance Sheet / Schedule",
      "Scope / Entity": scopeLabel,
      PAN: singlePan,
      Particulars: "Capital Expenditure (Capex)",
      Cash: 0,
      "Non-Cash": 0,
      Total: report.totals.capexTotal,
      "ITC Claimed": 0,
    },
    {
      Section: "Balance Sheet / Schedule",
      "Scope / Entity": scopeLabel,
      PAN: singlePan,
      Particulars: "Security Deposits Held (Liability)",
      Cash: 0,
      "Non-Cash": 0,
      Total: report.totals.securityDepositsHeldLiability,
      "ITC Claimed": 0,
    },
    {
      Section: "Balance Sheet / Schedule",
      "Scope / Entity": scopeLabel,
      PAN: singlePan,
      Particulars: "Pending Guest Receivables",
      Cash: 0,
      "Non-Cash": 0,
      Total: report.totals.pendingGuestReceivables,
      "ITC Claimed": 0,
    },
  );

  for (const prop of report.byProperty) {
    rows.push({
      Section: "Entity / Property Breakdown",
      "Scope / Entity": prop.propertyName,
      PAN: prop.pan ?? "UNASSIGNED",
      Particulars: `Revenue ${prop.grossRevenueNetOfGst} | Opex ${prop.operatingExpenses} | Profit ${prop.netOperatingProfit}`,
      Cash: prop.cashOver10kTotal,
      "Non-Cash": 0,
      Total: prop.netOperatingProfit,
      "ITC Claimed": prop.inputItcClaimed,
    });
  }

  return rows;
}
