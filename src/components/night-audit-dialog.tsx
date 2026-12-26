import { useState, type ReactNode } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Loader2, ShieldCheck, LogIn, LogOut, AlertTriangle, X, CheckCircle2, UserX, Ban } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { getPendingForAudit, bulkSetStatus } from "@/lib/night-audit-api";
import { getFreeRoomsForWindow, smartCheckInAllBookings } from "@/lib/night-audit-checkin";
import { performNightAuditNow } from "@/lib/perform-night-audit";
import { listRooms } from "@/lib/rooms-api";
import { listActiveBlocks, isRoomBlockedInRange } from "@/lib/blocks-api";
import { listBookingItems } from "@/lib/booking-items-api";
import { addAssignment } from "@/lib/booking-room-assignments-api";
import { supabase } from "@/integrations/supabase/client";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useCheckInController } from "@/lib/check-in-flow";
import { useUserRole } from "@/hooks/use-role";
import { useActivePropertyId } from "@/context/property-context";
import { BOOKING_CANCELLATION_DENIED } from "@/lib/booking-cancellation-access";
import { Button } from "@/components/ui/button";
import { AddBookingPaymentModal } from "@/components/add-booking-payment-modal";
import { refreshAfterBookingMutation } from "@/lib/booking-pricing-sync";

/**
 * Night Audit dialog.
 *
 * Business rules:
 *  - Pending Check-Ins: check_in < business_date AND status ∉ {Checked-In, Checked-Out, Cancelled, No-Show, Stay Completed}.
 *  - Pending Check-Outs: status = Checked-In AND check_out < business_date.
 *  - No-Show button is shown only when check_out < business_date (guest didn't arrive AND stay window already past).
 *  - Check-In opens the same Room Assignment / Check-In flow used elsewhere — no redirection.
 *  - Cancel opens a confirmation; on Yes, booking → Cancelled (Due becomes ₹0), action item disappears.
 */
export function NightAuditDialog({ open, onClose, inline = false }: { open: boolean; onClose: () => void; inline?: boolean }) {
  const qc = useQueryClient();
  const [busyId, setBusyId] = useState<string | null>(null);
  const { canManage } = useUserRole();
  const activePropertyId = useActivePropertyId();
  const [cancelTarget, setCancelTarget] = useState<{ id: string; name: string } | null>(null);
  const [payFor, setPayFor] = useState<{ id: string; customerId: string | null; maxAmount: number } | null>(null);
  const [selectedRoomByBooking, setSelectedRoomByBooking] = useState<Record<string, string>>({});
  const [smartSummary, setSmartSummary] = useState<{ checkedIn: number; skipped: Array<{ id: string; booking_reference: string; guest_name: string; reason: string }> } | null>(null);
  const refreshAll = () => {
    for (const k of ["bookings", "night-audit-pending", "booking-items-all", "in-house-items", "house-view", "booking-room-assignments-all", "all-charge-totals"]) {
      qc.invalidateQueries({ queryKey: [k] });
    }
  };

  const { data, isLoading, refetch } = useQuery({
    queryKey: ["night-audit-pending", activePropertyId],
    queryFn: () => getPendingForAudit(undefined, undefined, activePropertyId),
    enabled: open,
    refetchOnWindowFocus: false,
  });

  const { data: activeRooms = [] } = useQuery({
    queryKey: ["rooms", "active", activePropertyId],
    queryFn: () => listRooms(true, activePropertyId),
    enabled: open,
  });
  const { data: activeBlocks = [] } = useQuery({
    queryKey: ["blocks", "active", activePropertyId],
    queryFn: () => listActiveBlocks(activePropertyId),
    enabled: open,
  });
  const { data: openAssignments = [] } = useQuery({
    queryKey: ["booking-room-assignments-open", activePropertyId],
    queryFn: async () => {
      const { data: rows } = await supabase
        .from("booking_room_assignments" as any)
        .select("room_id,start_date,end_date,ended_reason")
        .is("ended_reason", null);
      return (rows ?? []) as any[];
    },
    enabled: open,
  });

  const checkIn = useCheckInController({
    note: "From Night Audit",
    onCheckedIn: () => {
      qc.invalidateQueries({ queryKey: ["night-audit-pending"] });
      void refetch();
    },
  });

  const setStatus = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: "Checked-In" | "Checked-Out" | "Cancelled" | "No-Show" }) => {
      setBusyId(id);
      const { setBookingStatus } = await import("@/lib/bookings-api");
      const { logBookingActivity } = await import("@/lib/booking-activities-api");
      // Owner/Admin keep the audited override; staff stay behind the shared
      // document (check-in) and balance (check-out) gates.
      await setBookingStatus(id, status as any, { allowOverride: canManage });
      await logBookingActivity({
        booking_id: id,
        action: status === "Checked-In" ? "check_in"
          : status === "Checked-Out" ? "check_out"
          : status === "No-Show" ? "no_show"
          : "cancelled",
        from_status: null, to_status: status,
        notes: "From Night Audit",
      });
    },
    onSuccess: (_d, vars) => {
      refreshAll();
      void refreshAfterBookingMutation(qc, vars.id, { skipPricing: true }).catch(() => {});
      if (vars.status === "Checked-Out") toast.success("Checked-Out Successfully");
      if (vars.status === "No-Show") toast.success("Marked as No-Show");
      else if (vars.status === "Cancelled") toast.success("Booking cancelled");
      else if (vars.status === "Checked-In") toast.success("Checked-In Successfully");
      refetch();
    },
    onSettled: () => setBusyId(null),
    onError: (e: any, vars) => {
      const msg: string = e?.message ?? "Could not update booking";
      const m = vars.status === "Checked-Out" ? msg.match(/Balance due ₹([\d,.]+)/) : null;
      if (m) {
        const row = ((data?.pendingCheckOuts ?? []) as any[]).find((r) => r.id === vars.id);
        toast.info(`${msg.split("—")[0].trim()} — record payment to continue check-out`);
        setPayFor({ id: vars.id, customerId: row?.customer_id ?? null, maxAmount: Number(m[1].replace(/,/g, "")) });
        return;
      }
      toast.error(msg);
    },
  });

  const bulk = useMutation({
    mutationFn: async ({ ids, status }: { ids: string[]; status: "Checked-In" | "Checked-Out" | "Cancelled" }) => {
      if (status === "Checked-In") {
        const res = await smartCheckInAllBookings({
          bookings: ci.filter((b) => ids.includes(b.id)) as any[],
          selectedRoomByBooking,
          allowOverride: canManage,
        });
        return { kind: "smart-checkin" as const, res };
      }
      await bulkSetStatus(ids, status, { allowOverride: canManage });
      return { kind: "standard" as const, count: ids.length, status };
    },
    onSuccess: (out) => {
      if (out.kind === "smart-checkin") {
        const { checkedIn, skipped } = out.res;
        setSmartSummary({ checkedIn: checkedIn.length, skipped });
        if (checkedIn.length > 0 && skipped.length === 0) {
          toast.success(`Checked in ${checkedIn.length} booking${checkedIn.length === 1 ? "" : "s"}`);
        } else if (checkedIn.length > 0 && skipped.length > 0) {
          toast.warning(`Checked in ${checkedIn.length} · ${skipped.length} skipped`);
        } else if (skipped.length > 0) {
          toast.error(skipped[0].reason);
        }
      } else {
        toast.success(`${out.count} bookings → ${out.status}`);
      }
      refreshAll();
      qc.invalidateQueries({ queryKey: ["booking-room-assignments-open"] });
      refetch();
    },
    onError: (e: any) => toast.error(e?.message ?? "Bulk action failed"),
  });

  const runBulk = (ids: string[], status: "Checked-In" | "Checked-Out" | "Cancelled", verb: string) => {
    if (status === "Cancelled" && !canManage) { toast.error(BOOKING_CANCELLATION_DENIED); return; }
    if (ids.length === 0) return;
    if (!window.confirm(`You are about to ${verb} ${ids.length} booking${ids.length === 1 ? "" : "s"}. Continue?`)) return;
    bulk.mutate({ ids, status });
  };

  // Delegate to the shared Check-In controller (assign inline room first if selected).
  const handleCheckIn = async (b: any) => {
    const pickedRoomId = selectedRoomByBooking[b.id];
    if (pickedRoomId && !b.room_number) {
      try {
        setBusyId(b.id);
        const items = await listBookingItems(b.id);
        const firstUnassigned = (items as any[]).find(
          (it) => !it.assigned_room_id && ["Confirmed", "Pending", "Draft", ""].includes(String(it.item_status ?? "Confirmed")),
        );
        if (firstUnassigned) {
          await addAssignment(b.id, pickedRoomId, {
            item_id: firstUnassigned.id,
            start_date: firstUnassigned.check_in || b.check_in,
            end_date: firstUnassigned.check_out || b.check_out,
          });
          refreshAll();
        }
      } catch (e: any) {
        toast.error(e?.message ?? "Could not assign selected room");
        setBusyId(null);
        return;
      } finally {
        setBusyId(null);
      }
    }
    checkIn.start(b.id);
  };

  const perform = useMutation({
    mutationFn: () => performNightAuditNow({ propertyId: activePropertyId }),
    onSuccess: (res) => {
      if (!res.ok) {
        toast.error("Cannot advance business date — pending items remain");
        refetch();
        return;
      }
      toast.success("Night audit completed. Business date advanced.");
      for (const k of [
        "house-view",
        "bookings",
        "night-audit",
        "night-audit-pending",
        "business-date",
        "property-night-audit-status",
        "night-audit-sessions",
      ]) {
        qc.invalidateQueries({ queryKey: [k] });
      }
      onClose();
    },
    onError: (e: any) => toast.error(e?.message ?? "Night audit failed"),
  });

  if (!open) return null;

  const bd = data?.businessDate;
  const ci = data?.pendingCheckIns ?? [];
  const co = data?.pendingCheckOuts ?? [];
  const clear = !isLoading && ci.length === 0 && co.length === 0;

  const Outer: any = inline ? "div" : "div";
  const outerClass = inline
    ? ""
    : "fixed inset-0 z-40 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm";
  const innerClass = inline
    ? "p-5 space-y-4"
    : "luxe-card rounded-xl w-full max-w-3xl p-5 space-y-4 max-h-[90vh] overflow-y-auto";

  return (
    <>
    <Outer className={outerClass} onClick={inline ? undefined : onClose}>
      <div className={innerClass} onClick={(e) => e.stopPropagation()}>
        {!inline && (
        <div className="flex items-start justify-between">
          <div>
            <h3 className="font-display text-xl flex items-center gap-2"><ShieldCheck className="h-5 w-5 text-gold" /> Night Audit</h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              Current business date: <span className="font-medium text-foreground">{bd ?? "—"}</span>
            </p>
          </div>
          <button onClick={onClose} className="p-1 text-muted-foreground hover:text-foreground"><X className="h-4 w-4" /></button>
        </div>
        )}

        {isLoading && <div className="p-8 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-gold" /></div>}

        {!isLoading && (
          <>
            <Section
              title="Pending Check-Ins"
              empty="✓ No pending check-ins"
              rows={ci}
              bulk={ci.length > 0 ? (
                <>
                  <button onClick={() => runBulk(ci.map((b) => b.id), "Checked-In", "Check-In")}
                    disabled={bulk.isPending}
                    className="rounded-md gold-gradient px-2.5 py-1 text-[11px] font-medium text-charcoal disabled:opacity-50">Check-In All</button>
                  <Button variant="outline" onClick={() => runBulk(ci.map((b) => b.id), "Cancelled", "Cancel")}
                    disabled={bulk.isPending}
                    className="rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1 text-[11px] text-destructive disabled:opacity-50">Cancel All</Button>
                </>
              ) : null}
              renderActions={(b) => {
                // No-Show is shown ONLY when checkout < business_date (stay window already past).
                const showNoShow = !!bd && b.check_out < bd;
                const freeRooms = !b.room_number
                  ? getFreeRoomsForWindow({
                      rooms: activeRooms as any[],
                      assignments: openAssignments as any[],
                      blocks: activeBlocks as any[],
                      isBlocked: isRoomBlockedInRange as any,
                      propertyId: (b as any).property_id ?? activePropertyId,
                      checkIn: b.check_in,
                      checkOut: b.check_out,
                    })
                  : [];
                return (
                  <>
                    {!b.room_number && (
                      <select
                        aria-label={`Select room for ${b.guest_name}`}
                        value={selectedRoomByBooking[b.id] ?? ""}
                        onChange={(e) => setSelectedRoomByBooking((prev) => ({ ...prev, [b.id]: e.target.value }))}
                        className="rounded-md border border-border bg-input/70 px-2 py-1 text-[11px] max-w-[140px]"
                      >
                        <option value="">Auto Room</option>
                        {freeRooms.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.room_number} · {r.room_type}
                          </option>
                        ))}
                      </select>
                    )}
                    <Link to="/bookings/$id" params={{ id: b.id }} onClick={onClose}
                      className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2.5 py-1 text-[11px] hover:border-gold/40">
                      View
                    </Link>
                    <button
                      onClick={() => void handleCheckIn(b)}
                      disabled={busyId === b.id}
                      className="inline-flex items-center gap-1 rounded-md gold-gradient px-2.5 py-1 text-[11px] text-charcoal font-medium disabled:opacity-60">
                      <LogIn className="h-3 w-3" /> Check-In
                    </button>
                    {showNoShow && (
                      <Button variant="outline"
                        onClick={() => {
                          if (!canManage) { toast.error(BOOKING_CANCELLATION_DENIED); return; }
                          if (!window.confirm(`Mark "${b.guest_name}" as No-Show? Balance Due becomes ₹0 and the room is freed.`)) return;
                          setStatus.mutate({ id: b.id, status: "No-Show" });
                        }}
                        disabled={busyId === b.id}
                        className="inline-flex items-center gap-1 rounded-md border border-warning/40 bg-warning/10 px-2.5 py-1 text-[11px] text-warning disabled:opacity-50">
                        <UserX className="h-3 w-3" /> No-Show
                      </Button>
                    )}
                    <Button variant="outline"
                      onClick={() => { if (!canManage) { toast.error(BOOKING_CANCELLATION_DENIED); return; } setCancelTarget({ id: b.id, name: b.guest_name }); }}
                      disabled={busyId === b.id}
                      className="inline-flex items-center gap-1 rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1 text-[11px] text-destructive disabled:opacity-50">
                      <Ban className="h-3 w-3" /> Cancel
                    </Button>
                  </>
                );
              }}
            />
            <Section
              title="Pending Check-Outs"
              empty="✓ No pending check-outs"
              rows={co}
              bulk={co.length > 0 ? (
                <button onClick={() => runBulk(co.map((b) => b.id), "Checked-Out", "Check-Out")}
                  disabled={bulk.isPending}
                  className="rounded-md gold-gradient px-2.5 py-1 text-[11px] font-medium text-charcoal disabled:opacity-50">Check-Out All</button>
              ) : null}
              renderActions={(b) => (
                <>
                  <Link to="/bookings/$id" params={{ id: b.id }} onClick={onClose}
                    className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2.5 py-1 text-[11px] hover:border-gold/40">
                    View
                  </Link>
                  <button
                    onClick={() => setStatus.mutate({ id: b.id, status: "Checked-Out" })}
                    disabled={busyId === b.id}
                    className="inline-flex items-center gap-1 rounded-md gold-gradient px-2.5 py-1 text-[11px] text-charcoal font-medium disabled:opacity-50">
                    <LogOut className="h-3 w-3" /> Check-Out
                  </button>
                  <Link to="/bookings/$id" params={{ id: b.id }} onClick={onClose}
                    className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2.5 py-1 text-[11px] hover:border-gold/40">
                    Extend Stay
                  </Link>
                </>
              )}
            />


            {smartSummary && smartSummary.skipped.length > 0 && (
              <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs space-y-1">
                <div className="font-medium text-amber-400">
                  Check-In All: {smartSummary.checkedIn} checked in · {smartSummary.skipped.length} skipped
                </div>
                {smartSummary.skipped.slice(0, 5).map((s) => (
                  <div key={s.id} className="text-[11px] text-muted-foreground">
                    • <span className="text-foreground">{s.guest_name}</span> ({s.booking_reference}): {s.reason}
                  </div>
                ))}
              </div>
            )}

            <div className={cn("rounded-md border p-3 text-xs flex items-start gap-2",
              clear ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-500" : "border-warning/40 bg-warning/10 text-warning")}>
              {clear ? <CheckCircle2 className="h-4 w-4 mt-0.5" /> : <AlertTriangle className="h-4 w-4 mt-0.5" />}
              <div>
                {clear ? (
                  <>All pending items resolved. You can now advance the business date.</>
                ) : (
                  <>Business date will <span className="font-medium">not</span> advance until all pending items are resolved.</>
                )}
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <button onClick={onClose} className="rounded-md border border-border bg-card px-3 py-2 text-xs">Close</button>
              <button
                onClick={() => perform.mutate()}
                disabled={!clear || perform.isPending}
                className="rounded-md gold-gradient px-4 py-2 text-xs font-medium text-charcoal disabled:opacity-50">
                {perform.isPending ? "Working…" : "Perform Night Audit"}
              </button>
            </div>
          </>
        )}
      </div>
    </Outer>

    {/* Shared Check-In flow — identical to Booking page & House View (OTA phone → docs → rooms → commit). */}
    {checkIn.dialogs}

    {/* Cancel confirmation — same outcome as the booking-page cancel flow (status=Cancelled, Due=0). */}
    <AlertDialog open={!!cancelTarget} onOpenChange={(o) => { if (!o) setCancelTarget(null); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Are you sure you want to cancel this booking?</AlertDialogTitle>
          <AlertDialogDescription>
            {cancelTarget?.name ? <><span className="font-medium text-foreground">{cancelTarget.name}</span> — </> : null}
            The booking will be marked <span className="font-medium text-foreground">Cancelled</span>, assigned rooms become vacant and Balance Due is set to ₹0.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>No</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              if (!cancelTarget) return;
              const id = cancelTarget.id;
              setCancelTarget(null);
              setStatus.mutate({ id, status: "Cancelled" });
            }}
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
          >
            Yes, Cancel
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    {payFor && (
      <AddBookingPaymentModal
        bookingId={payFor.id}
        customerId={payFor.customerId}
        maxAmount={payFor.maxAmount}
        onClose={() => setPayFor(null)}
        onSaved={async () => {
          const paidId = payFor.id;
          setPayFor(null);
          refreshAll();
          setStatus.mutate({ id: paidId, status: "Checked-Out" });
        }}
      />
    )}
    </>
  );
}

function Section({ title, empty, rows, renderActions, bulk }: {
  title: string;
  empty: string;
  rows: Array<{ id: string; booking_reference: string; guest_name: string; check_in: string; check_out: string; status: string; room_number?: string | null }>;
  renderActions: (b: any) => ReactNode;
  bulk?: ReactNode;
}) {
  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <h4 className="text-[10px] uppercase tracking-wider text-muted-foreground">{title}</h4>
        {bulk && <div className="flex items-center gap-1.5">{bulk}</div>}
      </div>
      {rows.length === 0 ? (
        <div className="text-xs text-emerald-500 italic">{empty}</div>
      ) : (
        <ul className="space-y-1.5">
          {rows.map((b) => (
            <li key={b.id} className="rounded-md border border-border bg-secondary/30 px-3 py-2 flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-sm font-medium truncate">
                  <Link to="/bookings/$id" params={{ id: b.id }} className="hover:text-gold">{b.guest_name}</Link>
                  <span className="text-[11px] text-muted-foreground"> · {b.booking_reference}</span>
                </div>
                <div className="text-[11px] text-muted-foreground tabular">
                  {b.room_number ? `Room ${b.room_number} · ` : ""}{b.check_in} → {b.check_out} · {b.status}
                </div>
              </div>
              <div className="flex items-center gap-1.5">{renderActions(b)}</div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
