import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { CalendarDays, Loader2, Pencil, Plus, Tag, Trash2 } from "lucide-react";
import { Topbar } from "@/components/topbar";
import { AdminOnly } from "@/components/admin-only";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useActivePropertyId, useProperty } from "@/context/property-context";
import { usePropertyRoomTypes } from "@/hooks/use-property-room-types";
import { getFabHotelsRates, setFabHotelsRates } from "@/lib/app-settings-api";
import type { FabHotelsRateRule } from "@/lib/fabhotels-rates";
import { getPropertyDisplayName } from "@/lib/property-domain";

export const Route = createFileRoute("/_authenticated/rates_/fabhotels")({
  component: () => (
    <AdminOnly>
      <FabHotelsRatesPage />
    </AdminOnly>
  ),
  head: () => ({
    meta: [{ title: "FabHotel Rates — HEOS" }],
  }),
});

function FabHotelsRatesPage() {
  const qc = useQueryClient();
  const propertyId = useActivePropertyId();
  const { activeProperty } = useProperty();
  const propertyName = activeProperty?.name ?? getPropertyDisplayName(propertyId);
  const roomTypes = usePropertyRoomTypes();

  const { data: rules = [], isLoading } = useQuery({
    queryKey: ["fabhotels-rates", propertyId],
    queryFn: () => getFabHotelsRates(propertyId),
  });

  const saveMut = useMutation({
    mutationFn: (nextRules: FabHotelsRateRule[]) => setFabHotelsRates(nextRules, propertyId),
    onSuccess: (_d, nextRules) => {
      qc.setQueryData(["fabhotels-rates", propertyId], nextRules);
      qc.invalidateQueries({ queryKey: ["fabhotels-rates", propertyId] });
      toast.success("FabHotels tariff schedule updated");
      setDialogOpen(false);
      setEditing(null);
    },
    onError: (e: any) => toast.error(e?.message ?? "Could not save FabHotels rates"),
  });

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<FabHotelsRateRule | null>(null);
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [roomType, setRoomType] = useState("");
  const [singleRate, setSingleRate] = useState("");
  const [doubleRate, setDoubleRate] = useState("");
  const [notes, setNotes] = useState("");

  const openNew = () => {
    setEditing(null);
    setStartDate("2026-12-22");
    setEndDate("2027-01-05");
    setRoomType(roomTypes[0]?.name ?? "Deluxe Room");
    setSingleRate("");
    setDoubleRate("");
    setNotes("");
    setDialogOpen(true);
  };

  const openEdit = (r: FabHotelsRateRule) => {
    setEditing(r);
    setStartDate(r.start_date);
    setEndDate(r.end_date);
    setRoomType(r.room_type);
    setSingleRate(String(r.single_rate_incl_gst));
    setDoubleRate(String(r.double_rate_incl_gst));
    setNotes(r.notes ?? "");
    setDialogOpen(true);
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    const s = Number(singleRate);
    const d = Number(doubleRate);
    if (!startDate || !endDate || endDate < startDate) {
      toast.error("Please select a valid date range");
      return;
    }
    if (!roomType.trim()) {
      toast.error("Select a room category");
      return;
    }
    if (!(s > 0) || !(d > 0)) {
      toast.error("Enter valid GST-inclusive tariffs (> 0)");
      return;
    }
    const nextRule: FabHotelsRateRule = {
      id: editing?.id ?? crypto.randomUUID(),
      start_date: startDate,
      end_date: endDate,
      room_type: roomType.trim(),
      single_rate_incl_gst: Math.round(s),
      double_rate_incl_gst: Math.round(d),
      notes: notes.trim() || null,
      active: true,
    };
    const nextRules = editing
      ? rules.map((r) => (r.id === editing.id ? nextRule : r))
      : [...rules, nextRule];
    saveMut.mutate(nextRules);
  };

  const handleDelete = (id: string) => {
    if (!confirm("Delete this FabHotels rate rule?")) return;
    saveMut.mutate(rules.filter((r) => r.id !== id));
  };

  return (
    <>
      <Topbar
        title="FabHotel Rates"
        subtitle={`Contracted GST-inclusive tariffs for discrepancy monitoring · ${propertyName}`}
      />
      <div className="px-4 md:px-8 py-6 max-w-5xl space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <p className="text-xs text-muted-foreground">
            Define requested GST-inclusive Single and Double tariffs by date range and room category. Incoming FabHotels bookings below these rates are flagged automatically.
          </p>
          <Button onClick={openNew} className="gold-gradient text-charcoal text-xs w-full sm:w-auto shrink-0">
            <Plus className="h-3.5 w-3.5 mr-1.5" /> Add Rate Rule
          </Button>
        </div>

        {isLoading ? (
          <div className="p-12 flex justify-center">
            <Loader2 className="h-5 w-5 animate-spin text-gold" />
          </div>
        ) : rules.length === 0 ? (
          <div className="luxe-card rounded-xl p-10 text-center space-y-2">
            <Tag className="h-6 w-6 text-gold mx-auto opacity-70" />
            <div className="text-sm font-medium">No FabHotels rate rules yet</div>
            <p className="text-xs text-muted-foreground">
              Add seasonal or contracted tariffs (Incl. GST) to monitor FabHotels bookings for underpricing.
            </p>
          </div>
        ) : (
          <div className="luxe-card rounded-xl overflow-hidden divide-y divide-border">
            {rules.map((r) => (
              <div
                key={r.id}
                className="p-4 flex flex-wrap items-center justify-between gap-3 hover:bg-secondary/20 transition"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-medium text-sm text-foreground">{r.room_type}</span>
                    <span className="inline-flex items-center gap-1 rounded-full border border-gold/40 bg-gold-soft/30 px-2.5 py-0.5 text-[11px] text-gold">
                      <CalendarDays className="h-3 w-3" />
                      {r.start_date} → {r.end_date}
                    </span>
                  </div>
                  <div className="text-xs text-muted-foreground">
                    Single (Incl. GST):{" "}
                    <strong className="text-foreground">
                      ₹{Math.round(r.single_rate_incl_gst).toLocaleString("en-IN")}
                    </strong>{" "}
                    · Double (Incl. GST):{" "}
                    <strong className="text-foreground">
                      ₹{Math.round(r.double_rate_incl_gst).toLocaleString("en-IN")}
                    </strong>
                    {r.notes ? ` · ${r.notes}` : ""}
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <Button variant="outline" size="sm" onClick={() => openEdit(r)} className="h-8 text-xs">
                    <Pencil className="h-3 w-3 mr-1" /> Edit
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => handleDelete(r.id)}
                    className="h-8 text-xs text-destructive hover:text-destructive"
                  >
                    <Trash2 className="h-3 w-3" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{editing ? "Edit FabHotel Rate Rule" : "Add FabHotel Rate Rule"}</DialogTitle>
            <DialogDescription>
              All tariffs are tracked strictly Including GST (Gross Tariff).
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSave} className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-xs text-muted-foreground">Start Date</label>
                <Input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} required />
              </div>
              <div>
                <label className="text-xs text-muted-foreground">End Date</label>
                <Input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} required />
              </div>
            </div>
            <div>
              <label className="text-xs text-muted-foreground">Room Category</label>
              <select
                value={roomType}
                onChange={(e) => setRoomType(e.target.value)}
                className="w-full rounded-md border border-border bg-input/60 px-3 py-2 text-sm"
              >
                {roomTypes.map((rt) => (
                  <option key={rt.name} value={rt.name}>
                    {rt.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-xs text-muted-foreground">Single Tariff (Incl. GST ₹)</label>
                <Input
                  type="number"
                  min={1}
                  value={singleRate}
                  onChange={(e) => setSingleRate(e.target.value)}
                  placeholder="e.g. 3360"
                  required
                />
              </div>
              <div>
                <label className="text-xs text-muted-foreground">Double Tariff (Incl. GST ₹)</label>
                <Input
                  type="number"
                  min={1}
                  value={doubleRate}
                  onChange={(e) => setDoubleRate(e.target.value)}
                  placeholder="e.g. 3920"
                  required
                />
              </div>
            </div>
            <div>
              <label className="text-xs text-muted-foreground">Notes (optional)</label>
              <Input
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="e.g. Festive season rates approved by Pratibha Tiwari"
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDialogOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={saveMut.isPending} className="gold-gradient text-charcoal">
                {saveMut.isPending ? "Saving…" : "Save Rule"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
