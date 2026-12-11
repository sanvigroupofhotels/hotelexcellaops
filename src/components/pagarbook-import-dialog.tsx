import { useMemo, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { FileDown, Upload, AlertTriangle, CheckCircle2 } from "lucide-react";
import { toast } from "sonner";
import {
  parsePagarBookCsv,
  SAMPLE_PAGARBOOK_CSV,
  type PagarBookImportPreview,
} from "@/lib/pagarbook-csv-import";
import { importPagarBookStaffBatch, type StaffHrRow } from "@/lib/staff-hr-api";

export function PagarBookImportDialog({
  propertyId,
  propertyName,
  existingStaff,
  onClose,
  onImported,
}: {
  propertyId: string;
  propertyName: string;
  existingStaff: StaffHrRow[];
  onClose: () => void;
  onImported: () => void;
}) {
  const [csvText, setCsvText] = useState("");
  const [importOpeningAdvances, setImportOpeningAdvances] = useState(true);

  const preview: PagarBookImportPreview = useMemo(() => {
    if (!csvText.trim()) {
      return { rows: [], createCount: 0, updateCount: 0, errorCount: 0, totalOpeningAdvances: 0 };
    }
    return parsePagarBookCsv(csvText, existingStaff);
  }, [csvText, existingStaff]);

  const runImport = useMutation({
    mutationFn: () =>
      importPagarBookStaffBatch({
        propertyId,
        rows: preview.rows,
        importOpeningAdvances,
      }),
    onSuccess: (res) => {
      toast.success(
        `Imported PagarBook staff: ${res.created} added, ${res.updated} updated` +
          (res.advancesCreated > 0 ? `, ${res.advancesCreated} opening advances` : ""),
      );
      onImported();
    },
    onError: (e: any) => toast.error(e?.message ?? "Import failed"),
  });

  function downloadSample() {
    const blob = new Blob(["\uFEFF" + SAMPLE_PAGARBOOK_CSV], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "PagarBook_Sample_Import.csv";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  async function onFileSelected(file: File) {
    const text = await file.text();
    setCsvText(text);
  }

  const actionableCount = preview.createCount + preview.updateCount;

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-4xl w-[calc(100vw-1rem)] max-h-[90vh] flex flex-col">
        <DialogHeader>
          <DialogTitle>Import from PagarBook CSV — {propertyName}</DialogTitle>
        </DialogHeader>

        <div className="flex-1 overflow-y-auto space-y-4 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 p-3">
            <div className="text-xs text-muted-foreground">
              Supports PagarBook exports: Employee Code, Name, Phone, Monthly/Daily/Hourly Salary, Opening Advance, Bank A/C, IFSC & UPI.
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" onClick={downloadSample}>
                <FileDown className="h-3.5 w-3.5" /> Sample CSV
              </Button>
              <label className="inline-flex items-center gap-1.5 rounded-md border border-gold/40 bg-gold/10 text-gold px-3 py-1.5 text-xs font-medium cursor-pointer hover:bg-gold/20">
                <Upload className="h-3.5 w-3.5" /> Choose CSV File
                <input
                  type="file"
                  accept=".csv,text/csv"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void onFileSelected(f);
                  }}
                />
              </label>
            </div>
          </div>

          <textarea
            className="w-full h-24 bg-input/60 border border-border rounded-md p-2 text-xs font-mono"
            placeholder="Or paste PagarBook CSV content here..."
            value={csvText}
            onChange={(e) => setCsvText(e.target.value)}
          />

          {preview.rows.length > 0 && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border bg-card p-3 text-xs">
                <div className="flex flex-wrap items-center gap-4">
                  <span className="text-emerald-400 font-medium">Create: {preview.createCount}</span>
                  <span className="text-sky-400 font-medium">Update: {preview.updateCount}</span>
                  {preview.errorCount > 0 && (
                    <span className="text-red-400 font-medium flex items-center gap-1">
                      <AlertTriangle className="h-3.5 w-3.5" /> Errors: {preview.errorCount}
                    </span>
                  )}
                  <span className="text-amber-400">
                    Opening Advances: ₹{preview.totalOpeningAdvances.toLocaleString("en-IN")}
                  </span>
                </div>
                <label className="flex items-center gap-2">
                  <Switch checked={importOpeningAdvances} onCheckedChange={setImportOpeningAdvances} />
                  Import Opening Advances
                </label>
              </div>

              <div className="rounded-md border border-border overflow-x-auto max-h-72">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Row</TableHead>
                      <TableHead>Action</TableHead>
                      <TableHead>Code</TableHead>
                      <TableHead>Name</TableHead>
                      <TableHead>Mobile</TableHead>
                      <TableHead>Pay</TableHead>
                      <TableHead className="text-right">Advance</TableHead>
                      <TableHead>Bank / UPI</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {preview.rows.map((r) => (
                      <TableRow key={r.rowIndex}>
                        <TableCell className="text-xs font-mono">{r.rowIndex}</TableCell>
                        <TableCell className="text-xs">
                          {r.action === "create" && <span className="text-emerald-400">Create</span>}
                          {r.action === "update" && <span className="text-sky-400">Update</span>}
                          {r.action === "error" && (
                            <span className="text-red-400" title={r.errors.join("; ")}>
                              Error: {r.errors[0]}
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="text-xs font-mono">{r.employee_code ?? "—"}</TableCell>
                        <TableCell className="text-xs font-medium">{r.name || "—"}</TableCell>
                        <TableCell className="text-xs">{r.mobile ?? "—"}</TableCell>
                        <TableCell className="text-xs">
                          {r.pay_type}:{" "}
                          {r.pay_type === "daily"
                            ? `₹${r.daily_rate ?? 0}/d`
                            : r.pay_type === "hourly"
                              ? `₹${r.hourly_rate ?? 0}/h`
                              : `₹${r.monthly_salary ?? r.basic_salary ?? 0}/m`}
                        </TableCell>
                        <TableCell className="text-right text-xs">
                          {r.opening_advance > 0 ? `₹${r.opening_advance.toLocaleString("en-IN")}` : "—"}
                        </TableCell>
                        <TableCell className="text-xs font-mono">
                          {r.bank_account_number ? `${r.bank_account_number.slice(-4)} (${r.ifsc_code ?? "?"})` : r.upi_id ?? "—"}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </>
          )}
        </div>

        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button
            onClick={() => runImport.mutate()}
            disabled={actionableCount === 0 || runImport.isPending}
          >
            <CheckCircle2 className="h-4 w-4" />
            {runImport.isPending ? "Importing..." : `Import ${actionableCount} Staff`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
