import { createCashTx } from "@/lib/cash-api";
import { getActiveAuditClose, isTxLocked } from "@/lib/cash-audit-api";
import { getHrSettings } from "@/lib/app-settings-api";

export interface SyncStaffCashExpenseInput {
  propertyId: string;
  staffId: string;
  staffName: string;
  amount: number;
  occurredAt: string;
  kind: "salary" | "advance";
  existingCashTxId?: string | null;
  description?: string | null;
  notes?: string | null;
}

export interface SyncStaffCashExpenseResult {
  cashTxId: string | null;
  created: boolean;
  skippedReason?: "already_linked" | "zero_amount";
}

/**
 * Idempotently post a Staff Advance or Staff Salary payout to the property Cashbook,
 * rejecting dates locked by an active Cash Audit close.
 */
export async function syncStaffPayoutToCashbook(
  input: SyncStaffCashExpenseInput,
): Promise<SyncStaffCashExpenseResult> {
  if (input.existingCashTxId) {
    return { cashTxId: input.existingCashTxId, created: false, skippedReason: "already_linked" };
  }
  const amount = Math.round((Number(input.amount) || 0) * 100) / 100;
  if (!(amount > 0)) {
    return { cashTxId: null, created: false, skippedReason: "zero_amount" };
  }

  const occurredIso = input.occurredAt.length === 10
    ? `${input.occurredAt}T12:00:00.000Z`
    : input.occurredAt;

  const activeClose = await getActiveAuditClose(input.propertyId);
  if (isTxLocked(occurredIso, activeClose)) {
    throw new Error(
      `Cashbook is locked through ${activeClose?.closed_through_date}. Reopen Cash Audit or disable Cashbook sync for this date.`,
    );
  }

  const hrSettings = await getHrSettings(input.propertyId);
  const typeName = input.kind === "advance"
    ? (hrSettings.advance_expense_type || "Staff Advance")
    : (hrSettings.salary_expense_type || "Staff Salary");

  const tx = await createCashTx({
    property_id: input.propertyId,
    kind: "expense",
    type_name: typeName,
    staff_id: input.staffId,
    staff_name: input.staffName,
    amount,
    occurred_at: occurredIso,
    description: input.description ?? `${typeName} · ${input.staffName}`,
    notes: input.notes ?? null,
  });

  return { cashTxId: tx.id, created: true };
}
