import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_COLLECTION_MODES_BY_ROLE,
  PAYMENT_MODE_ROLE_OPTIONS,
  isPaymentModePermittedForUser,
  resolvePermittedPaymentModes,
} from "@/lib/payment-mode-policy";
import type { MasterDataRow } from "@/lib/master-data-api";

// ---------------------------------------------------------------------------
// 1. Unit tests for pure payment mode policy resolver
// ---------------------------------------------------------------------------

function makeRow(overrides: Partial<MasterDataRow> & { value: string }): MasterDataRow {
  return {
    id: `id-${overrides.value}`,
    category: "payment_method",
    value: overrides.value,
    label: overrides.label ?? overrides.value,
    sort_order: overrides.sort_order ?? 1,
    active: overrides.active ?? true,
    allowed_roles: overrides.allowed_roles ?? null,
    allowed_user_emails: overrides.allowed_user_emails ?? null,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}

const DEFAULT_FALLBACK_MODES = ["Cash", "UPI", "Card", "Bank Transfer", "Hotelzify", "OTA"];

describe("payment-mode-policy (default & Master Data configurable rules)", () => {
  it("exposes expected configurable role options", () => {
    expect(PAYMENT_MODE_ROLE_OPTIONS.map((r) => r.value)).toEqual([
      "fo_staff",
      "admin",
      "owner",
      "housekeeping",
      "kitchen",
    ]);
    expect(DEFAULT_COLLECTION_MODES_BY_ROLE.fo_staff).toEqual(["Cash", "UPI"]);
    expect(DEFAULT_COLLECTION_MODES_BY_ROLE.admin).toEqual(["Cash", "UPI"]);
    expect(DEFAULT_COLLECTION_MODES_BY_ROLE.owner).toEqual(["Cash", "UPI"]);
  });

  it("allows Cash and UPI only for Reception (fo_staff / reception) during collection", () => {
    const modes = resolvePermittedPaymentModes({
      rows: [],
      fallbackModes: DEFAULT_FALLBACK_MODES,
      purpose: "collection",
      userEmail: "reception@hotelexcella.in",
      userRoles: ["fo_staff"],
    });
    expect(modes).toEqual(["Cash", "UPI"]);

    const receptionAlias = resolvePermittedPaymentModes({
      rows: [],
      fallbackModes: DEFAULT_FALLBACK_MODES,
      purpose: "collection",
      userEmail: "desk@hotelexcella.in",
      userRoles: ["reception"],
    });
    expect(receptionAlias).toEqual(["Cash", "UPI"]);
  });

  it("allows Cash and UPI for Owner and Admin during collection", () => {
    const adminModes = resolvePermittedPaymentModes({
      rows: [],
      fallbackModes: DEFAULT_FALLBACK_MODES,
      purpose: "collection",
      userEmail: "manager@hotelexcella.in",
      userRoles: ["admin"],
    });
    expect(adminModes).toEqual(["Cash", "UPI"]);

    const ownerModes = resolvePermittedPaymentModes({
      rows: [],
      fallbackModes: DEFAULT_FALLBACK_MODES,
      purpose: "collection",
      userEmail: "partner@hotelexcella.in",
      userRoles: ["owner"],
    });
    expect(ownerModes).toEqual(["Cash", "UPI"]);
  });

  it("gives Super Admin (shobhan.india@gmail.com) unrestricted access to all active modes", () => {
    const rows = DEFAULT_FALLBACK_MODES.map((m, idx) =>
      makeRow({
        value: m,
        sort_order: idx + 1,
        allowed_roles: m === "UPI" ? ["admin"] : [],
      }),
    );

    const modes = resolvePermittedPaymentModes({
      rows,
      fallbackModes: DEFAULT_FALLBACK_MODES,
      purpose: "collection",
      userEmail: "shobhan.india@gmail.com",
      userRoles: ["owner"],
    });
    expect(modes).toEqual(DEFAULT_FALLBACK_MODES);
  });

  it("respects Master Data custom allowed_roles and allowed_user_emails configuration", () => {
    const rows = [
      makeRow({ value: "Cash", sort_order: 1, allowed_roles: ["fo_staff", "admin"] }),
      makeRow({ value: "UPI", sort_order: 2, allowed_roles: ["fo_staff", "admin", "owner"] }),
      makeRow({
        value: "Card",
        sort_order: 3,
        allowed_roles: [],
        allowed_user_emails: ["cashier@hotelexcella.in"],
      }),
      makeRow({ value: "Bank Transfer", sort_order: 4, allowed_roles: [] }),
    ];

    // Admin now sees Cash and UPI after reconfiguration in Master Data
    expect(
      resolvePermittedPaymentModes({
        rows,
        fallbackModes: DEFAULT_FALLBACK_MODES,
        purpose: "collection",
        userEmail: "manager@hotelexcella.in",
        userRoles: ["admin"],
      }),
    ).toEqual(["Cash", "UPI"]);

    // Specific user granted Card via allowed_user_emails sees Cash, UPI, and Card
    expect(
      resolvePermittedPaymentModes({
        rows,
        fallbackModes: DEFAULT_FALLBACK_MODES,
        purpose: "collection",
        userEmail: "cashier@hotelexcella.in",
        userRoles: ["fo_staff"],
      }),
    ).toEqual(["Cash", "UPI", "Card"]);

    // Regular fo_staff without email exception still cannot use Card
    expect(
      isPaymentModePermittedForUser({
        mode: "Card",
        rows,
        fallbackModes: DEFAULT_FALLBACK_MODES,
        userEmail: "other@hotelexcella.in",
        userRoles: ["fo_staff"],
      }),
    ).toBe(false);
  });

  it("returns all active modes in reporting purpose regardless of role", () => {
    const rows = [
      makeRow({ value: "Cash", sort_order: 1, allowed_roles: ["fo_staff"] }),
      makeRow({ value: "UPI", sort_order: 2, allowed_roles: ["fo_staff", "admin", "owner"] }),
      makeRow({ value: "Card", sort_order: 3, allowed_roles: [] }),
      makeRow({ value: "Hotelzify", sort_order: 4, allowed_roles: [] }),
    ];

    const reportingModes = resolvePermittedPaymentModes({
      rows,
      fallbackModes: DEFAULT_FALLBACK_MODES,
      purpose: "reporting",
      userEmail: "partner@hotelexcella.in",
      userRoles: ["owner"],
    });
    expect(reportingModes).toEqual(["Cash", "UPI", "Card", "Hotelzify"]);
  });
});

// ---------------------------------------------------------------------------
// 2. Server-side validation in createBookingPayment
// ---------------------------------------------------------------------------

const { mockState, insertedPayloads, supabaseMock } = vi.hoisted(() => {
  const mockState = {
    userEmail: "manager@hotelexcella.in",
    roles: ["admin"] as string[],
    masterRows: [] as Array<Partial<MasterDataRow>>,
  };
  const insertedPayloads: Array<Record<string, unknown>> = [];

  const supabaseMock = {
    auth: {
      getUser: vi.fn(async () => ({
        data: { user: { id: "user-1", email: mockState.userEmail } },
      })),
    },
    from: vi.fn((table: string) => {
      if (table === "user_roles") {
        return {
          select: () => ({
            eq: async () => ({
              data: mockState.roles.map((role) => ({ role })),
              error: null,
            }),
          }),
        };
      }
      if (table === "master_data") {
        return {
          select: () => ({
            eq: async () => ({
              data: mockState.masterRows,
              error: null,
            }),
          }),
        };
      }
      if (table === "booking_payments") {
        return {
          insert: (payload: Record<string, unknown>) => {
            insertedPayloads.push(payload);
            return {
              select: () => ({
                single: async () => ({
                  data: { id: "pay-1", ...payload },
                  error: null,
                }),
              }),
            };
          },
        };
      }
      return {
        select: () => ({
          eq: async () => ({ data: [], error: null }),
        }),
      };
    }),
  };

  return { mockState, insertedPayloads, supabaseMock };
});

vi.mock("@/integrations/supabase/client", () => ({
  supabase: supabaseMock,
}));

import { createBookingPayment } from "@/lib/booking-payments-api";

describe("createBookingPayment server-side role & mode guard", () => {
  beforeEach(() => {
    insertedPayloads.length = 0;
    mockState.userEmail = "manager@hotelexcella.in";
    mockState.roles = ["admin"];
    mockState.masterRows = [];
  });

  it("rejects Card when submitted by Admin with default permissions", async () => {
    await expect(
      createBookingPayment({
        booking_id: "b-1",
        amount: 2000,
        payment_mode: "Card",
        collected_by: "Manager",
        ocr_image_path: "receipts/card.png",
      }),
    ).rejects.toThrow('Payment mode "Card" is not permitted for your role.');
    expect(insertedPayloads).toHaveLength(0);
  });

  it("rejects Card when submitted by Reception (fo_staff) with default permissions", async () => {
    mockState.userEmail = "desk@hotelexcella.in";
    mockState.roles = ["fo_staff"];

    await expect(
      createBookingPayment({
        booking_id: "b-1",
        amount: 2000,
        payment_mode: "Card",
        collected_by: "Desk",
        ocr_image_path: "receipts/card.png",
      }),
    ).rejects.toThrow('Payment mode "Card" is not permitted for your role.');
    expect(insertedPayloads).toHaveLength(0);
  });

  it("allows UPI for Admin and Cash for Reception", async () => {
    const adminPay = await createBookingPayment({
      booking_id: "b-1",
      amount: 1500,
      payment_mode: "UPI",
      collected_by: "Manager",
      ocr_image_path: "receipts/upi.png",
    });
    expect(adminPay.payment_mode).toBe("UPI");

    mockState.userEmail = "desk@hotelexcella.in";
    mockState.roles = ["fo_staff"];
    const deskPay = await createBookingPayment({
      booking_id: "b-2",
      amount: 1000,
      payment_mode: "Cash",
      collected_by: "Desk",
      ocr_image_path: "receipts/cash.png",
    });
    expect(deskPay.payment_mode).toBe("Cash");
    expect(insertedPayloads).toHaveLength(2);
  });

  it("allows Super Admin (shobhan.india@gmail.com) to submit any payment mode", async () => {
    mockState.userEmail = "shobhan.india@gmail.com";
    mockState.roles = ["owner"];

    const res = await createBookingPayment({
      booking_id: "b-3",
      amount: 5000,
      payment_mode: "Bank Transfer",
      collected_by: "Shobhan",
    });
    expect(res.payment_mode).toBe("Bank Transfer");
    expect(insertedPayloads).toHaveLength(1);
  });

  it("honors dynamic Master Data overrides when Admin is granted Card access", async () => {
    mockState.masterRows = [
      { value: "Cash", label: "Cash", sort_order: 1, active: true, allowed_roles: ["fo_staff"], allowed_user_emails: [] },
      { value: "UPI", label: "UPI", sort_order: 2, active: true, allowed_roles: ["fo_staff", "admin", "owner"], allowed_user_emails: [] },
      { value: "Card", label: "Card", sort_order: 3, active: true, allowed_roles: ["admin"], allowed_user_emails: [] },
    ];

    const res = await createBookingPayment({
      booking_id: "b-4",
      amount: 3200,
      payment_mode: "Card",
      collected_by: "Manager",
      ocr_image_path: "receipts/card.png",
    });
    expect(res.payment_mode).toBe("Card");
  });
});

// ---------------------------------------------------------------------------
// 3. Structural checks for migration, reports, and Master Data UI
// ---------------------------------------------------------------------------

describe("migration 0058 & UI wiring", () => {
  const repoRoot = path.resolve(__dirname, "..");

  it("includes migration 0058 registered in _journal.json", () => {
    const sqlPath = path.join(repoRoot, "drizzle/migrations/0058_payment_mode_role_permissions.sql");
    expect(fs.existsSync(sqlPath)).toBe(true);
    const sql = fs.readFileSync(sqlPath, "utf8");
    expect(sql).toContain("allowed_roles");
    expect(sql).toContain("allowed_user_emails");

    const journal = JSON.parse(
      fs.readFileSync(path.join(repoRoot, "drizzle/migrations/meta/_journal.json"), "utf8"),
    );
    const entry = journal.entries.find((e: { idx: number }) => e.idx === 58);
    expect(entry?.tag).toBe("0058_payment_mode_role_permissions");
  });

  it("uses reporting mode in Payment Reports so all modes remain visible for auditing", () => {
    const reportsSrc = fs.readFileSync(
      path.join(repoRoot, "src/routes/_authenticated/payments-reports.tsx"),
      "utf8",
    );
    expect(reportsSrc).toContain('usePaymentModes({ purpose: "reporting" })');
  });

  it("renders allowed_roles and allowed_user_emails controls in Master Data", () => {
    const masterSrc = fs.readFileSync(
      path.join(repoRoot, "src/routes/_authenticated/master-data.tsx"),
      "utf8",
    );
    expect(masterSrc).toContain("PAYMENT_MODE_ROLE_OPTIONS");
    expect(masterSrc).toContain("allowed_user_emails");
  });

  it("enforces collection-scoped payment modes on Edit Payment, Refunds, and avoids Cash initial flash", () => {
    const modalSrc = fs.readFileSync(
      path.join(repoRoot, "src/components/add-booking-payment-modal.tsx"),
      "utf8",
    );
    expect(modalSrc).toContain('usePaymentModes({ purpose: "collection" })');
    expect(modalSrc).not.toContain('isEdit ? "reporting" : "collection"');
    expect(modalSrc).toContain("isLegacyModeReadOnly");
    expect(modalSrc).not.toContain("Select who collected");
    expect(modalSrc).toContain("effectiveCollector");

    const detailSrc = fs.readFileSync(
      path.join(repoRoot, "src/routes/_authenticated/bookings_.$id.tsx"),
      "utf8",
    );
    expect(detailSrc).toContain('usePaymentModes({ purpose: "collection" })');
    expect(detailSrc).not.toContain('usePaymentModes({ purpose: "reporting" })');
    expect(detailSrc).not.toContain('useState<string>("Cash")');

    const newSrc = fs.readFileSync(
      path.join(repoRoot, "src/routes/_authenticated/bookings_.new.tsx"),
      "utf8",
    );
    expect(newSrc).toContain('usePaymentModes({ purpose: "collection" })');
    expect(newSrc).not.toContain('useState<string>("Cash")');

    const quickSrc = fs.readFileSync(
      path.join(repoRoot, "src/routes/_authenticated/bookings_.quick.tsx"),
      "utf8",
    );
    expect(quickSrc).toContain('usePaymentModes({ purpose: "collection" })');
    expect(quickSrc).not.toContain('useState("Cash")');
  });
});
