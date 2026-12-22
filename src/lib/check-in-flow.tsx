/**
 * Shared Check-In flow controller.
 *
 * Single source of truth for the Check-In gate sequence used by every surface
 * that can check a guest in (Booking page, House View popup, Dashboard
 * Today's Arrivals, Night Audit / Reception Command Center).
 *
 * Gate order (mirrors the Booking page exactly):
 *   1. OTA phone gate — block if booking.lead_source is an OTA and there is
 *      no valid 10-digit guest mobile on file.
 *   2. Guest documents gate — open GuestDocumentsDialog (mode='checkin') if
 *      the booking has no guest documents on file.
 *   3. Room assignment gate — open RoomAssignmentDialog (mode='checkin-flow')
 *      if assignments < required.
 *   4. Commit — setBookingStatus(id, 'Checked-In') + log activity.
 *
 * Usage:
 *   const checkIn = useCheckInController({ onCheckedIn });
 *   <button onClick={() => checkIn.start(bookingId)}>Check-In</button>
 *   {checkIn.dialogs}
 */

import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { getBooking, setBookingStatus } from "@/lib/bookings-api";
import { isFabHotelsChannelBooking } from "@/lib/fabhotels-rates";
import { listBookingItems } from "@/lib/booking-items-api";
import {
  listAssignments,
  requiredRoomCount,
} from "@/lib/booking-room-assignments-api";
import { listGuestDocuments } from "@/lib/guest-documents-api";
import { logBookingActivity } from "@/lib/booking-activities-api";
import { logActivity } from "@/lib/activity-log";
import { useUserRole } from "@/hooks/use-role";
import { RoomAssignmentDialog } from "@/components/room-assignment-dialog";
import { BulkCheckInDialog } from "@/components/bulk-check-in-dialog";
import { GuestDocumentsDialog } from "@/components/guest-documents-dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { FileWarning, ShieldAlert } from "lucide-react";
import { PhoneField } from "@/components/phone-field";
import { normalizeOrThrow } from "@/lib/phone";

const OTA_SOURCES = [
  "Hotelzify",
  "FabHotels",
  "Booking.com",
  "Agoda",
  "MakeMyTrip",
  "Goibibo",
  "Expedia",
];

const FORCE_REASONS = [
  "Guest retrieving ID",
  "Corporate booking",
  "Returning guest",
  "Other",
];

type Step = "idle" | "phone" | "docs_choice" | "docs_upload" | "force_reason" | "rooms" | "bulk_rooms" | "committing";


export interface UseCheckInControllerOptions {
  /** Called after a successful commit, with the booking id. */
  onCheckedIn?: (bookingId: string) => void;
  /** Optional note appended to the activity log entry (e.g. "From Night Audit"). */
  note?: string | null;
}

export interface CheckInController {
  /**
   * Begin the check-in gate sequence for this booking.
   * Pass `itemId` to check in ONE room of a multi-room booking: the gates are
   * identical, but the commit routes through the shared per-room engine so
   * sibling rooms are untouched and the parent booking status is derived.
   */
  start: (bookingId: string, itemId?: string | null) => void;
  /** Render exactly once near the root of the consuming component. */
  dialogs: React.ReactNode;
  /** True while a gate dialog is open or the commit is in flight. */
  isWorking: boolean;
}

export function useCheckInController(
  opts?: UseCheckInControllerOptions,
): CheckInController {
  const qc = useQueryClient();
  const { canManage } = useUserRole();
  const [bookingId, setBookingId] = useState<string | null>(null);
  const [itemId, setItemId] = useState<string | null>(null);

  const [step, setStep] = useState<Step>("idle");
  const [phoneValue, setPhoneValue] = useState("");
  const [phoneSaving, setPhoneSaving] = useState(false);
  const [fromStatus, setFromStatus] = useState<string | null>(null);
  const [leadSource, setLeadSource] = useState<string | null>(null);
  const [bookingRef, setBookingRef] = useState<string | null>(null);
  const [isFabHotels, setIsFabHotels] = useState(false);
  // Set when the user explicitly chooses "Force Check-In" — bypasses the docs gate.
  const [docsForced, setDocsForced] = useState(false);
  const docsForcedRef = useRef(false);
  const forceSingleRoomModeRef = useRef(false);
  const opEpochRef = useRef(0);
  const [forceReason, setForceReason] = useState<string>(FORCE_REASONS[0]);
  const [forceReasonOther, setForceReasonOther] = useState<string>("");

  const reset = () => {
    opEpochRef.current += 1;
    setBookingId(null);
    setItemId(null);
    setStep("idle");
    setPhoneValue("");
    setPhoneSaving(false);
    setFromStatus(null);
    setLeadSource(null);
    setBookingRef(null);
    setIsFabHotels(false);
    setDocsForced(false);
    docsForcedRef.current = false;
    forceSingleRoomModeRef.current = false;
    setForceReason(FORCE_REASONS[0]);
    setForceReasonOther("");
  };

  const commit = async (
    id: string,
    prevStatus: string | null,
    targetItemId?: string | null,
    allowDocsOverride = docsForcedRef.current,
    expectedEpoch?: number,
  ) => {
    const activeEpoch = expectedEpoch ?? opEpochRef.current;
    if (activeEpoch !== opEpochRef.current) return;
    setStep("committing");
    const effectiveForced = !isFabHotels && (allowDocsOverride || docsForcedRef.current);
    try {
      if (targetItemId) {
        // Room-level check-in: shared per-room engine. The parent booking
        // status is derived from the room statuses (see
        // booking-item-lifecycle), so siblings are never touched.
        const { checkInBookingItem } = await import("@/lib/booking-item-operations-api");
        await checkInBookingItem(targetItemId, { allowOverride: effectiveForced });
      } else {
        const { transitionBookingStatus } = await import("@/lib/booking-status");
        await transitionBookingStatus({
          booking_id: id,
          kind: "check_in",
          page: "Check-In",
          source: "manual",
          allow_override: effectiveForced,
          metadata: opts?.note ? { note: opts.note } : null,
        });
        // Keep the legacy per-booking activity feed in sync.
        await logBookingActivity({
          booking_id: id,
          action: "check_in",
          from_status: prevStatus,
          to_status: "Checked-In",
          notes: opts?.note ?? null,
        });
      }

      // If documents were force-bypassed, record a dedicated audit entry.
      if (effectiveForced) {
        const finalReason = forceReason === "Other"
          ? (forceReasonOther.trim() || "Other (no reason given)")
          : forceReason;
        await logActivity({
          page: "Check-In",
          action: "force_check_in",
          entity_type: "booking",
          entity_id: id,
          entity_reference: bookingRef,
          summary: `Force Check-In without documents · ${finalReason}`,
          metadata: { reason: finalReason },
          source: "manual",
        });
        await logBookingActivity({
          booking_id: id,
          action: "force_check_in" as any,
          notes: `Forced without documents: ${finalReason}`,
        }).catch(() => { /* legacy log is best-effort */ });
      }
      toast.success(effectiveForced ? "Checked-In (documents pending)" : "Checked-In Successfully");
      // Every surface that reads room-level state must repaint immediately:
      // Booking Detail room list, Room Management, House View chips, in-house
      // pickers. The shared refresh choke-point covers booking + item +
      // assignment + house-view caches in one place.
      try {
        const { refreshAfterBookingMutation } = await import("@/lib/booking-pricing-sync");
        await refreshAfterBookingMutation(qc, id, { skipPricing: true });
      } catch { /* invalidations below are the safety net */ }
      qc.invalidateQueries({ queryKey: ["bookings"] });
      qc.invalidateQueries({ queryKey: ["booking", id] });
      qc.invalidateQueries({ queryKey: ["booking-items", id] });
      qc.invalidateQueries({ queryKey: ["booking-items-all"] });
      qc.invalidateQueries({ queryKey: ["booking-item-activities", id] });
      qc.invalidateQueries({ queryKey: ["booking-room-assignments", id] });
      qc.invalidateQueries({ queryKey: ["booking-room-assignments-all"] });
      qc.invalidateQueries({ queryKey: ["booking-room-assignments-all-home"] });
      qc.invalidateQueries({ queryKey: ["house-view"] });
      qc.invalidateQueries({ queryKey: ["in-house-items"] });
      qc.invalidateQueries({ queryKey: ["night-audit-pending"] });
      opts?.onCheckedIn?.(id);
    } catch (e: any) {
      toast.error(e?.message ?? "Check-in failed");
    } finally {
      reset();
    }
  };

  /** Refetch state and advance to the next unmet gate (or commit). */
  const evaluate = async (
    id: string,
    opts2?: { skipDocs?: boolean; itemId?: string | null; allowDocsOverride?: boolean; epoch?: number },
  ) => {
    const activeEpoch = opts2?.epoch ?? opEpochRef.current;
    try {
      const targetItemId = opts2?.itemId ?? itemId ?? null;
      // Repair only this live booking's unlinked room holds under caller RLS.
      // Never ask for another physical room while its existing room is reserved.
      const { error: linkError } = await supabase.rpc("reconcile_checkin_room_links", { p_booking_id: id });
      if (linkError) throw linkError;
      if (activeEpoch !== opEpochRef.current) return;
      const [b, items, docs, assignments] = await Promise.all([
        getBooking(id),
        listBookingItems(id),
        listGuestDocuments(id),
        listAssignments(id),
      ]);
      if (activeEpoch !== opEpochRef.current) return;
      if (!b) throw new Error("Booking not found");

      setFromStatus(b.status ?? null);
      setLeadSource(b.lead_source ?? null);
      setBookingRef((b as any).booking_reference ?? null);
      const fab = isFabHotelsChannelBooking(b);
      setIsFabHotels(fab);

      const isOTA = OTA_SOURCES.includes((b.lead_source ?? "").trim());
      const cleanPhone = (b.phone ?? "").replace(/[^\d+]/g, "");
      const hasValidPhone = /\d{10}/.test(cleanPhone);
      if (isOTA && !hasValidPhone) {
        setPhoneValue(cleanPhone);
        setStep("phone");
        return;
      }

      const hasDocs = (docs?.length ?? 0) > 0;
      // Room-level check-in only needs ITS OWN room assigned; booking-level
      // check-in still needs every operational room assigned.
      let fullyAssigned: boolean;
      if (targetItemId) {
        const target = (items as any[]).find((it) => it.id === targetItemId);
        fullyAssigned = !!target?.assigned_room_id;
      } else {
        const activeItems = (items as any[]).filter(
          (it) => !["Removed", "Cancelled"].includes(String(it?.item_status ?? "")),
        );
        const openAssignments = (assignments ?? []).filter((a: any) => !a.ended_reason);
        const required = requiredRoomCount(activeItems as any);
        const assignedItems = activeItems.filter((it) => it.assigned_room_id).length;
        fullyAssigned = assignedItems >= required || openAssignments.length >= required;
      }

      if (fab && !hasDocs) {
        setDocsForced(false);
        docsForcedRef.current = false;
      }
      const docsOk = hasDocs || (!fab && (docsForcedRef.current || opts2?.skipDocs === true || opts2?.allowDocsOverride === true));
      if (!docsOk) {
        setStep("docs_choice");
        return;
      }
      if (!fullyAssigned) {
        const operationalCount = (items as any[]).filter((it) => {
          const st = String(it?.item_status ?? "Confirmed");
          return st === "Confirmed" || st === "Checked-In";
        }).length;
        if (!targetItemId && operationalCount >= 2 && !forceSingleRoomModeRef.current) {
          setStep("bulk_rooms");
        } else {
          setStep("rooms");
        }
        return;
      }

      await commit(
        id,
        b.status ?? null,
        targetItemId,
        opts2?.allowDocsOverride ?? docsForcedRef.current,
      );
    } catch (e: any) {
      toast.error(e?.message ?? "Could not start Check-In");
      reset();
    }
  };

  const start = (id: string, targetItemId?: string | null) => {
    setBookingId(id);
    setItemId(targetItemId ?? null);
    setStep("committing"); // placeholder while fetching; prevents double-clicks
    void evaluate(id, { itemId: targetItemId ?? null });
  };


  const reEvaluate = () => {
    if (!bookingId) return;
    // Preserve Force Check-In bypass across multi-room assignment transitions.
    const forced = docsForcedRef.current;
    void evaluate(bookingId, {
      itemId,
      skipDocs: forced,
      allowDocsOverride: forced,
    });
  };

  const dialogs = (
    <>
      {bookingId && step === "bulk_rooms" && (
        <BulkCheckInDialog
          bookingId={bookingId}
          open
          onClose={reset}
          allowDocsOverride={isFabHotels ? false : docsForcedRef.current}
          onSwitchToSingleMode={() => {
            forceSingleRoomModeRef.current = true;
            setStep("rooms");
          }}
          onCompleted={() => {
            const doneId = bookingId;
            opts?.onCheckedIn?.(doneId);
            reset();
          }}
        />
      )}

      {bookingId && step === "rooms" && (
        <RoomAssignmentDialog
          bookingId={bookingId}
          open
          onClose={reset}
          mode="checkin-flow"
          targetItemId={itemId}
          onAllAssigned={reEvaluate}
        />
      )}

      {bookingId && step === "docs_upload" && (
        <GuestDocumentsDialog
          bookingId={bookingId}
          open
          onClose={reset}
          mode="checkin"
          onComplete={reEvaluate}
        />
      )}

      {bookingId && step === "docs_choice" && (
        <AlertDialog open onOpenChange={(o) => { if (!o) reset(); }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle className="flex items-center gap-2">
                <FileWarning className="h-5 w-5 text-amber-500" />
                {isFabHotels ? "Guest ID required for FabHotels check-in" : "Guest documents missing"}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {isFabHotels
                  ? "Valid Guest ID Card must be uploaded before checking in this FabHotels booking."
                  : "Guest ID cards have not been uploaded for this booking. Please choose how you'd like to proceed."}
              </AlertDialogDescription>
            </AlertDialogHeader>
            {isFabHotels && (
              <div
                role="alert"
                className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2.5 text-xs text-red-700 dark:text-red-300"
              >
                <span className="font-semibold">FabHotels Policy:</span> Guest ID verification is strictly mandatory. Force Check-In without an ID card is disabled for all roles (including Admin &amp; Owner).
              </div>
            )}
            <div className="grid gap-2 py-2">
              <button
                type="button"
                onClick={() => setStep("docs_upload")}
                className="rounded-md border border-border bg-card hover:border-gold/50 px-4 py-3 text-left text-sm"
              >
                <div className="font-medium">Upload Documents</div>
                <div className="text-xs text-muted-foreground mt-0.5">
                  Capture or upload Guest ID now (recommended).
                </div>
              </button>
              {canManage && !isFabHotels && (
                <button
                  type="button"
                  onClick={() => setStep("force_reason")}
                  className="rounded-md border border-amber-500/40 bg-amber-500/5 hover:bg-amber-500/10 px-4 py-3 text-left text-sm"
                >
                  <div className="font-medium flex items-center gap-1.5">
                    <ShieldAlert className="h-4 w-4 text-amber-600" />
                    Force Check-In
                  </div>
                  <div className="text-xs text-muted-foreground mt-0.5">
                    Continue without documents. Action will be audited.
                  </div>
                </button>
              )}
            </div>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}

      {bookingId && step === "force_reason" && (
        <AlertDialog open onOpenChange={(o) => { if (!o) reset(); }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle className="flex items-center gap-2">
                <ShieldAlert className="h-5 w-5 text-amber-600" />
                Force Check-In · Reason
              </AlertDialogTitle>
              <AlertDialogDescription>
                Select why this Check-In is proceeding without guest documents.
                This will be recorded on the audit trail.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <div className="space-y-2 py-2">
              {FORCE_REASONS.map((r) => (
                <label key={r} className="flex items-center gap-2 text-sm cursor-pointer">
                  <input
                    type="radio"
                    name="force-reason"
                    value={r}
                    checked={forceReason === r}
                    onChange={() => setForceReason(r)}
                    className="accent-gold"
                  />
                  {r}
                </label>
              ))}
              {forceReason === "Other" && (
                <input
                  autoFocus
                  type="text"
                  value={forceReasonOther}
                  onChange={(e) => setForceReasonOther(e.target.value)}
                  placeholder="Describe the reason"
                  className="mt-1 w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gold/40"
                />
              )}
            </div>
            <AlertDialogFooter>
              <AlertDialogCancel onClick={() => setStep("docs_choice")}>Back</AlertDialogCancel>
              <AlertDialogAction
                onClick={(e) => {
                  e.preventDefault();
                  if (forceReason === "Other" && forceReasonOther.trim().length < 3) {
                    toast.error("Please describe the reason");
                    return;
                  }
                  if (!bookingId) return;
                   setDocsForced(true);
                   docsForcedRef.current = true;
                   void evaluate(bookingId, { skipDocs: true, allowDocsOverride: true });
                }}
              >
                Force Check-In
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}


      {bookingId && step === "phone" && (
        <AlertDialog open onOpenChange={(o) => { if (!o) reset(); }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Guest mobile required</AlertDialogTitle>
              <AlertDialogDescription>
                This booking arrived from{" "}
                <span className="font-medium text-foreground">
                  {leadSource ?? "an OTA"}
                </span>{" "}
                without a valid guest mobile. Please capture the guest's mobile
                number before check-in.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <div className="space-y-2 py-2">
              <label className="text-[11px] uppercase tracking-wider text-muted-foreground">
                Guest Mobile
              </label>
              <PhoneField value={phoneValue} onChange={setPhoneValue} autoFocus showError />
            </div>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={phoneSaving}>Cancel</AlertDialogCancel>
              <AlertDialogAction
                disabled={phoneSaving}
                onClick={async (e) => {
                  e.preventDefault();
                  let cleaned: string;
                  try {
                    cleaned = normalizeOrThrow(phoneValue);
                  } catch {
                    toast.error("Enter a valid phone number for the selected country");
                    return;
                  }
                  if (!bookingId) return;
                  setPhoneSaving(true);
                  try {
                    const { error } = await supabase
                      .from("bookings" as any)
                      .update({ phone: cleaned } as any)
                      .eq("id", bookingId);
                    if (error) throw error;
                    await qc.invalidateQueries({
                      queryKey: ["booking", bookingId],
                    });
                    toast.success("Mobile saved");
                    // Re-evaluate gates now that the phone is on file.
                    void evaluate(bookingId);
                  } catch (err: any) {
                    toast.error(err?.message ?? "Could not save mobile");
                  } finally {
                    setPhoneSaving(false);
                  }
                }}
              >
                {phoneSaving ? "Saving…" : "Save & Continue"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </>
  );

  // Suppress unused-var warning — fromStatus is captured into the closure
  // already; this read keeps the linter happy when we later expose state.
  void fromStatus;

  return { start, dialogs, isWorking: step !== "idle" };
}
