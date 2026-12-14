import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CASH_EXPENSE_40A3_LIMIT_INR,
  computeExpenseTaxBreakdown,
  computeItrPnlReport,
  computeMonthlyGstSummary,
  extractPanFromGstin,
  extractStateCodeFromGstin,
  getFinancialYearRange,
  getMonthDateRange,
  getPropertyTaxIdentity,
  isCashSection40A3Risk,
  mapCashTxToFinanceExpenseDraft,
  panSchema,
  resolveSupplyType,
  splitInclusiveExpenseTotal,
  stateCodeSchema,
} from "@/lib/finance";

const EXCELLA_PROP = {
  id: "hotel-excella",
  name: "Hotel Excella",
  legal_name: "Sanvi Group of Hotels",
  gstin: "37AABCS1234F1Z5",
  pan: "AABCS1234F",
  state_code: "37",
  gst_filing_frequency: "monthly",
  gst_recognition_basis: "checkout",
  booking_prefix: "HEXB-",
  invoice_prefix: "INV-",
};

const SUNRISE_PROP = {
  id: "hotel-the-sunrise-inn",
  name: "Hotel The Sunrise Inn",
  legal_name: "Sunrise Hospitality",
  gstin: "37AAKCS9999K1Z2",
  pan: "AAKCS9999K",
  state_code: "37",
  gst_filing_frequency: "monthly",
  gst_recognition_basis: "checkout",
  booking_prefix: "TSIB-",
  invoice_prefix: "INV-TSI-",
};

const makeBooking = (over: Record<string, unknown> = {}) => ({
  id: (over.id as string | undefined) ?? crypto.randomUUID(),
  user_id: "u1",
  property_id: "hotel-excella",
  customer_id: (over.customer_id as string | undefined) ?? "c1",
  source_quote_id: null,
  booking_reference: "HEXB-1001",
  guest_name: "Asha Rao",
  phone: "+919876543210",
  email: null,
  check_in: "2026-11-10",
  check_out: "2026-11-12",
  nights: 2,
  adults: 2,
  children: 0,
  guests: 2,
  room_details: "Oak Room",
  room_id: null,
  amount: 5250,
  advance_paid: 5250,
  subtotal: 5000,
  taxes: 250,
  tax_rate: 0.05,
  security_deposit_amount: 0,
  security_deposit_status: "none",
  notes: null,
  internal_notes: null,
  status: "Checked-Out",
  payment_status: "Paid",
  discount: 0,
  lead_source: null,
  created_at: "2026-11-09T10:00:00Z",
  updated_at: "2026-11-12T06:00:00Z",
  deleted_at: null,
  ...over,
});

describe("Finance Engine — Tax Identity & Helpers", () => {
  it("validates PAN, state codes, and extracts state/PAN from GSTIN", () => {
    expect(panSchema.parse("aabcs1234f")).toBe("AABCS1234F");
    expect(() => panSchema.parse("INVALID")).toThrow();
    expect(stateCodeSchema.parse("37")).toBe("37");
    expect(() => stateCodeSchema.parse("ABC")).toThrow();

    expect(extractStateCodeFromGstin("37AABCS1234F1Z5")).toBe("37");
    expect(extractPanFromGstin("37AABCS1234F1Z5")).toBe("AABCS1234F");
    expect(resolveSupplyType("37AABCS1234F1Z5", "29AAACB1234D1Z9")).toBe("inter");
    expect(resolveSupplyType("37", "37AABCS1234F1Z5")).toBe("intra");

    const id = getPropertyTaxIdentity({
      id: "hotel-the-sunrise-inn",
      name: "Hotel The Sunrise Inn",
      gstin: "37AAKCS9999K1Z2",
      pan: "AAKCS9999K",
    });
    expect(id.stateCode).toBe("37");
    expect(id.pan).toBe("AAKCS9999K");
    expect(id.recognitionBasis).toBe("checkout");
  });

  it("computes forward and inclusive GST split accurately and flags Sec 40A(3) cash expenses", () => {
    const intra = computeExpenseTaxBreakdown({
      base_amount: 10000,
      gst_rate_percent: 18,
      supply_type: "intra",
    });
    expect(intra.cgst_amount).toBe(900);
    expect(intra.sgst_amount).toBe(900);
    expect(intra.igst_amount).toBe(0);
    expect(intra.total_amount).toBe(11800);

    const inter = computeExpenseTaxBreakdown({
      base_amount: 10000,
      gst_rate_percent: 18,
      supply_type: "inter",
    });
    expect(inter.cgst_amount).toBe(0);
    expect(inter.sgst_amount).toBe(0);
    expect(inter.igst_amount).toBe(1800);
    expect(inter.total_amount).toBe(11800);

    const inclusive = splitInclusiveExpenseTotal(1180, 18, "intra");
    expect(inclusive.base_amount).toBe(1000);
    expect(inclusive.cgst_amount).toBe(90);
    expect(inclusive.sgst_amount).toBe(90);

    expect(isCashSection40A3Risk("Cash", CASH_EXPENSE_40A3_LIMIT_INR)).toBe(false);
    expect(isCashSection40A3Risk("Cash", CASH_EXPENSE_40A3_LIMIT_INR + 1)).toBe(true);
    expect(isCashSection40A3Risk("Bank Transfer", 25000)).toBe(false);

    const draft = mapCashTxToFinanceExpenseDraft({
      id: "tx-1",
      user_id: "u1",
      property_id: "hotel-excella",
      kind: "expense",
      type_name: "Electricity Bill",
      description: "APEPDCL counter cash",
      guest_name: null,
      guest_mobile: null,
      room_number: null,
      booking_id: null,
      customer_id: null,
      staff_id: "s1",
      staff_name: "Raju",
      amount: 1800,
      notes: null,
      occurred_at: "2026-11-15T10:00:00Z",
      active: true,
      modified_by: null,
      created_at: "2026-11-15T10:00:00Z",
      updated_at: "2026-11-15T10:00:00Z",
    });
    expect(draft.itr_head).toBe("Utilities & Power");
    expect(draft.source_cash_tx_id).toBe("tx-1");
    expect(draft.payment_mode).toBe("Cash");
  });
});

describe("Finance Engine — Monthly GST Engine (GSTR-1 & GSTR-3B)", () => {
  it("separates B2B, B2C, SAC 996311/996331, Credit Notes, Deposits, and ITC cleanly", () => {
    expect(getMonthDateRange("2026-11")).toEqual({
      start: "2026-11-01",
      end: "2026-11-30",
    });

    const b2bBooking = makeBooking({
      id: "b-b2b",
      booking_reference: "HEXB-B2B1",
      customer_id: "cust-corp",
      amount: 10500,
      subtotal: 10000,
      taxes: 500,
      security_deposit_amount: 3000,
      security_deposit_status: "held",
    });
    const b2cBooking = makeBooking({
      id: "b-b2c",
      booking_reference: "HEXB-B2C1",
      customer_id: "cust-ind",
      amount: 5250,
      subtotal: 5000,
      taxes: 250,
    });
    const cancelledBooking = makeBooking({
      id: "b-can",
      booking_reference: "HEXB-CAN1",
      status: "Cancelled",
      cancel_refund_amount: 2100,
      cancel_reason: "Guest cancelled",
    });
    const deletedBooking = makeBooking({
      id: "b-del",
      booking_reference: "HEXB-DEL1",
      deleted_at: "2026-11-12T12:00:00Z",
    });
    const checkedInBooking = makeBooking({
      id: "b-open",
      booking_reference: "HEXB-OPEN",
      status: "Checked-In",
      check_out: "2026-11-28",
    });

    const summary = computeMonthlyGstSummary({
      property: EXCELLA_PROP,
      periodMonth: "2026-11",
      bookings: [b2bBooking, b2cBooking, cancelledBooking, deletedBooking, checkedInBooking],
      bookingCharges: [
        {
          id: "ch-food",
          user_id: "u1",
          booking_id: "b-b2b",
          item_id: null,
          category: "Food",
          other_description: "Room Service",
          quantity: 1,
          unit_price: 1050,
          amount: 1050,
          standard_unit_price: null,
          price_overridden: false,
          added_by: "Staff",
          occurred_at: "2026-11-11T20:00:00Z",
          notes: null,
          sac_code: "996331",
          tax_rate: 0.05,
          taxable_amount: 1000,
          tax_amount: 50,
          created_at: "2026-11-11T20:00:00Z",
          updated_at: "2026-11-11T20:00:00Z",
        },
      ],
      customersById: {
        "cust-corp": {
          id: "cust-corp",
          company_name: "Bengaluru Tech Pvt Ltd",
          // Out-of-state corporate GSTIN (29 = Karnataka); hotel PoS remains 37 (CGST+SGST)
          gst_number: "29AAACB1234D1Z9",
        },
        "cust-ind": {
          id: "cust-ind",
          guest_name: "Asha Rao",
          gst_number: null,
        },
      },
      expenses: [
        {
          id: "exp-1",
          property_id: "hotel-excella",
          expense_date: "2026-11-15",
          vendor_id: "v1",
          vendor_name: "OTA Partner",
          vendor_gstin: "27AAACO1234L1Z1",
          vendor_state_code: "27",
          expense_type_id: null,
          category_name: "OTA Commission",
          itr_head: "OTA & Channel Commissions",
          description: "Nov Commission",
          invoice_number: "MMT-001",
          invoice_date: "2026-11-15",
          payment_mode: "OTA Deduction",
          supply_type: "inter",
          gst_rate_percent: 18,
          base_amount: 2000,
          cgst_amount: 0,
          sgst_amount: 0,
          igst_amount: 360,
          total_amount: 2360,
          itc_eligible: true,
          is_rcm: false,
          is_capex: false,
          tds_amount: 20,
          source_cash_tx_id: null,
          attachment_path: null,
          notes: null,
          active: true,
          created_by: null,
          updated_by: null,
          created_at: "2026-11-15T00:00:00Z",
          updated_at: "2026-11-15T00:00:00Z",
        },
      ],
      periodRow: {
        id: "gp-1",
        property_id: "hotel-excella",
        period_month: "2026-11",
        gstin: EXCELLA_PROP.gstin,
        recognition_basis: "checkout",
        status: "reviewed",
        itc_reversal: 0,
        rcm_tax: 0,
        gstr2b_adjustment: 0,
        ota_tcs_credit: 40,
        arn_number: null,
        filed_at: null,
        filed_by: null,
        snapshot: null,
        notes: null,
        created_at: "2026-11-30T00:00:00Z",
        updated_at: "2026-11-30T00:00:00Z",
      },
    });

    expect(summary.finalizedBookingCount).toBe(2);
    expect(summary.pendingBookingCount).toBe(1);
    expect(summary.nonGstSecurityDepositsHeld).toBe(3000);

    // B2B has hotel PoS 37 even though guest GSTIN starts with 29
    expect(summary.b2bInvoices).toHaveLength(1);
    expect(summary.b2bInvoices[0]).toMatchObject({
      invoiceNumber: "INV-HEXB-B2B1",
      customerGstin: "29AAACB1234D1Z9",
      placeOfSupplyCode: "37",
      taxableValue: 11000,
      cgst: 275,
      sgst: 275,
      igst: 0,
    });

    expect(summary.b2cSummary).toHaveLength(1);
    expect(summary.b2cSummary[0]).toMatchObject({
      bookingCount: 1,
      taxableValue: 5000,
      cgst: 125,
      sgst: 125,
    });

    expect(summary.creditNotes).toHaveLength(1);
    expect(summary.creditNotes[0].taxableValue).toBe(2000);

    expect(summary.sacSummary.map((s) => s.sacCode)).toEqual(["996311", "996331"]);

    // Output tax = 275+275 + 125+125 = 800 minus Credit Note tax 100 = 700; Eligible ITC = 360 IGST; OTA TCS = 40 -> Net cash = 300
    expect(summary.gstr3b.creditNoteTaxReduction).toBe(100);
    expect(summary.gstr3b.outputTotalTax).toBe(700);
    expect(summary.gstr3b.eligibleItcIgst).toBe(360);
    expect(summary.gstr3b.netTaxPayableBeforeTcs).toBe(340);
    expect(summary.gstr3b.netCashTaxPayable).toBe(300);
    expect(summary.warnings.some((w) => w.code === "UNCHECKED_OUT_STAYS")).toBe(true);
  });
});

describe("Finance Engine — Dual-Mode ITR & Annual P&L (Per-PAN & Consolidated)", () => {
  it("supports single-property CA schedules per PAN, consolidated Sanvi Group P&L, and zero cash double-counting", () => {
    expect(getFinancialYearRange(2026)).toEqual({
      fyStart: "2026-04-01",
      fyEnd: "2027-03-31",
      fyLabel: "FY 2026-27",
    });

    const excellaStay = makeBooking({
      id: "ex-1",
      property_id: "hotel-excella",
      check_in: "2026-05-10",
      check_out: "2026-05-12",
      amount: 10500,
      taxes: 500,
      advance_paid: 8000, // 2500 receivable
      security_deposit_amount: 2000,
      security_deposit_status: "held",
    });
    const sunriseStay = makeBooking({
      id: "su-1",
      property_id: "hotel-the-sunrise-inn",
      booking_reference: "TSIB-2001",
      check_in: "2026-06-01",
      check_out: "2026-06-03",
      amount: 5250,
      taxes: 250,
      advance_paid: 5250,
    });

    const cashTransactions: Array<Parameters<typeof computeItrPnlReport>[0]["cashTransactions"] extends Array<infer T> | undefined ? T : never> = [
      // Linked to finance_expenses (must NOT be double-counted)
      {
        id: "cash-linked",
        property_id: "hotel-excella",
        kind: "expense",
        type_name: "Electricity Bill",
        amount: 4000,
        occurred_at: "2026-05-15T10:00:00Z",
        active: true,
      },
      // Unlinked cash expense (must be included automatically, plus trigger Sec 40A(3) > 10k alert)
      {
        id: "cash-unlinked",
        property_id: "hotel-the-sunrise-inn",
        kind: "expense",
        type_name: "Plumbing Repair",
        description: "Emergency motor replacement",
        amount: 12500,
        occurred_at: "2026-06-10T10:00:00Z",
        active: true,
      },
    ];

    const financeExpenses: Array<NonNullable<Parameters<typeof computeItrPnlReport>[0]["financeExpenses"]>[number]> = [
      {
        id: "fe-1",
        property_id: "hotel-excella",
        expense_date: "2026-05-15",
        category_name: "Electricity Bill",
        itr_head: "Utilities & Power",
        payment_mode: "Cash",
        supply_type: "intra",
        gst_rate_percent: 0,
        base_amount: 4000,
        cgst_amount: 0,
        sgst_amount: 0,
        igst_amount: 0,
        total_amount: 4000,
        itc_eligible: false,
        is_rcm: false,
        is_capex: false,
        tds_amount: 0,
        source_cash_tx_id: "cash-linked",
        active: true,
      },
      {
        id: "fe-capex",
        property_id: "hotel-excella",
        expense_date: "2026-07-01",
        category_name: "AC Purchase",
        itr_head: "Capital Expenditure (Capex)",
        payment_mode: "Bank Transfer",
        supply_type: "intra",
        gst_rate_percent: 28,
        base_amount: 30000,
        cgst_amount: 4200,
        sgst_amount: 4200,
        igst_amount: 0,
        total_amount: 38400,
        itc_eligible: true,
        is_rcm: false,
        is_capex: true,
        tds_amount: 0,
        source_cash_tx_id: null,
        active: true,
      },
    ];

    const salaryPayments: Array<NonNullable<Parameters<typeof computeItrPnlReport>[0]["salaryPayments"]>[number]> = [
      {
        id: "sal-1",
        staff_id: "st-1",
        property_id: "hotel-excella",
        month: "2026-05",
        gross: 15000,
        net: 15000,
        paid_amount: 15000,
        paid_at: "2026-06-02T10:00:00Z",
        payment_mode: "Bank Transfer",
        tds_deduction: 0,
      },
    ];

    // 1. Single-property view for Hotel The Sunrise Inn (separate legacy PAN)
    const sunriseOnly = computeItrPnlReport({
      properties: [EXCELLA_PROP, SUNRISE_PROP],
      scope: "single",
      propertyId: "hotel-the-sunrise-inn",
      fyStartYear: 2026,
      bookings: [excellaStay, sunriseStay],
      financeExpenses,
      cashTransactions,
      salaryPayments,
    });

    expect(sunriseOnly.byProperty).toHaveLength(1);
    expect(sunriseOnly.byPan).toHaveLength(1);
    expect(sunriseOnly.byPan[0].pan).toBe("AAKCS9999K");
    expect(sunriseOnly.totals.grossRevenueNetOfGst).toBe(5000);
    expect(sunriseOnly.totals.operatingExpenses).toBe(12500);
    expect(sunriseOnly.cashOver10kAlerts).toHaveLength(1);

    // 2. Consolidated Group view across both PANs
    const consolidated = computeItrPnlReport({
      properties: [EXCELLA_PROP, SUNRISE_PROP],
      scope: "consolidated",
      fyStartYear: 2026,
      bookings: [excellaStay, sunriseStay],
      financeExpenses,
      cashTransactions,
      salaryPayments,
    });

    expect(consolidated.byProperty).toHaveLength(2);
    expect(consolidated.byPan).toHaveLength(2);
    expect(consolidated.totals.accommodationRevenueNet).toBe(15000);
    // Excella: 4000 (cash-linked, NOT 8000!) + 15000 (salary) = 19000; Sunrise: 12500 -> Total 31500
    expect(consolidated.totals.operatingExpenses).toBe(31500);
    expect(consolidated.totals.capexTotal).toBe(30000); // ex-GST since ITC claimed
    expect(consolidated.totals.inputItcClaimed).toBe(8400);
    expect(consolidated.totals.securityDepositsHeldLiability).toBe(2000);
    expect(consolidated.totals.pendingGuestReceivables).toBe(2500);
  });
});

describe("Finance Engine — Migration & Permissions Contract", () => {
  it("registers migration 0051 and documents finance permissions", () => {
    const root = resolve(__dirname, "..");
    const journal = JSON.parse(
      readFileSync(resolve(root, "drizzle/migrations/meta/_journal.json"), "utf8"),
    );
    const entry = journal.entries.find(
      (e: { tag: string }) => e.tag === "0051_finance_engine_phase_1",
    );
    expect(entry?.tag).toBe("0051_finance_engine_phase_1");

    const sql = readFileSync(
      resolve(root, "drizzle/migrations/0051_finance_engine_phase_1.sql"),
      "utf8",
    );
    expect(sql).toContain("ADD COLUMN IF NOT EXISTS pan text");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.finance_expenses");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.gst_filing_periods");
    expect(sql).toContain("'finance.view'");
    expect(sql).toContain("'finance.manage'");

    const permsDoc = readFileSync(resolve(root, "docs/permissions.md"), "utf8");
    expect(permsDoc).toContain("finance.view");
    expect(permsDoc).toContain("finance.manage");
  });
});
