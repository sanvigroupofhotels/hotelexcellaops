export type GstFilingFrequency = "monthly" | "qrmp";
export type GstRecognitionBasis = "checkout" | "checkin" | "payment";
export type GstPeriodStatus = "draft" | "reviewed" | "filed";
export type ExpensePaymentMode =
  | "Cash"
  | "Bank Transfer"
  | "UPI"
  | "Card"
  | "OTA Deduction"
  | "Other";
export type SupplyType = "intra" | "inter";

export const ITR_EXPENSE_HEADS = [
  "Staff Salaries & Wages",
  "Staff Welfare & Advances",
  "Utilities & Power",
  "Repairs & Maintenance",
  "Housekeeping & Laundry",
  "Kitchen & F&B Purchases",
  "OTA & Channel Commissions",
  "Payment Gateway Charges",
  "Rent & Lease",
  "Marketing & Sales",
  "Professional & Legal Fees",
  "Capital Expenditure (Capex)",
  "Other Operating Expense",
] as const;

export type ItrExpenseHead = (typeof ITR_EXPENSE_HEADS)[number] | string;

export interface PropertyTaxIdentity {
  propertyId: string;
  propertyName: string;
  legalName: string;
  gstin: string | null;
  pan: string | null;
  panDerivedFromGstin: string | null;
  stateCode: string | null;
  filingFrequency: GstFilingFrequency;
  recognitionBasis: GstRecognitionBasis;
}

export interface FinanceExpenseRow {
  id: string;
  property_id: string;
  expense_date: string;
  vendor_id: string | null;
  vendor_name: string | null;
  vendor_gstin: string | null;
  vendor_state_code: string | null;
  expense_type_id: string | null;
  category_name: string;
  itr_head: string;
  description: string | null;
  invoice_number: string | null;
  invoice_date: string | null;
  payment_mode: ExpensePaymentMode;
  supply_type: SupplyType;
  gst_rate_percent: number;
  base_amount: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  total_amount: number;
  itc_eligible: boolean;
  is_rcm: boolean;
  is_capex: boolean;
  tds_amount: number;
  source_cash_tx_id: string | null;
  attachment_path: string | null;
  notes: string | null;
  active: boolean;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface FinanceExpenseInput {
  property_id?: string;
  expense_date: string;
  vendor_id?: string | null;
  vendor_name?: string | null;
  vendor_gstin?: string | null;
  vendor_state_code?: string | null;
  expense_type_id?: string | null;
  category_name: string;
  itr_head: string;
  description?: string | null;
  invoice_number?: string | null;
  invoice_date?: string | null;
  payment_mode: ExpensePaymentMode;
  supply_type?: SupplyType;
  gst_rate_percent?: number;
  base_amount: number;
  cgst_amount?: number;
  sgst_amount?: number;
  igst_amount?: number;
  total_amount?: number;
  itc_eligible?: boolean;
  is_rcm?: boolean;
  is_capex?: boolean;
  tds_amount?: number;
  source_cash_tx_id?: string | null;
  attachment_path?: string | null;
  notes?: string | null;
}

export interface GstFilingPeriodRow {
  id: string;
  property_id: string;
  period_month: string;
  gstin: string | null;
  recognition_basis: GstRecognitionBasis;
  status: GstPeriodStatus;
  itc_reversal: number;
  rcm_tax: number;
  gstr2b_adjustment: number;
  ota_tcs_credit: number;
  arn_number: string | null;
  filed_at: string | null;
  filed_by: string | null;
  snapshot: Record<string, unknown> | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface Gstr1B2BEntry {
  bookingId: string;
  bookingReference: string;
  invoiceNumber: string;
  invoiceDate: string;
  customerName: string;
  companyName: string;
  customerGstin: string;
  placeOfSupplyCode: string;
  taxRatePercent: number;
  taxableValue: number;
  cgst: number;
  sgst: number;
  igst: number;
  invoiceTotal: number;
}

export interface Gstr1B2CSummaryRow {
  taxRatePercent: number;
  placeOfSupplyCode: string;
  bookingCount: number;
  taxableValue: number;
  cgst: number;
  sgst: number;
  igst: number;
  invoiceTotal: number;
}

export interface Gstr1CreditNoteEntry {
  bookingId: string;
  bookingReference: string;
  guestName: string;
  customerGstin: string | null;
  noteDate: string;
  taxableValue: number;
  cgst: number;
  sgst: number;
  igst: number;
  refundTotal: number;
  reason: string;
}

export interface Gstr1SacSummaryRow {
  sacCode: string;
  description: string;
  taxRatePercent: number;
  taxableValue: number;
  cgst: number;
  sgst: number;
  igst: number;
  totalValue: number;
}

export interface Gstr3BSummary {
  totalTurnover: number;
  outputTaxable: number;
  outputCgst: number;
  outputSgst: number;
  outputIgst: number;
  outputTotalTax: number;
  creditNoteTaxReduction: number;
  eligibleItcCgst: number;
  eligibleItcSgst: number;
  eligibleItcIgst: number;
  eligibleItcTotal: number;
  blockedItcCgst: number;
  blockedItcSgst: number;
  blockedItcIgst: number;
  blockedItcTotal: number;
  rcmCgst: number;
  rcmSgst: number;
  rcmIgst: number;
  rcmTotal: number;
  itcReversal: number;
  gstr2bAdjustment: number;
  otaTcsCredit: number;
  netCgstPayable: number;
  netSgstPayable: number;
  netIgstPayable: number;
  netTaxPayableBeforeTcs: number;
  netCashTaxPayable: number;
}

export interface GstReconciliationWarning {
  code:
    | "MISSING_PROPERTY_GSTIN"
    | "INVALID_CUSTOMER_GSTIN"
    | "UNCHECKED_OUT_STAYS"
    | "ZERO_TAX_FINAL_INVOICE"
    | "MISSING_VENDOR_GSTIN_FOR_ITC";
  severity: "warning" | "info";
  message: string;
  count?: number;
  bookingIds?: string[];
}

export interface GstPeriodSummary {
  property: PropertyTaxIdentity;
  periodMonth: string;
  periodStart: string;
  periodEnd: string;
  recognitionBasis: GstRecognitionBasis;
  status: GstPeriodStatus;
  finalizedBookingCount: number;
  pendingBookingCount: number;
  paidDirectFoodCount: number;
  b2bInvoices: Gstr1B2BEntry[];
  b2cSummary: Gstr1B2CSummaryRow[];
  creditNotes: Gstr1CreditNoteEntry[];
  sacSummary: Gstr1SacSummaryRow[];
  inputExpensesCount: number;
  inputItcEligibleCount: number;
  cashOver10kExpenses: FinanceExpenseRow[];
  nonGstSecurityDepositsHeld: number;
  nonGstSecurityDepositsRefunded: number;
  gstr3b: Gstr3BSummary;
  warnings: GstReconciliationWarning[];
}

export type ItrReportScope = "single" | "consolidated";

export interface ItrHeadBreakdownRow {
  itrHead: string;
  cashAmount: number;
  nonCashAmount: number;
  totalAmount: number;
  gstClaimedAsItc: number;
  entryCount: number;
}

export interface ItrPropertySummary {
  propertyId: string;
  propertyName: string;
  legalName: string;
  pan: string | null;
  gstin: string | null;
  accommodationRevenueNet: number;
  foodAndChargesRevenueNet: number;
  discountsAndRefunds: number;
  grossRevenueNetOfGst: number;
  operatingExpenses: number;
  capexTotal: number;
  netOperatingProfit: number;
  outputGstCollected: number;
  inputItcClaimed: number;
  tdsDeductedOnExpenses: number;
  tdsDeductedOnSalaries: number;
  securityDepositsHeldLiability: number;
  pendingGuestReceivables: number;
  cashOver10kCount: number;
  cashOver10kTotal: number;
}

export interface ItrPanGroupSummary {
  pan: string;
  propertyIds: string[];
  propertyNames: string[];
  grossRevenueNetOfGst: number;
  operatingExpenses: number;
  capexTotal: number;
  netOperatingProfit: number;
}

export interface ItrCashOver10kAlert {
  id: string;
  source: "finance_expense" | "cash_transaction";
  propertyId: string;
  date: string;
  description: string;
  amount: number;
}

export interface ItrPnlReport {
  scope: ItrReportScope;
  fyStart: string;
  fyEnd: string;
  fyLabel: string;
  totals: {
    accommodationRevenueNet: number;
    foodAndChargesRevenueNet: number;
    discountsAndRefunds: number;
    grossRevenueNetOfGst: number;
    operatingExpenses: number;
    payrollExpenses: number;
    capexTotal: number;
    netOperatingProfit: number;
    outputGstCollected: number;
    inputItcClaimed: number;
    tdsDeductedTotal: number;
    securityDepositsHeldLiability: number;
    pendingGuestReceivables: number;
  };
  expenseHeads: ItrHeadBreakdownRow[];
  byProperty: ItrPropertySummary[];
  byPan: ItrPanGroupSummary[];
  cashOver10kAlerts: ItrCashOver10kAlert[];
}
