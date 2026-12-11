import { useMemo, useState } from "react";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CheckCircle2, FileDown, MessageCircle, SkipForward } from "lucide-react";
import { toast } from "sonner";
import {
  downloadSalarySlipPdf,
  shareSalarySlipWhatsApp,
  type SlipBrandingInfo,
} from "@/lib/salary-slip-pdf";
import { markPayslipSharedAt, monthRange, type ComputedSalary, type StaffHrRow } from "@/lib/staff-hr-api";
import { logActivity } from "@/lib/activity-log";

export function BulkWhatsAppSlipsDialog({
  month,
  rows,
  staffById,
  branding,
  onClose,
  onShared,
}: {
  month: string;
  rows: ComputedSalary[];
  staffById: Map<string, StaffHrRow>;
  branding: SlipBrandingInfo;
  onClose: () => void;
  onShared: () => void;
}) {
  const range = monthRange(month);
  const [processedOnly, setProcessedOnly] = useState(false);

  const candidates = useMemo(() => {
    return rows.filter((r) => {
      const st = staffById.get(r.staff_id);
      const hasPhone = (st?.mobile ?? "").replace(/\D/g, "").length >= 10;
      if (!hasPhone) return false;
      if (processedOnly && !r.payment) return false;
      return true;
    });
  }, [rows, staffById, processedOnly]);

  const missingMobileStaff = useMemo(
    () => rows.filter((r) => (staffById.get(r.staff_id)?.mobile ?? "").replace(/\D/g, "").length < 10),
    [rows, staffById],
  );

  const [selected, setSelected] = useState<Set<string>>(() => new Set(candidates.map((c) => c.staff_id)));
  const [cursor, setCursor] = useState(0);
  const [sentIds, setSentIds] = useState<Set<string>>(() => new Set());

  const queue = candidates.filter((c) => selected.has(c.staff_id));
  const current = queue[cursor] ?? null;

  function toggle(id: string) {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
    setCursor(0);
  }

  function downloadAllPdfs() {
    if (queue.length === 0) {
      toast.error("Select at least one employee");
      return;
    }
    for (const r of queue) {
      downloadSalarySlipPdf({
        computed: r,
        staff: staffById.get(r.staff_id),
        payment: r.payment,
        month,
        periodFrom: range.from,
        periodTo: range.to,
        branding,
      });
    }
    toast.success(`Downloaded ${queue.length} PDF salary slips`);
  }

  async function sendCurrentAndAdvance() {
    if (!current) return;
    const st = staffById.get(current.staff_id);
    await shareSalarySlipWhatsApp({
      computed: current,
      staff: st,
      payment: current.payment,
      month,
      periodFrom: range.from,
      periodTo: range.to,
      branding,
    });

    if (current.payment) {
      await markPayslipSharedAt(current.staff_id, month).catch(() => {});
    }

    const nextSent = new Set(sentIds);
    nextSent.add(current.staff_id);
    setSentIds(nextSent);

    await logActivity({
      page: "/staff-management/salary",
      action: "staff_bulk_payslips_sent",
      entity_type: "salary_payment",
      entity_id: current.payment?.id ?? current.staff_id,
      summary: `Sent ${month} salary slip via WhatsApp to ${current.name}`,
      property_id: st?.property_id ?? undefined,
    });

    onShared();

    if (cursor + 1 < queue.length) {
      setCursor(cursor + 1);
    } else {
      toast.success(`Completed WhatsApp queue (${nextSent.size} sent)`);
    }
  }

  function skipCurrent() {
    if (cursor + 1 < queue.length) setCursor(cursor + 1);
  }

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-3xl w-[calc(100vw-1rem)] max-h-[90vh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <MessageCircle className="h-5 w-5 text-emerald-400" /> Bulk Salary Slip WhatsApp Queue — {month}
          </DialogTitle>
        </DialogHeader>

        <div className="flex-1 overflow-y-auto space-y-4 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/30 p-3 text-xs">
            <label className="flex items-center gap-2">
              <Switch checked={processedOnly} onCheckedChange={(v) => { setProcessedOnly(v); setCursor(0); }} />
              Processed / Paid Staff Only
            </label>
            <Button type="button" size="sm" variant="outline" onClick={downloadAllPdfs} disabled={queue.length === 0}>
              <FileDown className="h-3.5 w-3.5" /> Batch Download {queue.length} PDFs
            </Button>
          </div>

          {/* Active Sequential Queue Runner */}
          {queue.length > 0 && (
            <div className="rounded-lg border border-gold/40 bg-gold-soft/15 p-4 flex flex-wrap items-center justify-between gap-3">
              {current ? (
                <>
                  <div>
                    <div className="text-[11px] uppercase tracking-wider text-gold font-semibold">
                      Queue Item {cursor + 1} of {queue.length}
                    </div>
                    <div className="font-display text-lg">{current.name}</div>
                    <div className="text-xs text-muted-foreground">
                      Mobile: {staffById.get(current.staff_id)?.mobile} · Net: ₹{current.net.toLocaleString("en-IN")}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" variant="outline" size="sm" onClick={skipCurrent} disabled={cursor + 1 >= queue.length}>
                      <SkipForward className="h-3.5 w-3.5" /> Skip
                    </Button>
                    <Button type="button" size="sm" onClick={() => void sendCurrentAndAdvance()}>
                      <MessageCircle className="h-4 w-4" />
                      {cursor + 1 < queue.length ? "Send via WhatsApp & Next" : "Send via WhatsApp (Last)"}
                    </Button>
                  </div>
                </>
              ) : (
                <div className="text-xs text-emerald-400 flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4" /> Queue completed!
                </div>
              )}
            </div>
          )}

          <div className="rounded-md border border-border overflow-x-auto max-h-60">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-8"></TableHead>
                  <TableHead>Employee</TableHead>
                  <TableHead>Mobile</TableHead>
                  <TableHead className="text-right">Net</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {candidates.length === 0 && (
                  <TableRow><TableCell colSpan={5} className="text-center text-muted-foreground py-6">No matching staff with valid mobile numbers.</TableCell></TableRow>
                )}
                {candidates.map((r) => {
                  const st = staffById.get(r.staff_id);
                  const isSent = sentIds.has(r.staff_id) || !!r.payment?.payslip_shared_at;
                  const isCurrent = current?.staff_id === r.staff_id;
                  return (
                    <TableRow key={r.staff_id} className={isCurrent ? "bg-gold/10" : undefined}>
                      <TableCell>
                        <input
                          type="checkbox"
                          checked={selected.has(r.staff_id)}
                          onChange={() => toggle(r.staff_id)}
                        />
                      </TableCell>
                      <TableCell className="text-xs font-medium">{r.name}</TableCell>
                      <TableCell className="text-xs font-mono">{st?.mobile}</TableCell>
                      <TableCell className="text-right text-xs font-semibold text-gold">₹{r.net.toLocaleString("en-IN")}</TableCell>
                      <TableCell className="text-xs">
                        {isSent ? (
                          <span className="text-emerald-400">Sent ✓</span>
                        ) : (
                          <span className="text-muted-foreground">Pending</span>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>

          {missingMobileStaff.length > 0 && (
            <div className="text-xs text-amber-400">
              Skipped {missingMobileStaff.length} staff without valid 10-digit mobile: {missingMobileStaff.map((s) => s.name).join(", ")}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
