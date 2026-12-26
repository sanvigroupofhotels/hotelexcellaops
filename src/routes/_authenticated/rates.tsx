import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Topbar } from "@/components/topbar";
import { AdminOnly } from "@/components/admin-only";
import { listRoomRates, upsertRoomRate, deleteRoomRate, listRateOverrides, upsertRateOverride, deleteRateOverride, bulkApplyOverrides } from "@/lib/rates-api";
import { listRooms } from "@/lib/rooms-api";
import { resolveConcretePropertyId, useActivePropertyId, useProperty } from "@/context/property-context";
import { usePropertyRoomTypes } from "@/hooks/use-property-room-types";
import { getPropertyDisplayName } from "@/lib/property-domain";
import { resolveRate, isWeekend } from "@/lib/rates";
import { BedDouble, ChevronLeft, ChevronRight, Loader2, Settings2, Calendar as CalendarIcon, X, Trash2, Plus } from "lucide-react";
import { cn, toLocalYMD } from "@/lib/utils";
import { toast } from "sonner";

export const Route = createFileRoute("/_authenticated/rates")({ component: RatesPage });

const inputCls = "w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gold/40 focus:border-gold/50";

function monthKey(d: Date) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; }
// Use LOCAL date components — d.toISOString() shifts to UTC and produces the
// previous day in IST (UTC+5:30), causing the rates grid to look one day
// shifted vs. what the user picked in the bulk dialog (15→16 became 16→17).
function dateKey(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function RatesPage() {
  const activePropertyId = useActivePropertyId();
  const { properties, activeProperty } = useProperty();
  const [selectedPropertyId, setSelectedPropertyId] = useState<string>(() => resolveConcretePropertyId(activePropertyId));
  const propertyId = activePropertyId === "all" ? selectedPropertyId : activePropertyId;
  const effectiveProp = properties.find((p) => p.id === propertyId) ?? activeProperty;
  const propertyName = effectiveProp?.name ?? getPropertyDisplayName(propertyId);
  return (
    <AdminOnly>
      <Topbar title="Rates & Inventory" subtitle={`Manage room rates and date-specific overrides · ${propertyName}`} />
      {activePropertyId === "all" && properties.length > 1 && (
        <div className="px-4 md:px-8 pt-4 max-w-[1600px]">
          <div className="flex flex-wrap sm:inline-flex items-center gap-1 rounded-lg border border-border bg-card/60 p-1">
            {properties.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setSelectedPropertyId(p.id)}
                className={cn(
                  "flex-1 sm:flex-initial rounded-md px-3 py-1.5 text-xs font-medium transition text-center",
                  propertyId === p.id
                    ? "gold-gradient text-charcoal"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {p.name}
              </button>
            ))}
          </div>
        </div>
      )}
      <RatesContent propertyId={propertyId} />
    </AdminOnly>
  );
}

function RatesContent({ propertyId }: { propertyId: string }) {
  const qc = useQueryClient();
  const activeRoomTypes = usePropertyRoomTypes(propertyId);
  const [cursor, setCursor] = useState(() => { const d = new Date(); d.setDate(1); return d; });
  const [defaultsFor, setDefaultsFor] = useState<string | null>(null);
  const [addCatOpen, setAddCatOpen] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [editCell, setEditCell] = useState<{ room_type: string; date: string } | null>(null);

  const year = cursor.getFullYear(); const month = cursor.getMonth();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const days = Array.from({ length: daysInMonth }, (_, i) => new Date(year, month, i + 1));
  const monthStart = dateKey(new Date(year, month, 1));
  const monthEnd = dateKey(new Date(year, month, daysInMonth));

  const { data: rates = [], isLoading: lr } = useQuery({
    queryKey: ["room-rates", propertyId],
    queryFn: () => listRoomRates(propertyId),
  });
  const typeNames = useMemo(() => activeRoomTypes.map((r) => r.name), [activeRoomTypes]);
  const { data: propertyRooms = [] } = useQuery({
    queryKey: ["rooms", propertyId],
    queryFn: () => listRooms(false, propertyId),
  });
  const { data: overrides = [], isLoading: lo } = useQuery({
    queryKey: ["rate-overrides", propertyId, monthStart, monthEnd],
    queryFn: () => listRateOverrides({ from: monthStart, to: monthEnd, room_types: typeNames, propertyId }),
  });
  const loading = lr || lo;

  const monthLabel = cursor.toLocaleDateString("en-IN", { month: "long", year: "numeric" });
  const rateByRoom = useMemo(() => {
    const m: Record<string, any> = {};
    for (const r of rates) m[r.room_type] = r;
    return m;
  }, [rates]);

  return (
    <div className="px-4 md:px-8 py-5 md:py-8 max-w-[1600px] space-y-5 md:space-y-6">
      <div className="luxe-card rounded-xl p-3 sm:p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-center justify-between sm:justify-start gap-2 w-full sm:w-auto">
          <div className="flex items-center gap-1.5 min-w-0">
            <button onClick={() => setCursor(new Date(year, month - 1, 1))} className="p-2 rounded-md border border-border hover:border-gold/40 shrink-0" aria-label="Previous month"><ChevronLeft className="h-4 w-4" /></button>
            <div className="font-display text-base sm:text-lg min-w-[130px] sm:w-44 text-center truncate">{monthLabel}</div>
            <button onClick={() => setCursor(new Date(year, month + 1, 1))} className="p-2 rounded-md border border-border hover:border-gold/40 shrink-0" aria-label="Next month"><ChevronRight className="h-4 w-4" /></button>
          </div>
          <button onClick={() => { const d = new Date(); d.setDate(1); setCursor(d); }} className="px-3 py-1.5 rounded-md border border-border text-xs hover:border-gold/40 shrink-0">Today</button>
        </div>
        <div className="grid grid-cols-2 sm:flex sm:items-center gap-2 w-full sm:w-auto">
          <button
            onClick={() => setAddCatOpen(true)}
            className="inline-flex items-center justify-center gap-1.5 rounded-md gold-gradient text-charcoal px-3 py-2 sm:py-1.5 text-xs font-medium hover:opacity-90"
          >
            <Plus className="h-3.5 w-3.5 shrink-0" /> <span className="truncate">Add Category / Rate</span>
          </button>
          <button onClick={() => setBulkOpen(true)} className="inline-flex items-center justify-center gap-1.5 rounded-md border border-gold/40 bg-gold-soft text-gold px-3 py-2 sm:py-1.5 text-xs hover:bg-gold/20">
            <CalendarIcon className="h-3.5 w-3.5 shrink-0" /> Bulk Apply
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <div>
          Priority: <span className="text-gold">Date Override</span> → Weekend / Weekday → Default
        </div>
        <Link to="/rooms" className="inline-flex items-center gap-1.5 text-gold hover:underline font-medium">
          <BedDouble className="h-3.5 w-3.5" /> Manage Room Inventory (Room Master)
        </Link>
      </div>

      {loading ? (
        <div className="p-12 flex justify-center"><Loader2 className="h-6 w-6 animate-spin text-gold" /></div>
      ) : (
        <div className="luxe-card rounded-xl p-0 overflow-x-auto">
          <table className="border-separate border-spacing-0 min-w-fit">
            <thead>
              <tr>
              <th className="sticky left-0 z-20 bg-card border-b-2 border-r-2 border-border px-2.5 sm:px-3 py-2 text-[10px] uppercase tracking-wider text-left text-muted-foreground min-w-[116px] sm:min-w-[160px]">Room Type</th>
                {days.map((d, i) => {
                  const wk = isWeekend(dateKey(d));
                  return (
                    <th key={d.toISOString()} className={cn(
                      "border-b-2 border-r border-border px-1 sm:px-1.5 py-2 text-[10px] uppercase tracking-wider text-center min-w-[54px] sm:min-w-[64px]",
                      wk ? "text-gold bg-muted/50" : "text-muted-foreground",
                      i === days.length - 1 && "border-r-0",
                    )}>
                      <div>{d.toLocaleDateString("en-IN", { weekday: "short" })}</div>
                      <div className="text-foreground text-xs">{d.getDate()}</div>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {activeRoomTypes.map((rt) => {
                const cfg = rateByRoom[rt.name];
                return (
                  <tr key={rt.name}>
                    <td className="sticky left-0 z-10 bg-card border-b border-r-2 border-border px-2.5 sm:px-3 py-2 text-xs align-top min-w-[116px] sm:min-w-[160px]">
                      <div className="font-medium">{rt.name}</div>
                      <div className="text-[10px] text-muted-foreground">
                        Def ₹{cfg?.default_rate ?? rt.rate}
                        {cfg?.weekday_rate != null && ` · Wk ₹${cfg.weekday_rate}`}
                        {cfg?.weekend_rate != null && ` · We ₹${cfg.weekend_rate}`}
                      </div>
                      <button onClick={() => setDefaultsFor(rt.name)} className="mt-1 inline-flex items-center gap-1 text-[10px] text-gold hover:underline">
                        <Settings2 className="h-3 w-3" /> Set Defaults
                      </button>
                    </td>
                    {days.map((d, i) => {
                      const dk = dateKey(d);
                      const ovr = overrides.find((o) => o.room_type === rt.name && o.date === dk);
                      const effective = resolveRate(rt.name, dk, rates, overrides) ?? rt.rate;
                      const wk = isWeekend(dk);
                      return (
                        <td key={dk} className={cn(
                          "border-b border-r border-border p-0.5 text-center",
                          wk && "bg-muted/40",
                          i === days.length - 1 && "border-r-0",
                        )}>
                          <button onClick={() => setEditCell({ room_type: rt.name, date: dk })}
                            className={cn("w-full px-1 py-1.5 text-[11px] rounded hover:ring-1 hover:ring-gold/40 tabular-nums",
                              ovr ? "bg-gold-soft text-gold font-medium" : "")}
                          >
                            ₹{effective.toLocaleString("en-IN")}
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
      )}

      <div className="flex flex-wrap gap-4 text-[11px] text-muted-foreground">
        <div className="flex items-center gap-1.5"><span className="inline-block w-4 h-4 rounded bg-gold-soft" /> Date Override</div>
        <div className="flex items-center gap-1.5"><span className="inline-block w-4 h-4 rounded bg-muted/50 border border-border" /> Weekend (Fri / Sat)</div>
      </div>

      {addCatOpen && (
        <AddCategoryRateDialog
          propertyId={propertyId}
          onClose={() => {
            setAddCatOpen(false);
            qc.invalidateQueries({ queryKey: ["room-rates", propertyId] });
            qc.invalidateQueries({ queryKey: ["room-rates"] });
          }}
        />
      )}
      {defaultsFor && (
        <DefaultsDialog
          propertyId={propertyId}
          roomTypes={activeRoomTypes}
          room_type={defaultsFor}
          existing={rateByRoom[defaultsFor]}
          roomsUsingCount={propertyRooms.filter((r) => r.room_type === defaultsFor).length}
          onClose={() => {
            setDefaultsFor(null);
            qc.invalidateQueries({ queryKey: ["room-rates", propertyId] });
            qc.invalidateQueries({ queryKey: ["room-rates"] });
            qc.invalidateQueries({ queryKey: ["rate-overrides"] });
          }}
        />
      )}
      {bulkOpen && <BulkDialog propertyId={propertyId} roomTypes={activeRoomTypes} onClose={() => { setBulkOpen(false); qc.invalidateQueries({ queryKey: ["rate-overrides"] }); }} />}
      {editCell && <CellDialog propertyId={propertyId} cell={editCell} existing={overrides.find((o) => o.room_type === editCell.room_type && o.date === editCell.date)} onClose={() => { setEditCell(null); qc.invalidateQueries({ queryKey: ["rate-overrides"] }); }} />}
    </div>
  );
}

function AddCategoryRateDialog({ propertyId, onClose }: { propertyId: string; onClose: () => void }) {
  const [name, setName] = useState("");
  const [def, setDef] = useState("");
  const [wk, setWk] = useState("");
  const [we, setWe] = useState("");
  const save = useMutation({
    mutationFn: () => {
      const cleanName = name.trim();
      const baseRate = Number(def);
      if (!cleanName) throw new Error("Category name is required");
      if (!Number.isFinite(baseRate) || baseRate <= 0) throw new Error("Enter a valid default base rate greater than ₹0");
      return upsertRoomRate({
        room_type: cleanName,
        default_rate: Math.round(baseRate),
        weekday_rate: wk.trim() === "" ? null : Math.round(Number(wk) || 0),
        weekend_rate: we.trim() === "" ? null : Math.round(Number(we) || 0),
      }, propertyId);
    },
    onSuccess: () => {
      toast.success("Category rate added");
      onClose();
    },
    onError: (e: any) => toast.error(e?.message ?? "Could not save category rate"),
  });

  return (
    <Dialog onClose={onClose} title="Add Room Category / Rate">
      <Field label="Category Name">
        <input
          className={inputCls}
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g. Executive Suite, Deluxe Triple"
        />
      </Field>
      <Field label="Default Base Rate (₹/night)">
        <input
          className={inputCls}
          type="text"
          inputMode="numeric"
          pattern="[0-9]*"
          value={def}
          onChange={(e) => setDef(e.target.value)}
          placeholder="e.g. 3200"
        />
      </Field>
      <Field label="Weekday Rate (₹, optional)">
        <input
          className={inputCls}
          type="text"
          inputMode="numeric"
          pattern="[0-9]*"
          value={wk}
          placeholder="Falls back to default"
          onChange={(e) => setWk(e.target.value)}
        />
      </Field>
      <Field label="Weekend Rate (₹, optional)">
        <input
          className={inputCls}
          type="text"
          inputMode="numeric"
          pattern="[0-9]*"
          value={we}
          placeholder="Falls back to default"
          onChange={(e) => setWe(e.target.value)}
        />
      </Field>
      <button
        onClick={() => save.mutate()}
        disabled={save.isPending || !name.trim() || !def.trim()}
        className="w-full gold-gradient text-charcoal rounded-md px-3 py-2 text-xs font-medium disabled:opacity-60"
      >
        {save.isPending ? "Saving…" : "Save Category Rate"}
      </button>
    </Dialog>
  );
}

function DefaultsDialog({
  propertyId,
  roomTypes,
  room_type,
  existing,
  roomsUsingCount,
  onClose,
}: {
  propertyId: string;
  roomTypes: { name: string; rate: number }[];
  room_type: string;
  existing: any;
  roomsUsingCount: number;
  onClose: () => void;
}) {
  const fallback = roomTypes.find((r) => r.name === room_type)?.rate ?? 0;
  // String state — lets users fully clear / backspace / type freely without fighting onChange parsing.
  const [def, setDef] = useState<string>(String(existing?.default_rate ?? fallback));
  const [wk, setWk] = useState<string>(existing?.weekday_rate != null ? String(existing.weekday_rate) : "");
  const [we, setWe] = useState<string>(existing?.weekend_rate != null ? String(existing.weekend_rate) : "");
  const save = useMutation({
    mutationFn: () => upsertRoomRate({
      room_type,
      default_rate: Number(def) || 0,
      weekday_rate: wk.trim() === "" ? null : Number(wk),
      weekend_rate: we.trim() === "" ? null : Number(we),
    }, propertyId),
    onSuccess: () => { toast.success("Defaults saved"); onClose(); },
    onError: (e: any) => toast.error(e.message),
  });
  const del = useMutation({
    mutationFn: () => deleteRoomRate(room_type, propertyId),
    onSuccess: () => { toast.success(`Category "${room_type}" deleted`); onClose(); },
    onError: (e: any) => toast.error(e?.message ?? "Could not delete category"),
  });
  return (
    <Dialog onClose={onClose} title={`Defaults · ${room_type}`}>
      <Field label="Default Rate (₹/night)">
        <input className={inputCls} type="text" inputMode="numeric" pattern="[0-9]*" value={def} onChange={(e) => setDef(e.target.value)} />
      </Field>
      <Field label="Weekday Rate (Sun-Thu, optional)">
        <input className={inputCls} type="text" inputMode="numeric" pattern="[0-9]*" value={wk} placeholder="Falls back to default" onChange={(e) => setWk(e.target.value)} />
      </Field>
      <Field label="Weekend Rate (Fri/Sat, optional)">
        <input className={inputCls} type="text" inputMode="numeric" pattern="[0-9]*" value={we} placeholder="Falls back to default" onChange={(e) => setWe(e.target.value)} />
      </Field>
      {roomsUsingCount > 0 && (
        <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-300">
          {roomsUsingCount} physical room{roomsUsingCount === 1 ? "" : "s"} in{" "}
          <Link to="/rooms" className="underline font-medium">Room Master</Link> still use "{room_type}". Reassign them there first to delete this category.
        </div>
      )}
      <div className="flex flex-col sm:flex-row gap-2">
        {existing && (
          <button
            type="button"
            disabled={del.isPending || save.isPending || roomsUsingCount > 0}
            onClick={() => {
              if (confirm(`Delete rate category "${room_type}" and its date overrides for this property?`)) {
                del.mutate();
              }
            }}
            className="sm:w-auto rounded-md border border-destructive/40 text-destructive bg-destructive/10 px-3 py-2 text-xs font-medium disabled:opacity-50 inline-flex items-center justify-center gap-1.5"
          >
            <Trash2 className="h-3.5 w-3.5" /> {del.isPending ? "Deleting…" : "Delete Category"}
          </button>
        )}
        <button onClick={() => save.mutate()} disabled={save.isPending || del.isPending} className="flex-1 gold-gradient text-charcoal rounded-md px-3 py-2 text-xs font-medium disabled:opacity-60">
          {save.isPending ? "Saving…" : "Save Defaults"}
        </button>
      </div>
    </Dialog>
  );
}

function BulkDialog({ propertyId, roomTypes, onClose }: { propertyId: string; roomTypes: { name: string; rate: number }[]; onClose: () => void }) {
  const today = toLocalYMD();
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [rate, setRate] = useState<string>("");
  const [roomType, setRoomType] = useState<string>(roomTypes[0]?.name ?? "");
  const [note, setNote] = useState("");
  const save = useMutation({
    mutationFn: () => bulkApplyOverrides({ property_id: propertyId, room_type: roomType, from, to, rate: Number(rate) || 0, note }),
    onSuccess: () => { toast.success("Bulk overrides applied"); onClose(); },
    onError: (e: any) => toast.error(e.message),
  });
  // Inclusive day count for preview (string arithmetic to avoid TZ drift).
  const dayCount = (() => {
    if (!from || !to || to < from) return 0;
    const [y1, m1, d1] = from.split("-").map(Number);
    const [y2, m2, d2] = to.split("-").map(Number);
    return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000) + 1;
  })();
  return (
    <Dialog onClose={onClose} title="Bulk Apply Rate">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Field label="From"><input type="date" className={inputCls} value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="To"><input type="date" className={inputCls} value={to} onChange={(e) => setTo(e.target.value)} /></Field>
      </div>
      {dayCount > 0 && (
        <div className="text-[11px] text-muted-foreground -mt-1">
          Will write <span className="text-gold">{dayCount}</span> day{dayCount === 1 ? "" : "s"} for {roomType}.
        </div>
      )}
      <Field label="Rate (₹/night)">
        <input type="text" inputMode="numeric" pattern="[0-9]*" className={inputCls} value={rate} placeholder="e.g. 2500" onChange={(e) => setRate(e.target.value)} />
      </Field>
      <Field label="Room Type">
        <select className={inputCls} value={roomType} onChange={(e) => setRoomType(e.target.value)}>
          {roomTypes.map((r) => <option key={r.name} value={r.name}>{r.name}</option>)}
        </select>
      </Field>
      <Field label="Note (optional)"><input className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      <button onClick={() => save.mutate()} disabled={save.isPending || !roomType || to < from || !rate} className="w-full gold-gradient text-charcoal rounded-md px-3 py-2 text-xs font-medium disabled:opacity-60">
        {save.isPending ? "Applying…" : "Apply"}
      </button>
    </Dialog>
  );
}


function CellDialog({ propertyId, cell, existing, onClose }: { propertyId: string; cell: { room_type: string; date: string }; existing: any; onClose: () => void }) {
  const [rate, setRate] = useState<string>(existing?.rate != null ? String(existing.rate) : "");
  const [note, setNote] = useState(existing?.note ?? "");
  const save = useMutation({
    mutationFn: () => upsertRateOverride({ property_id: propertyId, room_type: cell.room_type, date: cell.date, rate: Number(rate) || 0, note }),
    onSuccess: () => { toast.success("Override saved"); onClose(); },
    onError: (e: any) => toast.error(e.message),
  });
  const del = useMutation({
    mutationFn: () => deleteRateOverride(cell.room_type, cell.date, propertyId),
    onSuccess: () => { toast.success("Override removed"); onClose(); },
    onError: (e: any) => toast.error(e.message),
  });
  return (
    <Dialog onClose={onClose} title={`Override · ${cell.room_type} · ${cell.date}`}>
      <Field label="Rate (₹/night)">
        <input type="text" inputMode="numeric" pattern="[0-9]*" autoFocus className={inputCls} value={rate} placeholder="Leave blank to inherit" onChange={(e) => setRate(e.target.value)} />
      </Field>
      <Field label="Note (optional)"><input className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      <div className="flex gap-2">
        {existing && (
          <button onClick={() => del.mutate()} disabled={del.isPending} className="flex-1 rounded-md border border-destructive/40 text-destructive bg-destructive/10 px-3 py-2 text-xs font-medium disabled:opacity-60 inline-flex items-center justify-center gap-1.5">
            <Trash2 className="h-3 w-3" /> Remove
          </button>
        )}
        <button onClick={() => save.mutate()} disabled={save.isPending || !rate} className="flex-1 gold-gradient text-charcoal rounded-md px-3 py-2 text-xs font-medium disabled:opacity-60">
          {save.isPending ? "Saving…" : "Save"}
        </button>
      </div>
    </Dialog>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="block text-[10px] uppercase tracking-wider text-muted-foreground mb-1">{label}</span>
      {children}
    </label>
  );
}

function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm" onClick={onClose}>
      <div className="luxe-card rounded-xl w-full max-w-md p-5 space-y-3" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between">
          <h3 className="font-display text-lg">{title}</h3>
          <button onClick={onClose} className="p-1 text-muted-foreground hover:text-foreground"><X className="h-4 w-4" /></button>
        </div>
        {children}
      </div>
    </div>
  );
}
