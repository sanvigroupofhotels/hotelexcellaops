import { describe, expect, it } from "vitest";
import { parsePagarBookCsv, SAMPLE_PAGARBOOK_CSV } from "@/lib/pagarbook-csv-import";
import { buildBankExportPlan, formatBankCsvDataset } from "@/lib/bank-export";
import type { ComputedSalaryV2 } from "@/lib/payroll-engine";
import type { SalaryPaymentRow, StaffHrRow } from "@/lib/staff-hr-api";

describe("PagarBook CSV migration parser & matcher", () => {
  it("parses sample PagarBook CSV cleanly and matches existing staff by code or phone", () => {
    const preview = parsePagarBookCsv("\uFEFF" + SAMPLE_PAGARBOOK_CSV, [
      { id: "st-1", name: "Ramesh Kumar", employee_code: "emp-01", mobile: "9876543210" },
    ]);

    expect(preview.errorCount).toBe(0);
    expect(preview.updateCount).toBe(1);
    expect(preview.createCount).toBe(1);
    expect(preview.totalOpeningAdvances).toBe(3000);

    const [first, second] = preview.rows;
    expect(first).toMatchObject({
      action: "update",
      matchedStaffId: "st-1",
      pay_type: "monthly",
      monthly_salary: 18000,
      opening_advance: 2500,
      bank_account_number: "123456789012",
      ifsc_code: "SBIN0001234",
    });
    expect(second).toMatchObject({
      action: "create",
      pay_type: "daily",
      daily_rate: 650,
      date_of_joining: "2025-06-15",
      opening_advance: 500,
    });
  });

  it("flags invalid IFSC, missing name, and duplicate employee codes", () => {
    const csv = [
      "Employee Code,Employee Name,Phone,Monthly Salary,IFSC",
      "E1,Priya,+91 98765 43210,\"15,000\",BADIFSC",
      "E1,,9876543211,12000,HDFC0001234",
    ].join("\n");

    const preview = parsePagarBookCsv(csv, []);
    expect(preview.errorCount).toBe(2);
    expect(preview.rows[0].errors[0]).toMatch(/Invalid IFSC/);
    expect(preview.rows[1].errors.join(" ")).toMatch(/Employee Name is required/);
    expect(preview.rows[1].errors.join(" ")).toMatch(/Duplicate Employee Code/);
  });
});

describe("Bank NEFT/RTGS export planner & formatters", () => {
  const mkStaff = (over: Partial<StaffHrRow>): StaffHrRow => ({
    id: "s1",
    user_id: "u1",
    name: "Ramesh Kumar",
    mobile: "9876543210",
    active: true,
    employee_code: "EMP01",
    designation: "FO",
    department: "Front Office",
    date_of_joining: null,
    pay_type: "monthly",
    basic_salary: 15000,
    monthly_salary: 20000,
    daily_rate: null,
    hourly_rate: null,
    hra_amount: 0,
    other_allowance: 0,
    default_shift_id: null,
    weekly_off_days: [0],
    alternate_week_off: false,
    pf_enabled: false,
    pf_employee_pct: 12,
    pf_employer_pct: 12,
    esi_enabled: false,
    esi_employee_pct: 0.75,
    esi_employer_pct: 3.25,
    pt_amount: 0,
    tds_amount: 0,
    bank_account_number: "123456789012",
    ifsc_code: "SBIN0001234",
    upi_id: "ramesh@upi",
    leave_quota_cl: 6,
    leave_quota_sl: 6,
    leave_quota_el: 12,
    face_descriptor: null,
    face_photo_path: null,
    face_enrolled_at: null,
    food_provided: false,
    accommodation_provided: false,
    available_in_cashbook: true,
    available_in_dues: true,
    available_in_complaints: true,
    created_at: "",
    updated_at: "",
    ...over,
  });

  const mkSalary = (staff_id: string, name: string, net: number): ComputedSalaryV2 => ({
    staff_id,
    name,
    pay_type: "monthly",
    monthly_salary: net,
    per_day: net / 30,
    effective_hourly_rate: 100,
    present_days: 26,
    absent_days: 0,
    halfday_count: 0,
    leave_days: 0,
    paid_leave_days: 0,
    lwp_days: 0,
    week_off_days: 4,
    basic_component: net,
    hra_component: 0,
    allowance_component: 0,
    base_pay: net,
    overtime_hours: 0,
    overtime_pay: 0,
    bonus: 0,
    incentives: 0,
    gross: net,
    absent_deduction: 0,
    halfday_deduction: 0,
    late_fine_deduction: 0,
    pf_deduction: 0,
    esi_deduction: 0,
    pt_deduction: 0,
    tds_deduction: 0,
    advance_recovery: 0,
    other_deductions: 0,
    total_deductions: 0,
    net,
    unrecovered_advance_total: 0,
  });

  it("separates eligible bank accounts from missing bank details and picks NEFT vs RTGS", () => {
    const staffById = new Map<string, StaffHrRow>([
      ["s1", mkStaff({ id: "s1", name: "Ramesh", bank_account_number: "111222333", ifsc_code: "SBIN0001111" })],
      ["s2", mkStaff({ id: "s2", name: "High Earner", bank_account_number: "444555666", ifsc_code: "HDFC0002222" })],
      ["s3", mkStaff({ id: "s3", name: "Cash Staff", bank_account_number: null, ifsc_code: null, upi_id: "cash@upi" })],
    ]);
    const payments = new Map<string, SalaryPaymentRow>([
      ["s1", { paid_amount: 5000 } as SalaryPaymentRow],
    ]);

    const plan = buildBankExportPlan({
      computedRows: [
        mkSalary("s1", "Ramesh", 18000),
        mkSalary("s2", "High Earner", 250000),
        mkSalary("s3", "Cash Staff", 12000),
      ],
      staffById,
      paymentsByStaffId: payments,
      month: "2026-06",
      hotelName: "Hotel Excella",
      amountBasis: "balance_due",
    });

    expect(plan.eligible).toHaveLength(2);
    expect(plan.eligible[0]).toMatchObject({ transfer_type: "NEFT", amount: 13000 });
    expect(plan.eligible[1]).toMatchObject({ transfer_type: "RTGS", amount: 250000 });
    expect(plan.missingBank).toHaveLength(1);
    expect(plan.missingBank[0]).toMatchObject({ name: "Cash Staff", upi_id: "cash@upi" });
    expect(plan.totalAmount).toBe(263000);

    for (const fmt of ["standard", "sbi", "hdfc", "icici"] as const) {
      const ds = formatBankCsvDataset(plan.eligible, fmt, "2026-06");
      expect(ds.rows).toHaveLength(2);
      expect(ds.columns.length).toBeGreaterThanOrEqual(6);
    }
  });
});
