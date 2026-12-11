/**
 * Bank NEFT / RTGS Bulk Salary Upload Exporter.
 * Supports Generic Standard, SBI, HDFC, and ICICI bulk upload CSV templates.
 */
import type { ComputedSalaryV2 } from "@/lib/payroll-engine";
import type { SalaryPaymentRow, StaffHrRow } from "@/lib/staff-hr-api";

export type BankCsvFormat = "standard" | "sbi" | "hdfc" | "icici";
export type BankAmountBasis = "balance_due" | "full_net";

export interface BankTransferLine {
  staff_id: string;
  employee_code: string;
  beneficiary_name: string;
  account_number: string;
  ifsc_code: string;
  transfer_type: "NEFT" | "RTGS";
  amount: number;
  remarks: string;
  mobile: string;
}

export interface MissingBankStaff {
  staff_id: string;
  name: string;
  amount: number;
  upi_id: string | null;
  reason: string;
}

export interface BankExportPlan {
  eligible: BankTransferLine[];
  missingBank: MissingBankStaff[];
  totalAmount: number;
}

export function buildBankExportPlan(opts: {
  computedRows: ComputedSalaryV2[];
  staffById: Map<string, StaffHrRow>;
  paymentsByStaffId: Map<string, SalaryPaymentRow>;
  month: string;
  hotelName: string;
  amountBasis?: BankAmountBasis;
}): BankExportPlan {
  const {
    computedRows,
    staffById,
    paymentsByStaffId,
    month,
    hotelName,
    amountBasis = "balance_due",
  } = opts;

  const eligible: BankTransferLine[] = [];
  const missingBank: MissingBankStaff[] = [];
  const remarksBase = `Salary ${month} ${hotelName}`.replace(/[^A-Za-z0-9 -]/g, "").slice(0, 35);

  for (const r of computedRows) {
    const p = paymentsByStaffId.get(r.staff_id);
    const paid = Number(p?.paid_amount ?? 0);
    const rawAmount = amountBasis === "full_net" ? r.net : Math.max(0, r.net - paid);
    const amount = Math.round(rawAmount * 100) / 100;
    if (!(amount > 0)) continue;

    const st = staffById.get(r.staff_id);
    const acc = (st?.bank_account_number ?? "").replace(/\s+/g, "");
    const ifsc = (st?.ifsc_code ?? "").replace(/\s+/g, "").toUpperCase();

    if (!acc || !ifsc) {
      missingBank.push({
        staff_id: r.staff_id,
        name: r.name,
        amount,
        upi_id: st?.upi_id ?? null,
        reason: !acc && !ifsc ? "Missing Bank A/C & IFSC" : !acc ? "Missing Bank A/C" : "Missing IFSC",
      });
      continue;
    }

    eligible.push({
      staff_id: r.staff_id,
      employee_code: st?.employee_code ?? "",
      beneficiary_name: r.name.replace(/[^A-Za-z0-9 .&-]/g, "").trim(),
      account_number: acc,
      ifsc_code: ifsc,
      transfer_type: amount >= 200000 ? "RTGS" : "NEFT",
      amount,
      remarks: remarksBase,
      mobile: st?.mobile ?? "",
    });
  }

  const totalAmount = Math.round(eligible.reduce((s, l) => s + l.amount, 0) * 100) / 100;
  return { eligible, missingBank, totalAmount };
}

export function formatBankCsvDataset(
  lines: BankTransferLine[],
  format: BankCsvFormat,
  month: string,
): { filename: string; columns: string[]; rows: Record<string, any>[] } {
  if (format === "sbi") {
    return {
      filename: `SBI_Salary_NEFT_${month}.csv`,
      columns: ["Debit/Credit", "Account No", "IFSC Code", "Beneficiary Name", "Amount", "Narration", "Mobile"],
      rows: lines.map((l) => ({
        "Debit/Credit": "C",
        "Account No": l.account_number,
        "IFSC Code": l.ifsc_code,
        "Beneficiary Name": l.beneficiary_name,
        Amount: l.amount.toFixed(2),
        Narration: l.remarks,
        Mobile: l.mobile,
      })),
    };
  }

  if (format === "hdfc") {
    return {
      filename: `HDFC_Salary_Bulk_${month}.csv`,
      columns: [
        "Transaction Type",
        "Beneficiary Code",
        "Beneficiary Name",
        "Beneficiary Account No",
        "IFSC Code",
        "Amount",
        "Payment Details",
      ],
      rows: lines.map((l, idx) => ({
        "Transaction Type": l.transfer_type === "RTGS" ? "R" : "N",
        "Beneficiary Code": l.employee_code || `EMP${idx + 1}`,
        "Beneficiary Name": l.beneficiary_name,
        "Beneficiary Account No": l.account_number,
        "IFSC Code": l.ifsc_code,
        Amount: l.amount.toFixed(2),
        "Payment Details": l.remarks,
      })),
    };
  }

  if (format === "icici") {
    return {
      filename: `ICICI_Salary_Bulk_${month}.csv`,
      columns: ["PAYMODE", "BEN_CODE", "BEN_NAME", "BEN_ACC_NO", "IFSC_CODE", "AMOUNT", "REMARKS"],
      rows: lines.map((l, idx) => ({
        PAYMODE: l.transfer_type,
        BEN_CODE: l.employee_code || `EMP${idx + 1}`,
        BEN_NAME: l.beneficiary_name,
        BEN_ACC_NO: l.account_number,
        IFSC_CODE: l.ifsc_code,
        AMOUNT: l.amount.toFixed(2),
        REMARKS: l.remarks,
      })),
    };
  }

  return {
    filename: `Bank_NEFT_RTGS_${month}.csv`,
    columns: [
      "Employee Code",
      "Beneficiary Name",
      "Account Number",
      "IFSC Code",
      "Transfer Type",
      "Amount",
      "Remarks",
      "Mobile",
    ],
    rows: lines.map((l) => ({
      "Employee Code": l.employee_code,
      "Beneficiary Name": l.beneficiary_name,
      "Account Number": l.account_number,
      "IFSC Code": l.ifsc_code,
      "Transfer Type": l.transfer_type,
      Amount: l.amount.toFixed(2),
      Remarks: l.remarks,
      Mobile: l.mobile,
    })),
  };
}
