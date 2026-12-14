import { describe, expect, it } from "vitest";
import { financeChildren, getVisibleGroupItems } from "@/components/app-sidebar";
import { toCSV } from "@/lib/csv";
import {
  buildExpensesExportRows,
  buildGstr1B2BRows,
  buildGstr1B2CRows,
  buildGstr1CreditNoteRows,
  buildGstr1ExcelSheets,
  buildGstr1SacRows,
  buildGstr1UnifiedRows,
  buildGstr3BSummaryRows,
  buildItrPnlExportRows,
  buildXlsxWorkbook,
  computeExpenseTaxBreakdown,
  computeItrPnlReport,
  computeMonthlyGstSummary,
  extractStateCodeFromGstin,
  isCashSection40A3Risk,
  listFinanceExpenses,
  listFinanceExpensesPage,
  mapCashTxToFinanceExpenseDraft,
  renderGstr3BSummaryPdf,
  resolveSupplyType,
  splitInclusiveExpenseTotal,
} from "@/lib/finance";

const EXCELLA = {
  id: "hotel-excella",
  name: "Hotel Excella",
  legal_name: "Sanvi Group of Hotels",
  gstin: "37AABCS1234F1Z5",
  pan: "AABCS1234F",
  state_code: "37",
  booking_prefix: "HEXB-",
  invoice_prefix: "INV-",
};

const SUNRISE = {
  id: "hotel-the-sunrise-inn",
  name: "Hotel The Sunrise Inn",
  legal_name: "Sunrise Hospitality",
  gstin: "37AAKCS9999K1Z2",
  pan: "AAKCS9999K",
  state_code: "37",
  booking_prefix: "TSIB-",
  invoice_prefix: "INV-TSI-",
};

const makeBooking = (over: Record<string, unknown> = {}) => ({
  id: (over.id as string | undefined) ?? "b-1",
  user_id: "u1",
  property_id: "hotel-excella",
  customer_id: "c-1",
  source_quote_id: null,
  booking_reference: "HEXB-101",
  guest_name: "Kiran Kumar",
  phone: "+919876543210",
  email: null,
  check_in: "2026-11-05",
  check_out: "2026-11-07",
  nights: 2,
  adults: 2,
  children: 0,
  guests: 2,
  room_details: "Oak Room",
  room_id: null,
  amount: 10500,
  advance_paid: 10500,
  subtotal: 10000,
  taxes: 500,
  tax_rate: 0.05,
  security_deposit_amount: 0,
  security_deposit_status: "none",
  notes: null,
  internal_notes: null,
  status: "Checked-Out",
  payment_status: "Paid",
  discount: 0,
  lead_source: null,
  created_at: "2026-11-01T10:00:00Z",
  updated_at: "2026-11-07T06:00:00Z",
  deleted_at: null,
  ...over,
});

describe("Finance Portal — GSTR-1 & GSTR-3B Data & Export Structure", () => {
  it("builds structured GSTR-1 (4A, 7, 9B, 12), GSTR-3B CSV, and PDF output", () => {
    const summary = computeMonthlyGstSummary({
      property: EXCELLA,
      periodMonth: "2026-11",
      bookings: [
        makeBooking({
          id: "b-b2b",
          booking_reference: "HEXB-B2B",
          customer_id: "cust-b2b",
          amount: 10500,
          taxes: 500,
          security_deposit_amount: 2000,
          security_deposit_status: "held",
        }) as unknown as Parameters<typeof computeMonthlyGstSummary>[0]["bookings"][number],
        makeBooking({
          id: "b-b2c",
          booking_reference: "HEXB-B2C",
          customer_id: "cust-b2c",
          amount: 5250,
          taxes: 250,
        }) as unknown as Parameters<typeof computeMonthlyGstSummary>[0]["bookings"][number],
        makeBooking({
          id: "b-can",
          booking_reference: "HEXB-CAN",
          status: "Cancelled",
          cancel_refund_amount: 1050,
          cancel_reason: "Guest plan changed",
        }) as unknown as Parameters<typeof computeMonthlyGstSummary>[0]["bookings"][number],
      ],
      bookingCharges: [
        {
          id: "ch-1",
          user_id: "u1",
          booking_id: "b-b2b",
          item_id: null,
          category: "Food",
          other_description: "Dinner",
          quantity: 1,
          unit_price: 1050,
          amount: 1050,
          standard_unit_price: null,
          price_overridden: false,
          added_by: "Staff",
          occurred_at: "2026-11-06T20:00:00Z",
          notes: null,
          sac_code: "996331",
          tax_rate: 0.05,
          taxable_amount: 1000,
          tax_amount: 50,
          created_at: "2026-11-06T20:00:00Z",
          updated_at: "2026-11-06T20:00:00Z",
        },
      ],
      customersById: {
        "cust-b2b": {
          id: "cust-b2b",
          company_name: "Acme Corp",
          gst_number: "37AAACA1234A1Z5",
        },
        "cust-b2c": {
          id: "cust-b2c",
          guest_name: "Walk-in Guest",
          gst_number: null,
        },
      },
      expenses: [
        {
          id: "exp-itc",
          property_id: "hotel-excella",
          expense_date: "2026-11-12",
          vendor_id: null,
          vendor_name: "Power Utility",
          vendor_gstin: "37AAACP1234A1Z5",
          vendor_state_code: "37",
          expense_type_id: null,
          category_name: "Electricity",
          itr_head: "Utilities & Power",
          description: "Nov Bill",
          invoice_number: "EB-100",
          invoice_date: "2026-11-12",
          payment_mode: "Bank Transfer",
          supply_type: "intra",
          gst_rate_percent: 18,
          base_amount: 1000,
          cgst_amount: 90,
          sgst_amount: 90,
          igst_amount: 0,
          total_amount: 1180,
          itc_eligible: true,
          is_rcm: false,
          is_capex: false,
          tds_amount: 0,
          source_cash_tx_id: null,
          attachment_path: null,
          notes: null,
          active: true,
          created_by: null,
          updated_by: null,
          created_at: "2026-11-12T00:00:00Z",
          updated_at: "2026-11-12T00:00:00Z",
        },
      ],
      periodRow: {
        id: "gp-1",
        property_id: "hotel-excella",
        period_month: "2026-11",
        gstin: EXCELLA.gstin,
        recognition_basis: "checkout",
        status: "reviewed",
        itc_reversal: 0,
        rcm_tax: 0,
        gstr2b_adjustment: 0,
        ota_tcs_credit: 20,
        arn_number: null,
        filed_at: null,
        filed_by: null,
        snapshot: null,
        notes: null,
        created_at: "2026-11-30T00:00:00Z",
        updated_at: "2026-11-30T00:00:00Z",
      },
    });

    const b2bRows = buildGstr1B2BRows(summary);
    expect(b2bRows).toHaveLength(1);
    expect(b2bRows[0]["Customer GSTIN"]).toBe("37AAACA1234A1Z5");
    expect(b2bRows[0]["Place of Supply"]).toBe("37");

    const b2cRows = buildGstr1B2CRows(summary);
    expect(b2cRows).toHaveLength(1);
    expect(b2cRows[0]["Taxable Value"]).toBe(5000);

    const cnRows = buildGstr1CreditNoteRows(summary);
    expect(cnRows).toHaveLength(1);
    expect(cnRows[0]["Refund Total"]).toBe(1050);

    const sacRows = buildGstr1SacRows(summary);
    expect(sacRows.map((s) => s["SAC Code"])).toEqual(["996311", "996331"]);

    const unified = buildGstr1UnifiedRows(summary);
    expect(unified.map((r) => r.Section)).toEqual([
      "4A-B2B",
      "7-B2CS",
      "9B-CDNR",
      "12-HSN/SAC",
      "12-HSN/SAC",
    ]);

    const gstr1Csv = toCSV(unified as unknown as Record<string, unknown>[]);
    expect(gstr1Csv).toContain("4A-B2B");
    expect(gstr1Csv).toContain("996331");

    const gstr3bRows = buildGstr3BSummaryRows(summary);
    const payableRow = gstr3bRows.find((r) => r.Table === "Payable");
    // Output tax = 550 (B2B) + 250 (B2C) = 800 minus Credit Note tax 50 = 750; ITC = 180; TCS = 20 => Net = 550
    expect(payableRow?.Total).toBe(550);
    const nonGstRow = gstr3bRows.find((r) => r.Table === "Non-GST");
    expect(nonGstRow?.Total).toBe(2000);

    const pdf = renderGstr3BSummaryPdf(summary);
    expect(pdf.output("arraybuffer").byteLength).toBeGreaterThan(500);
  });
});

describe("Finance Portal — Expense Creation GST Split & Sec 40A(3) Check", () => {
  it("auto-derives intra vs inter supply from vendor GSTIN and enforces Sec 40A(3) cash guard", () => {
    const interGstin = "29AAACB1234D1Z9";
    const vendorState = extractStateCodeFromGstin(interGstin);
    expect(vendorState).toBe("29");
    expect(resolveSupplyType("37", vendorState)).toBe("inter");

    const interGst = computeExpenseTaxBreakdown({
      base_amount: 5000,
      gst_rate_percent: 18,
      supply_type: "inter",
    });
    expect(interGst.igst_amount).toBe(900);
    expect(interGst.cgst_amount).toBe(0);
    expect(interGst.total_amount).toBe(5900);

    const inclusiveIntra = splitInclusiveExpenseTotal(11800, 18, "intra");
    expect(inclusiveIntra.base_amount).toBe(10000);
    expect(inclusiveIntra.cgst_amount).toBe(900);
    expect(inclusiveIntra.sgst_amount).toBe(900);

    expect(isCashSection40A3Risk("Cash", 10001)).toBe(true);
    expect(isCashSection40A3Risk("Cash", 10000)).toBe(false);
    expect(isCashSection40A3Risk("UPI", 50000)).toBe(false);

    const mapped = mapCashTxToFinanceExpenseDraft({
      id: "cash-1",
      user_id: "u1",
      property_id: "hotel-excella",
      kind: "expense",
      type_name: "Kitchen Groceries",
      description: "Vegetables",
      guest_name: null,
      guest_mobile: null,
      room_number: null,
      booking_id: null,
      customer_id: null,
      staff_id: "s1",
      staff_name: "Chef",
      amount: 12000,
      notes: null,
      occurred_at: "2026-11-18T11:00:00Z",
      active: true,
      modified_by: null,
      created_at: "2026-11-18T11:00:00Z",
      updated_at: "2026-11-18T11:00:00Z",
    });
    expect(mapped.itr_head).toBe("Kitchen & F&B Purchases");
    expect(isCashSection40A3Risk(mapped.payment_mode, mapped.total_amount ?? mapped.base_amount)).toBe(true);

    const expRows = buildExpensesExportRows([
      {
        id: "e-1",
        property_id: "hotel-excella",
        expense_date: "2026-11-18",
        vendor_id: null,
        vendor_name: "Vendor A",
        vendor_gstin: interGstin,
        vendor_state_code: "29",
        expense_type_id: null,
        category_name: "OTA Commission",
        itr_head: "OTA & Channel Commissions",
        description: "MMT",
        invoice_number: "INV-9",
        invoice_date: "2026-11-18",
        payment_mode: "OTA Deduction",
        supply_type: "inter",
        gst_rate_percent: 18,
        base_amount: 5000,
        cgst_amount: 0,
        sgst_amount: 0,
        igst_amount: 900,
        total_amount: 5900,
        itc_eligible: true,
        is_rcm: false,
        is_capex: false,
        tds_amount: 50,
        source_cash_tx_id: null,
        attachment_path: null,
        notes: null,
        active: true,
        created_by: null,
        updated_by: null,
        created_at: "2026-11-18T00:00:00Z",
        updated_at: "2026-11-18T00:00:00Z",
      },
    ]);
    expect(expRows[0]["ITC Eligible"]).toBe("Yes");
    expect(expRows[0].IGST).toBe(900);
  });
});

describe("Finance Portal — Dual-PAN & Consolidated P&L Toggle", () => {
  it("generates independent per-PAN schedules and consolidated Sanvi Group P&L exports", () => {
    const bookings = [
      makeBooking({
        id: "ex-b1",
        property_id: "hotel-excella",
        check_out: "2026-08-10",
        amount: 21000,
        taxes: 1000,
        advance_paid: 21000,
      }),
      makeBooking({
        id: "su-b1",
        property_id: "hotel-the-sunrise-inn",
        booking_reference: "TSIB-301",
        check_out: "2026-08-14",
        amount: 10500,
        taxes: 500,
        advance_paid: 10500,
      }),
    ] as unknown as Parameters<typeof computeItrPnlReport>[0]["bookings"];

    const financeExpenses: NonNullable<Parameters<typeof computeItrPnlReport>[0]["financeExpenses"]> = [
      {
        id: "fe-ex",
        property_id: "hotel-excella",
        expense_date: "2026-08-15",
        vendor_id: null,
        vendor_name: "Utility",
        vendor_gstin: null,
        vendor_state_code: null,
        expense_type_id: null,
        category_name: "Power",
        itr_head: "Utilities & Power",
        description: "EB",
        invoice_number: null,
        invoice_date: null,
        payment_mode: "Bank Transfer",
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
        source_cash_tx_id: null,
        attachment_path: null,
        notes: null,
        active: true,
        created_by: null,
        updated_by: null,
        created_at: "2026-08-15T00:00:00Z",
        updated_at: "2026-08-15T00:00:00Z",
      },
      {
        id: "fe-su",
        property_id: "hotel-the-sunrise-inn",
        expense_date: "2026-08-20",
        vendor_id: null,
        vendor_name: "Cash Vendor",
        vendor_gstin: null,
        vendor_state_code: null,
        expense_type_id: null,
        category_name: "Repairs",
        itr_head: "Repairs & Maintenance",
        description: "Plumbing cash",
        invoice_number: null,
        invoice_date: null,
        payment_mode: "Cash",
        supply_type: "intra",
        gst_rate_percent: 0,
        base_amount: 11500,
        cgst_amount: 0,
        sgst_amount: 0,
        igst_amount: 0,
        total_amount: 11500,
        itc_eligible: false,
        is_rcm: false,
        is_capex: false,
        tds_amount: 0,
        source_cash_tx_id: null,
        attachment_path: null,
        notes: null,
        active: true,
        created_by: null,
        updated_by: null,
        created_at: "2026-08-20T00:00:00Z",
        updated_at: "2026-08-20T00:00:00Z",
      },
    ];

    const excellaOnly = computeItrPnlReport({
      properties: [EXCELLA, SUNRISE],
      scope: "single",
      propertyId: "hotel-excella",
      fyStartYear: 2026,
      bookings,
      financeExpenses,
    });
    expect(excellaOnly.byPan).toHaveLength(1);
    expect(excellaOnly.byPan[0].pan).toBe("AABCS1234F");
    expect(excellaOnly.totals.grossRevenueNetOfGst).toBe(20000);
    expect(excellaOnly.totals.netOperatingProfit).toBe(16000);

    const consolidated = computeItrPnlReport({
      properties: [EXCELLA, SUNRISE],
      scope: "consolidated",
      fyStartYear: 2026,
      bookings,
      financeExpenses,
    });
    expect(consolidated.byPan).toHaveLength(2);
    expect(consolidated.totals.grossRevenueNetOfGst).toBe(30000);
    expect(consolidated.totals.operatingExpenses).toBe(15500);
    expect(consolidated.totals.netOperatingProfit).toBe(14500);
    expect(consolidated.cashOver10kAlerts).toHaveLength(1);

    const pnlExport = buildItrPnlExportRows(consolidated);
    expect(pnlExport.some((r) => r.Section === "Operating Expense")).toBe(true);
    expect(pnlExport.some((r) => r.PAN === "AAKCS9999K")).toBe(true);
  });
});

describe("Finance Portal — Sidebar Permissions", () => {
  it("shows Finance links only when finance.view or finance.manage is granted", () => {
    const withFinance = getVisibleGroupItems(financeChildren, {
      isAdmin: true,
      isLoading: false,
      has: (k) => k === "finance.view",
      hasAny: (keys) => keys.includes("finance.view"),
    });
    expect(withFinance).toHaveLength(3);

    const withoutFinance = getVisibleGroupItems(financeChildren, {
      isAdmin: false,
      isLoading: false,
      has: () => false,
      hasAny: () => false,
    });
    expect(withoutFinance).toHaveLength(0);
  });
});

describe("Finance Portal — 5% SAC Alignment, Blocked ITC, Table 12 CA Excel & Pagination", () => {
  it("classifies 996311/996331 at 5%, captures paid_direct F&B without double-count, computes blocked ITC u/s 17(5) and Sec 40A(3) cash alerts, and builds CA multi-sheet .xlsx", () => {
    const summary = computeMonthlyGstSummary({
      property: EXCELLA,
      periodMonth: "2026-11",
      bookings: [
        makeBooking({
          id: "b-stay",
          booking_reference: "HEXB-501",
          customer_id: "cust-b2c",
          amount: 4200,
          subtotal: 4000,
          taxes: 200,
          security_deposit_amount: 1500,
          security_deposit_status: "held",
        }) as unknown as Parameters<typeof computeMonthlyGstSummary>[0]["bookings"][number],
      ],
      bookingCharges: [
        {
          id: "ch-folio-food",
          user_id: "u1",
          booking_id: "b-stay",
          item_id: null,
          category: "Food",
          other_description: "Breakfast",
          quantity: 1,
          unit_price: 525,
          amount: 525,
          standard_unit_price: null,
          price_overridden: false,
          added_by: "Staff",
          occurred_at: "2026-11-06T09:00:00Z",
          notes: null,
          sac_code: "996331",
          tax_rate: 0.05,
          taxable_amount: 500,
          tax_amount: 25,
          created_at: "2026-11-06T09:00:00Z",
          updated_at: "2026-11-06T09:00:00Z",
        },
      ],
      foodOrders: [
        {
          id: "fo-walkin",
          property_id: "hotel-excella",
          order_reference: "ORD-101",
          booking_id: null,
          subtotal: 1000,
          tax_rate: 0.05,
          taxes: 50,
          total: 1050,
          status: "paid_direct",
          folio_charge_id: null,
          created_at: "2026-11-10T13:00:00Z",
        },
        // Already posted to folio: must NOT be double-counted alongside booking_charges
        {
          id: "fo-folio-dup",
          property_id: "hotel-excella",
          order_reference: "ORD-102",
          booking_id: "b-stay",
          subtotal: 500,
          tax_rate: 0.05,
          taxes: 25,
          total: 525,
          status: "paid_direct",
          folio_charge_id: "ch-folio-food",
          created_at: "2026-11-06T09:00:00Z",
        },
      ],
      customersById: {
        "cust-b2c": { id: "cust-b2c", guest_name: "Ravi", gst_number: null },
      },
      expenses: [
        {
          id: "exp-blocked-cash",
          property_id: "hotel-excella",
          expense_date: "2026-11-14",
          vendor_id: null,
          vendor_name: "Kitchen Supply",
          vendor_gstin: "37AAACF1234A1Z1",
          vendor_state_code: "37",
          expense_type_id: null,
          category_name: "Groceries",
          itr_head: "Kitchen & F&B Purchases",
          description: "Bulk provisions",
          invoice_number: "KS-44",
          invoice_date: "2026-11-14",
          payment_mode: "Cash",
          supply_type: "intra",
          gst_rate_percent: 5,
          base_amount: 12000,
          cgst_amount: 300,
          sgst_amount: 300,
          igst_amount: 0,
          total_amount: 12600,
          itc_eligible: false,
          is_rcm: false,
          is_capex: false,
          tds_amount: 0,
          source_cash_tx_id: null,
          attachment_path: null,
          notes: null,
          active: true,
          created_by: null,
          updated_by: null,
          created_at: "2026-11-14T00:00:00Z",
          updated_at: "2026-11-14T00:00:00Z",
        },
      ],
    });

    // SAC 996311 (4000 taxable + 200 GST) & SAC 996331 (500 folio + 1000 walk-in = 1500 taxable + 75 GST)
    expect(summary.sacSummary).toHaveLength(2);
    const accomm = summary.sacSummary.find((s) => s.sacCode === "996311");
    const food = summary.sacSummary.find((s) => s.sacCode === "996331");
    expect(accomm).toMatchObject({
      description: "Hotel Accommodation",
      taxRatePercent: 5,
      taxableValue: 4000,
      cgst: 100,
      sgst: 100,
      igst: 0,
      totalValue: 4200,
    });
    expect(food).toMatchObject({
      description: "Restaurant & In-Room Dining",
      taxRatePercent: 5,
      taxableValue: 1500,
      cgst: 37.5,
      sgst: 37.5,
      igst: 0,
      totalValue: 1575,
    });
    expect(summary.paidDirectFoodCount).toBe(1);
    expect(summary.nonGstSecurityDepositsHeld).toBe(1500);

    // GSTR-3B: totalTurnover = 5500, output = 275, blocked ITC = 600, netCashPayable = 275
    expect(summary.gstr3b.totalTurnover).toBe(5500);
    expect(summary.gstr3b.outputTotalTax).toBe(275);
    expect(summary.gstr3b.eligibleItcTotal).toBe(0);
    expect(summary.gstr3b.blockedItcTotal).toBe(600);
    expect(summary.gstr3b.netCashTaxPayable).toBe(275);
    expect(summary.cashOver10kExpenses).toHaveLength(1);
    expect(summary.cashOver10kExpenses[0].id).toBe("exp-blocked-cash");

    // GSTR-1 Table 12 columns & Multi-sheet XLSX generation
    const table12 = buildGstr1SacRows(summary);
    expect(table12).toHaveLength(2);
    expect(table12[0]).toMatchObject({
      "SAC Code": "996311",
      Description: "Hotel Accommodation",
      "Total Value": 4200,
      "Taxable Value": 4000,
      "GST Rate (%)": 5,
      "CGST Rate (%)": 2.5,
      "CGST (2.5%)": 100,
      "SGST Rate (%)": 2.5,
      "SGST (2.5%)": 100,
      "IGST Rate (%)": 0,
      "IGST (5%)": 0,
    });

    const sheets = buildGstr1ExcelSheets(summary);
    expect(sheets.map((s) => s.name)).toEqual([
      "Table 4A - B2B",
      "Table 7 - B2CS",
      "Table 9B - Credit Notes",
      "Table 12 - HSN SAC",
    ]);

    const xlsxBytes = buildXlsxWorkbook(sheets);
    // ZIP magic header PK\x03\x04
    expect(xlsxBytes[0]).toBe(0x50);
    expect(xlsxBytes[1]).toBe(0x4b);
    const decodedXml = new TextDecoder().decode(xlsxBytes);
    expect(decodedXml).toContain("Table 12 - HSN SAC");
    expect(decodedXml).toContain("Hotel Accommodation");
    expect(decodedXml).toContain("996331");

    // ITR Engine also picks up paid_direct foodOrders without double counting
    const pnl = computeItrPnlReport({
      properties: [EXCELLA],
      scope: "single",
      propertyId: "hotel-excella",
      fyStartYear: 2026,
      bookings: [
        makeBooking({
          id: "b-stay",
          check_out: "2026-11-07",
          amount: 4200,
          taxes: 200,
          advance_paid: 4200,
        }),
      ] as unknown as Parameters<typeof computeItrPnlReport>[0]["bookings"],
      bookingCharges: [
        {
          id: "ch-folio-food",
          user_id: "u1",
          booking_id: "b-stay",
          item_id: null,
          category: "Food",
          other_description: "Breakfast",
          quantity: 1,
          unit_price: 525,
          amount: 525,
          standard_unit_price: null,
          price_overridden: false,
          added_by: "Staff",
          occurred_at: "2026-11-06T09:00:00Z",
          notes: null,
          sac_code: "996331",
          tax_rate: 0.05,
          taxable_amount: 500,
          tax_amount: 25,
          created_at: "2026-11-06T09:00:00Z",
          updated_at: "2026-11-06T09:00:00Z",
        },
      ],
      foodOrders: [
        {
          id: "fo-walkin",
          property_id: "hotel-excella",
          order_reference: "ORD-101",
          booking_id: null,
          subtotal: 1000,
          tax_rate: 0.05,
          taxes: 50,
          total: 1050,
          status: "paid_direct",
          folio_charge_id: null,
          created_at: "2026-11-10T13:00:00Z",
        },
        {
          id: "fo-folio-dup",
          property_id: "hotel-excella",
          order_reference: "ORD-102",
          booking_id: "b-stay",
          subtotal: 500,
          tax_rate: 0.05,
          taxes: 25,
          total: 525,
          status: "paid_direct",
          folio_charge_id: "ch-folio-food",
          created_at: "2026-11-06T09:00:00Z",
        },
      ],
    });
    expect(pnl.totals.accommodationRevenueNet).toBe(4000);
    expect(pnl.totals.foodAndChargesRevenueNet).toBe(1500);
    expect(pnl.totals.outputGstCollected).toBe(275);
  });

  it("paginates finance_expenses cleanly via cursor without a 1000-row cap", async () => {
    // Generate 1,150 mock expense records ordered expense_date DESC, id DESC
    const dataset = Array.from({ length: 1150 }, (_, idx) => {
      const n = 1150 - idx;
      const day = String(((n - 1) % 28) + 1).padStart(2, "0");
      return {
        id: `exp-${String(n).padStart(4, "0")}`,
        property_id: "hotel-excella",
        expense_date: `2026-11-${day}`,
        vendor_id: null,
        vendor_name: "Test Vendor",
        vendor_gstin: null,
        vendor_state_code: null,
        expense_type_id: null,
        category_name: "Misc",
        itr_head: "Other Operating Expenses",
        description: null,
        invoice_number: null,
        invoice_date: null,
        payment_mode: "UPI",
        supply_type: "intra",
        gst_rate_percent: 0,
        base_amount: 100,
        cgst_amount: 0,
        sgst_amount: 0,
        igst_amount: 0,
        total_amount: 100,
        itc_eligible: false,
        is_rcm: false,
        is_capex: false,
        tds_amount: 0,
        source_cash_tx_id: null,
        attachment_path: null,
        notes: null,
        active: true,
        created_by: null,
        updated_by: null,
        created_at: "2026-11-01T00:00:00Z",
        updated_at: "2026-11-01T00:00:00Z",
      };
    }).sort((a, b) =>
      a.expense_date === b.expense_date
        ? b.id.localeCompare(a.id)
        : b.expense_date.localeCompare(a.expense_date),
    );

    const mockClient = {
      from: () => {
        let rows = [...dataset];
        let maxRows = rows.length;
        const builder = {
          select: () => builder,
          eq: (_col: string, val: unknown) => {
            if (_col === "active") rows = rows.filter((r) => r.active === val);
            if (_col === "property_id") rows = rows.filter((r) => r.property_id === val);
            return builder;
          },
          gte: (_col: string, val: string) => {
            rows = rows.filter((r) => r.expense_date >= val);
            return builder;
          },
          lte: (_col: string, val: string) => {
            rows = rows.filter((r) => r.expense_date <= val);
            return builder;
          },
          or: (expr: string) => {
            // Parses: expense_date.lt.<d>,and(expense_date.eq.<d>,id.lt.<id>)
            const ltMatch = expr.match(/expense_date\.lt\.([^,]+),and\(expense_date\.eq\.([^,]+),id\.lt\.([^)]+)\)/);
            if (ltMatch) {
              const [, ltDate, eqDate, ltId] = ltMatch;
              rows = rows.filter(
                (r) =>
                  r.expense_date < ltDate ||
                  (r.expense_date === eqDate && r.id < ltId),
              );
            }
            return builder;
          },
          order: () => builder,
          limit: (n: number) => {
            maxRows = n;
            return builder;
          },
          then: (resolve: (val: { data: typeof dataset; error: null }) => void) =>
            resolve({ data: rows.slice(0, maxRows), error: null }),
        };
        return builder;
      },
    } as unknown as NonNullable<Parameters<typeof listFinanceExpenses>[1]>;

    const firstPage = await listFinanceExpensesPage(
      { propertyId: "hotel-excella", from: "2026-11-01", to: "2026-11-30", pageSize: 500 },
      mockClient,
    );
    expect(firstPage.rows).toHaveLength(500);
    expect(firstPage.nextCursor).not.toBeNull();

    const thirdPage = await listFinanceExpensesPage(
      {
        propertyId: "hotel-excella",
        from: "2026-11-01",
        to: "2026-11-30",
        cursor: firstPage.nextCursor,
        pageSize: 500,
      },
      mockClient,
    );
    expect(thirdPage.rows).toHaveLength(500);
    expect(thirdPage.nextCursor).not.toBeNull();

    const allRows = await listFinanceExpenses(
      { propertyId: "hotel-excella", from: "2026-11-01", to: "2026-11-30" },
      mockClient,
    );
    expect(allRows).toHaveLength(1150);
    expect(new Set(allRows.map((r) => r.id)).size).toBe(1150);
  });
});
