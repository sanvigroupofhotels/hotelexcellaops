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
import { readWindowPages } from "@/lib/operational-window";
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

export interface FinanceExpenseCursor {
  expense_date: string;
  id: string;
}

export interface FinanceExpensePageResult {
  rows: FinanceExpenseRow[];
  nextCursor: FinanceExpenseCursor | null;
}

const DEFAULT_FINANCE_PAGE_SIZE = 500;

export async function listFinanceExpensesPage(
  opts?: {
    propertyId?: string | null;
    from?: string;
    to?: string;
    includeInactive?: boolean;
    cursor?: FinanceExpenseCursor | null;
    pageSize?: number;
  },
  client: Db = supabase,
): Promise<FinanceExpensePageResult> {
  const pageSize = Math.max(1, Math.min(500, opts?.pageSize ?? DEFAULT_FINANCE_PAGE_SIZE));
  let q = financeDb(client).from("finance_expenses").select("*");
  if (!opts?.includeInactive) q = q.eq("active", true);
  const scoped = scopedPropertyFilter(opts?.propertyId);
  if (scoped) q = q.eq("property_id", scoped);
  if (opts?.from) q = q.gte("expense_date", opts.from);
  if (opts?.to) q = q.lte("expense_date", opts.to);
  if (opts?.cursor) {
    q = q.or(
      `expense_date.lt.${opts.cursor.expense_date},and(expense_date.eq.${opts.cursor.expense_date},id.lt.${opts.cursor.id})`,
    );
  }
  const { data, error } = await q
    .order("expense_date", { ascending: false })
    .order("id", { ascending: false })
    .limit(pageSize);
  if (error) throw error;
  const rows = (data ?? []) as unknown as FinanceExpenseRow[];
  const last = rows[rows.length - 1];
  const nextCursor =
    rows.length === pageSize && last
      ? { expense_date: last.expense_date, id: last.id }
      : null;
  return { rows, nextCursor };
}

export async function listFinanceExpenses(
  opts?: {
    propertyId?: string | null;
    from?: string;
    to?: string;
    includeInactive?: boolean;
    pageSize?: number;
  },
  client: Db = supabase,
): Promise<FinanceExpenseRow[]> {
  const all: FinanceExpenseRow[] = [];
  let cursor: FinanceExpenseCursor | null = null;
  for (;;) {
    const page = await listFinanceExpensesPage(
      { ...opts, cursor },
      client,
    );
    all.push(...page.rows);
    if (!page.nextCursor) return all;
    cursor = page.nextCursor;
  }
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

export function buildFinanceExpenseUpdatePayload(
  patch: Partial<FinanceExpenseInput> & { active?: boolean },
  updatedBy: string,
): Record<string, unknown> {
  const next: Record<string, unknown> = {
    ...patch,
    updated_by: updatedBy,
  };
  if (patch.expense_date !== undefined && patch.expense_date) {
    next.expense_date = patch.expense_date.slice(0, 10);
  }
  if (patch.invoice_date !== undefined) {
    next.invoice_date = patch.invoice_date ? patch.invoice_date.slice(0, 10) : null;
  }
  if (patch.vendor_name !== undefined) {
    next.vendor_name = patch.vendor_name?.trim() || null;
  }
  if (patch.category_name !== undefined && patch.category_name != null) {
    next.category_name = patch.category_name.trim();
  }
  if (patch.itr_head !== undefined && patch.itr_head != null) {
    next.itr_head = patch.itr_head.trim();
  }
  if (patch.description !== undefined) {
    next.description = patch.description?.trim() || null;
  }
  if (patch.invoice_number !== undefined) {
    next.invoice_number = patch.invoice_number?.trim() || null;
  }
  if (patch.notes !== undefined) {
    next.notes = patch.notes?.trim() || null;
  }
  if (patch.vendor_gstin !== undefined) {
    const clean = patch.vendor_gstin?.trim().toUpperCase() || null;
    next.vendor_gstin = clean;
    if (patch.vendor_state_code === undefined) {
      next.vendor_state_code = extractStateCodeFromGstin(clean);
    }
  }
  if (patch.tds_amount !== undefined) {
    next.tds_amount = roundMoney(Math.max(0, Number(patch.tds_amount ?? 0)));
  }
  if (
    patch.base_amount !== undefined &&
    patch.gst_rate_percent !== undefined &&
    patch.supply_type !== undefined &&
    patch.cgst_amount === undefined &&
    patch.sgst_amount === undefined &&
    patch.igst_amount === undefined
  ) {
    const computed = computeExpenseTaxBreakdown({
      base_amount: patch.base_amount,
      gst_rate_percent: patch.gst_rate_percent,
      supply_type: patch.supply_type,
    });
    next.base_amount = computed.base_amount;
    next.gst_rate_percent = computed.gst_rate_percent;
    next.cgst_amount = computed.cgst_amount;
    next.sgst_amount = computed.sgst_amount;
    next.igst_amount = computed.igst_amount;
    if (patch.total_amount === undefined) {
      next.total_amount = computed.total_amount;
    }
  }
  return next;
}

export async function updateFinanceExpense(
  id: string,
  patch: Partial<FinanceExpenseInput> & { active?: boolean },
  client: Db = supabase,
): Promise<FinanceExpenseRow> {
  const {
    data: { user },
  } = await client.auth.getUser();
  if (!user) throw new Error("Not signed in");

  const next = buildFinanceExpenseUpdatePayload(patch, user.id);
  const { data, error } = await financeDb(client)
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

const BOOKING_FINANCE_COLS =
  "id,property_id,customer_id,booking_reference,guest_name,status,check_in,check_out,amount,taxes,tax_rate,advance_paid,security_deposit_amount,security_deposit_status,cancel_refund_amount,cancel_reason,created_at,deleted_at";

async function fetchPagedByIds<T>(
  table: string,
  column: string,
  ids: string[],
  selectCols = "*",
  client: Db = supabase,
): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const batch = ids.slice(i, i + 100);
    const rows = await readWindowPages<T>((from, to) =>
      financeDb(client)
        .from(table)
        .select(selectCols)
        .in(column, batch)
        .order("id")
        .range(from, to),
    );
    out.push(...rows);
  }
  return out;
}

export async function loadPropertyMonthlyGstSummary(
  propertyId: string,
  periodMonth: string,
  client: Db = supabase,
): Promise<GstPeriodSummary> {
  const pid = resolveConcretePropertyId(propertyId);
  const { start, end } = getMonthDateRange(periodMonth);

  const [propRes, periodRow, expenses, paidDirectFoodOrders] = await Promise.all([
    client
      .from("properties")
      .select("id,name,legal_name,gstin,pan,state_code,gst_filing_frequency,gst_recognition_basis,invoice_prefix,booking_prefix")
      .eq("id", pid)
      .single(),
    getGstFilingPeriod(pid, periodMonth, client),
    listFinanceExpenses({ propertyId: pid, from: start, to: end }, client),
    readWindowPages<WalkInFoodOrderLike>((from, to) =>
      financeDb(client)
        .from("food_orders")
        .select("id,property_id,order_reference,booking_id,subtotal,tax_rate,taxes,total,status,paid_direct,folio_charge_id,created_at")
        .eq("property_id", pid)
        .or("status.eq.paid_direct,paid_direct.eq.true")
        .is("folio_charge_id", null)
        .gte("created_at", `${start}T00:00:00`)
        .lte("created_at", `${end}T23:59:59`)
        .order("id")
        .range(from, to),
    ),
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
    const monthPayments = await readWindowPages<{ booking_id: string }>((from, to) =>
      financeDb(client)
        .from("booking_payments")
        .select("booking_id, bookings!inner(property_id)")
        .eq("bookings.property_id", pid)
        .gte("occurred_at", `${start}T00:00:00`)
        .lte("occurred_at", `${end}T23:59:59`)
        .order("id")
        .range(from, to),
    );
    const ids = [...new Set(monthPayments.map((r) => r.booking_id))];
    if (ids.length) {
      const bRows = await fetchPagedByIds<BookingRow>(
        "bookings",
        "id",
        ids,
        BOOKING_FINANCE_COLS,
        client,
      );
      bookings = bRows.filter((b) => !b.deleted_at);
    }
  } else {
    const dateCol = basis === "checkin" ? "check_in" : "check_out";
    bookings = await readWindowPages<BookingRow>((from, to) =>
      financeDb(client)
        .from("bookings")
        .select(BOOKING_FINANCE_COLS)
        .eq("property_id", pid)
        .is("deleted_at", null)
        .gte(dateCol, start)
        .lte(dateCol, end)
        .order("id")
        .range(from, to),
    );
  }

  const bookingIds = bookings.map((b) => b.id);
  const customerIds = [...new Set(bookings.map((b) => b.customer_id).filter(Boolean))];

  const [bookingCharges, bookingPayments, customerRows] = await Promise.all([
    bookingIds.length
      ? fetchPagedByIds<BookingChargeRow>("booking_charges", "booking_id", bookingIds, "*", client)
      : Promise.resolve([]),
    bookingIds.length
      ? fetchPagedByIds<BookingPaymentRow>("booking_payments", "booking_id", bookingIds, "*", client)
      : Promise.resolve([]),
    customerIds.length
      ? fetchPagedByIds<CustomerTaxRecord>(
          "customers",
          "id",
          customerIds,
          "id,guest_name,company_name,gst_number",
          client,
        )
      : Promise.resolve([]),
  ]);

  const customersById: Record<string, CustomerTaxRecord> = {};
  for (const c of customerRows) {
    customersById[c.id] = c;
  }

  return computeMonthlyGstSummary({
    property: propRow,
    periodMonth,
    recognitionBasis: basis,
    bookings,
    bookingCharges,
    bookingPayments,
    foodOrders: paidDirectFoodOrders,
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
// Dual-Mode Annual ITR & P&L Loader (Date-Window Paginated)
// ============================================================================

export async function loadItrFinancialYearReport(opts: {
  scope: ItrReportScope;
  propertyId?: string | null;
  fyStartYear: number;
  client?: Db;
}): Promise<ItrPnlReport> {
  const client = opts.client ?? supabase;
  const { fyStart, fyEnd } = getFinancialYearRange(opts.fyStartYear);
  const fyStartMonth = fyStart.slice(0, 7);
  const fyEndMonth = fyEnd.slice(0, 7);
  const propertyFilter = opts.scope === "single" ? resolveConcretePropertyId(opts.propertyId) : undefined;

  const [
    properties,
    expenses,
    cashRows,
    expenseTypes,
    staffRes,
    salaryRows,
    fyBookings,
    heldDepositBookings,
    paidDirectFoodOrders,
  ] = await Promise.all([
    listPropertiesTaxInfo(client),
    listFinanceExpenses({ propertyId: propertyFilter, from: fyStart, to: fyEnd }, client),
    readWindowPages<CashTxRow>((from, to) => {
      let q = financeDb(client)
        .from("cash_transactions")
        .select("*")
        .eq("active", true)
        .eq("kind", "expense")
        .gte("occurred_at", `${fyStart}T00:00:00.000Z`)
        .lte("occurred_at", `${fyEnd}T23:59:59.999Z`)
        .order("id");
      if (propertyFilter) q = q.eq("property_id", propertyFilter);
      return q.range(from, to);
    }),
    listExpenseTypes(false),
    (() => {
      let q = client.from("staff").select("id,property_id");
      if (propertyFilter) q = q.eq("property_id", propertyFilter);
      return q;
    })(),
    readWindowPages<SalaryPaymentSummaryLike>((from, to) =>
      financeDb(client)
        .from("salary_payments")
        .select("id,staff_id,month,gross,net,paid_amount,paid_at,payment_mode,tds_deduction,cash_tx_id")
        .gte("month", fyStartMonth)
        .lte("month", fyEndMonth)
        .order("id")
        .range(from, to),
    ),
    readWindowPages<BookingRow>((from, to) => {
      let q = financeDb(client)
        .from("bookings")
        .select(BOOKING_FINANCE_COLS)
        .is("deleted_at", null)
        .gte("check_out", fyStart)
        .lte("check_out", fyEnd)
        .order("id");
      if (propertyFilter) q = q.eq("property_id", propertyFilter);
      return q.range(from, to);
    }),
    readWindowPages<BookingRow>((from, to) => {
      let q = financeDb(client)
        .from("bookings")
        .select(BOOKING_FINANCE_COLS)
        .is("deleted_at", null)
        .or("security_deposit_status.eq.held,status.in.(Confirmed,Checked-In)")
        .order("id");
      if (propertyFilter) q = q.eq("property_id", propertyFilter);
      return q.range(from, to);
    }),
    readWindowPages<WalkInFoodOrderLike>((from, to) => {
      let q = financeDb(client)
        .from("food_orders")
        .select("id,property_id,order_reference,booking_id,subtotal,tax_rate,taxes,total,status,paid_direct,folio_charge_id,created_at")
        .or("status.eq.paid_direct,paid_direct.eq.true")
        .is("folio_charge_id", null)
        .gte("created_at", `${fyStart}T00:00:00`)
        .lte("created_at", `${fyEnd}T23:59:59`)
        .order("id");
      if (propertyFilter) q = q.eq("property_id", propertyFilter);
      return q.range(from, to);
    }),
  ]);

  if (staffRes.error) throw staffRes.error;

  const bookingById = new Map<string, BookingRow>();
  for (const b of fyBookings) bookingById.set(b.id, b);
  for (const b of heldDepositBookings) bookingById.set(b.id, b);
  const bookings = [...bookingById.values()];
  const bookingIds = bookings.map((b) => b.id);

  const [bookingCharges, bookingPayments] = await Promise.all([
    bookingIds.length
      ? fetchPagedByIds<BookingChargeRow>("booking_charges", "booking_id", bookingIds, "*", client)
      : Promise.resolve([]),
    bookingIds.length
      ? fetchPagedByIds<BookingPaymentRow>("booking_payments", "booking_id", bookingIds, "*", client)
      : Promise.resolve([]),
  ]);

  const staffPropertyById: Record<string, string> = {};
  for (const s of (staffRes.data ?? []) as unknown as Array<{
    id: string;
    property_id?: string | null;
  }>) {
    if (s.property_id) staffPropertyById[s.id] = s.property_id;
  }

  return computeItrPnlReport({
    properties,
    scope: opts.scope,
    propertyId: propertyFilter,
    fyStartYear: opts.fyStartYear,
    bookings,
    bookingCharges,
    bookingPayments,
    foodOrders: paidDirectFoodOrders,
    financeExpenses: expenses,
    cashTransactions: cashRows,
    expenseTypes: expenseTypes as unknown as ExpenseTypeMappingLike[],
    salaryPayments: salaryRows,
    staffPropertyById,
  });
}
