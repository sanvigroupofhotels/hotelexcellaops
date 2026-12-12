import type { BookingRow } from "@/lib/bookings-api";
import type { BookingChargeRow } from "@/lib/booking-charges-api";
import type { BookingPaymentRow } from "@/lib/booking-payments-api";
import { ACCOMMODATION_SAC, formatInvoiceNumber, splitInvoiceGst } from "@/lib/invoice-document";
import { FOOD_SAC_CODE } from "@/lib/food-ordering-core";
import { roundMoney } from "@/lib/finance/expenses-core";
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
  status: string;
  paid_direct?: boolean | null;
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

function inferChargeSacAndDesc(charge: BookingChargeRow): { sac: string; desc: string } {
  const explicitSac = (charge as { sac_code?: string | null }).sac_code?.trim();
  const cat = (charge.category || "").toLowerCase();
  if (explicitSac) {
    return {
      sac: explicitSac,
      desc: explicitSac === FOOD_SAC_CODE ? "Restaurant / Room Service (F&B)" : charge.category,
    };
  }
  if (cat === "food" || cat.includes("food") || cat.includes("f&b")) {
    return { sac: FOOD_SAC_CODE, desc: "Restaurant / Room Service (F&B)" };
  }
  if (cat.includes("laundry")) {
    return { sac: "999712", desc: "Laundry Services" };
  }
  return { sac: ACCOMMODATION_SAC, desc: "Hotel Accommodation & Stay Extras" };
}

/**
 * Pure monthly GST aggregator (GSTR-1 + GSTR-3B) for a single property/GSTIN.
 * Follows Indian GST Place of Supply Sec 12(3)(b): hotel accommodation & ancillary
 * stay services are supplied at the hotel's location (always CGST + SGST).
 */
export function computeMonthlyGstSummary(input: ComputeMonthlyGstInput): GstPeriodSummary {
  const propertyTax = getPropertyTaxIdentity(input.property);
  const { start, end } = getMonthDateRange(input.periodMonth);
  const recognitionBasis = input.recognitionBasis ?? input.periodRow?.recognition_basis ?? propertyTax.recognitionBasis;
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
  let nonGstSecurityDepositsHeld = 0;
  let nonGstSecurityDepositsRefunded = 0;

  let outputTaxable = 0;
  let outputCgst = 0;
  let outputSgst = 0;
  const outputIgst = 0;
  let creditNoteTaxReduction = 0;

  const addSacLine = (sacCode: string, description: string, taxRatePercent: number, taxable: number, cgst: number, sgst: number) => {
    const key = `${sacCode}|${taxRatePercent}`;
    const existing = sacBuckets.get(key);
    if (existing) {
      existing.taxableValue = roundMoney(existing.taxableValue + taxable);
      existing.cgst = roundMoney(existing.cgst + cgst);
      existing.sgst = roundMoney(existing.sgst + sgst);
      existing.totalValue = roundMoney(existing.taxableValue + existing.cgst + existing.sgst + existing.igst);
    } else {
      sacBuckets.set(key, {
        sacCode,
        description,
        taxRatePercent,
        taxableValue: roundMoney(taxable),
        cgst: roundMoney(cgst),
        sgst: roundMoney(sgst),
        igst: 0,
        totalValue: roundMoney(taxable + cgst + sgst),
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
        const rate = Number(b.tax_rate || 0);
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
    const stayRate = Number(b.tax_rate || 0);
    const stayRatePercent = roundMoney(stayRate * 100);
    const stayGross = roundMoney(Number(b.amount || 0));
    const stayTaxes = roundMoney(Number(b.taxes || 0));
    const stayTaxable = roundMoney(Math.max(0, stayGross - stayTaxes));
    const [stayCgstLine, staySgstLine] = splitInvoiceGst(stayTaxes, stayRate);

    addSacLine(
      ACCOMMODATION_SAC,
      "Hotel Accommodation & Stay Extras",
      stayRatePercent,
      stayTaxable,
      stayCgstLine.amount,
      staySgstLine.amount,
    );

    let chargesTaxableSum = 0;
    let chargesCgstSum = 0;
    let chargesSgstSum = 0;
    for (const ch of bCharges) {
      const chTax = roundMoney(Number((ch as { tax_amount?: number | null }).tax_amount ?? 0));
      const chTaxable = roundMoney(
        (ch as { taxable_amount?: number | null }).taxable_amount != null
          ? Number((ch as { taxable_amount?: number | null }).taxable_amount)
          : Math.max(0, Number(ch.amount || 0) - chTax),
      );
      const rawChRate = Number((ch as { tax_rate?: number | null }).tax_rate ?? 0);
      const chRate = rawChRate > 1 ? rawChRate / 100 : rawChRate;
      const chRatePct = roundMoney(chRate * 100);
      const [cCgst, cSgst] = splitInvoiceGst(chTax, chRate);
      const { sac, desc } = inferChargeSacAndDesc(ch);
      addSacLine(sac, desc, chRatePct, chTaxable, cCgst.amount, cSgst.amount);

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

  // Walk-in / counter food sales (paid_direct) are not on any booking folio, so they would
  // otherwise be missing from F&B turnover, SAC 996331 and GSTR-3B output tax.
  for (const o of input.foodOrders ?? []) {
    if (!isPaidDirectFoodOrder(o as any)) continue;
    if (o.property_id && o.property_id !== propertyTax.propertyId) continue;
    const d = (o.created_at || "").slice(0, 10);
    if (!d || d < start || d > end) continue;

    const rawRate = Number(o.tax_rate ?? 0.05);
    const rate = rawRate > 1 ? rawRate / 100 : rawRate;
    const ratePct = roundMoney(rate * 100);
    const tax = roundMoney(Number(o.taxes || 0));
    const taxable = roundMoney(Number(o.subtotal || 0));
    const [fCgst, fSgst] = splitInvoiceGst(tax, rate);
    addSacLine(FOOD_SAC_CODE, "Restaurant / Room Service (F&B)", ratePct, taxable, fCgst.amount, fSgst.amount);

    outputTaxable = roundMoney(outputTaxable + taxable);
    outputCgst = roundMoney(outputCgst + fCgst.amount);
    outputSgst = roundMoney(outputSgst + fSgst.amount);

    const gross = roundMoney(taxable + fCgst.amount + fSgst.amount);
    const key = `${ratePct}|${placeOfSupplyCode}`;
    const existing = b2cBuckets.get(key);
    if (existing) {
      existing.bookingCount += 1;
      existing.taxableValue = roundMoney(existing.taxableValue + taxable);
      existing.cgst = roundMoney(existing.cgst + fCgst.amount);
      existing.sgst = roundMoney(existing.sgst + fSgst.amount);
      existing.invoiceTotal = roundMoney(existing.invoiceTotal + gross);
    } else {
      b2cBuckets.set(key, {
        taxRatePercent: ratePct,
        placeOfSupplyCode,
        bookingCount: 1,
        taxableValue: taxable,
        cgst: fCgst.amount,
        sgst: fSgst.amount,
        igst: 0,
        invoiceTotal: gross,
      });
    }
  }

  // Input Tax Credit (ITC) & RCM from finance_expenses
  let inputExpensesCount = 0;
  let inputItcEligibleCount = 0;
  let eligibleItcCgst = 0;
  let eligibleItcSgst = 0;
  let eligibleItcIgst = 0;
  let rcmCgst = 0;
  let rcmSgst = 0;
  let rcmIgst = 0;
  let missingVendorGstinCount = 0;

  for (const exp of input.expenses ?? []) {
    if (!exp.active) continue;
    if (exp.property_id && exp.property_id !== propertyTax.propertyId) continue;
    const d = (exp.expense_date || "").slice(0, 10);
    if (!d || d < start || d > end) continue;

    inputExpensesCount += 1;
    const cgst = roundMoney(Number(exp.cgst_amount || 0));
    const sgst = roundMoney(Number(exp.sgst_amount || 0));
    const igst = roundMoney(Number(exp.igst_amount || 0));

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

  const outputTotalTax = roundMoney(outputCgst + outputSgst + outputIgst);
  const eligibleItcTotal = roundMoney(eligibleItcCgst + eligibleItcSgst + eligibleItcIgst);
  const rcmTotal = roundMoney(rcmCgst + rcmSgst + rcmIgst);

  // Split ITC reversal proportionally across CGST/SGST when positive
  const reversalHalf = roundMoney(itcReversal / 2);
  const netCgstPayable = roundMoney(outputCgst + rcmCgst - eligibleItcCgst + reversalHalf);
  const netSgstPayable = roundMoney(outputSgst + rcmSgst - eligibleItcSgst + roundMoney(itcReversal - reversalHalf));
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
    b2bInvoices: b2bInvoices.sort((a, b) => a.invoiceDate.localeCompare(b.invoiceDate)),
    b2cSummary: [...b2cBuckets.values()].sort((a, b) => a.taxRatePercent - b.taxRatePercent),
    creditNotes,
    sacSummary: [...sacBuckets.values()].sort((a, b) => a.sacCode.localeCompare(b.sacCode)),
    inputExpensesCount,
    inputItcEligibleCount,
    nonGstSecurityDepositsHeld,
    nonGstSecurityDepositsRefunded,
    gstr3b: {
      outputTaxable,
      outputCgst,
      outputSgst,
      outputIgst,
      outputTotalTax,
      creditNoteTaxReduction,
      eligibleItcCgst,
      eligibleItcSgst,
      eligibleItcIgst,
      eligibleItcTotal,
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
