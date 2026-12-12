import type { Db } from "@/lib/db";
import { supabase } from "@/integrations/supabase/client";

// Finance tables are not in the generated types until their database change is applied.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const financeDb = (client: Db): any => client;
import {
  getRawActivePropertyIdSnapshot,
  resolveConcretePropertyId,
  scopedPropertyFilter,
} from "@/context/property-context";
import { listCashTx, listExpenseTypes, type CashTxRow } from "@/lib/cash-api";
import type { BookingRow } from "@/lib/bookings-api";
import type { BookingChargeRow } from "@/lib/booking-charges-api";
import type { BookingPaymentRow } from "@/lib/booking-payments-api";
import { compressUploadImage } from "@/lib/compress-upload-image";
import {
  computeExpenseTaxBreakdown,
  mapCashTxToFinanceExpenseDraft,
  roundMoney,
  type ExpenseTypeMappingLike,
} from "@/lib/finance/expenses-core";
import {
  computeMonthlyGstSummary,
  getMonthDateRange,
  type CustomerTaxRecord,
  type WalkInFoodOrderLike,
} from "@/lib/finance/gst-engine";
import {
  computeItrPnlReport,
  getFinancialYearRange,
  type SalaryPaymentSummaryLike,
} from "@/lib/finance/itr-engine";
import {
  extractStateCodeFromGstin,
  panSchema,
  stateCodeSchema,
  type PropertyTaxSourceLike,
} from "@/lib/finance/tax-identity";
import type {
  FinanceExpenseInput,
  FinanceExpenseRow,
  GstFilingFrequency,
  GstFilingPeriodRow,
  GstPeriodSummary,
  GstRecognitionBasis,
  ItrPnlReport,
  ItrReportScope,
} from "@/lib/finance/types";

export const FINANCE_ATTACHMENTS_BUCKET = "finance-attachments";

// ============================================================================
// Property Tax Identity (PAN, State Code, GST Filing Preferences)
// ============================================================================

export async function listPropertiesTaxInfo(client: Db = supabase): Promise<PropertyTaxSourceLike[]> {
  const { data, error } = await client
    .from("properties")
    .select("id,name,legal_name,gstin,pan,state_code,gst_filing_frequency,gst_recognition_basis,invoice_prefix,booking_prefix")
    .eq("active", true)
    .order("name");
  if (error) throw error;
  return (data ?? []) as unknown as PropertyTaxSourceLike[];
}

export async function updatePropertyTaxIdentity(input: {
  propertyId: string;
  pan?: string | null;
  state_code?: string | null;
  gst_filing_frequency?: GstFilingFrequency;
  gst_recognition_basis?: GstRecognitionBasis;
}): Promise<void> {
  const cleanPan = panSchema.parse(input.pan ?? "") || null;
  const cleanState = stateCodeSchema.parse(input.state_code ?? "") || null;
  const patch: {
    pan: string | null;
    state_code: string | null;
    gst_filing_frequency?: GstFilingFrequency;
    gst_recognition_basis?: GstRecognitionBasis;
  } = {
    pan: cleanPan,
    state_code: cleanState,
  };
  if (input.gst_filing_frequency) patch.gst_filing_frequency = input.gst_filing_frequency;
  if (input.gst_recognition_basis) patch.gst_recognition_basis = input.gst_recognition_basis;

  const { error } = await supabase
    .from("properties")
    .update(patch)
    .eq("id", input.propertyId);
  if (error) throw error;
}

// ============================================================================
// Finance Expenses Ledger
// ============================================================================

export async function listFinanceExpenses(
  opts?: {
    propertyId?: string | null;
    from?: string;
    to?: string;
    includeInactive?: boolean;
  },
  client: Db = supabase,
): Promise<FinanceExpenseRow[]> {
  let q = financeDb(client).from("finance_expenses").select("*");
  if (!opts?.includeInactive) q = q.eq("active", true);
  const scoped = scopedPropertyFilter(opts?.propertyId);
  if (scoped) q = q.eq("property_id", scoped);
  if (opts?.from) q = q.gte("expense_date", opts.from);
  if (opts?.to) q = q.lte("expense_date", opts.to);
  const { data, error } = await q.order("expense_date", { ascending: false }).limit(1000);
  if (error) throw error;
  return (data ?? []) as unknown as FinanceExpenseRow[];
}

export async function createFinanceExpense(input: FinanceExpenseInput): Promise<FinanceExpenseRow> {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not signed in");

  const propertyId = resolveConcretePropertyId(
    input.property_id ?? getRawActivePropertyIdSnapshot(),
  );
  if (!input.expense_date) throw new Error("Expense date is required");
  if (!input.category_name?.trim()) throw new Error("Category is required");
  if (!input.itr_head?.trim()) throw new Error("ITR expense head is required");

  const supplyType = input.supply_type ?? "intra";
  const gstRate = Number(input.gst_rate_percent ?? 0);
  const computed = computeExpenseTaxBreakdown({
    base_amount: input.base_amount,
    gst_rate_percent: gstRate,
    supply_type: supplyType,
  });

  const cgst = input.cgst_amount != null ? roundMoney(input.cgst_amount) : computed.cgst_amount;
  const sgst = input.sgst_amount != null ? roundMoney(input.sgst_amount) : computed.sgst_amount;
  const igst = input.igst_amount != null ? roundMoney(input.igst_amount) : computed.igst_amount;
  const total =
    input.total_amount != null
      ? roundMoney(input.total_amount)
      : roundMoney(computed.base_amount + cgst + sgst + igst);

  const vendorGstin = input.vendor_gstin?.trim().toUpperCase() || null;
  const row = {
    property_id: propertyId,
    expense_date: input.expense_date.slice(0, 10),
    vendor_id: input.vendor_id ?? null,
    vendor_name: input.vendor_name?.trim() || null,
    vendor_gstin: vendorGstin,
    vendor_state_code:
      input.vendor_state_code?.trim() || extractStateCodeFromGstin(vendorGstin),
    expense_type_id: input.expense_type_id ?? null,
    category_name: input.category_name.trim(),
    itr_head: input.itr_head.trim(),
    description: input.description?.trim() || null,
    invoice_number: input.invoice_number?.trim() || null,
    invoice_date: input.invoice_date ? input.invoice_date.slice(0, 10) : null,
    payment_mode: input.payment_mode || "Bank Transfer",
    supply_type: supplyType,
    gst_rate_percent: computed.gst_rate_percent,
    base_amount: computed.base_amount,
    cgst_amount: cgst,
    sgst_amount: sgst,
    igst_amount: igst,
    total_amount: total,
    itc_eligible: Boolean(input.itc_eligible),
    is_rcm: Boolean(input.is_rcm),
    is_capex: Boolean(input.is_capex),
    tds_amount: roundMoney(Math.max(0, Number(input.tds_amount ?? 0))),
    source_cash_tx_id: input.source_cash_tx_id ?? null,
    attachment_path: input.attachment_path ?? null,
    notes: input.notes?.trim() || null,
    created_by: user.id,
    updated_by: user.id,
  };

  const { data, error } = await financeDb(supabase)
    .from("finance_expenses")
    .insert(row)
    .select()
    .single();
  if (error) throw error;
  return data as unknown as FinanceExpenseRow;
}

export async function updateFinanceExpense(
  id: string,
  patch: Partial<FinanceExpenseInput> & { active?: boolean },
): Promise<FinanceExpenseRow> {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not signed in");

  const next: Record<string, unknown> = {
    ...patch,
    updated_by: user.id,
  };
  if (patch.vendor_gstin !== undefined) {
    const clean = patch.vendor_gstin?.trim().toUpperCase() || null;
    next.vendor_gstin = clean;
    if (patch.vendor_state_code === undefined) {
      next.vendor_state_code = extractStateCodeFromGstin(clean);
    }
  }
  const { data, error } = await financeDb(supabase)
    .from("finance_expenses")
    .update(next)
    .eq("id", id)
    .select()
    .single();
  if (error) throw error;
  return data as unknown as FinanceExpenseRow;
}

export async function deactivateFinanceExpense(id: string): Promise<void> {
  await updateFinanceExpense(id, { active: false });
}

export async function uploadFinanceAttachment(
  propertyId: string,
  file: File,
): Promise<string> {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not signed in");
  const isImage = file.type.startsWith("image/");
  const prepared = isImage ? await compressUploadImage(file) : file;
  const ext = (prepared.name.split(".").pop() || "bin").toLowerCase().replace(/[^a-z0-9]/g, "") || "bin";
  const path = `${resolveConcretePropertyId(propertyId)}/${Date.now()}-${crypto.randomUUID().slice(0, 8)}.${ext}`;
  const { error } = await supabase.storage
    .from(FINANCE_ATTACHMENTS_BUCKET)
    .upload(path, prepared, {
      contentType: prepared.type || "application/octet-stream",
      upsert: false,
    });
  if (error) throw error;
  return path;
}

export async function signedFinanceAttachmentUrl(
  path: string | null | undefined,
  expiresInSeconds = 300,
): Promise<string | null> {
  if (!path) return null;
  const { data, error } = await supabase.storage
    .from(FINANCE_ATTACHMENTS_BUCKET)
    .createSignedUrl(path, expiresInSeconds);
  if (error) return null;
  return data?.signedUrl ?? null;
}

export interface UnlinkedCashExpenseCandidate {
  tx: CashTxRow;
  suggestedDraft: FinanceExpenseInput;
}

export async function listUnlinkedCashExpensesForSync(opts: {
  propertyId: string;
  from: string;
  to: string;
}): Promise<UnlinkedCashExpenseCandidate[]> {
  const propertyId = resolveConcretePropertyId(opts.propertyId);
  const [cashRows, existingExpenses, expenseTypes] = await Promise.all([
    listCashTx({
      propertyId,
      from: `${opts.from}T00:00:00.000Z`,
      to: `${opts.to}T23:59:59.999Z`,
    }),
    listFinanceExpenses({ propertyId, from: opts.from, to: opts.to, includeInactive: true }),
    listExpenseTypes(false),
  ]);

  const linkedIds = new Set(
    existingExpenses.map((e) => e.source_cash_tx_id).filter((x): x is string => Boolean(x)),
  );
  const typeByName = new Map(
    (expenseTypes as unknown as ExpenseTypeMappingLike[]).map((et) => [
      et.name.trim().toLowerCase(),
      et,
    ]),
  );

  return cashRows
    .filter((tx) => tx.active && tx.kind === "expense" && !linkedIds.has(tx.id))
    .map((tx) => {
      const et = typeByName.get((tx.type_name || "").trim().toLowerCase()) ?? null;
      return {
        tx,
        suggestedDraft: mapCashTxToFinanceExpenseDraft(tx, et),
      };
    });
}

/**
 * Idempotently sync unlinked active Cash Book expense entries into `finance_expenses`
 * for a property and date range. Uses `source_cash_tx_id` UNIQUE constraint to prevent duplicates.
 */
export async function syncCashExpensesToFinance(opts: {
  propertyId: string;
  from: string;
  to: string;
}): Promise<{ syncedCount: number; skippedCount: number }> {
  const propertyId = resolveConcretePropertyId(opts.propertyId);
  const [cashRows, existingExpenses, expenseTypes] = await Promise.all([
    listCashTx({
      propertyId,
      from: `${opts.from}T00:00:00.000Z`,
      to: `${opts.to}T23:59:59.999Z`,
    }),
    listFinanceExpenses({ propertyId, from: opts.from, to: opts.to, includeInactive: true }),
    listExpenseTypes(false),
  ]);

  const linkedIds = new Set(
    existingExpenses.map((e) => e.source_cash_tx_id).filter((x): x is string => Boolean(x)),
  );
  const typeByName = new Map(
    (expenseTypes as unknown as ExpenseTypeMappingLike[]).map((et) => [
      et.name.trim().toLowerCase(),
      et,
    ]),
  );

  let syncedCount = 0;
  let skippedCount = 0;
  for (const tx of cashRows) {
    if (!tx.active || tx.kind !== "expense") continue;
    if (linkedIds.has(tx.id)) {
      skippedCount += 1;
      continue;
    }
    const et = typeByName.get((tx.type_name || "").trim().toLowerCase()) ?? null;
    const draft = mapCashTxToFinanceExpenseDraft(tx, et);
    await createFinanceExpense({ ...draft, property_id: propertyId });
    syncedCount += 1;
  }
  return { syncedCount, skippedCount };
}

// ============================================================================
// Monthly GST Filing Periods
// ============================================================================

export async function getGstFilingPeriod(
  propertyId: string,
  periodMonth: string,
  client: Db = supabase,
): Promise<GstFilingPeriodRow | null> {
  const { data, error } = await financeDb(client)
    .from("gst_filing_periods")
    .select("*")
    .eq("property_id", propertyId)
    .eq("period_month", periodMonth)
    .maybeSingle();
  if (error) throw error;
  return (data ?? null) as unknown as GstFilingPeriodRow | null;
}

export async function upsertGstFilingPeriod(input: {
  property_id: string;
  period_month: string;
  gstin?: string | null;
  recognition_basis?: GstRecognitionBasis;
  status?: "draft" | "reviewed" | "filed";
  itc_reversal?: number;
  rcm_tax?: number;
  gstr2b_adjustment?: number;
  ota_tcs_credit?: number;
  arn_number?: string | null;
  notes?: string | null;
  snapshot?: Record<string, unknown> | null;
}): Promise<GstFilingPeriodRow> {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not signed in");

  const payload = {
    property_id: input.property_id,
    period_month: input.period_month,
    ...(input.gstin !== undefined ? { gstin: input.gstin } : {}),
    ...(input.recognition_basis !== undefined
      ? { recognition_basis: input.recognition_basis }
      : {}),
    ...(input.status !== undefined ? { status: input.status } : {}),
    ...(input.itc_reversal !== undefined ? { itc_reversal: roundMoney(input.itc_reversal) } : {}),
    ...(input.rcm_tax !== undefined ? { rcm_tax: roundMoney(input.rcm_tax) } : {}),
    ...(input.gstr2b_adjustment !== undefined
      ? { gstr2b_adjustment: roundMoney(input.gstr2b_adjustment) }
      : {}),
    ...(input.ota_tcs_credit !== undefined
      ? { ota_tcs_credit: roundMoney(input.ota_tcs_credit) }
      : {}),
    ...(input.arn_number !== undefined ? { arn_number: input.arn_number?.trim() || null } : {}),
    ...(input.notes !== undefined ? { notes: input.notes?.trim() || null } : {}),
    ...(input.snapshot !== undefined ? { snapshot: input.snapshot as import("@/integrations/supabase/types").Json | null } : {}),
    ...(input.status === "filed"
      ? { filed_at: new Date().toISOString(), filed_by: user.id }
      : {}),
  };

  const { data, error } = await financeDb(supabase)
    .from("gst_filing_periods")
    .upsert(payload, { onConflict: "property_id,period_month" })
    .select()
    .single();
  if (error) throw error;
  return data as unknown as GstFilingPeriodRow;
}

export async function loadPropertyMonthlyGstSummary(
  propertyId: string,
  periodMonth: string,
  client: Db = supabase,
): Promise<GstPeriodSummary> {
  const pid = resolveConcretePropertyId(propertyId);
  const { start, end } = getMonthDateRange(periodMonth);

  const [propRes, periodRow, expenses] = await Promise.all([
    client
      .from("properties")
      .select("id,name,legal_name,gstin,pan,state_code,gst_filing_frequency,gst_recognition_basis,invoice_prefix,booking_prefix")
      .eq("id", pid)
      .single(),
    getGstFilingPeriod(pid, periodMonth, client),
    listFinanceExpenses({ propertyId: pid, from: start, to: end }, client),
  ]);
  if (propRes.error) throw propRes.error;

  const propRow = propRes.data as unknown as PropertyTaxSourceLike & {
    invoice_prefix?: string | null;
    booking_prefix?: string | null;
  };
  const basis =
    periodRow?.recognition_basis ??
    (propRow.gst_recognition_basis === "checkin" || propRow.gst_recognition_basis === "payment"
      ? propRow.gst_recognition_basis
      : "checkout");

  let bookings: BookingRow[] = [];
  if (basis === "payment") {
    const { data: monthPayments, error: mpErr } = await client
      .from("booking_payments")
      .select("booking_id, bookings!inner(property_id)")
      .eq("bookings.property_id", pid)
      .gte("occurred_at", `${start}T00:00:00`)
      .lte("occurred_at", `${end}T23:59:59`);
    if (mpErr) throw mpErr;
    const ids = [
      ...new Set(
        ((monthPayments ?? []) as unknown as Array<{ booking_id: string }>).map(
          (r) => r.booking_id,
        ),
      ),
    ];
    if (ids.length) {
      const { data: bRows, error: bErr } = await client
        .from("bookings")
        .select("*")
        .in("id", ids)
        .is("deleted_at", null);
      if (bErr) throw bErr;
      bookings = (bRows ?? []) as unknown as BookingRow[];
    }
  } else {
    const dateCol = basis === "checkin" ? "check_in" : "check_out";
    const { data: bRows, error: bErr } = await client
      .from("bookings")
      .select("*")
      .eq("property_id", pid)
      .is("deleted_at", null)
      .gte(dateCol, start)
      .lte(dateCol, end);
    if (bErr) throw bErr;
    bookings = (bRows ?? []) as unknown as BookingRow[];
  }

  const bookingIds = bookings.map((b) => b.id);
  const customerIds = [...new Set(bookings.map((b) => b.customer_id).filter(Boolean))];

  const [chargesRes, paymentsRes, customersRes] = await Promise.all([
    bookingIds.length
      ? client.from("booking_charges").select("*").in("booking_id", bookingIds)
      : Promise.resolve({ data: [], error: null }),
    bookingIds.length
      ? client.from("booking_payments").select("*").in("booking_id", bookingIds)
      : Promise.resolve({ data: [], error: null }),
    customerIds.length
      ? client
          .from("customers")
          .select("id,guest_name,company_name,gst_number")
          .in("id", customerIds)
      : Promise.resolve({ data: [], error: null }),
  ]);

  if (chargesRes.error) throw chargesRes.error;
  if (paymentsRes.error) throw paymentsRes.error;
  if (customersRes.error) throw customersRes.error;

  const customersById: Record<string, CustomerTaxRecord> = {};
  for (const c of (customersRes.data ?? []) as unknown as CustomerTaxRecord[]) {
    customersById[c.id] = c;
  }

  const { data: walkInRows, error: walkInErr } = await client
    .from("food_orders" as any)
    .select("id,property_id,order_reference,status,paid_direct,folio_charge_id,subtotal,tax_rate,taxes,total,created_at")
    .eq("property_id", pid)
    .eq("status", "paid_direct")
    .gte("created_at", `${start}T00:00:00`)
    .lte("created_at", `${end}T23:59:59`);
  if (walkInErr) throw walkInErr;

  return computeMonthlyGstSummary({
    property: propRow,
    periodMonth,
    recognitionBasis: basis,
    bookings,
    bookingCharges: (chargesRes.data ?? []) as unknown as BookingChargeRow[],
    bookingPayments: (paymentsRes.data ?? []) as unknown as BookingPaymentRow[],
    foodOrders: (walkInRows ?? []) as unknown as WalkInFoodOrderLike[],
    customersById,
    expenses,
    periodRow,
  });
}

export async function loadAllPropertiesMonthlyGstSummaries(
  periodMonth: string,
  client: Db = supabase,
): Promise<GstPeriodSummary[]> {
  const properties = await listPropertiesTaxInfo(client);
  return Promise.all(
    properties.map((p) => loadPropertyMonthlyGstSummary(p.id, periodMonth, client)),
  );
}

// ============================================================================
// Dual-Mode Annual ITR & P&L Loader
// ============================================================================

export async function loadItrFinancialYearReport(opts: {
  scope: ItrReportScope;
  propertyId?: string | null;
  fyStartYear: number;
  client?: Db;
}): Promise<ItrPnlReport> {
  const client = opts.client ?? supabase;
  const { fyStart, fyEnd } = getFinancialYearRange(opts.fyStartYear);
  const propertyFilter = opts.scope === "single" ? resolveConcretePropertyId(opts.propertyId) : undefined;

  const [properties, expenses, cashRows, expenseTypes, staffRes, salaryRes] = await Promise.all([
    listPropertiesTaxInfo(client),
    listFinanceExpenses({ propertyId: propertyFilter, from: fyStart, to: fyEnd }, client),
    listCashTx(
      {
        propertyId: propertyFilter,
        from: `${fyStart}T00:00:00.000Z`,
        to: `${fyEnd}T23:59:59.999Z`,
      },
      client,
    ),
    listExpenseTypes(false),
    (() => {
      let q = client.from("staff").select("id,property_id");
      if (propertyFilter) q = q.eq("property_id", propertyFilter);
      return q;
    })(),
    client.from("salary_payments").select("*"),
  ]);

  if (staffRes.error) throw staffRes.error;
  if (salaryRes.error) throw salaryRes.error;

  let bq = client
    .from("bookings")
    .select("*")
    .is("deleted_at", null)
    .gte("check_out", fyStart)
    .lte("check_out", fyEnd);
  if (propertyFilter) bq = bq.eq("property_id", propertyFilter);
  const bookingsRes = await bq;
  if (bookingsRes.error) throw bookingsRes.error;

  const bookings = (bookingsRes.data ?? []) as unknown as BookingRow[];
  const bookingIds = bookings.map((b) => b.id);

  const [chargesRes, paymentsRes] = await Promise.all([
    bookingIds.length
      ? client.from("booking_charges").select("*").in("booking_id", bookingIds)
      : Promise.resolve({ data: [], error: null }),
    bookingIds.length
      ? client.from("booking_payments").select("*").in("booking_id", bookingIds)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (chargesRes.error) throw chargesRes.error;
  if (paymentsRes.error) throw paymentsRes.error;

  const staffPropertyById: Record<string, string> = {};
  for (const s of (staffRes.data ?? []) as unknown as Array<{
    id: string;
    property_id?: string | null;
  }>) {
    if (s.property_id) staffPropertyById[s.id] = s.property_id;
  }

  const { data: walkInFoodRows, error: walkInFoodErr } = await (() => {
    let wq = client
      .from("food_orders" as any)
      .select("id,property_id,order_reference,status,paid_direct,folio_charge_id,subtotal,tax_rate,taxes,total,created_at")
      .eq("status", "paid_direct")
      .gte("created_at", `${fyStart}T00:00:00`)
      .lte("created_at", `${fyEnd}T23:59:59`);
    if (propertyFilter) wq = wq.eq("property_id", propertyFilter);
    return wq;
  })();
  if (walkInFoodErr) throw walkInFoodErr;

  return computeItrPnlReport({
    properties,
    scope: opts.scope,
    propertyId: propertyFilter,
    fyStartYear: opts.fyStartYear,
    bookings,
    bookingCharges: (chargesRes.data ?? []) as unknown as BookingChargeRow[],
    bookingPayments: (paymentsRes.data ?? []) as unknown as BookingPaymentRow[],
    foodOrders: (walkInFoodRows ?? []) as unknown as WalkInFoodOrderLike[],
    financeExpenses: expenses,
    cashTransactions: cashRows as CashTxRow[],
    expenseTypes: expenseTypes as unknown as ExpenseTypeMappingLike[],
    salaryPayments: (salaryRes.data ?? []) as unknown as SalaryPaymentSummaryLike[],
    staffPropertyById,
  });
}
