import { useMemo, useState } from "react";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { AlertTriangle, Building2, FileSpreadsheet } from "lucide-react";
import { toast } from "sonner";
import {
  buildBankExportPlan,
  formatBankCsvDataset,
  type BankAmountBasis,
  type BankCsvFormat,
} from "@/lib/bank-export";
import { downloadCSV } from "@/lib/csv";
import type { ComputedSalary, SalaryPaymentRow, StaffHrRow } from "@/lib/staff-hr-api";

export function BankExportDialog({
  month,
  hotelName,
  computedRows,
  staffById,
  paymentsByStaffId,
  onClose,
}: {
  month: string;
  hotelName: string;
  computedRows: ComputedSalary[];
  staffById: Map<string, StaffHrRow>;
  paymentsByStaffId: Map<string, SalaryPaymentRow>;
  onClose: () => void;
}) {
  const [format, setFormat] = useState<BankCsvFormat>("standard");
  const [amountBasis, setAmountBasis] = useState<BankAmountBasis>("balance_due");

  const plan = useMemo(
    () =>
      buildBankExportPlan({
        computedRows,
        staffById,
        paymentsByStaffId,
        month,
        hotelName,
        amountBasis,
      }),
    [computedRows, staffById, paymentsByStaffId, month, hotelName, amountBasis],
  );

  function handleDownload() {
    if (plan.eligible.length === 0) {
      toast.error("No eligible staff with Bank Account & IFSC and payable balance");
      return;
    }
    const dataset = formatBankCsvDataset(plan.eligible, format, month);
    downloadCSV(dataset.filename, dataset.rows, dataset.columns);
    toast.success(`Downloaded ${dataset.filename} (${plan.eligible.length} transfers)`);
  }

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-3xl w-[calc(100vw-1rem)] max-h-[88vh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Building2 className="h-5 w-5 text-gold" /> Bank NEFT / RTGS Bulk Export — {month}
          </DialogTitle>
        </DialogHeader>

        <div className="flex-1 overflow-y-auto space-y-4 text-sm">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Bank Format</div>
              <select
                className="w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm"
                value={format}
                onChange={(e) => setFormat(e.target.value as BankCsvFormat)}
              >
                <option value="standard">Generic Standard (NEFT / RTGS)</option>
                <option value="sbi">SBI Bulk Upload</option>
                <option value="hdfc">HDFC Bank Bulk Upload</option>
                <option value="icici">ICICI Corporate Bulk Upload</option>
              </select>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Transfer Amount Basis</div>
              <select
                className="w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm"
                value={amountBasis}
                onChange={(e) => setAmountBasis(e.target.value as BankAmountBasis)}
              >
                <option value="balance_due">Remaining Balance Due (Net − Paid)</option>
                <option value="full_net">Full Net Salary</option>
              </select>
            </div>
          </div>

          <div className="rounded-md border border-gold/30 bg-gold-soft/20 px-3 py-2 flex flex-wrap items-center justify-between text-xs">
            <span>
              Eligible Bank Transfers: <b className="text-foreground">{plan.eligible.length}</b>
            </span>
            <span>
              Total Batch Value: <b className="text-gold">₹{plan.totalAmount.toLocaleString("en-IN")}</b>
            </span>
          </div>

          {plan.eligible.length > 0 && (
            <div className="rounded-md border border-border overflow-x-auto max-h-56">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Beneficiary</TableHead>
                    <TableHead>Account No</TableHead>
                    <TableHead>IFSC</TableHead>
                    <TableHead>Mode</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {plan.eligible.map((l) => (
                    <TableRow key={l.staff_id}>
                      <TableCell className="text-xs font-medium">{l.beneficiary_name}</TableCell>
                      <TableCell className="text-xs font-mono">{l.account_number}</TableCell>
                      <TableCell className="text-xs font-mono">{l.ifsc_code}</TableCell>
                      <TableCell className="text-xs">{l.transfer_type}</TableCell>
                      <TableCell className="text-right text-xs font-semibold text-gold">
                        ₹{l.amount.toLocaleString("en-IN")}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}

          {plan.missingBank.length > 0 && (
            <div className="rounded-md border border-amber-500/30 bg-amber-500/10 p-3 space-y-2 text-xs">
              <div className="font-medium text-amber-300 flex items-center gap-1.5">
                <AlertTriangle className="h-4 w-4" />
                {plan.missingBank.length} staff skipped (missing Bank Account or IFSC):
              </div>
              <div className="space-y-1 text-muted-foreground">
                {plan.missingBank.map((m) => (
                  <div key={m.staff_id} className="flex justify-between">
                    <span>
                      {m.name} — {m.reason}
                      {m.upi_id ? ` (UPI: ${m.upi_id})` : ""}
                    </span>
                    <span>₹{m.amount.toLocaleString("en-IN")}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose}>Close</Button>
          <Button onClick={handleDownload} disabled={plan.eligible.length === 0}>
            <FileSpreadsheet className="h-4 w-4" /> Download {format.toUpperCase()} CSV
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
