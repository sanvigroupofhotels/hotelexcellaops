import { useEffect, useMemo, useState } from "react";
import { toLocalYMD, localYMDOffset } from "@/lib/utils";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { X, AlertTriangle, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { blockRoom, updateBlock, unblockRoom, type BlockRow } from "@/lib/blocks-api";
import { useMasterData } from "@/hooks/use-master-data";
import type { MasterDataRow } from "@/lib/master-data-api";

const inputCls =
  "w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gold/40 focus:border-gold/50";

export const DEFAULT_BLOCK_REASONS = ["Maintenance", "AC Repair", "Plumbing", "Deep Cleaning", "Owner Use"] as const;

export function resolveBlockReasonOptions(rows: ReadonlyArray<Pick<MasterDataRow, "label" | "value" | "active">>): string[] {
  const activeLabels = rows
    .filter((r) => r.active)
    .map((r) => String(r.label || r.value || "").trim())
    .filter(Boolean);
  const base = activeLabels.length > 0 ? activeLabels : [...DEFAULT_BLOCK_REASONS];
  const unique = Array.from(new Set(base.filter((r) => r.toLowerCase() !== "other")));
  return [...unique, "Other"];
}

export function BlockRoomDialog({
  roomId, roomNumber, propertyId, defaultStart, defaultEnd, existing, onClose,
}: {
  roomId: string;
  roomNumber: string;
  propertyId?: string | null;
  defaultStart?: string;
  defaultEnd?: string;
  existing?: BlockRow | null;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const scopedProp = propertyId && propertyId !== "all" ? propertyId : undefined;
  const { rows: blockReasonRows } = useMasterData("block_reason", [...DEFAULT_BLOCK_REASONS], scopedProp);
  const reasonOptions = useMemo(() => resolveBlockReasonOptions(blockReasonRows), [blockReasonRows]);
  const today = toLocalYMD();
  const tom = localYMDOffset(1);
  const [start, setStart] = useState(existing?.start_date ?? defaultStart ?? today);
  const [end, setEnd] = useState(existing?.end_date ?? defaultEnd ?? tom);
  const [reason, setReason] = useState(() => {
    if (!existing?.reason) return reasonOptions[0];
    return reasonOptions.includes(existing.reason) ? existing.reason : "Other";
  });
  const [customReason, setCustomReason] = useState(
    existing?.reason && !reasonOptions.includes(existing.reason) ? existing.reason : "",
  );

  useEffect(() => {
    if (existing?.reason) {
      if (reasonOptions.includes(existing.reason)) {
        setReason(existing.reason);
        setCustomReason("");
      } else {
        setReason("Other");
        setCustomReason(existing.reason);
      }
    } else if (!reasonOptions.includes(reason) && reason !== "Other") {
      setReason(reasonOptions[0]);
    }
  }, [existing?.reason, reasonOptions]);

  const save = useMutation({
    mutationFn: async () => {
      const finalReason = reason === "Other" ? customReason.trim() || "Other" : reason;
      if (existing?.id) {
        await updateBlock(existing.id, { start_date: start, end_date: end, reason: finalReason });
      } else {
        await blockRoom({ room_id: roomId, start_date: start, end_date: end, reason: finalReason });
      }
    },
    onSuccess: () => {
      toast.success(existing?.id ? "Block updated" : "Room blocked");
      qc.invalidateQueries({ queryKey: ["room_maintenance"] });
      qc.invalidateQueries({ queryKey: ["blocks"] });
      onClose();
    },
    onError: (e: any) => toast.error(e.message || "Failed"),
  });

  const unblock = useMutation({
    mutationFn: async () => { if (existing?.id) await unblockRoom(existing.id); },
    onSuccess: () => {
      toast.success("Room unblocked");
      qc.invalidateQueries({ queryKey: ["room_maintenance"] });
      qc.invalidateQueries({ queryKey: ["blocks"] });
      onClose();
    },
    onError: (e: any) => toast.error(e.message || "Failed"),
  });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm" onClick={onClose}>
      <div className="luxe-card rounded-xl w-full max-w-md p-5 space-y-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between">
          <h3 className="font-display text-xl flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-amber-600" />
            {existing?.id ? "Edit Block" : "Block Room"} {roomNumber}
          </h3>
          <button onClick={onClose} className="p-1 text-muted-foreground hover:text-foreground"><X className="h-4 w-4" /></button>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <label className="block">
            <span className="block text-[10px] uppercase tracking-wider text-muted-foreground mb-1">From</span>
            <input type="date" className={inputCls} value={start} onChange={(e) => setStart(e.target.value)} />
          </label>
          <label className="block">
            <span className="block text-[10px] uppercase tracking-wider text-muted-foreground mb-1">To</span>
            <input type="date" className={inputCls} value={end} onChange={(e) => setEnd(e.target.value)} />
          </label>
        </div>

        <label className="block">
          <span className="block text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Reason</span>
          <select className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)}>
            {reasonOptions.map((r) => <option key={r} value={r}>{r}</option>)}
          </select>
        </label>

        {reason === "Other" && (
          <input className={inputCls} placeholder="Custom reason" value={customReason} onChange={(e) => setCustomReason(e.target.value)} />
        )}

        {existing?.id && (
          <div className="rounded-md border border-border bg-secondary/30 p-3 text-[11px] text-muted-foreground space-y-1">
            <div>Blocked: {new Date(existing.blocked_at).toLocaleString("en-IN")}</div>
            {existing.unblocked_at && <div>Unblocked: {new Date(existing.unblocked_at).toLocaleString("en-IN")}</div>}
          </div>
        )}

        <div className="flex gap-2 pt-1">
          {existing?.id && (
            <button onClick={() => unblock.mutate()} disabled={unblock.isPending}
              className="flex-1 rounded-md border border-green-600/40 bg-green-600/10 text-green-700 dark:text-green-400 px-3 py-2 text-xs font-medium hover:bg-green-600/20 disabled:opacity-60">
              {unblock.isPending ? <Loader2 className="h-3 w-3 animate-spin mx-auto" /> : "Unblock Room"}
            </button>
          )}
          <button onClick={() => save.mutate()} disabled={save.isPending || end <= start}
            className="flex-1 gold-gradient text-charcoal rounded-md px-3 py-2 text-xs font-medium disabled:opacity-60">
            {save.isPending ? "Saving…" : existing?.id ? "Save Changes" : "Block Room"}
          </button>
        </div>
      </div>
    </div>
  );
}
