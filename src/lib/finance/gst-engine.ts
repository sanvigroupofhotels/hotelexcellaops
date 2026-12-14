import type { BookingRow } from "@/lib/bookings-api";
import type { BookingChargeRow } from "@/lib/booking-charges-api";
import type { BookingPaymentRow } from "@/lib/booking-payments-api";
import { ACCOMMODATION_SAC, formatInvoiceNumber, splitInvoiceGst } from "@/lib/invoice-document";
import { FOOD_SAC_CODE } from "@/lib/food-ordering-core";
import { isCashSection40A3Risk, roundMoney } from "@/lib/finance/expenses-core";
import {
  extractStateCodeFromGstin,
  getPropertyTaxIdentity,
  isValidGstin,
  type PropertyTaxSourceLike,
} from "@/lib/finance/tax-identity";
import type {
  FinanceExpenseRow,
  GstFilingPeriodRow,
  GstPeriodSummary,
  GstRecognitionBasis,
  GstReconciliationWarning,
  Gstr1B2BEntry,
  Gstr1B2CSummaryRow,
  Gstr1CreditNoteEntry,
  Gstr1SacSummaryRow,
} from "@/lib/finance/types";

export const DEFAULT_ACCOMMODATION_GST_RATE = 0.05;
export const DEFAULT_FOOD_GST_RATE_DECIMAL = 0.05;

export interface CustomerTaxRecord {
  id: string;
  guest_name?: string | null;
  company_name?: string | null;
  gst_number?: string | null;
}

export interface WalkInFoodOrderLike {
  id: string;
  property_id?: string | null;
  order_reference?: string | null;
  booking_id?: string | null;
  status: string;
  paid_direct?: boolean | null;
  folio_charge_id?: string | null;
  subtotal: number;
  tax_rate?: number | null;
  taxes: number;
  total: number;
  created_at: string;
}

/** Walk-in / counter food sales collected directly (never on a room folio). */
export function isPaidDirectFoodOrder(o: Pick<WalkInFoodOrderLike, "status" | "paid_direct" | "id"> & { folio_charge_id?: string | null }): boolean {
  if (o.status === "cancelled") return false;
  if (o.folio_charge_id) return false;
  return o.paid_direct === true || o.status === "paid_direct";
}

export interface ComputeMonthlyGstInput {
  property: PropertyTaxSourceLike & { invoice_prefix?: string | null; booking_prefix?: string | null };
  periodMonth: string; // YYYY-MM
  recognitionBasis?: GstRecognitionBasis;
  bookings: BookingRow[];
  bookingCharges?: BookingChargeRow[];
  bookingPayments?: BookingPaymentRow[];
  /** Walk-in `paid_direct` food orders (SAC 996331) — included in F&B turnover and output GST. */
  foodOrders?: WalkInFoodOrderLike[];
  customersById?: Record<string, CustomerTaxRecord>;
  expenses?: FinanceExpenseRow[];
  periodRow?: GstFilingPeriodRow | null;
}

const FINAL_INVOICE_STATUSES = new Set(["Checked-Out", "Stay Completed"]);
const EXCLUDED_BOOKING_STATUSES = new Set(["Draft"]);

export function getMonthDateRange(periodMonth: string): { start: string; end: string } {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec((periodMonth || "").trim());
  if (!m) throw new Error(`Invalid GST period month "${periodMonth}". Expected YYYY-MM.`);
  const year = Number(m[1]);
  const month = Number(m[2]);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    start: `${m[1]}-${m[2]}-01`,
    end: `${m[1]}-${m[2]}-${String(lastDay).padStart(2, "0")}`,
  };
}

export function getBookingRecognitionDate(
  booking: Pick<BookingRow, "check_in" | "check_out" | "created_at">,
  basis: GstRecognitionBasis,
  paymentsForBooking: BookingPaymentRow[] = [],
): string {
  if (basis === "checkin") return (booking.check_in || booking.created_at || "").slice(0, 10);
  if (basis === "payment") {
    const firstReceipt = paymentsForBooking
      .filter((p) => !p.is_refund && Number(p.amount) > 0)
      .map((p) => (p.occurred_at || "").slice(0, 10))
      .sort()[0];
    if (firstReceipt) return firstReceipt;
  }
  return (booking.check_out || booking.check_in || booking.created_at || "").slice(0, 10);
}

function isFoodCharge(charge: BookingChargeRow): boolean {
  const explicitSac = (charge as { sac_code?: string | null }).sac_code?.trim();
  const cat = (charge.category || "").toLowerCase();
  return (
    explicitSac === FOOD_SAC_CODE ||
    cat === "food" ||
    cat === "food order" ||
    cat.includes("food") ||
    cat.includes("f&b")
  );
}

function inferChargeSacAndDesc(charge: BookingChargeRow): { sac: string; desc: string } {
  if (isFoodCharge(charge)) {
    return { sac: FOOD_SAC_CODE, desc: "Restaurant & In-Room Dining" };
  }
  // All non-food room/stay extras classify under Hotel Accommodation (SAC 996311)
  return { sac: ACCOMMODATION_SAC, desc: "Hotel Accommodation" };
}

/**
 * Pure monthly GST aggregator (GSTR-1 + GSTR-3B) for a single property/GSTIN.
 * - Room tariff & stay extras classify under SAC 996311 (5%: 2.5% CGST + 2.5% SGST intra / 5% IGST inter).
 * - Food charges (both folio `booking_charges` and walk-in `paid_direct` orders) classify under SAC 996331 at 5%.
 * - Refundable security deposits are explicitly excluded from taxable turnover.
 * - Tracks Blocked / Ineligible ITC under Sec 17(2)/17(5) for the 5% regime without ITC.
 */
export function computeMonthlyGstSummary(input: ComputeMonthlyGstInput): GstPeriodSummary {
  const propertyTax = getPropertyTaxIdentity(input.property);
  const { start, end } = getMonthDateRange(input.periodMonth);
  const recognitionBasis =
    input.recognitionBasis ?? input.periodRow?.recognition_basis ?? propertyTax.recognitionBasis;
  const placeOfSupplyCode = propertyTax.stateCode ?? "37";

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

  const b2bInvoices: Gstr1B2BEntry[] = [];
  const b2cBuckets = new Map<string, Gstr1B2CSummaryRow>();
  const creditNotes: Gstr1CreditNoteEntry[] = [];
  const sacBuckets = new Map<string, Gstr1SacSummaryRow>();

  const invalidGstinBookingIds: string[] = [];
  const uncheckedOutBookingIds: string[] = [];
  const zeroTaxFinalBookingIds: string[] = [];

  let finalizedBookingCount = 0;
  let pendingBookingCount = 0;
  let paidDirectFoodCount = 0;
  let nonGstSecurityDepositsHeld = 0;
  let nonGstSecurityDepositsRefunded = 0;

  let outputTaxable = 0;
  let outputCgst = 0;
  let outputSgst = 0;
  const outputIgst = 0;
  let creditNoteCgst = 0;
  let creditNoteSgst = 0;
  let creditNoteTaxReduction = 0;

  const addSacLine = (
    sacCode: string,
    description: string,
    taxRatePercent: number,
    taxable: number,
    cgst: number,
    sgst: number,
    igst = 0,
  ) => {
    const key = `${sacCode}|${taxRatePercent}`;
    const existing = sacBuckets.get(key);
    if (existing) {
      existing.taxableValue = roundMoney(existing.taxableValue + taxable);
      existing.cgst = roundMoney(existing.cgst + cgst);
      existing.sgst = roundMoney(existing.sgst + sgst);
      existing.igst = roundMoney(existing.igst + igst);
      existing.totalValue = roundMoney(
        existing.taxableValue + existing.cgst + existing.sgst + existing.igst,
      );
    } else {
      sacBuckets.set(key, {
        sacCode,
        description,
        taxRatePercent,
        taxableValue: roundMoney(taxable),
        cgst: roundMoney(cgst),
        sgst: roundMoney(sgst),
        igst: roundMoney(igst),
        totalValue: roundMoney(taxable + cgst + sgst + igst),
      });
    }
  };

  for (const b of input.bookings) {
    if (b.deleted_at) continue;
    if (EXCLUDED_BOOKING_STATUSES.has(b.status)) continue;
    if (b.property_id && b.property_id !== propertyTax.propertyId) continue;

    const bPayments = paymentsByBooking.get(b.id) ?? [];
    const recDate = getBookingRecognitionDate(b, recognitionBasis, bPayments);
    if (!recDate || recDate < start || recDate > end) continue;

    const bCharges = chargesByBooking.get(b.id) ?? [];
    const depositAmount = roundMoney(Math.max(0, Number(b.security_deposit_amount ?? 0)));
    if (b.security_deposit_status === "held") {
      nonGstSecurityDepositsHeld = roundMoney(nonGstSecurityDepositsHeld + depositAmount);
    } else if (b.security_deposit_status === "refunded") {
      nonGstSecurityDepositsRefunded = roundMoney(nonGstSecurityDepositsRefunded + depositAmount);
    }

    // Cancelled / No-Show bookings with refund activity appear as Credit Notes / Refund schedule
    if (b.status === "Cancelled" || b.status === "No-Show") {
      const refundedAmt = roundMoney(
        Number((b as { cancel_refund_amount?: number | null }).cancel_refund_amount ?? 0) ||
          bPayments.filter((p) => p.is_refund).reduce((s, p) => s + Number(p.amount || 0), 0),
      );
      if (refundedAmt > 0) {
        const rawRate = Number(b.tax_rate || 0);
        const rate = rawRate > 1 ? rawRate / 100 : rawRate;
        const taxableCredit = rate > 0 ? roundMoney(refundedAmt / (1 + rate)) : refundedAmt;
        const taxCredit = roundMoney(Math.max(0, refundedAmt - taxableCredit));
        const [cgstPart, sgstPart] = splitInvoiceGst(taxCredit, rate);
        const customer = b.customer_id ? input.customersById?.[b.customer_id] : undefined;
        const rawGstin = (customer?.gst_number ?? "").trim().toUpperCase();
        creditNotes.push({
          bookingId: b.id,
          bookingReference: b.booking_reference,
          guestName: b.guest_name,
          customerGstin: isValidGstin(rawGstin) ? rawGstin : null,
          noteDate: recDate,
          taxableValue: taxableCredit,
          cgst: cgstPart.amount,
          sgst: sgstPart.amount,
          igst: 0,
          refundTotal: refundedAmt,
          reason: (b as { cancel_reason?: string | null }).cancel_reason || b.status,
        });
        creditNoteCgst = roundMoney(creditNoteCgst + cgstPart.amount);
        creditNoteSgst = roundMoney(creditNoteSgst + sgstPart.amount);
        creditNoteTaxReduction = roundMoney(creditNoteTaxReduction + taxCredit);
      }
      continue;
    }

    if (!FINAL_INVOICE_STATUSES.has(b.status)) {
      pendingBookingCount += 1;
      uncheckedOutBookingIds.push(b.id);
      continue;
    }

    finalizedBookingCount += 1;
    const rawStayRate = Number(b.tax_rate || 0);
    const stayRate =
      rawStayRate > 1
        ? rawStayRate / 100
        : rawStayRate > 0
          ? rawStayRate
          : Number(b.taxes || 0) > 0
            ? DEFAULT_ACCOMMODATION_GST_RATE
            : 0;
    const stayRatePercent = roundMoney(stayRate * 100);
    const stayGross = roundMoney(Number(b.amount || 0));
    const stayTaxes = roundMoney(Number(b.taxes || 0));
    const stayTaxable = roundMoney(Math.max(0, stayGross - stayTaxes));
    const [stayCgstLine, staySgstLine] = splitInvoiceGst(stayTaxes, stayRate);

    addSacLine(
      ACCOMMODATION_SAC,
      "Hotel Accommodation",
      stayRatePercent,
      stayTaxable,
      stayCgstLine.amount,
      staySgstLine.amount,
      0,
    );

    let chargesTaxableSum = 0;
    let chargesCgstSum = 0;
    let chargesSgstSum = 0;
    for (const ch of bCharges) {
      const food = isFoodCharge(ch);
      const rawChRate = Number((ch as { tax_rate?: number | null }).tax_rate ?? 0);
      let chRate = rawChRate > 1 ? rawChRate / 100 : rawChRate;
      let chTax = roundMoney(Number((ch as { tax_amount?: number | null }).tax_amount ?? 0));
      let chTaxable: number;

      if ((ch as { taxable_amount?: number | null }).taxable_amount != null) {
        chTaxable = roundMoney(Number((ch as { taxable_amount?: number | null }).taxable_amount));
      } else if (chTax > 0) {
        chTaxable = roundMoney(Math.max(0, Number(ch.amount || 0) - chTax));
      } else if (food && chRate === 0) {
        chRate = DEFAULT_FOOD_GST_RATE_DECIMAL;
        const gross = roundMoney(Number(ch.amount || 0));
        chTaxable = roundMoney(gross / (1 + chRate));
        chTax = roundMoney(Math.max(0, gross - chTaxable));
      } else if (chRate > 0) {
        const gross = roundMoney(Number(ch.amount || 0));
        chTaxable = roundMoney(gross / (1 + chRate));
        chTax = roundMoney(Math.max(0, gross - chTaxable));
      } else {
        chTaxable = roundMoney(Number(ch.amount || 0));
      }

      if (chTax > 0 && chRate === 0 && chTaxable > 0) {
        chRate = roundMoney(chTax / chTaxable);
      }

      const chRatePct = roundMoney(chRate * 100);
      const [cCgst, cSgst] = splitInvoiceGst(chTax, chRate);
      const { sac, desc } = inferChargeSacAndDesc(ch);
      addSacLine(sac, desc, chRatePct, chTaxable, cCgst.amount, cSgst.amount, 0);

      chargesTaxableSum = roundMoney(chargesTaxableSum + chTaxable);
      chargesCgstSum = roundMoney(chargesCgstSum + cCgst.amount);
      chargesSgstSum = roundMoney(chargesSgstSum + cSgst.amount);
    }

    const totalBookingTaxable = roundMoney(stayTaxable + chargesTaxableSum);
    const totalBookingCgst = roundMoney(stayCgstLine.amount + chargesCgstSum);
    const totalBookingSgst = roundMoney(staySgstLine.amount + chargesSgstSum);
    const totalBookingGross = roundMoney(totalBookingTaxable + totalBookingCgst + totalBookingSgst);

    if (totalBookingGross > 0 && totalBookingCgst + totalBookingSgst === 0) {
      zeroTaxFinalBookingIds.push(b.id);
    }

    outputTaxable = roundMoney(outputTaxable + totalBookingTaxable);
    outputCgst = roundMoney(outputCgst + totalBookingCgst);
    outputSgst = roundMoney(outputSgst + totalBookingSgst);

    const customer = b.customer_id ? input.customersById?.[b.customer_id] : undefined;
    const rawCustomerGstin = (customer?.gst_number ?? "").trim().toUpperCase();
    if (rawCustomerGstin && !isValidGstin(rawCustomerGstin)) {
      invalidGstinBookingIds.push(b.id);
    }

    if (rawCustomerGstin && isValidGstin(rawCustomerGstin)) {
      const pos = placeOfSupplyCode || extractStateCodeFromGstin(rawCustomerGstin) || "37";
      b2bInvoices.push({
        bookingId: b.id,
        bookingReference: b.booking_reference,
        invoiceNumber: formatInvoiceNumber(
          b.booking_reference,
          true,
          input.property.invoice_prefix,
          input.property.booking_prefix,
        ),
        invoiceDate: recDate,
        customerName: b.guest_name,
        companyName: customer?.company_name?.trim() || b.guest_name,
        customerGstin: rawCustomerGstin,
        placeOfSupplyCode: pos,
        taxRatePercent: stayRatePercent,
        taxableValue: totalBookingTaxable,
        cgst: totalBookingCgst,
        sgst: totalBookingSgst,
        igst: 0,
        invoiceTotal: totalBookingGross,
      });
    } else {
      const key = `${stayRatePercent}|${placeOfSupplyCode}`;
      const existing = b2cBuckets.get(key);
      if (existing) {
        existing.bookingCount += 1;
        existing.taxableValue = roundMoney(existing.taxableValue + totalBookingTaxable);
        existing.cgst = roundMoney(existing.cgst + totalBookingCgst);
        existing.sgst = roundMoney(existing.sgst + totalBookingSgst);
        existing.invoiceTotal = roundMoney(existing.invoiceTotal + totalBookingGross);
      } else {
        b2cBuckets.set(key, {
          taxRatePercent: stayRatePercent,
          placeOfSupplyCode,
          bookingCount: 1,
          taxableValue: totalBookingTaxable,
          cgst: totalBookingCgst,
          sgst: totalBookingSgst,
          igst: 0,
          invoiceTotal: totalBookingGross,
        });
      }
    }
  }

  // Walk-in / direct food orders (`paid_direct`, unposted to a booking folio) -> SAC 996331 at 5%
  for (const order of input.foodOrders ?? []) {
    if (!isPaidDirectFoodOrder(order)) continue;
    if (order.property_id && order.property_id !== propertyTax.propertyId) continue;
    const orderDate = (order.created_at || "").slice(0, 10);
    if (!orderDate || orderDate < start || orderDate > end) continue;

    paidDirectFoodCount += 1;
    const rawRate = Number(order.tax_rate || 0);
    const foodRate =
      rawRate > 1 ? rawRate / 100 : rawRate > 0 ? rawRate : DEFAULT_FOOD_GST_RATE_DECIMAL;
    const foodRatePct = roundMoney(foodRate * 100);
    const foodTotal = roundMoney(Number(order.total || 0));
    const foodTaxable =
      Number(order.subtotal || 0) > 0
        ? roundMoney(Number(order.subtotal))
        : roundMoney(foodTotal / (1 + foodRate));
    const foodTax =
      Number(order.taxes || 0) > 0
        ? roundMoney(Number(order.taxes))
        : roundMoney(Math.max(0, foodTotal - foodTaxable));
    const [fCgst, fSgst] = splitInvoiceGst(foodTax, foodRate);

    addSacLine(
      FOOD_SAC_CODE,
      "Restaurant & In-Room Dining",
      foodRatePct,
      foodTaxable,
      fCgst.amount,
      fSgst.amount,
      0,
    );

    outputTaxable = roundMoney(outputTaxable + foodTaxable);
    outputCgst = roundMoney(outputCgst + fCgst.amount);
    outputSgst = roundMoney(outputSgst + fSgst.amount);

    const b2cKey = `${foodRatePct}|${placeOfSupplyCode}`;
    const existing = b2cBuckets.get(b2cKey);
    if (existing) {
      existing.bookingCount += 1;
      existing.taxableValue = roundMoney(existing.taxableValue + foodTaxable);
      existing.cgst = roundMoney(existing.cgst + fCgst.amount);
      existing.sgst = roundMoney(existing.sgst + fSgst.amount);
      existing.invoiceTotal = roundMoney(existing.invoiceTotal + foodTaxable + foodTax);
    } else {
      b2cBuckets.set(b2cKey, {
        taxRatePercent: foodRatePct,
        placeOfSupplyCode,
        bookingCount: 1,
        taxableValue: foodTaxable,
        cgst: fCgst.amount,
        sgst: fSgst.amount,
        igst: 0,
        invoiceTotal: roundMoney(foodTaxable + foodTax),
      });
    }
  }

  // Input Tax Credit (ITC), Blocked ITC (Sec 17(2)/17(5)), RCM & Sec 40A(3) Cash Risks
  let inputExpensesCount = 0;
  let inputItcEligibleCount = 0;
  let eligibleItcCgst = 0;
  let eligibleItcSgst = 0;
  let eligibleItcIgst = 0;
  let blockedItcCgst = 0;
  let blockedItcSgst = 0;
  let blockedItcIgst = 0;
  let rcmCgst = 0;
  let rcmSgst = 0;
  let rcmIgst = 0;
  let missingVendorGstinCount = 0;
  const cashOver10kExpenses: FinanceExpenseRow[] = [];

  for (const exp of input.expenses ?? []) {
    if (!exp.active) continue;
    if (exp.property_id && exp.property_id !== propertyTax.propertyId) continue;
    const d = (exp.expense_date || "").slice(0, 10);
    if (!d || d < start || d > end) continue;

    inputExpensesCount += 1;
    const cgst = roundMoney(Number(exp.cgst_amount || 0));
    const sgst = roundMoney(Number(exp.sgst_amount || 0));
    const igst = roundMoney(Number(exp.igst_amount || 0));

    if (isCashSection40A3Risk(exp.payment_mode, exp.total_amount)) {
      cashOver10kExpenses.push(exp);
    }

    if (exp.is_rcm) {
      rcmCgst = roundMoney(rcmCgst + cgst);
      rcmSgst = roundMoney(rcmSgst + sgst);
      rcmIgst = roundMoney(rcmIgst + igst);
    }

    if (exp.itc_eligible) {
      inputItcEligibleCount += 1;
      if (!isValidGstin(exp.vendor_gstin) && !exp.is_rcm) {
        missingVendorGstinCount += 1;
      }
      eligibleItcCgst = roundMoney(eligibleItcCgst + cgst);
      eligibleItcSgst = roundMoney(eligibleItcSgst + sgst);
      eligibleItcIgst = roundMoney(eligibleItcIgst + igst);
    } else if (cgst + sgst + igst > 0) {
      blockedItcCgst = roundMoney(blockedItcCgst + cgst);
      blockedItcSgst = roundMoney(blockedItcSgst + sgst);
      blockedItcIgst = roundMoney(blockedItcIgst + igst);
    }
  }

  const periodManualRcm = roundMoney(Number(input.periodRow?.rcm_tax ?? 0));
  if (periodManualRcm > 0) {
    const half = roundMoney(periodManualRcm / 2);
    rcmCgst = roundMoney(rcmCgst + half);
    rcmSgst = roundMoney(rcmSgst + roundMoney(periodManualRcm - half));
  }

  const itcReversal = roundMoney(Number(input.periodRow?.itc_reversal ?? 0));
  const gstr2bAdjustment = roundMoney(Number(input.periodRow?.gstr2b_adjustment ?? 0));
  const otaTcsCredit = roundMoney(Number(input.periodRow?.ota_tcs_credit ?? 0));

  const netOutputCgst = roundMoney(Math.max(0, outputCgst - creditNoteCgst));
  const netOutputSgst = roundMoney(Math.max(0, outputSgst - creditNoteSgst));
  const outputTotalTax = roundMoney(netOutputCgst + netOutputSgst + outputIgst);
  const eligibleItcTotal = roundMoney(eligibleItcCgst + eligibleItcSgst + eligibleItcIgst);
  const blockedItcTotal = roundMoney(blockedItcCgst + blockedItcSgst + blockedItcIgst);
  const rcmTotal = roundMoney(rcmCgst + rcmSgst + rcmIgst);

  // Split ITC reversal proportionally across CGST/SGST when positive
  const reversalHalf = roundMoney(itcReversal / 2);
  const netCgstPayable = roundMoney(netOutputCgst + rcmCgst - eligibleItcCgst + reversalHalf);
  const netSgstPayable = roundMoney(
    netOutputSgst + rcmSgst - eligibleItcSgst + roundMoney(itcReversal - reversalHalf),
  );
  const netIgstPayable = roundMoney(outputIgst + rcmIgst - eligibleItcIgst);
  const netTaxPayableBeforeTcs = roundMoney(
    netCgstPayable + netSgstPayable + netIgstPayable + gstr2bAdjustment,
  );
  const netCashTaxPayable = roundMoney(netTaxPayableBeforeTcs - otaTcsCredit);

  const warnings: GstReconciliationWarning[] = [];
  if (!propertyTax.gstin) {
    warnings.push({
      code: "MISSING_PROPERTY_GSTIN",
      severity: "warning",
      message: `${propertyTax.propertyName} does not have a GSTIN configured in Branding Settings.`,
    });
  }
  if (invalidGstinBookingIds.length > 0) {
    warnings.push({
      code: "INVALID_CUSTOMER_GSTIN",
      severity: "warning",
      count: invalidGstinBookingIds.length,
      bookingIds: invalidGstinBookingIds,
      message: `${invalidGstinBookingIds.length} booking(s) have a malformed customer GSTIN and were placed in B2C.`,
    });
  }
  if (uncheckedOutBookingIds.length > 0) {
    warnings.push({
      code: "UNCHECKED_OUT_STAYS",
      severity: "info",
      count: uncheckedOutBookingIds.length,
      bookingIds: uncheckedOutBookingIds,
      message: `${uncheckedOutBookingIds.length} active booking(s) in this period are not yet Checked-Out and are excluded from finalized Tax Invoices.`,
    });
  }
  if (zeroTaxFinalBookingIds.length > 0) {
    warnings.push({
      code: "ZERO_TAX_FINAL_INVOICE",
      severity: "info",
      count: zeroTaxFinalBookingIds.length,
      bookingIds: zeroTaxFinalBookingIds,
      message: `${zeroTaxFinalBookingIds.length} finalized booking(s) carry ₹0 GST.`,
    });
  }
  if (missingVendorGstinCount > 0) {
    warnings.push({
      code: "MISSING_VENDOR_GSTIN_FOR_ITC",
      severity: "warning",
      count: missingVendorGstinCount,
      message: `${missingVendorGstinCount} ITC-eligible purchase bill(s) are missing a valid Vendor GSTIN.`,
    });
  }

  return {
    property: propertyTax,
    periodMonth: input.periodMonth,
    periodStart: start,
    periodEnd: end,
    recognitionBasis,
    status: input.periodRow?.status ?? "draft",
    finalizedBookingCount,
    pendingBookingCount,
    paidDirectFoodCount,
    b2bInvoices: b2bInvoices.sort((a, b) => a.invoiceDate.localeCompare(b.invoiceDate)),
    b2cSummary: [...b2cBuckets.values()].sort((a, b) => a.taxRatePercent - b.taxRatePercent),
    creditNotes,
    sacSummary: [...sacBuckets.values()].sort((a, b) => a.sacCode.localeCompare(b.sacCode)),
    inputExpensesCount,
    inputItcEligibleCount,
    cashOver10kExpenses,
    nonGstSecurityDepositsHeld,
    nonGstSecurityDepositsRefunded,
    gstr3b: {
      totalTurnover: outputTaxable,
      outputTaxable,
      outputCgst: netOutputCgst,
      outputSgst: netOutputSgst,
      outputIgst,
      outputTotalTax,
      creditNoteTaxReduction,
      eligibleItcCgst,
      eligibleItcSgst,
      eligibleItcIgst,
      eligibleItcTotal,
      blockedItcCgst,
      blockedItcSgst,
      blockedItcIgst,
      blockedItcTotal,
      rcmCgst,
      rcmSgst,
      rcmIgst,
      rcmTotal,
      itcReversal,
      gstr2bAdjustment,
      otaTcsCredit,
      netCgstPayable,
      netSgstPayable,
      netIgstPayable,
      netTaxPayableBeforeTcs,
      netCashTaxPayable,
    },
    warnings,
  };
}
