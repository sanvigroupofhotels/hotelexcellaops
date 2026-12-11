/**
 * Pure PagarBook CSV Migration Parser, Matcher & Validator.
 * Supports standard PagarBook export headers (Employee Code, Name, Phone,
 * Monthly/Daily/Hourly Salary, Opening Advance, Bank Account, IFSC, UPI).
 */
import type { PayType } from "@/lib/payroll-engine";

export interface ExistingStaffLookup {
  id: string;
  name: string;
  employee_code?: string | null;
  mobile?: string | null;
}

export interface ParsedPagarBookRow {
  rowIndex: number;
  action: "create" | "update" | "error";
  matchedStaffId: string | null;
  errors: string[];
  employee_code: string | null;
  name: string;
  mobile: string | null;
  designation: string | null;
  department: string | null;
  date_of_joining: string | null;
  pay_type: PayType;
  basic_salary: number | null;
  monthly_salary: number | null;
  daily_rate: number | null;
  hourly_rate: number | null;
  hra_amount: number;
  other_allowance: number;
  opening_advance: number;
  bank_account_number: string | null;
  ifsc_code: string | null;
  upi_id: string | null;
}

export interface PagarBookImportPreview {
  rows: ParsedPagarBookRow[];
  createCount: number;
  updateCount: number;
  errorCount: number;
  totalOpeningAdvances: number;
}

export const SAMPLE_PAGARBOOK_CSV = [
  "Employee Code,Employee Name,Phone,Designation,Department,Date of Joining,Pay Type,Basic Salary,Monthly Salary,Daily Wage,HRA,Other Allowance,Opening Advance,Bank Account,IFSC,UPI ID",
  "EMP-01,Ramesh Kumar,9876543210,Front Desk Executive,Front Office,2025-04-01,Monthly,12000,18000,,3000,3000,2500,123456789012,SBIN0001234,ramesh@upi",
  "EMP-02,Sita Devi,9123456789,Room Attendant,Housekeeping,15/06/2025,Daily,,,650,0,0,500,987654321098,HDFC0000456,",
].join("\n");

export function parseCsvRecords(csvText: string): string[][] {
  const cleaned = csvText.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inQuotes) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field.trim());
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && cleaned[i + 1] === "\n") i++;
      row.push(field.trim());
      if (row.some((c) => c !== "")) rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  row.push(field.trim());
  if (row.some((c) => c !== "")) rows.push(row);
  return rows;
}

function normHeader(h: string): string {
  return h.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function parseNumberField(raw: string): { value: number | null; invalid: boolean } {
  const s = raw.replace(/[₹,\s]/g, "").trim();
  if (!s) return { value: null, invalid: false };
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) return { value: null, invalid: true };
  return { value: Math.round(n * 100) / 100, invalid: false };
}

function normalizePhone10(raw: string): string | null {
  const digits = raw.replace(/\D/g, "");
  if (!digits) return null;
  if (digits.length >= 10) return digits.slice(-10);
  return digits;
}

function parseDateField(raw: string): { value: string | null; invalid: boolean } {
  const s = raw.trim();
  if (!s) return { value: null, invalid: false };
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return { value: s, invalid: false };
  const dmy = s.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})$/);
  if (dmy) {
    const [, dd, mm, yyyy] = dmy;
    const dNum = Number(dd);
    const mNum = Number(mm);
    if (mNum >= 1 && mNum <= 12 && dNum >= 1 && dNum <= 31) {
      return { value: `${yyyy}-${String(mNum).padStart(2, "0")}-${String(dNum).padStart(2, "0")}`, invalid: false };
    }
  }
  return { value: null, invalid: true };
}

function parsePayType(raw: string, daily: number | null, hourly: number | null): PayType {
  const s = raw.toLowerCase().trim();
  if (s.includes("day") || s.includes("daily") || s.includes("wage")) return "daily";
  if (s.includes("hour")) return "hourly";
  if (s.includes("month")) return "monthly";
  if (daily && daily > 0) return "daily";
  if (hourly && hourly > 0) return "hourly";
  return "monthly";
}

const HEADER_ALIASES: Record<string, string[]> = {
  employee_code: ["employeecode", "staffid", "empcode", "empid", "code"],
  name: ["employeename", "staffname", "name", "fullname"],
  mobile: ["phone", "mobile", "mobilenumber", "phonenumber", "contact"],
  designation: ["designation", "role", "jobtitle", "title"],
  department: ["department", "dept"],
  date_of_joining: ["dateofjoining", "doj", "joiningdate", "joined"],
  pay_type: ["paytype", "salarytype", "paymenttype", "wagetype", "basis"],
  basic_salary: ["basicsalary", "basic"],
  monthly_salary: ["monthlysalary", "salary", "grosssalary", "ctc", "monthlypay"],
  daily_rate: ["dailywage", "dailyrate", "perday", "dayrate"],
  hourly_rate: ["hourlyrate", "hourlywage", "perhour"],
  hra_amount: ["hra", "hraamount", "houserentallowance"],
  other_allowance: ["otherallowance", "allowance", "allowances"],
  opening_advance: ["openingadvance", "advancebalance", "pendingadvance", "advance", "unrecoveredadvance"],
  bank_account_number: ["bankaccount", "accountnumber", "bankaccountnumber", "bankac", "acno"],
  ifsc_code: ["ifsc", "ifsccode"],
  upi_id: ["upi", "upiid", "vpa"],
};

export function parsePagarBookCsv(
  csvText: string,
  existingStaff: ExistingStaffLookup[],
): PagarBookImportPreview {
  const matrix = parseCsvRecords(csvText);
  if (matrix.length < 2) {
    return { rows: [], createCount: 0, updateCount: 0, errorCount: 0, totalOpeningAdvances: 0 };
  }

  const headerCells = matrix[0].map(normHeader);
  const colIndex = new Map<string, number>();
  for (const [key, aliases] of Object.entries(HEADER_ALIASES)) {
    const idx = headerCells.findIndex((h) => aliases.includes(h));
    if (idx >= 0) colIndex.set(key, idx);
  }

  const byCode = new Map<string, ExistingStaffLookup>();
  const byPhone = new Map<string, ExistingStaffLookup>();
  for (const s of existingStaff) {
    if (s.employee_code?.trim()) byCode.set(s.employee_code.trim().toLowerCase(), s);
    if (s.mobile?.trim()) {
      const p = normalizePhone10(s.mobile);
      if (p) byPhone.set(p, s);
    }
  }

  const seenCodes = new Set<string>();
  const parsedRows: ParsedPagarBookRow[] = [];

  for (let i = 1; i < matrix.length; i++) {
    const raw = matrix[i];
    const get = (key: string) => {
      const idx = colIndex.get(key);
      return idx !== undefined ? (raw[idx] ?? "").trim() : "";
    };

    const errors: string[] = [];
    const name = get("name");
    if (!name) errors.push("Employee Name is required");

    const empCodeRaw = get("employee_code");
    const employee_code = empCodeRaw || null;
    if (employee_code) {
      const lower = employee_code.toLowerCase();
      if (seenCodes.has(lower)) errors.push(`Duplicate Employee Code "${employee_code}" in CSV`);
      seenCodes.add(lower);
    }

    const mobileRaw = get("mobile");
    const mobile = normalizePhone10(mobileRaw);
    if (mobileRaw && (!mobile || mobile.length < 10)) {
      errors.push(`Invalid mobile "${mobileRaw}"`);
    }

    const doj = parseDateField(get("date_of_joining"));
    if (doj.invalid) errors.push(`Invalid joining date "${get("date_of_joining")}"`);

    const basic = parseNumberField(get("basic_salary"));
    const monthly = parseNumberField(get("monthly_salary"));
    const daily = parseNumberField(get("daily_rate"));
    const hourly = parseNumberField(get("hourly_rate"));
    const hra = parseNumberField(get("hra_amount"));
    const allow = parseNumberField(get("other_allowance"));
    const adv = parseNumberField(get("opening_advance"));

    if (basic.invalid || monthly.invalid || daily.invalid || hourly.invalid || hra.invalid || allow.invalid || adv.invalid) {
      errors.push("One or more numeric salary/advance values are invalid");
    }

    const pay_type = parsePayType(get("pay_type"), daily.value, hourly.value);
    const bankAcc = get("bank_account_number").replace(/\s+/g, "") || null;
    const ifscRaw = get("ifsc_code").replace(/\s+/g, "").toUpperCase();
    if (ifscRaw && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifscRaw)) {
      errors.push(`Invalid IFSC "${ifscRaw}"`);
    }
    const upi = get("upi_id") || null;

    const matched =
      (employee_code ? byCode.get(employee_code.toLowerCase()) : undefined) ??
      (mobile ? byPhone.get(mobile) : undefined);

    const action: "create" | "update" | "error" =
      errors.length > 0 ? "error" : matched ? "update" : "create";

    parsedRows.push({
      rowIndex: i + 1,
      action,
      matchedStaffId: matched?.id ?? null,
      errors,
      employee_code,
      name,
      mobile,
      designation: get("designation") || null,
      department: get("department") || null,
      date_of_joining: doj.value,
      pay_type,
      basic_salary: basic.value,
      monthly_salary: monthly.value,
      daily_rate: daily.value,
      hourly_rate: hourly.value,
      hra_amount: hra.value ?? 0,
      other_allowance: allow.value ?? 0,
      opening_advance: adv.value ?? 0,
      bank_account_number: bankAcc,
      ifsc_code: ifscRaw || null,
      upi_id: upi,
    });
  }

  return {
    rows: parsedRows,
    createCount: parsedRows.filter((r) => r.action === "create").length,
    updateCount: parsedRows.filter((r) => r.action === "update").length,
    errorCount: parsedRows.filter((r) => r.action === "error").length,
    totalOpeningAdvances: parsedRows
      .filter((r) => r.action !== "error")
      .reduce((s, r) => s + r.opening_advance, 0),
  };
}
