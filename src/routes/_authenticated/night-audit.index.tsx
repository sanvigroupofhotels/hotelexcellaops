import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { ArrowRight, CalendarRange, ChevronRight, Hand, Info, LogIn, LogOut, IndianRupee, CheckCircle2, AlertTriangle, Loader2 } from "lucide-react";
import { toast } from "sonner";

import { EodShell } from "@/components/eod-shell";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { getPendingForAudit, getBusinessDate } from "@/lib/night-audit-api";
import { listBookings } from "@/lib/bookings-api";
import { listAllChargeTotals } from "@/lib/booking-charges-api";
import {
  addDaysYmd,
  canShowBulkNightAudit,
  diffDaysYmd,
  getTodayKolkataYmd,
  performBulkNightAudit,
  performNightAuditNow,
  type BulkNightAuditProgress,
  type BulkNightAuditResult,
} from "@/lib/perform-night-audit";
import { supabase } from "@/integrations/supabase/client";
import { useProperty } from "@/context/property-context";
import { useUserRole } from "@/hooks/use-role";
import { getPropertyDisplayName } from "@/lib/property-domain";
import { Building2 } from "lucide-react";

export const Route = createFileRoute("/_authenticated/night-audit/")({
  component: NightAuditDashboard,
});

function fmtDate(ymd?: string): string {
  if (!ymd) return "—";
  return new Date(ymd + "T00:00:00").toLocaleDateString("en-IN", {
    day: "2-digit", month: "short", year: "numeric",
  });
}

function nextDay(ymd?: string): string {
  if (!ymd) return "—";
  const d = new Date(ymd + "T00:00:00");
  d.setDate(d.getDate() + 1);
  const next = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  return fmtDate(next);
}

const inr = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;

function NightAuditDashboard() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { activePropertyId, isAllPropertiesMode, properties, setActivePropertyId, activeProperty } = useProperty();
  const { isAdmin, isOwner } = useUserRole();
  const canBulkAudit = isAdmin || isOwner;
  const [busy, setBusy] = useState(false);
  const [notes, setNotes] = useState("");
  const [pendingDialog, setPendingDialog] = useState<{ ci: number; co: number } | null>(null);
  const [successDialog, setSuccessDialog] = useState<{ prev: string; next: string } | null>(null);

  const todayYmd = getTodayKolkataYmd();
  const [bulkTargetDate, setBulkTargetDate] = useState<string>(todayYmd);
  const [bulkReason, setBulkReason] = useState<string>("Catch-up after missed daily audits");
  const [bulkConfirmOpen, setBulkConfirmOpen] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkProgress, setBulkProgress] = useState<BulkNightAuditProgress | null>(null);
  const [bulkSummary, setBulkSummary] = useState<BulkNightAuditResult | null>(null);

  useEffect(() => {
    setBulkTargetDate(getTodayKolkataYmd());
  }, [activePropertyId]);

  const pending = useQuery({
    queryKey: ["night-audit-pending", activePropertyId],
    enabled: !isAllPropertiesMode,
    queryFn: () => getPendingForAudit(undefined, undefined, activePropertyId),
  });
  const bookings = useQuery({
    queryKey: ["bookings", activePropertyId],
    enabled: !isAllPropertiesMode,
    queryFn: () => listBookings(activePropertyId),
  });
  const charges = useQuery({ queryKey: ["all-charge-totals"], queryFn: listAllChargeTotals });
  const groupAuditQ = useQuery({
    queryKey: ["night-audit-group-console", properties.map((p) => p.id)],
    enabled: isAllPropertiesMode && properties.length > 0,
    queryFn: async () => {
      const results = await Promise.all(
        properties.map(async (prop) => {
          const bd = await getBusinessDate(undefined, prop.id);
          const [p, propBookings, closedRes] = await Promise.all([
            getPendingForAudit(bd, undefined, prop.id),
            listBookings(prop.id),
            supabase
              .from("night_audit_sessions" as any)
              .select("id,status,totals,closed_at")
              .eq("property_id", prop.id)
              .eq("business_date", bd)
              .order("created_at", { ascending: false })
              .limit(1)
              .maybeSingle(),
          ]);
          const eodRevenue = propBookings
            .filter((b) => b.check_in <= bd && b.check_out > bd && !["Cancelled", "No-Show", "Draft"].includes(String(b.status)))
            .reduce((sum, b) => sum + Number(b.amount ?? 0), 0);
          return {
            propertyId: prop.id,
            propertyName: prop.name || getPropertyDisplayName(prop.id),
            businessDate: bd,
            auditStatus: (closedRes.data as any)?.status === "closed" ? "Closed" : "Open",
            pendingCheckIns: p.pendingCheckIns.length,
            pendingCheckOuts: p.pendingCheckOuts.length,
            eodRevenue,
          };
        }),
      );
      return results;
    },
  });

  if (isAllPropertiesMode) {
    return (
      <EodShell title="Executive Group Night Audit Console">
        <div className="rounded-lg border border-gold/30 bg-gold-soft/15 px-4 py-3 text-xs text-muted-foreground">
          Independent business dates and audit closures are maintained per hotel. Select a property card below to inspect or advance its Night Audit.
        </div>
        {groupAuditQ.isLoading ? (
          <div className="py-12 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-gold" /></div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {(groupAuditQ.data ?? []).map((card) => (
              <div key={card.propertyId} className="luxe-card rounded-xl border border-border p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-display text-base">
                    <Building2 className="h-4 w-4 text-gold" />
                    <span>{card.propertyName}</span>
                  </div>
                  <span className={`text-[10px] px-2 py-0.5 rounded border font-medium ${card.auditStatus === "Closed" ? "border-emerald-500/40 text-emerald-500 bg-emerald-500/10" : "border-amber-500/40 text-amber-500 bg-amber-500/10"}`}>
                    {card.auditStatus}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div className="rounded-md bg-muted/30 p-2.5">
                    <div className="text-[10px] uppercase text-muted-foreground">Business Date</div>
                    <div className="font-medium mt-0.5">{fmtDate(card.businessDate)}</div>
                  </div>
                  <div className="rounded-md bg-muted/30 p-2.5">
                    <div className="text-[10px] uppercase text-muted-foreground">EOD Revenue</div>
                    <div className="font-medium text-gold mt-0.5">{inr(card.eodRevenue)}</div>
                  </div>
                  <div className="rounded-md bg-muted/30 p-2.5">
                    <div className="text-[10px] uppercase text-muted-foreground">Pending Check-Ins</div>
                    <div className="font-semibold mt-0.5">{card.pendingCheckIns}</div>
                  </div>
                  <div className="rounded-md bg-muted/30 p-2.5">
                    <div className="text-[10px] uppercase text-muted-foreground">Pending Check-Outs</div>
                    <div className="font-semibold mt-0.5">{card.pendingCheckOuts}</div>
                  </div>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  className="w-full"
                  onClick={() => setActivePropertyId(card.propertyId)}
                >
                  Open {card.propertyName} Night Audit <ArrowRight className="h-3.5 w-3.5 ml-1" />
                </Button>
              </div>
            ))}
          </div>
        )}
      </EodShell>
    );
  }

  const businessDate = pending.data?.businessDate;
  const ciCount = pending.data?.pendingCheckIns.length ?? 0;
  const coCount = pending.data?.pendingCheckOuts.length ?? 0;
  const propertyLabel = activeProperty?.name ?? getPropertyDisplayName(activePropertyId);
  const showBulkCatchUp = canBulkAudit && canShowBulkNightAudit(businessDate, todayYmd);
  const daysBehind = businessDate ? Math.max(0, diffDaysYmd(businessDate, todayYmd)) : 0;
  const minBulkTarget = businessDate ? addDaysYmd(businessDate, 1) : todayYmd;
  const clampedBulkTarget = bulkTargetDate > todayYmd ? todayYmd : bulkTargetDate < minBulkTarget ? minBulkTarget : bulkTargetDate;
  const bulkDaysCount = businessDate ? Math.max(0, diffDaysYmd(businessDate, clampedBulkTarget)) : 0;

  const onRunBulk = async () => {
    if (!businessDate || bulkDaysCount < 1 || !bulkReason.trim()) return;
    setBulkConfirmOpen(false);
    setBulkBusy(true);
    setBulkProgress({ currentDay: 1, totalDays: bulkDaysCount, closingDate: businessDate });
    try {
      const res = await performBulkNightAudit({
        propertyId: activePropertyId,
        targetDate: clampedBulkTarget,
        reason: bulkReason.trim(),
        onProgress: (p) => setBulkProgress(p),
      });
      setBulkSummary(res);
      if (res.ok) {
        toast.success(`Caught up ${res.closedDates.length} day${res.closedDates.length === 1 ? "" : "s"}`);
      } else {
        toast.warning(`Stopped on ${fmtDate(res.blockedOnDate)} due to pending tasks`);
      }
    } catch (e: any) {
      toast.error(e?.message ?? "Bulk Night Audit failed");
    } finally {
      await qc.invalidateQueries();
      setBulkProgress(null);
      setBulkBusy(false);
    }
  };

  // Outstanding dues (informational only)
  const totals = (charges.data ?? {}) as Record<string, number>;
  const outstanding = (bookings.data ?? [])
    .filter((b) => b.status !== "Cancelled" && b.status !== "No-Show" && b.status !== "Draft")
    .reduce((sum, b) => {
      const amt = Number(b.amount ?? 0) + Number(totals[b.id] ?? 0);
      const paid = Number(b.advance_paid ?? 0);
      return sum + Math.max(0, amt - paid);
    }, 0);

  const onPerform = async () => {
    setBusy(true);
    try {
      const result = await performNightAuditNow({ notes, propertyId: activePropertyId });
      if (!result.ok) {
        setPendingDialog({ ci: result.pendingCheckIns ?? 0, co: result.pendingCheckOuts ?? 0 });
        return;
      }
      // UAT-049: Business Date is threaded through many caches (bookings,
      // house view, availability, HK, laundry, reporting…). Broad invalidation
      // avoids "stale until manual refresh" symptoms across the app.
      await qc.invalidateQueries();
      setSuccessDialog({ prev: result.previousBusinessDate!, next: result.newBusinessDate! });
    } catch (e: any) {
      toast.error(e?.message ?? "Could not perform Night Audit");
    } finally {
      setBusy(false);
    }
  };

  return (
    <EodShell title="Night Audit">
      {/* Business date arrow card */}
      <div className="rounded-lg border border-border bg-card/40 p-4">
        <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-3">
          <div>
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Business Date (Today)</div>
            <div className="text-base font-medium">{fmtDate(businessDate)}</div>
          </div>
          <ArrowRight className="h-5 w-5 text-gold shrink-0" />
          <div className="text-right">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Next Business Date</div>
            <div className="text-base font-medium">{nextDay(businessDate)}</div>
          </div>
        </div>
      </div>

      {/* Critical Tasks */}
      <div>
        <div className="text-sm font-medium mb-2">Critical Tasks</div>
        <div className="space-y-2">
          <CriticalCard
            to="/night-audit/critical-tasks"
            tone="emerald"
            icon={<LogIn className="h-4 w-4" />}
            title="Pending Check-ins"
            subtitle="Complete all pending check-ins"
            badge={ciCount}
          />
          <CriticalCard
            to="/night-audit/critical-tasks"
            search={{ tab: "checkouts" }}
            tone="amber"
            icon={<LogOut className="h-4 w-4" />}
            title="Pending Check-outs"
            subtitle="Complete all pending check-outs"
            badge={coCount}
          />
          <CriticalCard
            to="/dues"
            tone="rose"
            icon={<IndianRupee className="h-4 w-4" />}
            title="Outstanding Dues (Till Date)"
            subtitle="Collect all pending payments"
            value={outstanding > 0 ? inr(outstanding) : "₹0"}
          />
        </div>
      </div>

      {/* Info banner — dues never block */}
      <div className="rounded-md border border-sky-500/30 bg-sky-500/5 text-sky-700 dark:text-sky-300 px-3 py-2 text-xs flex items-center gap-2">
        <Info className="h-3.5 w-3.5 shrink-0" />
        Dues will not block Night Audit. You can proceed.
      </div>

      {/* Optional operational notes — appears in Audit History & EOD Report */}
      <div className="rounded-lg border border-border bg-card/40 p-4 space-y-2">
        <Label htmlFor="audit-notes" className="text-xs">Notes (optional)</Label>
        <Textarea
          id="audit-notes"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          rows={3}
          placeholder="e.g. Generator failed 2pm–4pm · Room 203 AC under maintenance · Late checkout approved for Room 104"
          className="text-sm"
        />
        <p className="text-[10px] text-muted-foreground">These notes will appear in Audit History and the End of Day Report for {fmtDate(businessDate)}.</p>
      </div>

      {/* Bulk Night Audit (Catch-Up) — Admin / Owner / Super Admin only when >= 2 days behind */}
      {showBulkCatchUp && businessDate && (
        <div className="rounded-xl border border-gold/40 bg-gold-soft/10 p-4 space-y-3 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <CalendarRange className="h-4 w-4 text-gold shrink-0" />
              <span className="font-display text-sm sm:text-base font-medium">Bulk Night Audit (Catch-Up)</span>
            </div>
            <span className="text-[11px] rounded-full border border-amber-500/40 bg-amber-500/10 text-amber-500 px-2.5 py-0.5 font-medium shrink-0">
              {daysBehind} days behind
            </span>
          </div>

          <p className="text-xs text-muted-foreground">
            Close missed dates sequentially one day at a time for <span className="text-foreground font-medium">{propertyLabel}</span>. Stops cleanly if any day has pending check-ins or overdue check-outs.
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1 min-w-0">
              <Label htmlFor="bulk-target-date" className="text-[11px] uppercase tracking-wider text-muted-foreground">
                Target Business Date
              </Label>
              <Input
                id="bulk-target-date"
                type="date"
                min={minBulkTarget}
                max={todayYmd}
                value={clampedBulkTarget}
                disabled={bulkBusy || busy}
                onChange={(e) => setBulkTargetDate(e.target.value)}
                className="text-sm"
              />
            </div>
            <div className="space-y-1 min-w-0">
              <Label htmlFor="bulk-reason" className="text-[11px] uppercase tracking-wider text-muted-foreground">
                Catch-Up Reason <span className="text-destructive">*</span>
              </Label>
              <Input
                id="bulk-reason"
                value={bulkReason}
                disabled={bulkBusy || busy}
                onChange={(e) => setBulkReason(e.target.value)}
                placeholder="e.g. Catch-up after missed daily audits"
                className="text-sm"
              />
            </div>
          </div>

          <div className="rounded-md border border-border/70 bg-card/50 px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2">
            <span className="text-muted-foreground">
              Preview: <span className="text-foreground font-medium">{bulkDaysCount} day{bulkDaysCount === 1 ? "" : "s"}</span> ({fmtDate(businessDate)} → {fmtDate(clampedBulkTarget)})
            </span>
            <span className="text-[11px] text-muted-foreground">{propertyLabel}</span>
          </div>

          {bulkBusy && bulkProgress && (
            <div className="rounded-md border border-gold/40 bg-gold-soft/20 px-3 py-2 text-xs flex items-center gap-2">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-gold shrink-0" />
              <span>
                Closing day <strong className="tabular-nums">{bulkProgress.currentDay}</strong> of{" "}
                <strong className="tabular-nums">{bulkProgress.totalDays}</strong> ({fmtDate(bulkProgress.closingDate)})…
              </span>
            </div>
          )}

          <Button
            type="button"
            variant="outline"
            disabled={bulkBusy || busy || pending.isLoading || bulkDaysCount < 1 || !bulkReason.trim()}
            onClick={() => setBulkConfirmOpen(true)}
            className="w-full h-10 gap-2 border-gold/50 hover:bg-gold-soft/30 text-sm font-medium"
          >
            {bulkBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <CalendarRange className="h-4 w-4 text-gold" />}
            {bulkBusy ? "Running Bulk Night Audit…" : `Run Bulk Night Audit (${bulkDaysCount} Days)`}
          </Button>
        </div>
      )}

      {/* Perform Night Audit CTA */}
      <Button
        onClick={onPerform}
        disabled={busy || bulkBusy || pending.isLoading}
        size="lg"
        className="w-full h-12 gap-2 bg-gold text-charcoal hover:bg-gold/90 font-medium"
      >
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Hand className="h-4 w-4" />}
        Perform Night Audit
      </Button>

      {/* Bulk Catch-Up confirmation dialog */}
      <AlertDialog open={bulkConfirmOpen} onOpenChange={(o) => !o && setBulkConfirmOpen(false)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Confirm Bulk Night Audit</AlertDialogTitle>
            <AlertDialogDescription>
              This will sequentially close <strong className="text-foreground">{bulkDaysCount}</strong> Business Date{bulkDaysCount === 1 ? "" : "s"} for{" "}
              <strong className="text-foreground">{propertyLabel}</strong> ({fmtDate(businessDate)} → {fmtDate(clampedBulkTarget)}).
              <span className="block mt-2 text-xs">
                Reason: <span className="text-foreground">{bulkReason.trim()}</span>
              </span>
              <span className="block mt-1 text-xs">
                If any date has pending check-ins or overdue check-outs, the run will stop on that date while keeping earlier days closed.
              </span>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={(e) => { e.preventDefault(); void onRunBulk(); }} className="bg-gold text-charcoal hover:bg-gold/90">
              Start Catch-Up
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Bulk Catch-Up summary dialog */}
      <AlertDialog open={!!bulkSummary} onOpenChange={(o) => !o && setBulkSummary(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              {bulkSummary?.ok ? (
                <><CheckCircle2 className="h-5 w-5 text-emerald-500" /> Bulk Night Audit Complete</>
              ) : (
                <><AlertTriangle className="h-5 w-5 text-amber-500" /> Stopped on Pending Blocker</>
              )}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {bulkSummary && (
                <span className="block space-y-2 text-xs">
                  <span className="block">
                    Closed <strong className="text-foreground">{bulkSummary.closedDates.length}</strong> day{bulkSummary.closedDates.length === 1 ? "" : "s"}
                    {bulkSummary.closedDates.length > 0
                      ? ` (${fmtDate(bulkSummary.closedDates[0])} → ${fmtDate(bulkSummary.closedDates[bulkSummary.closedDates.length - 1])})`
                      : ""}. Current Business Date: <strong className="text-foreground">{fmtDate(bulkSummary.finalBusinessDate)}</strong>.
                  </span>
                  {bulkSummary.blockedOnDate && (
                    <span className="block rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5 text-amber-200">
                      Stopped on <strong>{fmtDate(bulkSummary.blockedOnDate)}</strong>:{" "}
                      {bulkSummary.pendingCheckIns ?? 0} pending check-in{(bulkSummary.pendingCheckIns ?? 0) === 1 ? "" : "s"} ·{" "}
                      {bulkSummary.pendingCheckOuts ?? 0} overdue check-out{(bulkSummary.pendingCheckOuts ?? 0) === 1 ? "" : "s"}.
                    </span>
                  )}
                </span>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setBulkSummary(null)}>Close</AlertDialogCancel>
            {bulkSummary?.blockedOnDate ? (
              <AlertDialogAction
                onClick={(e) => { e.preventDefault(); setBulkSummary(null); navigate({ to: "/night-audit/critical-tasks" }); }}
                className="bg-gold text-charcoal hover:bg-gold/90"
              >
                Review Critical Tasks
              </AlertDialogAction>
            ) : (
              <AlertDialogAction
                onClick={(e) => { e.preventDefault(); setBulkSummary(null); navigate({ to: "/night-audit/eod-report" }); }}
                className="bg-gold text-charcoal hover:bg-gold/90"
              >
                View End of Day Report
              </AlertDialogAction>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Pending block dialog */}
      <AlertDialog open={!!pendingDialog} onOpenChange={(o) => !o && setPendingDialog(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-amber-500" /> Cannot Perform Night Audit
            </AlertDialogTitle>
            <AlertDialogDescription>
              Business Date <span className="font-medium text-foreground">{fmtDate(businessDate)}</span> has unresolved
              activity. Please resolve all pending check-ins and overdue check-outs before advancing to{" "}
              <span className="font-medium text-foreground">{nextDay(businessDate)}</span>.
              {pendingDialog && (
                <span className="block mt-2 text-foreground">
                  {pendingDialog.ci} pending check-in{pendingDialog.ci === 1 ? "" : "s"} ·{" "}
                  {pendingDialog.co} overdue check-out{pendingDialog.co === 1 ? "" : "s"}
                </span>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Close</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => { e.preventDefault(); setPendingDialog(null); navigate({ to: "/night-audit/critical-tasks" }); }}
            >
              Review Critical Tasks
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Success dialog */}
      <AlertDialog open={!!successDialog} onOpenChange={(o) => !o && setSuccessDialog(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex flex-col items-center gap-3 pt-2">
              <span className="h-14 w-14 rounded-full bg-emerald-500/15 flex items-center justify-center">
                <CheckCircle2 className="h-8 w-8 text-emerald-500" />
              </span>
              <span className="text-emerald-600 dark:text-emerald-400">Night Audit Completed Successfully!</span>
            </AlertDialogTitle>
            <AlertDialogDescription className="text-center">
              Business Date has been advanced.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {successDialog && (
            <div className="rounded-md border border-border p-3 grid grid-cols-[1fr_auto_1fr] items-center gap-2 text-sm">
              <div>
                <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Previous Business Date</div>
                <div className="font-medium">{fmtDate(successDialog.prev)}</div>
              </div>
              <ArrowRight className="h-4 w-4 text-gold" />
              <div className="text-right">
                <div className="text-[10px] uppercase tracking-wider text-muted-foreground">New Business Date</div>
                <div className="font-medium">{fmtDate(successDialog.next)}</div>
              </div>
            </div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setSuccessDialog(null)}>Close</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => { e.preventDefault(); setSuccessDialog(null); navigate({ to: "/night-audit/eod-report" }); }}
              className="bg-gold text-charcoal hover:bg-gold/90"
            >
              View End of Day Report
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </EodShell>
  );
}

function CriticalCard({
  to, search, tone, icon, title, subtitle, badge, value,
}: {
  to: string;
  search?: Record<string, string>;
  tone: "emerald" | "amber" | "rose";
  icon: React.ReactNode;
  title: string;
  subtitle: string;
  badge?: number;
  value?: string;
}) {
  const toneMap = {
    emerald: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30",
    amber:   "bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30",
    rose:    "bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/30",
  } as const;
  const badgeMap = {
    emerald: "bg-emerald-500 text-white",
    amber: "bg-amber-500 text-white",
    rose: "bg-rose-500 text-white",
  } as const;
  return (
    <Link to={to as any} search={search as any} className="block group">
      <div className="flex items-center gap-3 rounded-lg border border-border bg-card/40 p-3 hover:border-gold/40 transition">
        <div className={`h-10 w-10 rounded-md border flex items-center justify-center ${toneMap[tone]}`}>
          {icon}
        </div>
        <div className="flex-1 min-w-0">
          <div className="text-sm font-medium truncate">{title}</div>
          <div className="text-xs text-muted-foreground truncate">{subtitle}</div>
        </div>
        {typeof badge === "number" ? (
          <span className={`min-w-[28px] h-7 px-2 rounded-full text-xs font-semibold inline-flex items-center justify-center ${badgeMap[tone]}`}>
            {badge}
          </span>
        ) : value ? (
          <span className={`text-sm font-semibold ${tone === "rose" ? "text-rose-500" : ""}`}>{value}</span>
        ) : null}
        <ChevronRight className="h-4 w-4 text-muted-foreground" />
      </div>
    </Link>
  );
}
