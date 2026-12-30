import { useEffect, useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Loader2, DoorOpen, AlertTriangle } from "lucide-react";
import { toast } from "sonner";

import { listRooms, listOccupiedRoomIds } from "@/lib/rooms-api";
import { listActiveBlocks, isRoomBlockedInRange } from "@/lib/blocks-api";
import { listBookingItems } from "@/lib/booking-items-api";
import {
  listAssignments, addAssignment, removeAssignment, splitAssignment,
  requiredRoomCount, rebalanceBookingItemTypes, normalizeRoomType,
} from "@/lib/booking-room-assignments-api";
import { logBookingActivity } from "@/lib/booking-activities-api";
import { resolveOtaRooms } from "@/lib/ota-import-rules";

const EMPTY_ARRAY: any[] = [];
const EMPTY_SET: ReadonlySet<string> = new Set();

/**
 * Derive required room counts per canonical category label from `booking_items`,
 * falling back to `booking.room_details` (e.g. `"1 Deluxe Room"`) when `items` is empty.
 */
export function deriveRequiredMix({
  items,
  roomDetails,
  canonicalize,
  mappings,
}: {
  items: Array<{ room_type?: string | null; rooms?: number | null }>;
  roomDetails?: string | null;
  canonicalize: (raw?: string | null) => string;
  mappings?: Record<string, string>;
}): Record<string, number> {
  const out: Record<string, number> = {};
  if (items.length > 0) {
    for (const it of items) {
      const k = canonicalize(it.room_type);
      if (!k) continue;
      out[k] = (out[k] ?? 0) + Math.max(1, Number(it.rooms ?? 1));
    }
    return out;
  }

  if (roomDetails) {
    try {
      const resolved = resolveOtaRooms(String(roomDetails), null, mappings);
      const k = canonicalize(resolved.room_type);
      if (k) {
        out[k] = Math.max(1, resolved.rooms || 1);
        return out;
      }
    } catch {
      // Fall back to first category if room_details is unparseable
    }
  }
  return out;
}

/**
 * Pick the explicit unassigned `booking_items.id` to assign for a room slot.
 * Prefers the first active unassigned item (by `position`) matching `targetCategory`,
 * falling back to the first active unassigned item overall so `addAssignment`
 * never guesses or collides with an already-assigned sibling row.
 */
export function selectUnassignedItemIdForAssignment(
  items: Array<{
    id: string;
    room_type?: string | null;
    assigned_room_id?: string | null;
    item_status?: string | null;
    position?: number | null;
  }>,
  targetCategory: string,
  canonicalize: (raw?: string | null) => string,
  excludeItemIds?: ReadonlySet<string>,
): string | null {
  const candidates = items
    .filter((it) => !it.assigned_room_id)
    .filter((it) => !excludeItemIds || !excludeItemIds.has(it.id))
    .filter((it) => !it.item_status || it.item_status === "Confirmed" || it.item_status === "Checked-In")
    .slice()
    .sort((a, b) => Number(a.position ?? 0) - Number(b.position ?? 0));
  if (candidates.length === 0) return null;
  const normTarget = canonicalize(targetCategory);
  if (normTarget) {
    const match = candidates.find((it) => canonicalize(it.room_type) === normTarget);
    if (match) return match.id;
  }
  return candidates[0].id;
}

/**
 * Filter rooms eligible for assignment, immediately excluding any room already
 * assigned to this booking (from fetched assignments OR optimistic session picks),
 * currently blocked, or occupied by another booking.
 */
export function computeEligibleRooms({
  rooms,
  pickedCategory,
  assignments,
  sessionAssignedRoomIds,
  availabilityStart,
  checkOut,
  mode,
  changingAssignmentId,
  changingAssignmentRoomId,
  blocks,
  occupiedRoomIds,
  isBlocked,
}: {
  rooms: Array<{ id: string; room_type?: string | null; room_number?: string | null }>;
  pickedCategory: string;
  assignments: Array<{ id: string; room_id: string; start_date: string; end_date: string }>;
  sessionAssignedRoomIds?: ReadonlySet<string>;
  availabilityStart?: string;
  checkOut?: string;
  mode: Mode;
  changingAssignmentId?: string | null;
  changingAssignmentRoomId?: string | null;
  blocks: any[];
  occupiedRoomIds: ReadonlySet<string>;
  isBlocked: (blocks: any[], roomId: string, ci: string, co: string) => boolean;
}) {
  const activeSameBooking = new Set(
    assignments
      .filter((a) => a.id !== changingAssignmentId)
      .filter((a) => !availabilityStart || !checkOut || (a.start_date < checkOut && availabilityStart < a.end_date))
      .map((a) => a.room_id),
  );
  if (sessionAssignedRoomIds) {
    for (const rid of sessionAssignedRoomIds) {
      if (rid !== changingAssignmentRoomId) activeSameBooking.add(rid);
    }
  }
  return rooms.filter((r) => {
    if (pickedCategory && r.room_type !== pickedCategory) return false;
    if (mode === "change" && changingAssignmentId && r.id === changingAssignmentRoomId) return false;
    if (activeSameBooking.has(r.id)) return false;
    if (availabilityStart && checkOut) {
      if (isBlocked(blocks, r.id, availabilityStart, checkOut)) return false;
      if (occupiedRoomIds.has(r.id) && r.id !== changingAssignmentRoomId) return false;
    }
    return true;
  });
}

type Mode = "assign-one" | "change" | "checkin-flow";

interface Props {
  bookingId: string;
  open: boolean;
  onClose: () => void;
  mode: Mode;
  /** For "change" mode: id of the assignment row being swapped. */
  changingAssignmentId?: string | null;
  /** Called when in checkin-flow and all required rooms have been assigned. */
  onAllAssigned?: () => void;
  /** Phase 2: assign/reassign a specific operational booking item. */
  targetItemId?: string | null;
}

/** Count open (non-closed) room assignment segments overlapping the stay window. */
export function countActiveAssignmentsInWindow(
  assignments: ReadonlyArray<{ start_date: string; end_date: string; ended_reason?: string | null }>,
  availabilityStart?: string | null,
  checkOut?: string | null,
): number {
  const open = assignments.filter((a) => !a.ended_reason);
  if (!availabilityStart || !checkOut) return open.length;
  return open.filter((a) => a.start_date < checkOut && availabilityStart < a.end_date).length;
}

/**
 * Resolve which booking item an assignment should attach to. Only reuses
 * `targetItemId` if that item is still unassigned and has not already been
 * assigned in this dialog session; otherwise falls back to the next active
 * unassigned item so a sticky `targetItemId` never collides.
 */
export function resolveAssignmentTargetItemId(opts: {
  fallbackCreatedItemId?: string | null;
  targetItemId?: string | null;
  activeItems: ReadonlyArray<{
    id: string;
    room_type?: string | null;
    assigned_room_id?: string | null;
    item_status?: string | null;
    position?: number | null;
  }>;
  assignments: ReadonlyArray<{ item_id?: string | null; ended_reason?: string | null }>;
  preferredCategory: string;
  canonicalize: (raw?: string | null) => string;
  sessionAssignedItemIds?: ReadonlySet<string>;
}): string | null {
  if (opts.fallbackCreatedItemId) return opts.fallbackCreatedItemId;
  if (opts.targetItemId && !opts.sessionAssignedItemIds?.has(opts.targetItemId)) {
    const targetRow = opts.activeItems.find((it) => it.id === opts.targetItemId);
    const alreadyAssignedOnItem = Boolean(targetRow?.assigned_room_id);
    const alreadyAssignedViaSeg = opts.assignments.some(
      (a) => !a.ended_reason && a.item_id === opts.targetItemId,
    );
    if (!alreadyAssignedOnItem && !alreadyAssignedViaSeg) {
      return opts.targetItemId;
    }
  }
  return selectUnassignedItemIdForAssignment(
    [...opts.activeItems],
    opts.preferredCategory,
    opts.canonicalize,
    opts.sessionAssignedItemIds,
  );
}

/**
 * Determine whether `checkin-flow` assignment is complete after a save.
 * - Single-room check-in (`targetItemId` set): completes as soon as that
 *   specific item is assigned, without waiting for sibling rooms.
 * - Booking-wide loop (`targetItemId` null): completes when active open
 *   assignments meet active (non-Removed, non-Cancelled) required rooms.
 */
export function evaluateCheckInFlowCompletion(opts: {
  targetItemId?: string | null;
  assignedItemId?: string | null;
  latestAssignments: ReadonlyArray<{
    item_id?: string | null;
    start_date: string;
    end_date: string;
    ended_reason?: string | null;
  }>;
  latestItems: ReadonlyArray<{ id: string; assigned_room_id?: string | null; item_status?: string | null }>;
  availabilityStart?: string | null;
  checkOut?: string | null;
  fallbackRequired: number;
}): { isComplete: boolean; latestCount: number; latestRequired: number } {
  const activeLatestItems = opts.latestItems.filter(
    (it) => !["Removed", "Cancelled"].includes(String(it.item_status ?? "")),
  );
  const latestCount = countActiveAssignmentsInWindow(
    opts.latestAssignments,
    opts.availabilityStart,
    opts.checkOut,
  );
  const latestRequired =
    activeLatestItems.length > 0
      ? requiredRoomCount(activeLatestItems as any)
      : opts.fallbackRequired;

  if (opts.targetItemId) {
    const targetRow = activeLatestItems.find((it) => it.id === opts.targetItemId);
    const targetAssigned =
      opts.assignedItemId === opts.targetItemId ||
      Boolean(targetRow?.assigned_room_id) ||
      opts.latestAssignments.some(
        (a) => !a.ended_reason && a.item_id === opts.targetItemId,
      );
    return { isComplete: targetAssigned, latestCount, latestRequired };
  }

  return {
    isComplete: latestCount >= latestRequired,
    latestCount,
    latestRequired,
  };
}

/**
 * Shared Room Assignment dialog.
 *
 * Behaviours:
 *   - "assign-one": one assignment, close on save.
 *   - "change":     swap an existing assignment (defaults Category to existing room's type).
 *   - "checkin-flow": loop — after each save, if assignments < required keep dialog
 *                     open with next slot pre-selected; once complete fire onAllAssigned.
 *
 * Two dropdowns: Room Category, then Room (only available rooms of that category).
 * If selected category differs from the booking's current type mix, a Category-Change
 * confirmation appears. On Proceed → booking_items room_type labels are re-balanced
 * (pricing preserved), then the room is assigned.
 */
export function RoomAssignmentDialog({
  bookingId, open, onClose, mode, changingAssignmentId, onAllAssigned, targetItemId,
}: Props) {
  const qc = useQueryClient();

  const { data: booking } = useQuery({
    queryKey: ["booking", bookingId],
    queryFn: async () => {
      const { data } = await supabase.from("bookings" as any).select("*").eq("id", bookingId).maybeSingle();
      return data as any;
    },
    enabled: open,
  });
  const { data: items = EMPTY_ARRAY } = useQuery({
    queryKey: ["booking-items", bookingId],
    queryFn: () => listBookingItems(bookingId),
    enabled: open,
  });
  const { data: assignments = EMPTY_ARRAY } = useQuery({
    queryKey: ["booking-room-assignments", bookingId],
    queryFn: () => listAssignments(bookingId),
    enabled: open,
  });
  const bookingPropertyId = (booking?.property_id as string | undefined) || undefined;
  const { data: rooms = EMPTY_ARRAY } = useQuery({
    queryKey: ["rooms", "active", bookingPropertyId ?? "all"],
    queryFn: () => listRooms(true, bookingPropertyId),
    enabled: open && !!bookingPropertyId,
  });
  const { data: blocks = EMPTY_ARRAY } = useQuery({
    queryKey: ["blocks", "active", bookingPropertyId ?? "all"],
    queryFn: () => listActiveBlocks(bookingPropertyId),
    enabled: open && !!bookingPropertyId,
  });
  const { data: businessDate } = useQuery({
    queryKey: ["business-date", bookingPropertyId ?? "default"],
    queryFn: async () => (await import("@/lib/night-audit-api")).getBusinessDate(undefined, bookingPropertyId),
    enabled: open,
    staleTime: 30_000,
  });

  const targetItem = useMemo(
    () => (targetItemId ? (items as any[]).find((it) => it.id === targetItemId) ?? null : null),
    [items, targetItemId],
  );
  const effectiveCheckOut = (targetItem?.check_out as string | undefined) || (booking?.check_out as string | undefined) || "";

  const availabilityStart = useMemo(() => {
    const ci = (targetItem?.check_in as string | undefined) || (booking?.check_in as string | undefined);
    if (!ci) return "";
    if (booking?.status === "Checked-In" && businessDate && businessDate > ci) return businessDate;
    return ci;
  }, [targetItem?.check_in, booking?.check_in, booking?.status, businessDate]);

  const { data: occupiedRoomIds = EMPTY_SET } = useQuery({
    queryKey: ["rooms-occupied", availabilityStart, effectiveCheckOut, bookingId],
    queryFn: () => listOccupiedRoomIds(availabilityStart, effectiveCheckOut, bookingId),
    enabled: open && !!(availabilityStart && effectiveCheckOut),
  });

  // Distinct categories — group rooms by their base label (first word of room_type).
  const categories = useMemo(() => {
    const set = new Map<string, string>();
    for (const r of rooms as any[]) {
      const t = (r.room_type || "").trim();
      if (t) set.set(t, t);
    }
    return Array.from(set.keys()).sort();
  }, [rooms]);

  // Resolve any room_type label ("Oak Room", "oak", etc.) to the canonical
  // category string from the rooms table ("Oak"). Falls back to original.
  const canon = useMemo(() => {
    return (raw?: string | null) => {
      const n = normalizeRoomType(raw);
      if (!n) return "";
      const hit = categories.find((c) => normalizeRoomType(c) === n);
      return hit ?? (raw || "").trim();
    };
  }, [categories]);

  const activeItems = useMemo(
    () => (items as any[]).filter((it) => !["Removed", "Cancelled"].includes(String(it.item_status ?? ""))),
    [items],
  );

  // requiredMix keyed by canonical category labels.
  const requiredMix = useMemo(
    () => deriveRequiredMix({ items: activeItems, roomDetails: booking?.room_details, canonicalize: canon }),
    [activeItems, canon, booking?.room_details],
  );

  const required = useMemo(() => {
    if (activeItems.length > 0) return requiredRoomCount(activeItems as any);
    const derived = Object.values(requiredMix).reduce((a, b) => a + b, 0);
    return Math.max(1, derived);
  }, [activeItems, requiredMix]);

  // Assigned-by-category, derived from current active assignments + rooms.
  const assignedMix = useMemo(() => {
    const out: Record<string, number> = {};
    const co = booking?.check_out as string | undefined;
    for (const a of assignments) {
      if (a.ended_reason) continue;
      if (availabilityStart && co && !(a.start_date < co && availabilityStart < a.end_date)) continue;
      const r = (rooms as any[]).find((x) => x.id === a.room_id);
      const t = canon(r?.room_type);
      if (!t) continue;
      out[t] = (out[t] ?? 0) + 1;
    }
    return out;
  }, [assignments, rooms, canon, booking?.check_out, availabilityStart]);

  // Next slot category (first category with a deficit).
  const nextSlotType: string | null = useMemo(() => {
    for (const [t, need] of Object.entries(requiredMix)) {
      const have = assignedMix[t] ?? 0;
      if (have < need) return t;
    }
    return null;
  }, [requiredMix, assignedMix]);

  // The assignment being changed (change mode only).
  const changingAssignment = changingAssignmentId
    ? assignments.find((a) => a.id === changingAssignmentId)
    : null;
  const changingRoom = changingAssignment
    ? (rooms as any[]).find((r) => r.id === changingAssignment.room_id)
    : null;

  const [pickedCategory, setPickedCategory] = useState<string>("");
  const [pickedRoomId, setPickedRoomId] = useState<string>("");
  const [confirmCategoryChange, setConfirmCategoryChange] = useState(false);
  // Tracks rooms/items assigned during the current open dialog session so
  // eligibleRooms and explicit item_id selection never lag behind async refetches.
  const [sessionAssignedRoomIds, setSessionAssignedRoomIds] = useState<Set<string>>(() => new Set());
  const [sessionAssignedItemIds, setSessionAssignedItemIds] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    if (!open) {
      setSessionAssignedRoomIds(new Set());
      setSessionAssignedItemIds(new Set());
    }
  }, [open, bookingId]);

  // Default category whenever dialog opens, items load, or current slot advances.
  useEffect(() => {
    if (!open) return;
    if (mode === "change") {
      setPickedCategory(changingRoom?.room_type ?? "");
    } else {
      const validNext =
        nextSlotType && nextSlotType.trim().toLowerCase() !== "unassigned" && categories.includes(nextSlotType)
          ? nextSlotType
          : (categories[0] ?? "");
      setPickedCategory(validNext);
    }
    setPickedRoomId("");
  }, [open, mode, changingRoom?.room_type, nextSlotType, categories.join("|")]);

  // Room counter (current / required) for header.
  const totalAssigned = useMemo(() => {
    const co = booking?.check_out as string | undefined;
    return countActiveAssignmentsInWindow(assignments, availabilityStart, co);
  }, [assignments, booking?.check_out, availabilityStart]);
  const slotNumber = mode === "change"
    ? null
    : Math.min(required, totalAssigned + 1);

  // Filter rooms by selected category, exclude already-assigned/blocked/occupied/the-one-being-changed.
  const eligibleRooms = useMemo(() => {
    // UAT-047 final: only *currently-active* assignments (segments overlapping
    // the booking window) block re-selection. Historical segments closed by a
    // prior room-change are already released and must not gate future picks —
    // otherwise moving 105→201→105 hides 105 from the dropdown.
    const ci = availabilityStart || (targetItem?.check_in as string | undefined) || (booking?.check_in as string | undefined);
    const co = effectiveCheckOut || (booking?.check_out as string | undefined);
    return computeEligibleRooms({
      rooms: rooms as any[],
      pickedCategory,
      assignments: assignments.filter((a) => !a.ended_reason),
      sessionAssignedRoomIds,
      availabilityStart: ci,
      checkOut: co,
      mode,
      changingAssignmentId: changingAssignment?.id ?? null,
      changingAssignmentRoomId: changingAssignment?.room_id ?? null,
      blocks: blocks as any,
      occupiedRoomIds,
      isBlocked: isRoomBlockedInRange as any,
    });
  }, [rooms, pickedCategory, assignments, sessionAssignedRoomIds, booking, targetItem, effectiveCheckOut, blocks, occupiedRoomIds, mode, changingAssignment, availabilityStart]);

  // ---------- Mutations ----------
  const invalidate = async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["booking", bookingId] }),
      qc.invalidateQueries({ queryKey: ["booking-items", bookingId] }),
      qc.invalidateQueries({ queryKey: ["booking-items-all"] }),
      qc.invalidateQueries({ queryKey: ["booking-room-assignments", bookingId] }),
      qc.invalidateQueries({ queryKey: ["booking-room-assignments-all"] }),
      qc.invalidateQueries({ queryKey: ["rooms-occupied"] }),
      qc.invalidateQueries({ queryKey: ["bookings"] }),
      qc.invalidateQueries({ queryKey: ["booking-activities", bookingId] }),
    ]);
  };

  const doAssign = useMutation({
    mutationFn: async (rebalance: boolean) => {
      if (!pickedRoomId) throw new Error("Pick a room");
      const newRoom = (rooms as any[]).find((r) => r.id === pickedRoomId);

      // If booking had no line items (e.g. legacy or failed import), insert the backing item now.
      let fallbackCreatedItemId: string | null = null;
      if (items.length === 0 && booking) {
        const nights = Math.max(
          1,
          Math.round((new Date(booking.check_out).getTime() - new Date(booking.check_in).getTime()) / 86400000),
        );
        const rate = Math.round((booking.subtotal ?? booking.amount ?? 0) / nights) || 0;
        const rawType = (newRoom?.room_type ?? "").trim();
        const itemRoomType = rawType ? (/room$/i.test(rawType) ? rawType : `${rawType} Room`) : "Oak Room";
        const { data: createdItem, error: createItemErr } = await supabase
          .from("booking_items" as any)
          .insert({
            booking_id: bookingId,
            position: 0,
            room_type: itemRoomType,
            rooms: 1,
            adults: booking.adults ?? 2,
            children: booking.children ?? 0,
            check_in: booking.check_in,
            check_out: booking.check_out,
            rate,
            subtotal: rate * nights,
            property_id: bookingPropertyId ?? "hotel-excella",
            notes: "Auto-created on room assignment",
          } as any)
          .select("id")
          .single();
        if (createItemErr) throw createItemErr;
        fallbackCreatedItemId = (createdItem as any)?.id ?? null;
      }

      // Build the post-change mix (what booking_items should look like) if rebalancing.
      if (rebalance && items.length > 0) {
        const newCat = canon(newRoom.room_type);
        const futureAssignedMix: Record<string, number> = { ...assignedMix };
        if (mode === "change" && changingRoom) {
          const oldCat = canon(changingRoom.room_type);
          futureAssignedMix[oldCat] = Math.max(0, (futureAssignedMix[oldCat] ?? 0) - 1);
          if (futureAssignedMix[oldCat] === 0) delete futureAssignedMix[oldCat];
        }
        futureAssignedMix[newCat] = (futureAssignedMix[newCat] ?? 0) + 1;

        // For not-yet-assigned slots, keep the original required types so totals add up.
        const desiredMix: Record<string, number> = {};
        for (const [t, n] of Object.entries(futureAssignedMix)) desiredMix[t] = n;
        const remainingAfter = Math.max(0, required - (totalAssigned + (mode === "change" ? 0 : 1)));
        if (remainingAfter > 0) {
          const leftoverRequired: Record<string, number> = { ...requiredMix };
          for (const [t, n] of Object.entries(desiredMix)) {
            leftoverRequired[t] = Math.max(0, (leftoverRequired[t] ?? 0) - n);
          }
          for (const [t, n] of Object.entries(leftoverRequired)) {
            if (n > 0) desiredMix[t] = (desiredMix[t] ?? 0) + n;
          }
        }
        await rebalanceBookingItemTypes(bookingId, desiredMix, items as any);
        const oldStr = Object.entries(requiredMix).map(([t, n]) => `${t} × ${n}`).join(", ");
        const newStr = Object.entries(desiredMix).map(([t, n]) => `${t} × ${n}`).join(", ");
        await logBookingActivity({
          booking_id: bookingId,
          action: "room_changed",
          from_status: booking?.status ?? null,
          to_status: booking?.status ?? null,
          notes: `Room Category Changed · ${oldStr} → ${newStr}`,
        });
      }

      // Perform the assignment (and split the old one for change mode).
      if (mode === "change" && changingAssignment) {
        if (targetItemId && !changingAssignment.item_id) {
          await supabase
            .from("booking_room_assignments" as any)
            .update({ item_id: targetItemId } as any)
            .eq("id", changingAssignment.id);
        }
        // Milestone 0: route every room move through the canonical item API
        // when a target item is resolvable; otherwise fall back to the shared
        // splitAssignment path. Both land on `split_room_assignment` RPC so
        // history preservation and HK fanout are identical.
        const effectiveItemId = targetItemId ?? changingAssignment.item_id ?? null;
        if (effectiveItemId) {
          const { moveBookingItemRoom } = await import("@/lib/booking-item-operations-api");
          await moveBookingItemRoom({ itemId: effectiveItemId, newRoomId: pickedRoomId });
        } else {
          await splitAssignment(bookingId, changingAssignment.id, pickedRoomId, null);
        }
        await logBookingActivity({
          booking_id: bookingId,
          action: "room_changed",
          from_status: booking?.status ?? null,
          to_status: booking?.status ?? null,
          notes: `Room Changed: ${changingRoom?.room_number ?? "?"} → ${newRoom?.room_number ?? "?"} (segment split)`,
        });
        return { roomId: pickedRoomId, itemId: effectiveItemId };
      } else {
        const resolvedItemId = resolveAssignmentTargetItemId({
          fallbackCreatedItemId,
          targetItemId,
          activeItems: activeItems as any[],
          assignments,
          preferredCategory: canon(newRoom?.room_type) || pickedCategory,
          canonicalize: canon,
          sessionAssignedItemIds,
        });
        const resolvedItem = resolvedItemId
          ? (activeItems as any[]).find((it) => it.id === resolvedItemId) ?? targetItem
          : targetItem;
        await addAssignment(bookingId, pickedRoomId, {
          item_id: resolvedItemId,
          start_date: resolvedItem?.check_in ?? undefined,
          end_date: resolvedItem?.check_out ?? undefined,
        });
        await logBookingActivity({
          booking_id: bookingId,
          action: "room_assigned",
          from_status: booking?.status ?? null,
          to_status: booking?.status ?? null,
          notes: `Room Assigned: ${newRoom?.room_number ?? "?"}`,
        });
        return { roomId: pickedRoomId, itemId: resolvedItemId };
      }

    },
    onSuccess: async (result) => {
      setConfirmCategoryChange(false);
      setPickedRoomId("");

      if (result?.roomId && mode !== "change") {
        setSessionAssignedRoomIds((prev) => {
          const next = new Set(prev);
          next.add(result.roomId);
          return next;
        });
      }
      if (result?.itemId && mode !== "change") {
        setSessionAssignedItemIds((prev) => {
          const next = new Set(prev);
          next.add(result.itemId!);
          return next;
        });
      }

      if (mode === "change") {
        await invalidate();
        toast.success("Room changed");
        onClose();
        return;
      }
      if (mode === "assign-one") {
        await invalidate();
        toast.success("Room assigned");
        onClose();
        return;
      }

      // checkin-flow: fetch latest assignments + items directly, push into React
      // Query cache synchronously, and await invalidations so Room 2/3 never see
      // stale room availability or collide with Room 1.
      const [latestAssignments, latestItems] = await Promise.all([
        listAssignments(bookingId),
        listBookingItems(bookingId),
      ]);
      qc.setQueryData(["booking-room-assignments", bookingId], latestAssignments);
      qc.setQueryData(["booking-items", bookingId], latestItems);
      await invalidate();

      const co = booking?.check_out as string | undefined;
      const { isComplete, latestCount, latestRequired } = evaluateCheckInFlowCompletion({
        targetItemId,
        assignedItemId: result?.itemId ?? null,
        latestAssignments,
        latestItems: latestItems as any[],
        availabilityStart,
        checkOut: co,
        fallbackRequired: required,
      });

      if (isComplete) {
        toast.success(targetItemId ? "Room assigned" : "All rooms assigned");
        // Prefer onAllAssigned directly when provided so controllers like
        // useCheckInController don't reset docsForced/bookingId before commit().
        if (onAllAssigned) {
          onAllAssigned();
        } else {
          onClose();
        }
      } else {
        toast.success(`Room assigned (${latestCount} / ${latestRequired})`);
        // Dialog stays open; next slot type and eligibleRooms are recomputed
        // immediately from the synchronized cache + sessionAssignedRoomIds.
      }
    },
    onError: (e: any) => {
      setConfirmCategoryChange(false);
      toast.error(e?.message ?? "Could not assign room");
    },
  });

  // Detect whether confirming would change categories.
  const wouldChangeCategories = useMemo(() => {
    if (!pickedRoomId) return false;
    const newRoom = (rooms as any[]).find((r) => r.id === pickedRoomId);
    if (!newRoom) return false;
    const newCat = canon(newRoom.room_type);
    if (mode === "change") {
      return !!changingRoom && newCat !== canon(changingRoom.room_type);
    }
    const have = assignedMix[newCat] ?? 0;
    const need = requiredMix[newCat] ?? 0;
    return have >= need;
  }, [pickedRoomId, rooms, mode, changingRoom, assignedMix, requiredMix, canon]);

  const handleConfirm = () => {
    if (!pickedRoomId) return;
    if (wouldChangeCategories) {
      setConfirmCategoryChange(true);
      return;
    }
    doAssign.mutate(false);
  };

  // Computed strings for the category-change confirm dialog.
  const proposedMixStr = useMemo(() => {
    if (!pickedRoomId) return "";
    const newRoom = (rooms as any[]).find((r) => r.id === pickedRoomId);
    if (!newRoom) return "";
    const newCat = canon(newRoom.room_type);
    const future: Record<string, number> = { ...assignedMix };
    if (mode === "change" && changingRoom) {
      const oldCat = canon(changingRoom.room_type);
      future[oldCat] = Math.max(0, (future[oldCat] ?? 0) - 1);
      if (future[oldCat] === 0) delete future[oldCat];
    }
    future[newCat] = (future[newCat] ?? 0) + 1;
    return Object.entries(future).map(([t, n]) => `${t} × ${n}`).join(", ");
  }, [pickedRoomId, rooms, assignedMix, mode, changingRoom, canon]);
  const originalMixStr = Object.entries(requiredMix).map(([t, n]) => `${t} × ${n}`).join(", ");

  // Title
  const title = mode === "change"
    ? "Change Room"
    : mode === "assign-one" || (mode === "checkin-flow" && !!targetItemId)
      ? "Assign Room"
      : `Assign Room ${slotNumber} of ${required}`;

  return (
    <>
      <AlertDialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              <DoorOpen className="h-4 w-4 text-gold" /> {title}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {mode === "change" && changingRoom ? (
                <>Swap Room <span className="font-medium">{changingRoom.room_number}</span> ({changingRoom.room_type}) for another room.</>
              ) : mode === "checkin-flow" && targetItemId ? (
                <>Pick a Room Category and a specific Room. Check-In will proceed automatically once assigned.</>
              ) : mode === "checkin-flow" ? (
                <>Pick a Room Category and a specific Room. Once all {required} rooms are assigned, Check-In will proceed automatically.</>
              ) : (
                <>Pick a Room Category and a specific Room.</>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>

          <div className="px-1 space-y-3">
            {/* Room Category dropdown */}
            <div>
              <label className="block text-[11px] uppercase tracking-wider text-muted-foreground mb-1">Room Category</label>
              <select
                value={pickedCategory}
                onChange={(e) => { setPickedCategory(e.target.value); setPickedRoomId(""); }}
                className="w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm"
              >
                <option value="">Select category…</option>
                {categories.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>

            {/* Room dropdown */}
            <div>
              <label className="block text-[11px] uppercase tracking-wider text-muted-foreground mb-1">Room</label>
              <select
                value={pickedRoomId}
                onChange={(e) => setPickedRoomId(e.target.value)}
                disabled={!pickedCategory}
                className="w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm disabled:opacity-50"
              >
                <option value="">{pickedCategory ? "Select a room…" : "Pick a category first"}</option>
                {eligibleRooms.map((r: any) => (
                  <option key={r.id} value={r.id}>
                    {r.room_number}
                  </option>
                ))}
              </select>
              {pickedCategory && eligibleRooms.length === 0 && (
                <p className="text-[10px] text-warning mt-1">
                  No available {pickedCategory} rooms for these dates. Try another category.
                </p>
              )}
              <p className="text-[10px] text-muted-foreground mt-1">
                Showing only available {pickedCategory || "category"} rooms — occupied, blocked and already-assigned rooms are hidden.
              </p>
            </div>

            {mode === "checkin-flow" && (
              <div className="rounded-md bg-secondary/40 border border-border px-3 py-2 text-[11px] text-muted-foreground">
                Progress: {totalAssigned} / {required} assigned. Required mix: {originalMixStr || "—"}
              </div>
            )}
          </div>

          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={!pickedRoomId || doAssign.isPending}
              onClick={(e) => { e.preventDefault(); handleConfirm(); }}
            >
              {doAssign.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" />}
              {mode === "change" ? "Change" : "Save"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Category change confirmation */}
      <AlertDialog open={confirmCategoryChange} onOpenChange={(o) => { if (!o && !doAssign.isPending) setConfirmCategoryChange(false); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-warning" /> Room Category Change
            </AlertDialogTitle>
            <AlertDialogDescription className="space-y-2">
              <div>
                Booking currently has: <span className="font-medium text-foreground">{originalMixStr || "—"}</span>
              </div>
              <div>
                You are assigning to: <span className="font-medium text-foreground">{proposedMixStr || "—"}</span>
              </div>
              <div className="pt-1">Do you want to update the booking room categories? Pricing, rates, taxes and existing charges will NOT be changed.</div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={doAssign.isPending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={doAssign.isPending}
              onClick={(e) => { e.preventDefault(); doAssign.mutate(true); }}
            >
              {doAssign.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" />}
              Proceed
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
