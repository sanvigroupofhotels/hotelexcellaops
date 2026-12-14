import type { BookingRow } from "@/lib/bookings-api";
import type { BookingChargeRow } from "@/lib/booking-charges-api";
import type { BookingPaymentRow } from "@/lib/booking-payments-api";
import type { CashTxRow } from "@/lib/cash-api";
import { inferItrHeadFromCategory, isCashSection40A3Risk, roundMoney, type ExpenseTypeMappingLike } from "@/lib/finance/expenses-core";
import { getPropertyTaxIdentity, type PropertyTaxSourceLike } from "@/lib/finance/tax-identity";
import { isPaidDirectFoodOrder, type WalkInFoodOrderLike } from "@/lib/finance/gst-engine";
import type {
  FinanceExpenseRow,
  ItrCashOver10kAlert,
  ItrHeadBreakdownRow,
  ItrPanGroupSummary,
  ItrPnlReport,
  ItrPropertySummary,
  ItrReportScope,
} from "@/lib/finance/types";

export interface SalaryPaymentSummaryLike {
  id: string;
  staff_id: string;
  month: string; // YYYY-MM
  gross: number;
  net: number;
  paid_amount: number;
  paid_at: string | null;
  payment_mode: string | null;
  tds_deduction?: number;
  cash_tx_id?: string | null;
  property_id?: string | null;
}

export interface ComputeItrPnlInput {
  properties: PropertyTaxSourceLike[];
  scope: ItrReportScope;
  /** Required when scope === "single"; ignored when scope === "consolidated". */
  propertyId?: string | null;
  /** Financial Year start calendar year (e.g. 2026 => FY 2026-27: 2026-04-01 .. 2027-03-31). */
  fyStartYear: number;
  bookings: BookingRow[];
  bookingCharges?: BookingChargeRow[];
  bookingPayments?: BookingPaymentRow[];
  /** Walk-in `paid_direct` food orders — counted as F&B revenue and output GST. */
  foodOrders?: WalkInFoodOrderLike[];
  financeExpenses?: FinanceExpenseRow[];
  cashTransactions?: CashTxRow[];
  expenseTypes?: ExpenseTypeMappingLike[];
  salaryPayments?: SalaryPaymentSummaryLike[];
  /** Optional map of staff_id -> property_id when salaryPayments lacks property_id. */
  staffPropertyById?: Record<string, string>;
}

const FINAL_OR_ACTIVE_REVENUE_STATUSES = new Set([
  "Checked-Out",
  "Stay Completed",
  "Checked-In",
  "Confirmed",
]);

export function getFinancialYearRange(fyStartYear: number): {
  fyStart: string;
  fyEnd: string;
  fyLabel: string;
} {
  const y = Math.trunc(fyStartYear);
  const nextShort = String(y + 1).slice(-2);
  return {
    fyStart: `${y}-04-01`,
    fyEnd: `${y + 1}-03-31`,
    fyLabel: `FY ${y}-${nextShort}`,
  };
}

/**
 * Dual-mode Income Tax (ITR) & Annual P&L aggregator:
 * - `scope = "single"`: distinct P&L & CA tax schedule for one property / PAN.
 * - `scope = "consolidated"`: combined Sanvi Group P&L across properties, plus per-property & per-PAN subtotals.
 *
 * Automatically deduplicates `cash_transactions` already linked to `finance_expenses.source_cash_tx_id`
 * or `salary_payments.cash_tx_id` so expenses are never double-counted.
 */
export function computeItrPnlReport(input: ComputeItrPnlInput): ItrPnlReport {
  const { fyStart, fyEnd, fyLabel } = getFinancialYearRange(input.fyStartYear);
  const fyStartMonth = fyStart.slice(0, 7);
  const fyEndMonth = fyEnd.slice(0, 7);

  const targetProperties =
    input.scope === "single" && input.propertyId
      ? input.properties.filter((p) => p.id === input.propertyId)
      : input.properties;

  const allowedPropertyIds = new Set(targetProperties.map((p) => p.id));
  const propertyById = new Map(targetProperties.map((p) => [p.id, getPropertyTaxIdentity(p)]));

  const expenseTypeByName = new Map<string, ExpenseTypeMappingLike>();
  const expenseTypeById = new Map<string, ExpenseTypeMappingLike>();
  for (const et of input.expenseTypes ?? []) {
    expenseTypeByName.set(et.name.trim().toLowerCase(), et);
    expenseTypeById.set(et.id, et);
  }

  const bookingPropertyById = new Map<string, string>();
  const chargesByBooking = new Map<string, BookingChargeRow[]>();
  for (const ch of input.bookingCharges ?? []) {
    const list = chargesByBooking.get(ch.booking_id) ?? [];
    list.push(ch);
    chargesByBooking.set(ch.booking_id, list);
  }

  const paymentsByBooking = new Map<string, BookingPaymentRow[]>();
  for (const p of input.bookingPayments ?? []) {
    const list = paymentsByBooking.get(p.booking_id) ?? [];
    list.push(p);
    paymentsByBooking.set(p.booking_id, list);
  }

  const propSummaryMap = new Map<string, ItrPropertySummary>();
  for (const [id, tax] of propertyById.entries()) {
    propSummaryMap.set(id, {
      propertyId: id,
      propertyName: tax.propertyName,
      legalName: tax.legalName,
      pan: tax.pan,
      gstin: tax.gstin,
      accommodationRevenueNet: 0,
      foodAndChargesRevenueNet: 0,
      discountsAndRefunds: 0,
      grossRevenueNetOfGst: 0,
      operatingExpenses: 0,
      capexTotal: 0,
      netOperatingProfit: 0,
      outputGstCollected: 0,
      inputItcClaimed: 0,
      tdsDeductedOnExpenses: 0,
      tdsDeductedOnSalaries: 0,
      securityDepositsHeldLiability: 0,
      pendingGuestReceivables: 0,
      cashOver10kCount: 0,
      cashOver10kTotal: 0,
    });
  }

  const headBuckets = new Map<string, ItrHeadBreakdownRow>();
  const addHeadAmount = (
    itrHead: string,
    paymentMode: string,
    amount: number,
    gstItc: number,
  ) => {
    const key = itrHead || "Other Operating Expense";
    const isCash = paymentMode === "Cash";
    const existing = headBuckets.get(key) ?? {
      itrHead: key,
      cashAmount: 0,
      nonCashAmount: 0,
      totalAmount: 0,
      gstClaimedAsItc: 0,
      entryCount: 0,
    };
    if (isCash) existing.cashAmount = roundMoney(existing.cashAmount + amount);
    else existing.nonCashAmount = roundMoney(existing.nonCashAmount + amount);
    existing.totalAmount = roundMoney(existing.cashAmount + existing.nonCashAmount);
    existing.gstClaimedAsItc = roundMoney(existing.gstClaimedAsItc + gstItc);
    existing.entryCount += 1;
    headBuckets.set(key, existing);
  };

  // 1. Revenue, Output GST, Receivables & Held Security Deposits
  for (const b of input.bookings) {
    if (b.deleted_at) continue;
    const pid = b.property_id || "hotel-excella";
    bookingPropertyById.set(b.id, pid);
    if (!allowedPropertyIds.has(pid)) continue;
    const summary = propSummaryMap.get(pid);
    if (!summary) continue;

    // Security deposit liability & active guest receivables are point-in-time balance sheet items
    if (b.security_deposit_status === "held") {
      summary.securityDepositsHeldLiability = roundMoney(
        summary.securityDepositsHeldLiability + Math.max(0, Number(b.security_deposit_amount ?? 0)),
      );
    }

    const bCharges = chargesByBooking.get(b.id) ?? [];
    const chargesGross = bCharges.reduce((s, c) => s + Number(c.amount || 0), 0);

    if (b.status !== "Cancelled" && b.status !== "No-Show" && b.status !== "Draft") {
      const due = Math.max(0, Number(b.amount || 0) + chargesGross - Number(b.advance_paid || 0));
      summary.pendingGuestReceivables = roundMoney(summary.pendingGuestReceivables + due);
    }

    const recDate = (b.check_out || b.check_in || b.created_at || "").slice(0, 10);
    if (!recDate || recDate < fyStart || recDate > fyEnd) continue;

    if (b.status === "Cancelled" || b.status === "No-Show") {
      const bPayments = paymentsByBooking.get(b.id) ?? [];
      const refunded = roundMoney(
        Number((b as { cancel_refund_amount?: number | null }).cancel_refund_amount ?? 0) ||
          bPayments.filter((p) => p.is_refund).reduce((s, p) => s + Number(p.amount || 0), 0),
      );
      if (refunded > 0) {
        const rawRate = Number(b.tax_rate || 0);
        const rate = rawRate > 1 ? rawRate / 100 : rawRate;
        const netRefund = rate > 0 ? roundMoney(refunded / (1 + rate)) : refunded;
        summary.discountsAndRefunds = roundMoney(summary.discountsAndRefunds + netRefund);
      }
      continue;
    }

    if (!FINAL_OR_ACTIVE_REVENUE_STATUSES.has(b.status)) continue;

    const stayGross = roundMoney(Number(b.amount || 0));
    const stayTax = roundMoney(Number(b.taxes || 0));
    const stayNet = roundMoney(Math.max(0, stayGross - stayTax));

    let chargesNet = 0;
    let chargesTax = 0;
    for (const ch of bCharges) {
      const cat = (ch.category || "").toLowerCase();
      const isFood =
        (ch as { sac_code?: string | null }).sac_code === "996331" ||
        cat === "food" ||
        cat === "food order" ||
        cat.includes("food");
      let cTax = roundMoney(Number((ch as { tax_amount?: number | null }).tax_amount ?? 0));
      let cNet: number;
      if ((ch as { taxable_amount?: number | null }).taxable_amount != null) {
        cNet = roundMoney(Number((ch as { taxable_amount?: number | null }).taxable_amount));
      } else if (cTax > 0) {
        cNet = roundMoney(Math.max(0, Number(ch.amount || 0) - cTax));
      } else if (isFood) {
        const gross = roundMoney(Number(ch.amount || 0));
        cNet = roundMoney(gross / 1.05);
        cTax = roundMoney(Math.max(0, gross - cNet));
      } else {
        cNet = roundMoney(Number(ch.amount || 0));
      }
      chargesNet = roundMoney(chargesNet + cNet);
      chargesTax = roundMoney(chargesTax + cTax);
    }

    summary.accommodationRevenueNet = roundMoney(summary.accommodationRevenueNet + stayNet);
    summary.foodAndChargesRevenueNet = roundMoney(summary.foodAndChargesRevenueNet + chargesNet);
    summary.outputGstCollected = roundMoney(summary.outputGstCollected + stayTax + chargesTax);
  }

  // 1b. Walk-in / paid_direct Food Orders (SAC 996331 at 5%, unposted to booking folio)
  for (const order of input.foodOrders ?? []) {
    if (!isPaidDirectFoodOrder(order)) continue;
    const pid = order.property_id || "hotel-excella";
    if (!allowedPropertyIds.has(pid)) continue;
    const d = (order.created_at || "").slice(0, 10);
    if (!d || d < fyStart || d > fyEnd) continue;
    const summary = propSummaryMap.get(pid);
    if (!summary) continue;

    const rawRate = Number(order.tax_rate || 0);
    const rate = rawRate > 1 ? rawRate / 100 : rawRate > 0 ? rawRate : 0.05;
    const total = roundMoney(Number(order.total || 0));
    const net =
      Number(order.subtotal || 0) > 0
        ? roundMoney(Number(order.subtotal))
        : roundMoney(total / (1 + rate));
    const tax =
      Number(order.taxes || 0) > 0
        ? roundMoney(Number(order.taxes))
        : roundMoney(Math.max(0, total - net));

    summary.foodAndChargesRevenueNet = roundMoney(summary.foodAndChargesRevenueNet + net);
    summary.outputGstCollected = roundMoney(summary.outputGstCollected + tax);
  }

  // 2. Finance Expenses (Track linked cash_tx_ids to avoid double-counting)
  const linkedCashTxIds = new Set<string>();
  const cashOver10kAlerts: ItrCashOver10kAlert[] = [];

  for (const exp of input.financeExpenses ?? []) {
    if (!exp.active) continue;
    if (exp.source_cash_tx_id) linkedCashTxIds.add(exp.source_cash_tx_id);
    if (!allowedPropertyIds.has(exp.property_id)) continue;

    const d = (exp.expense_date || "").slice(0, 10);
    if (!d || d < fyStart || d > fyEnd) continue;

    const summary = propSummaryMap.get(exp.property_id);
    if (!summary) continue;

    const gstTotal = roundMoney(
      Number(exp.cgst_amount || 0) + Number(exp.sgst_amount || 0) + Number(exp.igst_amount || 0),
    );
    // When ITC is claimed, GST is recovered and P&L cost is base_amount; otherwise total_amount is cost.
    const pnlCost = exp.itc_eligible
      ? roundMoney(Number(exp.base_amount || 0))
      : roundMoney(Number(exp.total_amount || exp.base_amount || 0));
    const itcClaimed = exp.itc_eligible ? gstTotal : 0;

    summary.inputItcClaimed = roundMoney(summary.inputItcClaimed + itcClaimed);
    summary.tdsDeductedOnExpenses = roundMoney(
      summary.tdsDeductedOnExpenses + Number(exp.tds_amount || 0),
    );

    if (exp.is_capex) {
      summary.capexTotal = roundMoney(summary.capexTotal + pnlCost);
    } else {
      summary.operatingExpenses = roundMoney(summary.operatingExpenses + pnlCost);
      addHeadAmount(exp.itr_head, exp.payment_mode, pnlCost, itcClaimed);
    }

    if (isCashSection40A3Risk(exp.payment_mode, exp.total_amount)) {
      summary.cashOver10kCount += 1;
      summary.cashOver10kTotal = roundMoney(summary.cashOver10kTotal + Number(exp.total_amount));
      cashOver10kAlerts.push({
        id: exp.id,
        source: "finance_expense",
        propertyId: exp.property_id,
        date: d,
        description: exp.description || exp.category_name,
        amount: roundMoney(Number(exp.total_amount)),
      });
    }
  }

  // 3. Payroll (salary_payments)
  let totalPayrollExpenses = 0;
  for (const sp of input.salaryPayments ?? []) {
    if (sp.cash_tx_id) linkedCashTxIds.add(sp.cash_tx_id);
    const pid = sp.property_id || input.staffPropertyById?.[sp.staff_id] || null;
    if (!pid || !allowedPropertyIds.has(pid)) continue;

    const payMonth = (sp.month || "").slice(0, 7);
    const paidDate = sp.paid_at ? sp.paid_at.slice(0, 10) : null;
    const inRange = paidDate
      ? paidDate >= fyStart && paidDate <= fyEnd
      : payMonth >= fyStartMonth && payMonth <= fyEndMonth;
    if (!inRange) continue;

    const amount = roundMoney(Number(sp.paid_amount || sp.net || 0));
    if (amount <= 0) continue;

    const summary = propSummaryMap.get(pid);
    if (!summary) continue;

    summary.operatingExpenses = roundMoney(summary.operatingExpenses + amount);
    summary.tdsDeductedOnSalaries = roundMoney(
      summary.tdsDeductedOnSalaries + Number(sp.tds_deduction || 0),
    );
    totalPayrollExpenses = roundMoney(totalPayrollExpenses + amount);
    addHeadAmount("Staff Salaries & Wages", sp.payment_mode || "Bank Transfer", amount, 0);
  }

  // 4. Unlinked Cash Book expenses (so petty cash is included automatically even before sync)
  for (const tx of input.cashTransactions ?? []) {
    if (!tx.active || tx.kind !== "expense") continue;
    if (linkedCashTxIds.has(tx.id)) continue;
    const pid = tx.property_id || "hotel-excella";
    if (!allowedPropertyIds.has(pid)) continue;

    const d = (tx.occurred_at || "").slice(0, 10);
    if (!d || d < fyStart || d > fyEnd) continue;

    const summary = propSummaryMap.get(pid);
    if (!summary) continue;

    const amount = roundMoney(Number(tx.amount || 0));
    const et = expenseTypeByName.get((tx.type_name || "").trim().toLowerCase());
    const itrHead = (et?.itr_head && et.itr_head.trim()) || inferItrHeadFromCategory(tx.type_name);
    const isCapex = Boolean(et?.is_capex_default);

    if (isCapex) {
      summary.capexTotal = roundMoney(summary.capexTotal + amount);
    } else {
      summary.operatingExpenses = roundMoney(summary.operatingExpenses + amount);
      addHeadAmount(itrHead, "Cash", amount, 0);
    }

    if (isCashSection40A3Risk("Cash", amount)) {
      summary.cashOver10kCount += 1;
      summary.cashOver10kTotal = roundMoney(summary.cashOver10kTotal + amount);
      cashOver10kAlerts.push({
        id: tx.id,
        source: "cash_transaction",
        propertyId: pid,
        date: d,
        description: tx.description || tx.type_name,
        amount,
      });
    }
  }

  // Finalize per-property net revenue & profit, then roll up totals & PAN groups
  const byProperty: ItrPropertySummary[] = [];
  const panBuckets = new Map<string, ItrPanGroupSummary>();

  const totals = {
    accommodationRevenueNet: 0,
    foodAndChargesRevenueNet: 0,
    discountsAndRefunds: 0,
    grossRevenueNetOfGst: 0,
    operatingExpenses: 0,
    payrollExpenses: totalPayrollExpenses,
    capexTotal: 0,
    netOperatingProfit: 0,
    outputGstCollected: 0,
    inputItcClaimed: 0,
    tdsDeductedTotal: 0,
    securityDepositsHeldLiability: 0,
    pendingGuestReceivables: 0,
  };

  for (const s of propSummaryMap.values()) {
    s.grossRevenueNetOfGst = roundMoney(
      s.accommodationRevenueNet + s.foodAndChargesRevenueNet - s.discountsAndRefunds,
    );
    s.netOperatingProfit = roundMoney(s.grossRevenueNetOfGst - s.operatingExpenses);
    byProperty.push(s);

    totals.accommodationRevenueNet = roundMoney(
      totals.accommodationRevenueNet + s.accommodationRevenueNet,
    );
    totals.foodAndChargesRevenueNet = roundMoney(
      totals.foodAndChargesRevenueNet + s.foodAndChargesRevenueNet,
    );
    totals.discountsAndRefunds = roundMoney(totals.discountsAndRefunds + s.discountsAndRefunds);
    totals.grossRevenueNetOfGst = roundMoney(
      totals.grossRevenueNetOfGst + s.grossRevenueNetOfGst,
    );
    totals.operatingExpenses = roundMoney(totals.operatingExpenses + s.operatingExpenses);
    totals.capexTotal = roundMoney(totals.capexTotal + s.capexTotal);
    totals.netOperatingProfit = roundMoney(totals.netOperatingProfit + s.netOperatingProfit);
    totals.outputGstCollected = roundMoney(totals.outputGstCollected + s.outputGstCollected);
    totals.inputItcClaimed = roundMoney(totals.inputItcClaimed + s.inputItcClaimed);
    totals.tdsDeductedTotal = roundMoney(
      totals.tdsDeductedTotal + s.tdsDeductedOnExpenses + s.tdsDeductedOnSalaries,
    );
    totals.securityDepositsHeldLiability = roundMoney(
      totals.securityDepositsHeldLiability + s.securityDepositsHeldLiability,
    );
    totals.pendingGuestReceivables = roundMoney(
      totals.pendingGuestReceivables + s.pendingGuestReceivables,
    );

    const panKey = s.pan || "UNASSIGNED_PAN";
    const panGroup = panBuckets.get(panKey) ?? {
      pan: panKey,
      propertyIds: [],
      propertyNames: [],
      grossRevenueNetOfGst: 0,
      operatingExpenses: 0,
      capexTotal: 0,
      netOperatingProfit: 0,
    };
    panGroup.propertyIds.push(s.propertyId);
    panGroup.propertyNames.push(s.propertyName);
    panGroup.grossRevenueNetOfGst = roundMoney(
      panGroup.grossRevenueNetOfGst + s.grossRevenueNetOfGst,
    );
    panGroup.operatingExpenses = roundMoney(panGroup.operatingExpenses + s.operatingExpenses);
    panGroup.capexTotal = roundMoney(panGroup.capexTotal + s.capexTotal);
    panGroup.netOperatingProfit = roundMoney(panGroup.netOperatingProfit + s.netOperatingProfit);
    panBuckets.set(panKey, panGroup);
  }

  return {
    scope: input.scope,
    fyStart,
    fyEnd,
    fyLabel,
    totals,
    expenseHeads: [...headBuckets.values()].sort((a, b) => b.totalAmount - a.totalAmount),
    byProperty,
    byPan: [...panBuckets.values()],
    cashOver10kAlerts: cashOver10kAlerts.sort((a, b) => a.date.localeCompare(b.date)),
  };
}
