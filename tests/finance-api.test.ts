import { describe, expect, it } from "vitest";
import {
  buildFinanceExpenseUpdatePayload,
  updateFinanceExpense,
} from "@/lib/finance/finance-api";
import {
  deriveVendorTaxFromGstin,
  formatVendorTaxSummary,
} from "@/lib/vendors-api";
import {
  buildChargeCatalogTaxMetadata,
  formatChargeCatalogTaxBadge,
} from "@/lib/charge-catalog-api";

describe("Finance API — updateFinanceExpense payload handling", () => {
  it("normalizes GSTIN/state code, trims strings, recomputes GST split, and updates via client", async () => {
    const payload = buildFinanceExpenseUpdatePayload(
      {
        expense_date: "2026-12-10T09:30:00Z",
        vendor_gstin: " 29aaacb1234d1z9 ",
        description: "  OTA Commission Bill ",
        invoice_number: " MMT-2026-88 ",
        base_amount: 1000,
        gst_rate_percent: 18,
        supply_type: "inter",
        itc_eligible: true,
        is_capex: false,
      },
      "user-admin-1",
    );

    expect(payload).toMatchObject({
      expense_date: "2026-12-10",
      vendor_gstin: "29AAACB1234D1Z9",
      vendor_state_code: "29",
      description: "OTA Commission Bill",
      invoice_number: "MMT-2026-88",
      base_amount: 1000,
      gst_rate_percent: 18,
      cgst_amount: 0,
      sgst_amount: 0,
      igst_amount: 180,
      total_amount: 1180,
      updated_by: "user-admin-1",
    });

    let capturedUpdate: Record<string, unknown> | null = null;
    let capturedId: string | null = null;
    const mockClient = {
      auth: {
        getUser: async () => ({ data: { user: { id: "user-admin-1" } } }),
      },
      from: () => ({
        update: (patch: Record<string, unknown>) => {
          capturedUpdate = patch;
          return {
            eq: (_col: string, id: string) => {
              capturedId = id;
              return {
                select: () => ({
                  single: async () => ({
                    data: {
                      id,
                      property_id: "hotel-excella",
                      ...patch,
                    },
                    error: null,
                  }),
                }),
              };
            },
          };
        },
      }),
    } as unknown as Parameters<typeof updateFinanceExpense>[2];

    const updated = await updateFinanceExpense(
      "exp-123",
      {
        vendor_gstin: "37aabcs1234f1z5",
        base_amount: 2000,
        gst_rate_percent: 5,
        supply_type: "intra",
        payment_mode: "UPI",
      },
      mockClient,
    );

    expect(capturedId).toBe("exp-123");
    expect(capturedUpdate).toMatchObject({
      vendor_gstin: "37AABCS1234F1Z5",
      vendor_state_code: "37",
      cgst_amount: 50,
      sgst_amount: 50,
      igst_amount: 0,
      total_amount: 2100,
      payment_mode: "UPI",
      updated_by: "user-admin-1",
    });
    expect(updated.total_amount).toBe(2100);
  });
});

describe("Vendors Master — GSTIN / PAN / State auto-derivation & display", () => {
  it("auto-derives state_code and PAN from valid 15-char GSTIN and formats badge text", () => {
    const derived = deriveVendorTaxFromGstin(" 37aaaaa0000a1z5 ");
    expect(derived).toEqual({
      gstin: "37AAAAA0000A1Z5",
      pan: "AAAAA0000A",
      state_code: "37",
      valid: true,
    });

    const invalid = deriveVendorTaxFromGstin("INVALID-GST");
    expect(invalid.valid).toBe(false);
    expect(invalid.pan).toBeNull();
    expect(invalid.state_code).toBeNull();

    expect(
      formatVendorTaxSummary({
        gstin: derived.gstin,
        pan: derived.pan,
        state_code: derived.state_code,
      }),
    ).toBe("GSTIN: 37AAAAA0000A1Z5 · PAN: AAAAA0000A · AP (37)");
  });
});

describe("Charge Catalog — SAC, GST Rate & Tax Inclusive metadata", () => {
  it("normalizes SAC & GST defaults and formats catalog list tax badge", () => {
    const meta = buildChargeCatalogTaxMetadata({
      sac_code: " 999799 ",
      gst_rate_percent: 18,
      tax_inclusive: false,
    });
    expect(meta).toEqual({
      sac_code: "999799",
      gst_rate_percent: 18,
      tax_inclusive: false,
      taxable: true,
    });

    expect(
      formatChargeCatalogTaxBadge({
        default_price: 500,
        sac_code: meta.sac_code,
        gst_rate_percent: meta.gst_rate_percent,
        tax_inclusive: meta.tax_inclusive,
      }),
    ).toBe("₹500 · SAC 999799 · 18% GST · Tax Exclusive");

    expect(
      formatChargeCatalogTaxBadge({
        default_price: 1050,
        sac_code: "996331",
        gst_rate_percent: 5,
        tax_inclusive: true,
      }),
    ).toBe("₹1,050 · SAC 996331 · 5% GST · Tax Inclusive");
  });
});
