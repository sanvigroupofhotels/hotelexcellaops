import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { AlertTriangle, Loader2, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { deleteRoomRate, renameRoomCategory, upsertRoomRate } from "@/lib/rates-api";

const inputCls =
  "w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gold/40 focus:border-gold/50";

export function invalidateRoomCategoryCaches(qc: ReturnType<typeof useQueryClient>) {
  qc.invalidateQueries({ queryKey: ["room-rates"] });
  qc.invalidateQueries({ queryKey: ["rate-overrides"] });
  qc.invalidateQueries({ queryKey: ["rooms"] });
  qc.invalidateQueries({ queryKey: ["bookings"] });
  qc.invalidateQueries({ queryKey: ["booking-items-all"] });
  qc.invalidateQueries({ queryKey: ["house-view"] });
  qc.invalidateQueries({ queryKey: ["integrations"] });
  qc.invalidateQueries({ queryKey: ["fabhotels-rates"] });
}

export function AddCategoryRateDialog({
  propertyId,
  onClose,
}: {
  propertyId: string;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [def, setDef] = useState("");
  const [wk, setWk] = useState("");
  const [we, setWe] = useState("");

  const save = useMutation({
    mutationFn: () => {
      const cleanName = name.trim();
      const baseRate = Number(def);
      if (!cleanName) throw new Error("Category name is required");
      if (!Number.isFinite(baseRate) || baseRate <= 0) {
        throw new Error("Enter a valid default base rate greater than ₹0");
      }
      return upsertRoomRate(
        {
          room_type: cleanName,
          default_rate: Math.round(baseRate),
          weekday_rate: wk.trim() === "" ? null : Math.round(Number(wk) || 0),
          weekend_rate: we.trim() === "" ? null : Math.round(Number(we) || 0),
        },
        propertyId,
      );
    },
    onSuccess: () => {
      invalidateRoomCategoryCaches(qc);
      toast.success("Category rate added");
      onClose();
    },
    onError: (e: any) => toast.error(e?.message ?? "Could not save category rate"),
  });

  return (
    <ModalShell title="Add Room Category / Rate" onClose={onClose}>
      <ModalField label="Category Name">
        <input
          className={inputCls}
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g. Executive Suite, Deluxe Triple"
        />
      </ModalField>
      <ModalField label="Default Base Rate (₹/night)">
        <input
          className={inputCls}
          type="text"
          inputMode="numeric"
          pattern="[0-9]*"
          value={def}
          onChange={(e) => setDef(e.target.value)}
          placeholder="e.g. 3200"
        />
      </ModalField>
      <ModalField label="Weekday Rate (₹, optional)">
        <input
          className={inputCls}
          type="text"
          inputMode="numeric"
          pattern="[0-9]*"
          value={wk}
          placeholder="Falls back to default"
          onChange={(e) => setWk(e.target.value)}
        />
      </ModalField>
      <ModalField label="Weekend Rate (₹, optional)">
        <input
          className={inputCls}
          type="text"
          inputMode="numeric"
          pattern="[0-9]*"
          value={we}
          placeholder="Falls back to default"
          onChange={(e) => setWe(e.target.value)}
        />
      </ModalField>
      <button
        onClick={() => save.mutate()}
        disabled={save.isPending || !name.trim() || !def.trim()}
        className="w-full gold-gradient text-charcoal rounded-md px-3 py-2 text-xs font-medium disabled:opacity-60 inline-flex items-center justify-center gap-1.5"
      >
        {save.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
        {save.isPending ? "Saving…" : "Save Category Rate"}
      </button>
    </ModalShell>
  );
}

export function RenameCategoryDialog({
  propertyId,
  oldName,
  roomsCount,
  futureOverridesCount,
  onClose,
}: {
  propertyId: string;
  oldName: string;
  roomsCount: number;
  futureOverridesCount: number;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [nextName, setNextName] = useState(oldName);
  const [confirming, setConfirming] = useState(false);

  const rename = useMutation({
    mutationFn: () => renameRoomCategory(oldName, nextName, propertyId),
    onSuccess: (res) => {
      invalidateRoomCategoryCaches(qc);
      toast.success(
        `Renamed "${oldName}" → "${nextName.trim()}" (${res.rooms} room${res.rooms === 1 ? "" : "s"}, ${res.rate_overrides} override${res.rate_overrides === 1 ? "" : "s"} updated)`,
      );
      onClose();
    },
    onError: (e: any) => {
      setConfirming(false);
      toast.error(e?.message ?? "Could not rename category");
    },
  });

  const cleanNext = nextName.trim();
  const canProceed = Boolean(cleanNext) && cleanNext !== oldName.trim();

  return (
    <ModalShell title={`Rename Category · ${oldName}`} onClose={onClose}>
      {!confirming ? (
        <>
          <ModalField label="New Category Name">
            <input
              className={inputCls}
              autoFocus
              value={nextName}
              onChange={(e) => setNextName(e.target.value)}
              placeholder="e.g. Deluxe Room"
            />
          </ModalField>
          <div className="rounded-md border border-border bg-secondary/30 p-3 text-[11px] text-muted-foreground space-y-1">
            <div>
              • Physical rooms affected: <strong className="text-foreground">{roomsCount}</strong>
            </div>
            <div>
              • Future date overrides affected: <strong className="text-foreground">{futureOverridesCount}</strong>
            </div>
            <div>• Active/future stays, OTA room mappings &amp; FabHotel rate rules for this hotel will update automatically.</div>
            <div>• Completed/cancelled historical bookings and quotes keep their original booked label.</div>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 rounded-md border border-border px-3 py-2 text-xs"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!canProceed}
              onClick={() => setConfirming(true)}
              className="flex-1 gold-gradient text-charcoal rounded-md px-3 py-2 text-xs font-medium disabled:opacity-60"
            >
              Continue
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs space-y-1.5">
            <div className="flex items-center gap-1.5 font-medium text-amber-300">
              <AlertTriangle className="h-4 w-4 shrink-0" /> Confirm Category Rename
            </div>
            <p className="text-muted-foreground">
              Rename <strong className="text-foreground">"{oldName}"</strong> to{" "}
              <strong className="text-foreground">"{cleanNext}"</strong>?
            </p>
            <p className="text-[11px] text-muted-foreground">
              Updates {roomsCount} physical room{roomsCount === 1 ? "" : "s"}, {futureOverridesCount} future date
              override{futureOverridesCount === 1 ? "" : "s"}, OTA mappings, and FabHotel rate rules for this hotel.
              Historical bookings and quotes remain unchanged.
            </p>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={rename.isPending}
              onClick={() => setConfirming(false)}
              className="flex-1 rounded-md border border-border px-3 py-2 text-xs"
            >
              Back
            </button>
            <button
              type="button"
              disabled={rename.isPending}
              onClick={() => rename.mutate()}
              className="flex-1 gold-gradient text-charcoal rounded-md px-3 py-2 text-xs font-medium disabled:opacity-60 inline-flex items-center justify-center gap-1.5"
            >
              {rename.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {rename.isPending ? "Renaming…" : "Confirm Rename"}
            </button>
          </div>
        </>
      )}
    </ModalShell>
  );
}

export function DeleteCategoryDialog({
  propertyId,
  categoryName,
  roomsUsingCount,
  hasRateRow,
  onClose,
}: {
  propertyId: string;
  categoryName: string;
  roomsUsingCount: number;
  hasRateRow: boolean;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const del = useMutation({
    mutationFn: () => deleteRoomRate(categoryName, propertyId),
    onSuccess: () => {
      invalidateRoomCategoryCaches(qc);
      toast.success(`Category "${categoryName}" deleted`);
      onClose();
    },
    onError: (e: any) => toast.error(e?.message ?? "Could not delete category"),
  });

  return (
    <ModalShell title={`Delete Category · ${categoryName}`} onClose={onClose}>
      {roomsUsingCount > 0 ? (
        <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-300 space-y-2">
          <div>
            {roomsUsingCount} physical room{roomsUsingCount === 1 ? "" : "s"} in{" "}
            <Link to="/rooms" onClick={onClose} className="underline font-medium">
              Room Master
            </Link>{" "}
            still use "{categoryName}". Reassign or remove those rooms first before deleting this category.
          </div>
        </div>
      ) : !hasRateRow ? (
        <div className="text-xs text-muted-foreground">
          This category has no saved rate row in Rates &amp; Pricing.
        </div>
      ) : (
        <div className="text-xs text-muted-foreground">
          Delete rate category <strong className="text-foreground">"{categoryName}"</strong> and all its date overrides
          for this property?
        </div>
      )}
      <div className="flex gap-2">
        <button
          type="button"
          onClick={onClose}
          className="flex-1 rounded-md border border-border px-3 py-2 text-xs"
        >
          Cancel
        </button>
        {roomsUsingCount === 0 && hasRateRow && (
          <button
            type="button"
            disabled={del.isPending}
            onClick={() => del.mutate()}
            className="flex-1 rounded-md border border-destructive/40 bg-destructive/10 text-destructive px-3 py-2 text-xs font-medium disabled:opacity-60 inline-flex items-center justify-center gap-1.5"
          >
            <Trash2 className="h-3.5 w-3.5" />
            {del.isPending ? "Deleting…" : "Delete Category"}
          </button>
        )}
      </div>
    </ModalShell>
  );
}

function ModalShell({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="luxe-card rounded-xl w-full max-w-md p-5 space-y-3"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-2">
          <h3 className="font-display text-lg">{title}</h3>
          <button onClick={onClose} className="p-1 text-muted-foreground hover:text-foreground">
            <X className="h-4 w-4" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

function ModalField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="block text-[10px] uppercase tracking-wider text-muted-foreground mb-1">{label}</span>
      {children}
    </label>
  );
}
