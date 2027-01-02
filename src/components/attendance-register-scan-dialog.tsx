import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  FileSpreadsheet,
  Info,
  Loader2,
  Lock,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import {
  applyAttendanceRegister,
  scanAttendanceRegister,
  type ApplyAttendanceRegisterResult,
  type ScanAttendanceRegisterResponse,
} from "@/lib/attendance-register.functions";
import {
  buildRegisterApplyDiff,
  countRowPresentEquivalent,
  daysInMonth,
  formatIsoDate,
  formatMonthKey,
  hasWrittenTotalMismatch,
  type RegisterDayMark,
} from "@/lib/attendance-register-core";
import { fileToRegisterScanDataUrl } from "@/lib/attendance-register-image";

const MARK_CYCLE: RegisterDayMark[] = ["Present", "Absent", "HalfDay", "Leave", "Blank"];

const MARK_GLYPH: Record<RegisterDayMark, string> = {
  Present: "P",
  Absent: "A",
  HalfDay: "H",
  Leave: "L",
  Blank: "—",
  Uncertain: "?",
};

const MARK_STYLE: Record<RegisterDayMark, string> = {
  Present: "bg-emerald-500/20 text-emerald-300 border-emerald-500/40",
  Absent: "bg-red-500/20 text-red-300 border-red-500/40",
  HalfDay: "bg-amber-500/20 text-amber-300 border-amber-500/40",
  Leave: "bg-sky-500/20 text-sky-300 border-sky-500/40",
  Blank: "bg-muted/20 text-muted-foreground/60 border-border/50",
  Uncertain: "bg-amber-500/30 text-amber-200 border-amber-400 ring-1 ring-amber-400/60",
};

interface EditableScanRow {
  rowKey: string;
  rawName: string;
  designation: string | null;
  staffId: string | null;
  matchStatus: "matched" | "ambiguous" | "unmatched";
  isFuzzyMatch: boolean;
  fuzzyConfirmed: boolean;
  candidates: Array<{ id: string; name: string; score: number }>;
  days: Record<number, RegisterDayMark>;
  writtenTotal: number | null;
  remarks: string | null;
  confidence: "high" | "medium" | "low";
}

export interface AttendanceRegisterScanDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  propertyId: string;
  propertyName: string;
  initialImageData?: string | null;
  onApplied?: (result: ApplyAttendanceRegisterResult, monthKey: string) => void;
}

export function AttendanceRegisterScanDialog({
  open,
  onOpenChange,
  propertyId,
  propertyName,
  initialImageData,
  onApplied,
}: AttendanceRegisterScanDialogProps) {
  const qc = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const scanFn = useServerFn(scanAttendanceRegister);
  const applyFn = useServerFn(applyAttendanceRegister);

  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [scanResult, setScanResult] = useState<ScanAttendanceRegisterResponse | null>(null);
  const [editMonth, setEditMonth] = useState<number>(new Date().getMonth() + 1);
  const [editYear, setEditYear] = useState<number>(new Date().getFullYear());
  const [rows, setRows] = useState<EditableScanRow[]>([]);
  const [overwriteExisting, setOverwriteExisting] = useState<boolean>(false);
  const [scanError, setScanError] = useState<string | null>(null);

  const scanMut = useMutation({
    mutationFn: async (imgData: string) => {
      if (!propertyId || propertyId === "all") {
        throw new Error("Please select a specific hotel property first.");
      }
      return scanFn({ data: { imageData: imgData, propertyId } });
    },
    onSuccess: (res) => {
      setScanError(null);
      setScanResult(res);
      setEditMonth(res.extraction.month);
      setEditYear(res.extraction.year);
      setOverwriteExisting(false);
      setRows(
        res.extraction.rows.map((r, idx) => ({
          rowKey: `${idx}-${r.rawName}`,
          rawName: r.rawName,
          designation: r.designation,
          staffId: res.matches[idx]?.staffId ?? null,
          matchStatus: res.matches[idx]?.status ?? "unmatched",
          isFuzzyMatch: Boolean(res.matches[idx]?.isFuzzyMatch),
          fuzzyConfirmed: !res.matches[idx]?.isFuzzyMatch,
          candidates: res.matches[idx]?.candidates ?? [],
          days: { ...r.days },
          writtenTotal: r.writtenTotal,
          remarks: r.remarks,
          confidence: r.confidence,
        })),
      );
    },
    onError: (err: any) => {
      const msg = err?.message || "Could not scan attendance register.";
      setScanError(msg);
      toast.error(msg);
    },
  });

  // Reset state whenever dialog opens; auto-scan if initialImageData is provided (Copilot flow).
  useEffect(() => {
    if (!open) return;
    setOverwriteExisting(false);
    setScanError(null);
    if (initialImageData) {
      setImagePreview(initialImageData);
      setScanResult(null);
      setRows([]);
      scanMut.mutate(initialImageData);
    } else {
      setImagePreview(null);
      setScanResult(null);
      setRows([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialImageData]);

  const handleFileChange = async (file: File) => {
    try {
      setScanError(null);
      setOverwriteExisting(false);
      const dataUrl = await fileToRegisterScanDataUrl(file);
      setImagePreview(dataUrl);
      setScanResult(null);
      setRows([]);
      scanMut.mutate(dataUrl);
    } catch (err: any) {
      const msg = err?.message || "Could not process selected image.";
      setScanError(msg);
      toast.error(msg);
    }
  };

  const totalDays = daysInMonth(editYear, editMonth);
  const currentMonthKey = formatMonthKey(editYear, editMonth);

  const existingByKey = useMemo(() => {
    const map = new Map<string, { status: string; punchMethod: string | null }>();
    for (const rec of scanResult?.existingAttendance ?? []) {
      map.set(`${rec.staff_id}::${rec.date}`, {
        status: rec.status,
        punchMethod: rec.punch_method ?? null,
      });
    }
    return map;
  }, [scanResult]);

  const diff = useMemo(() => {
    return buildRegisterApplyDiff({
      year: editYear,
      month: editMonth,
      rows: rows.map((r) => ({
        staffId: r.isFuzzyMatch && !r.fuzzyConfirmed ? null : r.staffId,
        days: r.days,
      })),
      existingAttendance: scanResult?.existingAttendance ?? [],
      overwriteExisting,
    });
  }, [editYear, editMonth, rows, scanResult, overwriteExisting]);

  const unconfirmedFuzzyCount = rows.filter(
    (r) => Boolean(r.staffId) && r.isFuzzyMatch && !r.fuzzyConfirmed,
  ).length;

  const unmatchedCount = rows.filter((r) => !r.staffId).length;
  const uncertainCount = rows.reduce(
    (acc, r) =>
      acc +
      Object.values(r.days).filter((m) => m === "Uncertain").length,
    0,
  );
  const isMonthLocked = Boolean(
    scanResult?.payrollLock?.status === "locked" && scanResult?.payrollLock?.month === currentMonthKey,
  );

  const applyMut = useMutation({
    mutationFn: async () => {
      return applyFn({
        data: {
          propertyId,
          month: currentMonthKey,
          overwriteExisting,
      entries: diff.entriesToWrite.map((e) => {
        const matchedRow = rows.find((r) => r.staffId === e.staffId);
        const matchKind = matchedRow?.isFuzzyMatch
          ? "fuzzy"
          : matchedRow?.matchStatus === "matched"
            ? "exact"
            : "manual";
        return {
          staffId: e.staffId,
          date: e.date,
          status: e.status,
          matchConfirmed: true,
          matchKind,
        };
      }),
        },
      });
    },
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ["attendance"] });
      qc.invalidateQueries({ queryKey: ["operational-attendance"] });
      toast.success(
        `Marked ${res.appliedCount} attendance cell(s), skipped ${res.skippedCount} (${res.skippedExistingCount} existing kept).`,
      );
      onApplied?.(res, currentMonthKey);
      onOpenChange(false);
    },
    onError: (err: any) => {
      toast.error(err?.message || "Failed to apply register attendance.");
    },
  });

  const cycleCell = (rowIdx: number, day: number) => {
    setRows((prev) =>
      prev.map((r, i) => {
        if (i !== rowIdx) return r;
        const curr = r.days[day] ?? "Blank";
        const idx = MARK_CYCLE.indexOf(curr);
        const next = idx === -1 ? "Present" : MARK_CYCLE[(idx + 1) % MARK_CYCLE.length];
        return { ...r, days: { ...r.days, [day]: next } };
      }),
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[96vw] w-[1120px] max-h-[92vh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 font-display">
            <FileSpreadsheet className="h-5 w-5 text-gold" />
            Scan Attendance Register — {propertyName}
          </DialogTitle>
        </DialogHeader>

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void handleFileChange(f);
            e.target.value = "";
          }}
        />

        <div className="flex-1 overflow-y-auto space-y-3 pr-1">
          {!scanResult && !scanMut.isPending && (
            <div className="rounded-xl border border-dashed border-border/80 bg-secondary/20 p-6 text-center space-y-3">
              <p className="text-sm text-muted-foreground">
                Upload a photo of the handwritten monthly attendance register for{" "}
                <strong className="text-foreground">{propertyName}</strong>. Blank/dash cells remain
                unmarked, and existing kiosk/manual entries are skipped unless you enable Overwrite.
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Upload className="h-4 w-4" /> Upload Register Photo
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    if (fileInputRef.current) {
                      fileInputRef.current.setAttribute("capture", "environment");
                      fileInputRef.current.click();
                      fileInputRef.current.removeAttribute("capture");
                    }
                  }}
                >
                  <Camera className="h-4 w-4" /> Take Photo
                </Button>
              </div>
              {scanError && (
                <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive text-left">
                  {scanError}
                </div>
              )}
            </div>
          )}

          {scanMut.isPending && (
            <div className="rounded-xl border border-border bg-secondary/20 p-8 flex flex-col items-center justify-center gap-3">
              <Loader2 className="h-7 w-7 animate-spin text-gold" />
              <div className="text-sm font-medium">Scanning handwritten attendance register…</div>
              <div className="text-xs text-muted-foreground">
                Detecting orientation, 31-day marks, totals, and matching staff in {propertyName}
              </div>
            </div>
          )}

          {scanResult && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-secondary/20 p-3">
                <div className="flex flex-wrap items-center gap-3 text-xs">
                  <label className="flex items-center gap-1.5">
                    <span className="text-muted-foreground">Month:</span>
                    <select
                      aria-label="Register Month"
                      value={editMonth}
                      onChange={(e) => setEditMonth(Number(e.target.value))}
                      className="rounded border border-border bg-input/60 px-2 py-1 text-xs"
                    >
                      {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
                        <option key={m} value={m}>
                          {new Date(2026, m - 1, 1).toLocaleString("en-IN", { month: "short" })}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex items-center gap-1.5">
                    <span className="text-muted-foreground">Year:</span>
                    <input
                      aria-label="Register Year"
                      type="number"
                      min={2020}
                      max={2035}
                      value={editYear}
                      onChange={(e) => {
                        const y = Number(e.target.value);
                        if (Number.isInteger(y) && y >= 2020 && y <= 2035) setEditYear(y);
                      }}
                      className="w-20 rounded border border-border bg-input/60 px-2 py-1 text-xs"
                    />
                  </label>
                  <span className="rounded-full bg-gold/15 border border-gold/30 px-2.5 py-0.5 text-[11px] font-medium text-gold">
                    Property: {propertyName}
                  </span>
                  {scanResult.extraction.rotationDegrees !== 0 && (
                    <span className="rounded-full bg-secondary px-2 py-0.5 text-[11px] text-muted-foreground">
                      Auto-oriented ({scanResult.extraction.rotationDegrees}°)
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  {imagePreview && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => fileInputRef.current?.click()}
                    >
                      <Upload className="h-3.5 w-3.5" /> Rescan Another Photo
                    </Button>
                  )}
                </div>
              </div>

              {isMonthLocked && (
                <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-900 dark:text-amber-200 flex items-center gap-2">
                  <Lock className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
                  <span>
                    Payroll month <strong>{currentMonthKey}</strong> is locked for {propertyName}.
                    Unlock the payroll month before saving register marks.
                  </span>
                </div>
              )}

              {scanResult.extraction.ignoredNotes.length > 0 && (
                <div className="rounded-md border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-xs text-sky-900 dark:text-sky-200 flex items-start gap-2">
                  <Info className="h-4 w-4 text-sky-600 dark:text-sky-400 shrink-0 mt-0.5" />
                  <div>
                    <span className="font-medium">Ignored margin notes: </span>
                    {scanResult.extraction.ignoredNotes.join(" · ")}
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border px-3 py-2 bg-card/60">
                <div className="flex flex-wrap items-center gap-3 text-xs">
                  <span className="text-emerald-700 dark:text-emerald-300 font-medium">
                    To mark: {diff.entriesToWrite.length} cell(s)
                  </span>
                  <span className="text-muted-foreground">
                    Blank/Skip: {diff.skippedBlankCount}
                  </span>
                  <span
                    className={cn(
                      diff.skippedExistingCount > 0 ? "text-amber-700 dark:text-amber-300 font-medium" : "text-muted-foreground",
                    )}
                  >
                    Existing skipped: {diff.skippedExistingCount}
                  </span>
                  {unmatchedCount > 0 && (
                    <span className="text-amber-700 dark:text-amber-300 font-medium">
                      Unmatched staff: {unmatchedCount}
                    </span>
                  )}
                  {unconfirmedFuzzyCount > 0 && (
                    <span className="text-amber-700 dark:text-amber-300 font-medium">
                      Unconfirmed fuzzy matches: {unconfirmedFuzzyCount}
                    </span>
                  )}
                  {uncertainCount > 0 && (
                    <span className="text-amber-700 dark:text-amber-300 font-medium">
                      Uncertain cells (?): {uncertainCount}
                    </span>
                  )}
                </div>

                <label className="flex items-center gap-2 text-xs cursor-pointer select-none">
                  <Switch
                    checked={overwriteExisting}
                    onCheckedChange={setOverwriteExisting}
                    aria-label="Overwrite existing records"
                  />
                  <span>Overwrite existing records</span>
                </label>
              </div>

              <div className="text-[11px] text-muted-foreground">
                Click any day cell to cycle: <strong>P</strong> (Present) → <strong>A</strong>{" "}
                (Absent) → <strong>H</strong> (Half Day) → <strong>L</strong> (Leave) →{" "}
                <strong>—</strong> (Skip). Cells with amber rings already have kiosk/manual records.
              </div>

              <div className="overflow-x-auto rounded-lg border border-border">
                <table className="w-full text-xs border-collapse">
                  <thead className="bg-secondary/40 text-muted-foreground">
                    <tr>
                      <th className="sticky left-0 z-10 bg-card px-2.5 py-2 text-left min-w-[210px] border-b border-r border-border">
                        Register Name → Staff Match
                      </th>
                      <th className="px-2 py-2 text-center min-w-[78px] border-b border-r border-border">
                        Days Check
                      </th>
                      {Array.from({ length: totalDays }, (_, i) => i + 1).map((day) => (
                        <th
                          key={day}
                          className="px-1 py-2 text-center min-w-[28px] border-b border-border/60 font-medium"
                        >
                          {day}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row, rowIdx) => {
                      const counted = countRowPresentEquivalent(row.days);
                      const mismatch = hasWrittenTotalMismatch(row.days, row.writtenTotal);
                      const needsReview = !row.staffId || row.matchStatus === "ambiguous" || (row.isFuzzyMatch && !row.fuzzyConfirmed);
                      return (
                        <tr key={row.rowKey} className="border-b border-border/60 hover:bg-secondary/20">
                          <td className="sticky left-0 z-10 bg-card px-2.5 py-2 border-r border-border align-top space-y-1">
                            <div className="font-medium text-foreground flex items-center justify-between gap-1">
                              <span>{row.rawName}</span>
                              {row.isFuzzyMatch && !row.fuzzyConfirmed && row.staffId && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setRows((prev) =>
                                      prev.map((r, i) =>
                                        i === rowIdx ? { ...r, fuzzyConfirmed: true } : r,
                                      ),
                                    )
                                  }
                                  className="rounded bg-amber-500/20 border border-amber-500/50 px-1.5 py-0.5 text-[10px] font-medium text-amber-800 dark:text-amber-200 hover:bg-amber-500/30"
                                >
                                  Confirm match
                                </button>
                              )}
                              {row.confidence === "low" && (
                                <span className="text-[10px] text-amber-700 dark:text-amber-300">low conf</span>
                              )}
                            </div>
                            <select
                              aria-label={`Match staff for ${row.rawName}`}
                              value={row.staffId ?? ""}
                              onChange={(e) => {
                                const val = e.target.value || null;
                                setRows((prev) =>
                                  prev.map((r, i) =>
                                    i === rowIdx
                                      ? {
                                          ...r,
                                          staffId: val,
                                          matchStatus: val ? "matched" : "unmatched",
                                          isFuzzyMatch: false,
                                          fuzzyConfirmed: true,
                                        }
                                      : r,
                                  ),
                                );
                              }}
                              className={cn(
                                "w-full rounded border px-1.5 py-1 text-[11px] bg-input/70",
                                needsReview
                                  ? "border-amber-500/70 text-amber-800 dark:text-amber-200"
                                  : "border-border text-foreground",
                              )}
                            >
                              <option value="">— Skip / Unmatched —</option>
                              {scanResult.staff.map((s) => (
                                <option key={s.id} value={s.id}>
                                  {s.name}
                                  {s.designation ? ` (${s.designation})` : ""}
                                </option>
                              ))}
                            </select>
                            {row.remarks && (
                              <div className="text-[10px] text-muted-foreground truncate" title={row.remarks}>
                                Note: {row.remarks}
                              </div>
                            )}
                          </td>
                          <td className="px-2 py-2 text-center border-r border-border align-middle">
                            <div
                              className={cn(
                                "inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium",
                                mismatch
                                  ? "bg-amber-500/20 text-amber-300 border border-amber-500/40"
                                  : "bg-emerald-500/15 text-emerald-300",
                              )}
                              title={
                                row.writtenTotal !== null
                                  ? `Counted ${counted} vs Written ${row.writtenTotal}`
                                  : `Counted ${counted} (no written total)`
                              }
                            >
                              {mismatch ? (
                                <AlertTriangle className="h-3 w-3 shrink-0" />
                              ) : (
                                <CheckCircle2 className="h-3 w-3 shrink-0" />
                              )}
                              <span>
                                {counted}
                                {row.writtenTotal !== null ? `/${row.writtenTotal}` : ""}
                              </span>
                            </div>
                          </td>
                          {Array.from({ length: totalDays }, (_, i) => i + 1).map((day) => {
                            const mark = row.days[day] ?? "Blank";
                            const dateStr = formatIsoDate(editYear, editMonth, day);
                            const existing = row.staffId
                              ? existingByKey.get(`${row.staffId}::${dateStr}`)
                              : undefined;
                            return (
                              <td key={day} className="p-0.5 text-center align-middle">
                                <button
                                  type="button"
                                  onClick={() => cycleCell(rowIdx, day)}
                                  title={
                                    existing
                                      ? `Day ${day}: ${mark} (Existing: ${existing.status} via ${existing.punchMethod ?? "manual"} — ${overwriteExisting ? "WILL OVERWRITE" : "will skip"})`
                                      : `Day ${day}: ${mark} (click to cycle)`
                                  }
                                  className={cn(
                                    "w-6 h-6 rounded text-[11px] font-semibold border transition-colors",
                                    MARK_STYLE[mark],
                                    existing && "ring-2 ring-amber-400/80",
                                  )}
                                >
                                  {MARK_GLYPH[mark]}
                                </button>
                              </td>
                            );
                          })}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>

        <DialogFooter className="gap-2 pt-2 border-t border-border">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          {scanResult && (
            <Button
              type="button"
              onClick={() => applyMut.mutate()}
              disabled={
                applyMut.isPending ||
                isMonthLocked ||
                unconfirmedFuzzyCount > 0 ||
                diff.entriesToWrite.length === 0
              }
              title={
                unconfirmedFuzzyCount > 0
                  ? `Confirm ${unconfirmedFuzzyCount} fuzzy staff match(es) before submitting`
                  : undefined
              }
            >
              {applyMut.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
              Confirm & Mark Attendance ({diff.entriesToWrite.length})
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
