import type { CashTxRow } from "@/lib/cash-api";
import type { FinanceExpenseInput, SupplyType } from "@/lib/finance/types";

export const roundMoney = (n: number): number =>
  Math.round(((Number(n) || 0) + Number.EPSILON) * 100) / 100;

/** Income Tax Sec 40A(3) cash expenditure threshold (INR 10,000 per day/bill). */
export const CASH_EXPENSE_40A3_LIMIT_INR = 10_000;

export interface ExpenseTaxInput {
  base_amount: number;
  gst_rate_percent?: number;
  supply_type?: SupplyType;
}

export interface ExpenseTaxBreakdown {
  base_amount: number;
  gst_rate_percent: number;
  supply_type: SupplyType;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  total_gst: number;
  total_amount: number;
}

/**
 * Compute CGST/SGST (intra-state) or IGST (inter-state) from net base amount.
 */
export function computeExpenseTaxBreakdown(input: ExpenseTaxInput): ExpenseTaxBreakdown {
  const base_amount = roundMoney(Math.max(0, Number(input.base_amount) || 0));
  const gst_rate_percent = Math.min(100, Math.max(0, Number(input.gst_rate_percent) || 0));
  const supply_type: SupplyType = input.supply_type === "inter" ? "inter" : "intra";

  const total_gst = roundMoney((base_amount * gst_rate_percent) / 100);
  if (supply_type === "inter") {
    return {
      base_amount,
      gst_rate_percent,
      supply_type,
      cgst_amount: 0,
      sgst_amount: 0,
      igst_amount: total_gst,
      total_gst,
      total_amount: roundMoney(base_amount + total_gst),
    };
  }
  const cgst_amount = roundMoney(total_gst / 2);
  const sgst_amount = roundMoney(total_gst - cgst_amount);
  return {
    base_amount,
    gst_rate_percent,
    supply_type,
    cgst_amount,
    sgst_amount,
    igst_amount: 0,
    total_gst,
    total_amount: roundMoney(base_amount + total_gst),
  };
}

/**
 * Reverse-calculate base_amount & GST components from a GST-inclusive bill total.
 */
export function splitInclusiveExpenseTotal(
  totalAmount: number,
  gstRatePercent: number,
  supplyType: SupplyType = "intra",
): ExpenseTaxBreakdown {
  const safeTotal = roundMoney(Math.max(0, Number(totalAmount) || 0));
  const safeRate = Math.min(100, Math.max(0, Number(gstRatePercent) || 0));
  const base_amount = safeRate > 0 ? roundMoney(safeTotal / (1 + safeRate / 100)) : safeTotal;
  const total_gst = roundMoney(Math.max(0, safeTotal - base_amount));

  if (supplyType === "inter") {
    return {
      base_amount,
      gst_rate_percent: safeRate,
      supply_type: "inter",
      cgst_amount: 0,
      sgst_amount: 0,
      igst_amount: total_gst,
      total_gst,
      total_amount: safeTotal,
    };
  }
  const cgst_amount = roundMoney(total_gst / 2);
  const sgst_amount = roundMoney(total_gst - cgst_amount);
  return {
    base_amount,
    gst_rate_percent: safeRate,
    supply_type: "intra",
    cgst_amount,
    sgst_amount,
    igst_amount: 0,
    total_gst,
    total_amount: safeTotal,
  };
}

/**
 * Under Indian Income Tax Act Sec 40A(3), cash payments > ₹10,000 in a day
 * to a single party are generally disallowed as a deductible business expense.
 */
export function isCashSection40A3Risk(paymentMode: string, totalAmount: number): boolean {
  return paymentMode === "Cash" && Number(totalAmount || 0) > CASH_EXPENSE_40A3_LIMIT_INR;
}

export interface ExpenseTypeMappingLike {
  id: string;
  name: string;
  itr_head?: string | null;
  default_gst_rate?: number | null;
  default_itc_eligible?: boolean | null;
  is_capex_default?: boolean | null;
}

/** Infer default ITR expense head from a Cash Book / expense type name when unmapped. */
export function inferItrHeadFromCategory(categoryName: string): string {
  const lower = (categoryName || "").toLowerCase();
  if (lower.includes("salary") || lower.includes("wages")) return "Staff Salaries & Wages";
  if (lower.includes("advance") || lower.includes("staff welfare")) return "Staff Welfare & Advances";
  if (lower.includes("electric") || lower.includes("power") || lower.includes("water") || lower.includes("internet") || lower.includes("gas") || lower.includes("utility")) return "Utilities & Power";
  if (lower.includes("repair") || lower.includes("maint") || lower.includes("plumb") || lower.includes("ac ")) return "Repairs & Maintenance";
  if (lower.includes("laundry") || lower.includes("housekeep") || lower.includes("clean")) return "Housekeeping & Laundry";
  if (lower.includes("food") || lower.includes("kitchen") || lower.includes("grocer") || lower.includes("milk") || lower.includes("veg")) return "Kitchen & F&B Purchases";
  if (lower.includes("ota") || lower.includes("commission") || lower.includes("makemytrip") || lower.includes("booking.com")) return "OTA & Channel Commissions";
  if (lower.includes("razorpay") || lower.includes("gateway")) return "Payment Gateway Charges";
  if (lower.includes("rent") || lower.includes("lease")) return "Rent & Lease";
  if (lower.includes("market") || lower.includes("ads")) return "Marketing & Sales";
  if (lower.includes("legal") || lower.includes("audit") || lower.includes("ca ")) return "Professional & Legal Fees";
  if (lower.includes("capex") || lower.includes("furniture") || lower.includes("equipment") || lower.includes("asset")) return "Capital Expenditure (Capex)";
  return "Other Operating Expense";
}

/** Map a Cash Book `expense` transaction into a Finance Engine draft (linked via `source_cash_tx_id`). */
export function mapCashTxToFinanceExpenseDraft(
  tx: CashTxRow,
  expenseType?: ExpenseTypeMappingLike | null,
): FinanceExpenseInput {
  const amount = roundMoney(Math.max(0, Number(tx.amount) || 0));
  const categoryName = (tx.type_name || "General Expense").trim();
  const itrHead =
    (expenseType?.itr_head && expenseType.itr_head.trim()) ||
    inferItrHeadFromCategory(categoryName);

  return {
    property_id: tx.property_id,
    expense_date: (tx.occurred_at || new Date().toISOString()).slice(0, 10),
    expense_type_id: expenseType?.id ?? null,
    category_name: categoryName,
    itr_head: itrHead,
    description: tx.description || tx.notes || `${categoryName} (Cash Book)`,
    payment_mode: "Cash",
    supply_type: "intra",
    gst_rate_percent: 0,
    base_amount: amount,
    cgst_amount: 0,
    sgst_amount: 0,
    igst_amount: 0,
    total_amount: amount,
    itc_eligible: false,
    is_rcm: false,
    is_capex: Boolean(expenseType?.is_capex_default),
    tds_amount: 0,
    source_cash_tx_id: tx.id,
    notes: tx.notes ?? null,
  };
}
