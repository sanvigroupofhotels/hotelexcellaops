import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Loader2, Zap, LayoutList, LayoutGrid, CheckCircle2, AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { cn, toLocalYMD } from "@/lib/utils";
import { listRooms, listOccupiedRoomIds } from "@/lib/rooms-api";
import { listActiveBlocks, isRoomBlockedInRange } from "@/lib/blocks-api";
import { listBookingItems } from "@/lib/booking-items-api";
import { listAssignments, normalizeRoomType } from "@/lib/booking-room-assignments-api";
import {
  bulkCheckIn,
  bulkSaveMatrixAssignments,
  type BulkResult,
} from "@/lib/booking-item-bulk";
import { logBookingActivity } from "@/lib/booking-activities-api";

const EMPTY_ARRAY: any[] = [];
const EMPTY_SET: ReadonlySet<string> = new Set();

export function mergeBulkCheckInDrafts<TDraft extends {
  itemId: string;
  roomId: string;
  occupantName: string;
  phone: string;
  notes: string;
}>(
  prev: Record<string, TDraft>,
  operationalItems: any[],
  assignments: any[],
  defaultGuest: string,
  availabilityStart: string,
  checkOut?: string | null,
): Record<string, TDraft> {
  const next: Record<string, TDraft> = {};
  let hasChange = false;
  for (const it of operationalItems) {
    const existing = prev[it.id];
    if (existing) {
      next[it.id] = existing;
      continue;
    }
    hasChange = true;
    const linkedAssignment = assignments.find(
      (a) =>
        a.item_id === it.id &&
        (!availabilityStart || !checkOut || (a.start_date < checkOut && availabilityStart < a.end_date)),
    );
    next[it.id] = {
      itemId: it.id,
      roomId: it.assigned_room_id ?? linkedAssignment?.room_id ?? "",
      occupantName: (it.primary_occupant_name ?? "").trim() || defaultGuest,
      phone: (it.primary_phone ?? "").trim(),
      notes: (it.operational_notes ?? "").trim(),
    } as TDraft;
  }
  if (!hasChange && Object.keys(prev).length === operationalItems.length) {
    return prev;
  }
  return next;
}

export interface BulkCheckInDialogProps {
  bookingId: string;
  open: boolean;
  onClose: () => void;
  /** Carry forward Force Check-In document bypass when set by useCheckInController. */
  allowDocsOverride?: boolean;
  /** Called after all rooms are saved / checked in cleanly. */
  onCompleted?: () => void;
  /** Discreet fallback back to the classic 1-by-1 RoomAssignmentDialog. */
  onSwitchToSingleMode?: () => void;
}

interface RowDraft {
  itemId: string;
  roomId: string;
  occupantName: string;
  phone: string;
  notes: string;
}

type MatrixTab = "matrix" | "quick";

function isOperationalItem(it: any): boolean {
  const st = String(it?.item_status ?? "Confirmed");
  return st === "Confirmed" || st === "Checked-In";
}

function sortRoomsNumeric(rooms: any[]): any[] {
  return rooms
    .slice()
    .sort((a, b) =>
      String(a.room_number ?? "").localeCompare(String(b.room_number ?? ""), undefined, {
        numeric: true,
      }),
    );
}

/**
 * High-density Bulk Room Assignment & Check-In Dialog for multi-room and group
 * bookings (2+ rooms). Supports:
 *   - Detailed Rooming Matrix (default spreadsheet-style tab)
 *   - Auto-Fill Review (compact category card/pill tab)
 *   - 1-click Auto-Assign Available Rooms
 *   - Partial batch check-in via row checkboxes
 *   - Save Assignments Only (without marking Checked-In yet)
 */
export function BulkCheckInDialog({
  bookingId,
  open,
  onClose,
  allowDocsOverride = false,
  onCompleted,
  onSwitchToSingleMode,
}: BulkCheckInDialogProps) {
  const qc = useQueryClient();
  const [tab, setTab] = useState<MatrixTab>("matrix");
  const [drafts, setDrafts] = useState<Record<string, RowDraft>>({});
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [saving, setSaving] = useState<"idle" | "save" | "checkin">("idle");
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});

  const { data: booking } = useQuery({
    queryKey: ["booking", bookingId],
    queryFn: async () => {
      const { data } = await supabase
        .from("bookings" as any)
        .select("*")
        .eq("id", bookingId)
        .maybeSingle();
      return data as any;
    },
    enabled: open,
  });

  const { data: items = EMPTY_ARRAY, isLoading: itemsLoading } = useQuery({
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

  const availabilityStart = useMemo(() => {
    const ci = booking?.check_in as string | undefined;
    if (!ci) return "";
    if (booking?.status === "Checked-In" && businessDate && businessDate > ci) {
      return businessDate;
    }
    return ci;
  }, [booking?.check_in, booking?.status, businessDate]);

  const { data: occupiedRoomIds = EMPTY_SET } = useQuery({
    queryKey: ["rooms-occupied", availabilityStart, booking?.check_out, bookingId],
    queryFn: () => listOccupiedRoomIds(availabilityStart, booking!.check_out, bookingId),
    enabled: open && !!(availabilityStart && booking?.check_out),
  });

  const operationalItems = useMemo(
    () =>
      (items as any[])
        .filter(isOperationalItem)
        .slice()
        .sort((a, b) => Number(a.position ?? 0) - Number(b.position ?? 0)),
    [items],
  );

  // Initialize drafts + pre-select all non-checked-in operational items when dialog opens.
  useEffect(() => {
    if (!open || operationalItems.length === 0) return;
    const defaultGuest = String(booking?.guest_name ?? "").trim();
    setDrafts((prev) =>
      mergeBulkCheckInDrafts(
        prev,
        operationalItems,
        assignments as any[],
        defaultGuest,
        availabilityStart,
        booking?.check_out,
      ),
    );
    setSelectedIds((prev) => {
      if (prev.size > 0) return prev;
      const pending = operationalItems.filter((it) => it.item_status !== "Checked-In");
      return new Set((pending.length > 0 ? pending : operationalItems).map((it) => it.id));
    });
  }, [open, operationalItems, assignments, booking?.guest_name, booking?.check_out, availabilityStart]);

  useEffect(() => {
    if (!open) {
      setDrafts({});
      setSelectedIds(new Set());
      setRowErrors({});
      setSaving("idle");
      setTab("matrix");
    }
  }, [open, bookingId]);

  const sortedRooms = useMemo(() => sortRoomsNumeric(rooms as any[]), [rooms]);

  const pickedRoomsByOtherRows = (currentItemId: string) => {
    const used = new Set<string>();
    for (const [id, d] of Object.entries(drafts)) {
      if (id !== currentItemId && d.roomId) used.add(d.roomId);
    }
    return used;
  };

  const roomsForCategory = (roomType?: string | null) => {
    const key = normalizeRoomType(roomType);
    const matching = sortedRooms.filter((r) => normalizeRoomType(r.room_type) === key);
    return matching.length > 0 ? matching : sortedRooms;
  };

  const isRoomUnavailable = (roomId: string, itemId: string, currentAssignedRoomId?: string | null) => {
    if (roomId === currentAssignedRoomId) return false;
    if (availabilityStart && booking?.check_out) {
      if (occupiedRoomIds.has(roomId)) return true;
      if (isRoomBlockedInRange(blocks as any, roomId, availabilityStart, booking.check_out)) {
        return true;
      }
    }
    if (pickedRoomsByOtherRows(itemId).has(roomId)) return true;
    return false;
  };

  const handleAutoAssign = () => {
    const used = new Set<string>();
    for (const it of operationalItems) {
      const rId = drafts[it.id]?.roomId || it.assigned_room_id;
      if (rId) used.add(rId);
    }

    let filled = 0;
    const nextDrafts: Record<string, RowDraft> = { ...drafts };
    for (const it of operationalItems) {
      const current = nextDrafts[it.id] ?? {
        itemId: it.id,
        roomId: "",
        occupantName: (it.primary_occupant_name ?? "").trim() || String(booking?.guest_name ?? "").trim(),
        phone: (it.primary_phone ?? "").trim(),
        notes: (it.operational_notes ?? "").trim(),
      };
      if (current.roomId) continue;

      const candidates = roomsForCategory(it.room_type);
      const pick = candidates.find((r) => {
        if (used.has(r.id)) return false;
        if (availabilityStart && booking?.check_out) {
          if (occupiedRoomIds.has(r.id)) return false;
          if (isRoomBlockedInRange(blocks as any, r.id, availabilityStart, booking.check_out)) {
            return false;
          }
        }
        return true;
      });
      if (pick) {
        used.add(pick.id);
        nextDrafts[it.id] = { ...current, roomId: pick.id };
        filled++;
      }
    }

    setDrafts(nextDrafts);
    if (filled > 0) {
      toast.success(`Auto-assigned ${filled} room${filled === 1 ? "" : "s"}`);
    } else {
      toast.info("No additional unassigned rooms needed auto-fill (or none available).");
    }
  };

  const updateDraft = (itemId: string, patch: Partial<RowDraft>) => {
    setDrafts((prev) => {
      const base: RowDraft = prev[itemId] ?? {
        itemId,
        roomId: "",
        occupantName: "",
        phone: "",
        notes: "",
      };
      return {
        ...prev,
        [itemId]: {
          ...base,
          ...patch,
        },
      };
    });
    setRowErrors((prev) => {
      if (!prev[itemId]) return prev;
      const next = { ...prev };
      delete next[itemId];
      return next;
    });
  };

  const selectableItems = operationalItems.filter((it) => it.item_status !== "Checked-In");
  const allSelected =
    selectableItems.length > 0 && selectableItems.every((it) => selectedIds.has(it.id));

  const toggleSelectAll = () => {
    if (allSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(selectableItems.map((it) => it.id)));
    }
  };

  const toggleRow = (itemId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });
  };

  const invalidateAll = async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["booking", bookingId] }),
      qc.invalidateQueries({ queryKey: ["booking-items", bookingId] }),
      qc.invalidateQueries({ queryKey: ["booking-items-all"] }),
      qc.invalidateQueries({ queryKey: ["booking-room-assignments", bookingId] }),
      qc.invalidateQueries({ queryKey: ["booking-room-assignments-all"] }),
      qc.invalidateQueries({ queryKey: ["rooms-occupied"] }),
      qc.invalidateQueries({ queryKey: ["house-view"] }),
      qc.invalidateQueries({ queryKey: ["bookings"] }),
      qc.invalidateQueries({ queryKey: ["booking-item-activities", bookingId] }),
      qc.invalidateQueries({ queryKey: ["booking-activities", bookingId] }),
    ]);
  };

  const reportBulkResult = (label: string, res: BulkResult) => {
    const errMap: Record<string, string> = {};
    for (const f of res.failed) errMap[f.itemId] = f.error;
    setRowErrors(errMap);

    if (res.failed.length === 0) {
      toast.success(`${label}: ${res.succeeded.length} room${res.succeeded.length === 1 ? "" : "s"} completed`);
    } else if (res.succeeded.length > 0) {
      toast.warning(
        `${label}: ${res.succeeded.length} succeeded, ${res.failed.length} failed (see highlighted rows)`,
      );
    } else {
      toast.error(`${label} failed for all ${res.failed.length} room(s)`);
    }
  };

  const handleSaveOnly = async () => {
    if (!booking) return;
    setSaving("save");
    try {
      const entries = operationalItems
        .map((it) => {
          const d = drafts[it.id];
          if (!d) return null;
          return {
            itemId: it.id,
            roomId: d.roomId,
            occupantName: d.occupantName,
            phone: d.phone,
            notes: d.notes,
            checkIn: it.check_in ?? booking.check_in,
            checkOut: it.check_out ?? booking.check_out,
          };
        })
        .filter(Boolean) as any[];

      const res = await bulkSaveMatrixAssignments({
        bookingId,
        entries,
        check_in: booking.check_in,
        check_out: booking.check_out,
        items: operationalItems,
      });

      if (res.succeeded.length > 0) {
        await logBookingActivity({
          booking_id: bookingId,
          action: "room_assigned",
          from_status: booking.status ?? null,
          to_status: booking.status ?? null,
          notes: `Bulk Room Matrix saved (${res.succeeded.length} room${res.succeeded.length === 1 ? "" : "s"})`,
        });
      }

      await invalidateAll();
      reportBulkResult("Assignments Saved", res);
      if (res.failed.length === 0) {
        onClose();
      }
    } catch (e: any) {
      toast.error(e?.message ?? "Could not save room assignments");
    } finally {
      setSaving("idle");
    }
  };

  const handleBulkCheckIn = async () => {
    if (!booking) return;
    const chosenItems = operationalItems.filter(
      (it) => selectedIds.has(it.id) && it.item_status !== "Checked-In",
    );
    if (chosenItems.length === 0) {
      toast.info("Select at least one room to check in.");
      return;
    }

    const missingRoom = chosenItems.filter((it) => !drafts[it.id]?.roomId && !it.assigned_room_id);
    if (missingRoom.length > 0) {
      const errMap: Record<string, string> = {};
      for (const it of missingRoom) errMap[it.id] = "Assign a room before check-in";
      setRowErrors(errMap);
      toast.error(`Assign rooms for ${missingRoom.length} selected row(s) first (or click Auto-Assign).`);
      return;
    }

    setSaving("checkin");
    try {
      // Step 1: persist room assignments + occupant metadata for selected items.
      const entries = chosenItems.map((it) => {
        const d = drafts[it.id];
        return {
          itemId: it.id,
          roomId: d?.roomId || it.assigned_room_id,
          occupantName: d?.occupantName,
          phone: d?.phone,
          notes: d?.notes,
          checkIn: it.check_in ?? booking.check_in,
          checkOut: it.check_out ?? booking.check_out,
        };
      });

      const assignRes = await bulkSaveMatrixAssignments({
        bookingId,
        entries,
        check_in: booking.check_in,
        check_out: booking.check_out,
        items: chosenItems,
      });

      // Step 2: check in only items whose assignment succeeded.
      const readyToCheckIn = chosenItems.filter((it) => assignRes.succeeded.includes(it.id));
      const checkInRes = await bulkCheckIn(readyToCheckIn, {
        allowOverride: allowDocsOverride,
      });

      const combined: BulkResult = {
        succeeded: checkInRes.succeeded,
        failed: [...assignRes.failed, ...checkInRes.failed],
      };

      if (combined.succeeded.length > 0) {
        await logBookingActivity({
          booking_id: bookingId,
          action: "check_in",
          from_status: booking.status ?? null,
          to_status: "Checked-In",
          notes: `Bulk Check-In (${combined.succeeded.length} room${combined.succeeded.length === 1 ? "" : "s"})${allowDocsOverride ? " · Documents bypassed" : ""}`,
        });
      }

      await invalidateAll();
      reportBulkResult("Bulk Check-In", combined);

      if (combined.failed.length === 0) {
        onCompleted?.();
        onClose();
      }
    } catch (e: any) {
      toast.error(e?.message ?? "Bulk check-in failed");
    } finally {
      setSaving("idle");
    }
  };

  const assignedCount = operationalItems.filter(
    (it) => Boolean(drafts[it.id]?.roomId || it.assigned_room_id),
  ).length;
  const checkedInCount = operationalItems.filter((it) => it.item_status === "Checked-In").length;
  const selectedPendingCount = operationalItems.filter(
    (it) => selectedIds.has(it.id) && it.item_status !== "Checked-In",
  ).length;
  const isAllPendingSelected =
    selectableItems.length > 0 && selectedPendingCount === selectableItems.length;

  const groupedByCategory = useMemo(() => {
    const map = new Map<string, any[]>();
    for (const it of operationalItems) {
      const cat = String(it.room_type || "Room").trim();
      map.set(cat, [...(map.get(cat) ?? []), it]);
    }
    return Array.from(map.entries());
  }, [operationalItems]);

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && saving === "idle") onClose(); }}>
      <DialogContent className="max-w-5xl w-[96vw] max-h-[90vh] flex flex-col p-0 overflow-hidden bg-card border-border">
        {/* Header & Stats */}
        <DialogHeader className="px-5 pt-5 pb-3 border-b border-border/70 space-y-2 shrink-0">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <DialogTitle className="font-display text-xl flex items-center gap-2">
                <Zap className="h-5 w-5 text-amber-500" />
                Bulk Room Assignment &amp; Check-In
              </DialogTitle>
              <DialogDescription className="text-xs mt-1">
                <span className="font-mono text-foreground">{booking?.booking_reference ?? "—"}</span>
                {" · "}
                <span className="text-foreground font-medium">{booking?.guest_name ?? "Guest"}</span>
                {booking?.check_in && booking?.check_out && (
                  <>
                    {" · "}
                    <span>{booking.check_in} → {booking.check_out}</span>
                  </>
                )}
              </DialogDescription>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full border border-border bg-background px-2.5 py-1 text-[11px] font-medium">
                {operationalItems.length} Rooms
              </span>
              <span className="rounded-full border border-gold/40 bg-gold-soft px-2.5 py-1 text-[11px] font-medium text-gold">
                {assignedCount}/{operationalItems.length} Assigned
              </span>
              <span className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-400">
                {checkedInCount} Checked-In
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            {/* Tab Switcher */}
            <div className="inline-flex rounded-lg border border-border bg-background p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setTab("matrix")}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 transition",
                  tab === "matrix"
                    ? "bg-gold-soft text-gold font-medium"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <LayoutList className="h-3.5 w-3.5" />
                Detailed Rooming Matrix
              </button>
              <button
                type="button"
                onClick={() => setTab("quick")}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 transition",
                  tab === "quick"
                    ? "bg-gold-soft text-gold font-medium"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <LayoutGrid className="h-3.5 w-3.5" />
                Auto-Fill Review
              </button>
            </div>

            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={saving !== "idle" || sortedRooms.length === 0}
              onClick={handleAutoAssign}
              className="border-amber-500/40 text-amber-400 hover:bg-amber-500/10 text-xs"
            >
              <Zap className="h-3.5 w-3.5 mr-1.5 text-amber-500" />
              Auto-Assign Available Rooms
            </Button>
          </div>
        </DialogHeader>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 min-h-[260px]">
          {itemsLoading ? (
            <div className="py-12 flex items-center justify-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin text-gold" />
              Loading rooms…
            </div>
          ) : tab === "matrix" ? (
            <div className="overflow-x-auto rounded-xl border border-border">
              <table className="w-full text-xs">
                <thead className="bg-muted/40 text-[11px] uppercase tracking-wider text-muted-foreground">
                  <tr>
                    <th className="p-2.5 w-9 text-center">
                      <input
                        type="checkbox"
                        checked={allSelected}
                        onChange={toggleSelectAll}
                        aria-label="Select all rooms"
                        className="accent-gold h-3.5 w-3.5 cursor-pointer"
                      />
                    </th>
                    <th className="p-2.5 text-left whitespace-nowrap">Slot</th>
                    <th className="p-2.5 text-left whitespace-nowrap">Category</th>
                    <th className="p-2.5 text-left min-w-[155px]">Assigned Room</th>
                    <th className="p-2.5 text-left min-w-[165px]">Primary Occupant</th>
                    <th className="p-2.5 text-left min-w-[130px]">Phone</th>
                    <th className="p-2.5 text-left min-w-[165px]">Notes / Special Requests</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {operationalItems.map((it, idx) => {
                    const checkedIn = it.item_status === "Checked-In";
                    const d = drafts[it.id] ?? {
                      itemId: it.id,
                      roomId: it.assigned_room_id ?? "",
                      occupantName: (it.primary_occupant_name ?? "").trim(),
                      phone: (it.primary_phone ?? "").trim(),
                      notes: (it.operational_notes ?? "").trim(),
                    };
                    const candidates = roomsForCategory(it.room_type);
                    const err = rowErrors[it.id];
                    return (
                      <tr
                        key={it.id}
                        className={cn(
                          checkedIn ? "bg-emerald-500/5 opacity-80" : "hover:bg-muted/20",
                          err && "bg-rose-500/10",
                        )}
                      >
                        <td className="p-2.5 text-center">
                          {checkedIn ? (
                            <span title="Already Checked-In" className="inline-flex">
                              <CheckCircle2 className="h-4 w-4 text-emerald-400 mx-auto" />
                            </span>
                          ) : (
                            <input
                              type="checkbox"
                              checked={selectedIds.has(it.id)}
                              onChange={() => toggleRow(it.id)}
                              aria-label={`Select Room ${idx + 1}`}
                              className="accent-gold h-3.5 w-3.5 cursor-pointer"
                            />
                          )}
                        </td>
                        <td className="p-2.5 font-medium whitespace-nowrap">
                          Room #{idx + 1}
                          {checkedIn && (
                            <span className="block text-[10px] text-emerald-400 font-normal">Checked-In</span>
                          )}
                        </td>
                        <td className="p-2.5 whitespace-nowrap">
                          <span className="inline-flex rounded-md border border-border bg-background px-2 py-0.5 text-[11px]">
                            {it.room_type}
                          </span>
                        </td>
                        <td className="p-2.5">
                          <select
                            disabled={checkedIn || saving !== "idle"}
                            value={d.roomId}
                            onChange={(e) => updateDraft(it.id, { roomId: e.target.value })}
                            className="w-full rounded-md border border-border bg-input/60 px-2 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-gold/50 disabled:opacity-60"
                          >
                            <option value="">— Select Room —</option>
                            {candidates.map((r) => {
                              const disabled = isRoomUnavailable(r.id, it.id, it.assigned_room_id);
                              return (
                                <option key={r.id} value={r.id} disabled={disabled}>
                                  Room {r.room_number}
                                  {r.room_type ? ` (${r.room_type})` : ""}
                                  {disabled ? " · Occupied/Used" : ""}
                                </option>
                              );
                            })}
                          </select>
                          {err && (
                            <div className="mt-1 flex items-center gap-1 text-[10px] text-rose-400">
                              <AlertTriangle className="h-3 w-3 shrink-0" />
                              <span>{err}</span>
                            </div>
                          )}
                        </td>
                        <td className="p-2.5">
                          <input
                            type="text"
                            disabled={saving !== "idle"}
                            value={d.occupantName}
                            onChange={(e) => updateDraft(it.id, { occupantName: e.target.value })}
                            placeholder="Guest name"
                            className="w-full rounded-md border border-border bg-input/60 px-2 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-gold/50"
                          />
                        </td>
                        <td className="p-2.5">
                          <input
                            type="tel"
                            disabled={saving !== "idle"}
                            value={d.phone}
                            onChange={(e) => updateDraft(it.id, { phone: e.target.value })}
                            placeholder="Optional mobile"
                            className="w-full rounded-md border border-border bg-input/60 px-2 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-gold/50"
                          />
                        </td>
                        <td className="p-2.5">
                          <input
                            type="text"
                            disabled={saving !== "idle"}
                            value={d.notes}
                            onChange={(e) => updateDraft(it.id, { notes: e.target.value })}
                            placeholder="Early arrival, extra bed…"
                            className="w-full rounded-md border border-border bg-input/60 px-2 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-gold/50"
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="space-y-4">
              {groupedByCategory.map(([cat, catItems]) => (
                <div key={cat} className="space-y-2">
                  <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center justify-between border-b border-border/60 pb-1">
                    <span>{cat}</span>
                    <span>{catItems.length} room{catItems.length === 1 ? "" : "s"}</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                    {catItems.map((it) => {
                      const idx = operationalItems.findIndex((x) => x.id === it.id);
                      const checkedIn = it.item_status === "Checked-In";
                      const d = drafts[it.id] ?? { itemId: it.id, roomId: it.assigned_room_id ?? "", occupantName: "", phone: "", notes: "" };
                      const candidates = roomsForCategory(it.room_type);
                      return (
                        <div
                          key={it.id}
                          className={cn(
                            "rounded-lg border p-3 space-y-2 text-xs",
                            checkedIn
                              ? "border-emerald-500/40 bg-emerald-500/5"
                              : selectedIds.has(it.id)
                                ? "border-gold/50 bg-gold-soft/30"
                                : "border-border bg-background",
                          )}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <label className="inline-flex items-center gap-2 font-medium cursor-pointer">
                              {!checkedIn ? (
                                <input
                                  type="checkbox"
                                  checked={selectedIds.has(it.id)}
                                  onChange={() => toggleRow(it.id)}
                                  className="accent-gold h-3.5 w-3.5"
                                />
                              ) : (
                                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                              )}
                              <span>Room #{idx + 1}</span>
                            </label>
                            <span className="truncate text-[11px] text-muted-foreground max-w-[140px]">
                              {d.occupantName || booking?.guest_name || "Guest"}
                            </span>
                          </div>
                          <select
                            disabled={checkedIn || saving !== "idle"}
                            value={d.roomId}
                            onChange={(e) => updateDraft(it.id, { roomId: e.target.value })}
                            className="w-full rounded-md border border-border bg-card px-2 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-gold/50 disabled:opacity-60"
                          >
                            <option value="">— Unassigned —</option>
                            {candidates.map((r) => {
                              const disabled = isRoomUnavailable(r.id, it.id, it.assigned_room_id);
                              return (
                                <option key={r.id} value={r.id} disabled={disabled}>
                                  Room {r.room_number}{disabled ? " · Occupied/Used" : ""}
                                </option>
                              );
                            })}
                          </select>
                          {rowErrors[it.id] && (
                            <div className="text-[10px] text-rose-400">{rowErrors[it.id]}</div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Footer */}
        {booking?.check_in && toLocalYMD() < booking.check_in && (
          <div className="px-5 py-2 border-t border-amber-500/30 bg-amber-500/10 text-xs text-amber-400 flex items-center gap-2 shrink-0">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>
              Check-In available from{" "}
              {new Date(`${booking.check_in}T00:00:00`).toLocaleDateString("en-IN", {
                day: "2-digit",
                month: "short",
                year: "numeric",
              })}
              . You can still save room assignments now.
            </span>
          </div>
        )}
        <div className="px-5 py-3.5 border-t border-border/70 bg-muted/20 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div>
            {onSwitchToSingleMode && (
              <button
                type="button"
                disabled={saving !== "idle"}
                onClick={onSwitchToSingleMode}
                className="text-xs text-muted-foreground hover:text-gold underline-offset-4 hover:underline"
              >
                Switch to Single-Room Step-by-Step Mode
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={saving !== "idle"}
              onClick={handleSaveOnly}
            >
              {saving === "save" && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}
              Save Assignments Only
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={saving !== "idle" || selectedPendingCount === 0 || Boolean(booking?.check_in && toLocalYMD() < booking.check_in)}
              onClick={handleBulkCheckIn}
              className="gold-gradient text-charcoal font-semibold"
            >
              {saving === "checkin" && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}
              {isAllPendingSelected
                ? `Check In All (${selectedPendingCount} Rooms)`
                : `Check In Selected (${selectedPendingCount} Rooms)`}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
