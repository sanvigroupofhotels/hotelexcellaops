import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Topbar } from "@/components/topbar";
import { AdminOnly } from "@/components/admin-only";
import { listRooms, createRoom, updateRoom, deleteRoom, type RoomRow } from "@/lib/rooms-api";
import {
  listRoomRates,
  upsertRoomRate,
  deleteRoomRate,
  buildConsolidatedCategories,
  getRenameCategoryImpact,
  renameRoomCategory,
  type ConsolidatedRoomCategory,
} from "@/lib/rates-api";
import {
  listMasterData,
  createMasterData,
  updateMasterData,
  deleteMasterData,
  type MasterDataRow,
} from "@/lib/master-data-api";
import { resolveConcretePropertyId, useActivePropertyId, useProperty } from "@/context/property-context";
import { usePropertyRoomTypes } from "@/hooks/use-property-room-types";
import { getGuestPortalUrl, getPropertyDisplayName } from "@/lib/property-domain";
import { Loader2, Plus, Trash2, Pencil, Save, X, QrCode, Copy, RefreshCw, Printer, Tag, Ban, AlertTriangle, BedDouble } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { parseRoomGuideNotes, type RoomGuideNotes } from "@/lib/guest-service-desk";
import { RoomQrPlacardsModal } from "@/components/service-desk/room-qr-placard";
import { getBrandingSettings } from "@/lib/app-settings-api";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/rooms")({
  component: () => <AdminOnly><RoomsPage /></AdminOnly>,
});

const inputCls =
  "w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gold/40 focus:border-gold/50";

export function buildRoomTypeCounts(
  rooms: ReadonlyArray<Pick<RoomRow, "room_type">>,
  propertyRoomTypes: ReadonlyArray<{ name: string }>,
): { label: string; count: number }[] {
  const options = Array.from(
    new Set([
      ...rooms.map((r) => r.room_type),
      ...propertyRoomTypes.map((rt) => rt.name),
    ]),
  ).filter(Boolean);
  return options
    .map((cat) => ({
      label: cat,
      count: rooms.filter((r) => r.room_type === cat).length,
    }))
    .filter((c) => c.count > 0);
}

function RoomsPage() {
  const qc = useQueryClient();
  const rawPropertyId = useActivePropertyId();
  const { properties, activeProperty } = useProperty();
  const [selectedPropertyId, setSelectedPropertyId] = useState<string>("");
  const propertyId = rawPropertyId === "all" ? selectedPropertyId : rawPropertyId;
  const effectiveProp = properties.find((p) => p.id === propertyId) ?? activeProperty;
  const propertyName = propertyId ? (effectiveProp?.name ?? getPropertyDisplayName(propertyId)) : "Select Property";
  const propertyRoomTypes = usePropertyRoomTypes(propertyId || undefined);
  const { data: rooms = [], isLoading } = useQuery({
    queryKey: ["rooms", propertyId || "none"],
    queryFn: () => listRooms(false, propertyId),
    enabled: Boolean(propertyId),
  });
  const [editing, setEditing] = useState<RoomRow | null>(null);
  const [guideRoom, setGuideRoom] = useState<RoomRow | null>(null);
  const [placardsOpen, setPlacardsOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [activeTab, setActiveTab] = useState<"rooms" | "categories" | "block-reasons">("rooms");
  const { data: roomRates = [], isLoading: ratesLoading } = useQuery({
    queryKey: ["room-rates", propertyId || "none"],
    queryFn: () => listRoomRates(propertyId),
    enabled: Boolean(propertyId),
  });
  const { data: branding } = useQuery({
    queryKey: ["branding-settings", propertyId],
    queryFn: () => getBrandingSettings(propertyId),
    staleTime: 60_000,
  });

  const refresh = () => { qc.invalidateQueries({ queryKey: ["rooms"] }); };
  const refreshCategories = () => {
    qc.invalidateQueries({ queryKey: ["rooms"] });
    qc.invalidateQueries({ queryKey: ["room-rates"] });
    qc.invalidateQueries({ queryKey: ["rate-overrides"] });
    qc.invalidateQueries({ queryKey: ["integrations"] });
    qc.invalidateQueries({ queryKey: ["app-settings"] });
    qc.invalidateQueries({ queryKey: ["master-data"] });
  };

  const create = useMutation({
    mutationFn: (v: { room_number: string; floor: number; room_type: string; active: boolean }) => {
      if (!propertyId || propertyId === "all") {
        throw new Error("Please select a specific property to add a room.");
      }
      return createRoom({ ...v, property_id: propertyId });
    },
    onSuccess: () => { refresh(); setAdding(false); toast.success("Room added"); },
    onError: (e: any) => toast.error(e.message),
  });
  const update = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: any }) => updateRoom(id, patch),
    onSuccess: () => { refresh(); setEditing(null); toast.success("Updated"); },
    onError: (e: any) => toast.error(e.message),
  });
  const del = useMutation({
    mutationFn: deleteRoom,
    onSuccess: () => { refresh(); toast.success("Deleted"); },
    onError: (e: any) => toast.error(e.message),
  });

  const byFloor: Record<number, RoomRow[]> = {};
  for (const r of rooms) (byFloor[r.floor] ||= []).push(r);
  const floors = Object.keys(byFloor).map(Number).sort((a, b) => a - b);

  const categoryOptions = Array.from(
    new Set([
      ...rooms.map((r) => r.room_type),
      ...propertyRoomTypes.map((rt) => rt.name),
    ]),
  ).filter(Boolean);
  const countsByType = buildRoomTypeCounts(rooms, propertyRoomTypes);

  return (
    <>
      <Topbar title="Room Master" subtitle={`Manage room inventory · ${propertyName}`} />
      <div className="px-4 md:px-8 py-6 md:py-8 max-w-[1200px] space-y-6">
        {rawPropertyId === "all" && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card/60 p-2">
            <span className="text-xs text-muted-foreground px-1">Property:</span>
            {properties.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setSelectedPropertyId(p.id)}
                className={cn(
                  "rounded-md px-3 py-1.5 text-xs font-medium transition",
                  propertyId === p.id
                    ? "gold-gradient text-charcoal"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {p.name}
              </button>
            ))}
            {!propertyId && (
              <span className="text-xs text-amber-400 px-2">Select a property above to manage rooms.</span>
            )}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-1 rounded-lg border border-border bg-card/60 p-1 w-fit">
          <button
            type="button"
            onClick={() => setActiveTab("rooms")}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition",
              activeTab === "rooms" ? "gold-gradient text-charcoal" : "text-muted-foreground hover:text-foreground",
            )}
          >
            <BedDouble className="h-3.5 w-3.5" /> Rooms
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("categories")}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition",
              activeTab === "categories" ? "gold-gradient text-charcoal" : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Tag className="h-3.5 w-3.5" /> Room Categories
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("block-reasons")}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition",
              activeTab === "block-reasons" ? "gold-gradient text-charcoal" : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Ban className="h-3.5 w-3.5" /> Block Reasons
          </button>
        </div>

        {activeTab === "rooms" && (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              <Stat label="Total Rooms" value={rooms.length} />
              {countsByType.map((c) => (
                <Stat key={c.label} label={c.label} value={c.count} />
              ))}
            </div>

            <div className="grid grid-cols-2 sm:flex sm:flex-wrap sm:justify-end gap-2">
              <button
                type="button"
                onClick={() => setPlacardsOpen(true)}
                className="inline-flex items-center justify-center gap-2 rounded-md border border-border bg-card px-3 py-2 text-xs sm:text-sm font-medium hover:border-gold/50"
              >
                <Printer className="h-4 w-4 text-gold shrink-0" /> <span className="truncate">Print QR Placards</span>
              </button>
              <button onClick={() => setAdding(true)} disabled={!propertyId || propertyId === "all"} className="inline-flex items-center justify-center gap-2 rounded-md gold-gradient px-3 py-2 text-xs sm:text-sm font-medium text-charcoal disabled:opacity-50">
                <Plus className="h-4 w-4 shrink-0" /> Add Room
              </button>
            </div>

            {adding && (
              <RoomForm
                roomTypeOptions={categoryOptions}
                onCancel={() => setAdding(false)}
                onSave={(v) => create.mutate(v)}
                pending={create.isPending}
              />
            )}

            {isLoading ? (
              <div className="p-12 flex justify-center"><Loader2 className="h-6 w-6 animate-spin text-gold" /></div>
            ) : (
              floors.map((f) => (
                <div key={f} className="luxe-card rounded-xl p-5">
                  <h3 className="font-display text-lg mb-3">Floor {f}</h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                    {byFloor[f].map((r) => editing?.id === r.id ? (
                      <RoomForm key={r.id} initial={r} roomTypeOptions={categoryOptions}
                        onCancel={() => setEditing(null)}
                        onSave={(v) => update.mutate({ id: r.id, patch: v })}
                        onDelete={() => { if (confirm(`Delete room ${r.room_number}?`)) del.mutate(r.id); }}
                        pending={update.isPending}
                      />
                    ) : (
                      <div key={r.id}
                        className={cn(
                          "flex items-center justify-between gap-2 rounded-md border border-border bg-card/60 px-3 py-2",
                          !r.active && "opacity-50",
                        )}>
                        <div className="min-w-0">
                          <div className="text-sm font-medium">Room {r.room_number}</div>
                          <div className="text-[10px] text-muted-foreground">{r.room_type}{r.active ? "" : " · Inactive"}</div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => setGuideRoom(r)}
                            className="p-1.5 text-muted-foreground hover:text-gold"
                            title="Room QR & Guide"
                            aria-label={`Room ${r.room_number} QR & Guide`}
                          >
                            <QrCode className="h-3.5 w-3.5" />
                          </button>
                          <button onClick={() => setEditing(r)} className="p-1.5 text-muted-foreground hover:text-foreground"><Pencil className="h-3.5 w-3.5" /></button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))
            )}
          </>
        )}

        {activeTab === "categories" && (
          <RoomCategoriesTab
            propertyId={propertyId}
            rooms={rooms}
            roomRates={roomRates}
            loading={isLoading || ratesLoading}
            onChanged={refreshCategories}
          />
        )}

        {activeTab === "block-reasons" && (
          <BlockReasonsTab propertyId={propertyId} />
        )}
      </div>
      {guideRoom && (
        <RoomQrGuideDialog
          room={guideRoom}
          propertyId={propertyId}
          pending={update.isPending}
          onClose={() => setGuideRoom(null)}
          onRegenerateQr={() => {
            const nextToken = crypto.randomUUID();
            update.mutate(
              { id: guideRoom.id, patch: { service_qr_token: nextToken } },
              {
                onSuccess: () => {
                  setGuideRoom({ ...guideRoom, service_qr_token: nextToken } as any);
                  toast.success("Room QR regenerated — previous printed QR is now invalid");
                },
              },
            );
          }}
          onSave={(guide_notes) => {
            update.mutate(
              { id: guideRoom.id, patch: { guide_notes } },
              { onSuccess: () => setGuideRoom(null) },
            );
          }}
        />
      )}
      <RoomQrPlacardsModal
        open={placardsOpen}
        onOpenChange={setPlacardsOpen}
        rooms={rooms}
        propertyId={propertyId}
        propertyName={propertyName}
        receptionPhone={branding?.phone}
      />
    </>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="luxe-card rounded-xl p-4">
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className="font-display text-2xl gold-text-gradient">{value}</div>
    </div>
  );
}

const CUSTOM_CATEGORY_VALUE = "__custom__";

function RoomForm({ initial, roomTypeOptions, onCancel, onSave, onDelete, pending }: {
  initial?: RoomRow;
  roomTypeOptions: string[];
  onCancel: () => void;
  onSave: (v: { room_number: string; floor: number; room_type: string; active: boolean }) => void;
  onDelete?: () => void;
  pending?: boolean;
}) {
  const options = Array.from(new Set([...roomTypeOptions, ...(initial?.room_type ? [initial.room_type] : [])])).filter(Boolean);
  const [number, setNumber] = useState(initial?.room_number ?? "");
  const [floor, setFloor] = useState(initial?.floor ?? 1);
  const [type, setType] = useState(initial?.room_type ?? options[0] ?? "");
  const [customMode, setCustomMode] = useState(options.length === 0);
  const [customType, setCustomType] = useState(options.length === 0 ? (initial?.room_type ?? "") : "");
  const [active, setActive] = useState(initial?.active ?? true);
  const resolvedType = (customMode ? customType : type).trim();

  return (
    <div className="luxe-card rounded-xl p-4 space-y-3 col-span-full">
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
        <label className="block"><span className="block text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Number</span>
          <input className={inputCls} value={number} onChange={(e) => setNumber(e.target.value)} placeholder="e.g. 101" />
        </label>
        <label className="block"><span className="block text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Floor</span>
          <input type="text" inputMode="numeric" pattern="[0-9]*" className={inputCls} value={floor === 0 ? "" : String(floor)}
            onChange={(e) => { const raw = e.target.value.replace(/[^0-9]/g, ""); setFloor(raw === "" ? 0 : Number(raw)); }}
            onBlur={() => { if (!floor) setFloor(1); }} />
        </label>
        <label className="block"><span className="block text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Category</span>
          {!customMode ? (
            <select
              className={inputCls}
              value={type}
              onChange={(e) => {
                if (e.target.value === CUSTOM_CATEGORY_VALUE) {
                  setCustomMode(true);
                  setCustomType("");
                } else {
                  setType(e.target.value);
                }
              }}
            >
              {options.map((opt) => <option key={opt} value={opt}>{opt}</option>)}
              <option value={CUSTOM_CATEGORY_VALUE}>+ Custom Category…</option>
            </select>
          ) : (
            <div className="flex gap-1.5">
              <input
                className={inputCls}
                value={customType}
                onChange={(e) => setCustomType(e.target.value)}
                placeholder="e.g. Executive Suite"
                autoFocus
              />
              {options.length > 0 && (
                <button
                  type="button"
                  onClick={() => setCustomMode(false)}
                  className="px-2 rounded-md border border-border text-xs text-muted-foreground hover:text-foreground shrink-0"
                  title="Pick existing category"
                >
                  List
                </button>
              )}
            </div>
          )}
        </label>
        <label className="flex items-center gap-2 pt-1 sm:pt-5">
          <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
          <span className="text-xs">Active</span>
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2 pt-1">
        <button onClick={() => onSave({ room_number: number.trim(), floor, room_type: resolvedType, active })}
          disabled={!number.trim() || !resolvedType || pending}
          className="inline-flex items-center gap-1 rounded-md gold-gradient px-3 py-1.5 text-xs font-medium text-charcoal disabled:opacity-60">
          {pending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />} Save
        </button>
        <button onClick={onCancel} className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-3 py-1.5 text-xs">
          <X className="h-3.5 w-3.5" /> Cancel
        </button>
        {onDelete && (
          <button onClick={onDelete} className="ml-auto inline-flex items-center gap-1 rounded-md border border-border bg-card px-3 py-1.5 text-xs text-destructive hover:bg-destructive/10">
            <Trash2 className="h-3.5 w-3.5" /> Delete
          </button>
        )}
      </div>
    </div>
  );
}

function RoomQrGuideDialog({
  room,
  propertyId,
  pending,
  onClose,
  onRegenerateQr,
  onSave,
}: {
  room: RoomRow;
  propertyId: string;
  pending: boolean;
  onClose: () => void;
  onRegenerateQr: () => void;
  onSave: (notes: RoomGuideNotes) => void;
}) {
  const [notes, setNotes] = useState<RoomGuideNotes>(() => parseRoomGuideNotes((room as any).guide_notes));
  const portalBase = getGuestPortalUrl(room.property_id || resolveConcretePropertyId(propertyId), "").replace(/\/portal\/?$/, "");
  const qrToken = (room as any).service_qr_token as string | undefined;
  const qrUrl = qrToken
    ? `${portalBase}/portal?roomToken=${encodeURIComponent(qrToken)}`
    : `${portalBase}/portal?roomToken=<apply-migration-0076>`;

  return (
    <Dialog open onOpenChange={(o) => !o && !pending && onClose()}>
      <DialogContent className="max-w-lg max-h-[88vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Room {room.room_number} · QR Link &amp; Guide</DialogTitle>
          <DialogDescription>
            Guests scanning this secure QR link can request amenities/maintenance and view room instructions without exposing stay PII.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 py-1">
          <div className="rounded-md border border-border bg-secondary/40 p-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <span className="text-xs font-mono truncate">{qrUrl}</span>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                disabled={!qrToken || pending}
                onClick={() => {
                  void navigator.clipboard?.writeText(qrUrl);
                  toast.success("Room QR URL copied");
                }}
                className="inline-flex items-center gap-1 rounded border border-border bg-card px-2 py-1 text-xs hover:border-gold disabled:opacity-50"
              >
                <Copy className="h-3 w-3" /> Copy
              </button>
              <button
                type="button"
                disabled={pending}
                onClick={() => {
                  if (confirm(`Regenerate QR token for Room ${room.room_number}? The old printed QR will stop working.`)) {
                    onRegenerateQr();
                  }
                }}
                className="inline-flex items-center gap-1 rounded border border-border bg-card px-2 py-1 text-xs hover:border-amber-500 text-amber-400 disabled:opacity-50"
                title="Regenerate QR (Admin/Owner)"
              >
                <RefreshCw className="h-3 w-3" /> Regenerate QR
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <label className="block space-y-1">
              <span className="text-[11px] uppercase tracking-wider text-muted-foreground">Wi-Fi Network</span>
              <input className={inputCls} value={notes.wifi_ssid} onChange={(e) => setNotes({ ...notes, wifi_ssid: e.target.value })} placeholder="e.g. Excella_Guest" />
            </label>
            <label className="block space-y-1">
              <span className="text-[11px] uppercase tracking-wider text-muted-foreground">Wi-Fi Password</span>
              <input className={inputCls} value={notes.wifi_password} onChange={(e) => setNotes({ ...notes, wifi_password: e.target.value })} placeholder="e.g. welcome123" />
            </label>
          </div>
          <label className="block space-y-1">
            <span className="text-[11px] uppercase tracking-wider text-muted-foreground">TV / Remote Instructions</span>
            <input className={inputCls} value={notes.tv_instructions} onChange={(e) => setNotes({ ...notes, tv_instructions: e.target.value })} placeholder="e.g. Press Source twice for HDMI 2" />
          </label>
          <label className="block space-y-1">
            <span className="text-[11px] uppercase tracking-wider text-muted-foreground">AC / Climate Notes</span>
            <input className={inputCls} value={notes.ac_notes} onChange={(e) => setNotes({ ...notes, ac_notes: e.target.value })} placeholder="e.g. Cool mode 22°C recommended" />
          </label>
          <label className="block space-y-1">
            <span className="text-[11px] uppercase tracking-wider text-muted-foreground">Hot Water / Geyser</span>
            <input className={inputCls} value={notes.hot_water} onChange={(e) => setNotes({ ...notes, hot_water: e.target.value })} placeholder="e.g. Switch on geyser 10 mins before shower" />
          </label>
          <label className="block space-y-1">
            <span className="text-[11px] uppercase tracking-wider text-muted-foreground">Check-out / Other Notes</span>
            <input className={inputCls} value={notes.checkout_note} onChange={(e) => setNotes({ ...notes, checkout_note: e.target.value })} placeholder="e.g. Standard check-out 11:00 AM" />
          </label>
        </div>

        <DialogFooter className="gap-2">
          <button
            type="button"
            disabled={pending}
            onClick={() => onSave(notes)}
            className="inline-flex items-center gap-1.5 rounded-md gold-gradient px-4 py-2 text-xs font-medium text-charcoal disabled:opacity-60"
          >
            {pending && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Save Guide
          </button>
          <button type="button" onClick={onClose} className="rounded-md border border-border px-3 py-2 text-xs">
            Cancel
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RoomCategoriesTab({
  propertyId,
  rooms,
  roomRates,
  loading,
  onChanged,
}: {
  propertyId: string;
  rooms: RoomRow[];
  roomRates: any[];
  loading: boolean;
  onChanged: () => void;
}) {
  const locked = !propertyId || propertyId === "all";
  const categories = buildConsolidatedCategories(rooms, roomRates);
  const [newName, setNewName] = useState("");
  const [newRate, setNewRate] = useState("");
  const [renaming, setRenaming] = useState<ConsolidatedRoomCategory | null>(null);

  const addCat = useMutation({
    mutationFn: async () => {
      if (locked) throw new Error("Select a specific property to add a category.");
      const cleanName = newName.trim();
      const baseRate = Number(newRate);
      if (!cleanName) throw new Error("Category name is required.");
      if (!Number.isFinite(baseRate) || baseRate <= 0) throw new Error("Enter a valid default rate > ₹0.");
      await upsertRoomRate({ room_type: cleanName, default_rate: Math.round(baseRate), weekday_rate: null, weekend_rate: null }, propertyId);
    },
    onSuccess: () => {
      setNewName("");
      setNewRate("");
      onChanged();
      toast.success("Room category added");
    },
    onError: (e: any) => toast.error(e.message || "Failed to add category"),
  });

  const removeCat = useMutation({
    mutationFn: (name: string) => deleteRoomRate(name, propertyId),
    onSuccess: () => {
      onChanged();
      toast.success("Category deleted");
    },
    onError: (e: any) => toast.error(e.message || "Failed to delete category"),
  });

  return (
    <div className="space-y-4">
      <div className="luxe-card rounded-xl p-5 space-y-3">
        <div>
          <h3 className="font-display text-lg">Add Room Category</h3>
          <p className="text-xs text-muted-foreground">
            Categories are shared across Room Master, Rates & Pricing, OTA Mappings, and FabHotel Rates.
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex-1 min-w-[180px]">
            <span className="block text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Category Name</span>
            <input
              className={inputCls}
              placeholder="e.g. Executive Double Room"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              disabled={locked}
            />
          </label>
          <label className="w-36">
            <span className="block text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Default Rate (₹)</span>
            <input
              type="number"
              className={inputCls}
              placeholder="2500"
              value={newRate}
              onChange={(e) => setNewRate(e.target.value)}
              disabled={locked}
            />
          </label>
          <button
            type="button"
            onClick={() => addCat.mutate()}
            disabled={locked || addCat.isPending || !newName.trim() || !newRate}
            className="inline-flex items-center gap-1.5 rounded-md gold-gradient px-4 py-2 text-xs font-medium text-charcoal disabled:opacity-50"
          >
            {addCat.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />} Add Category
          </button>
        </div>
        {locked && (
          <p className="text-xs text-amber-400">Select a specific property above to add, rename, or delete categories.</p>
        )}
      </div>

      <div className="luxe-card rounded-xl p-5">
        <h3 className="font-display text-lg mb-3">Room Categories ({categories.length})</h3>
        {loading ? (
          <div className="p-8 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-gold" /></div>
        ) : categories.length === 0 ? (
          <div className="p-6 text-center text-sm text-muted-foreground">No room categories configured for this property yet.</div>
        ) : (
          <div className="divide-y divide-border rounded-lg border border-border overflow-hidden">
            {categories.map((c) => (
              <div key={c.name} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 bg-card/40">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium">{c.name}</span>
                    {!c.hasRate && c.roomCount > 0 && (
                      <span className="inline-flex items-center rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-400">
                        No rate set
                      </span>
                    )}
                    {c.roomCount === 0 && c.hasRate && (
                      <span className="inline-flex items-center rounded-full border border-border bg-secondary/50 px-2 py-0.5 text-[10px] text-muted-foreground">
                        No physical rooms
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {c.roomCount} physical room{c.roomCount === 1 ? "" : "s"} ·{" "}
                    {c.hasRate ? `Default ₹${Number(c.rateRow?.default_rate ?? 0).toLocaleString("en-IN")}` : "Rate not configured in Rates & Pricing"}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={locked}
                    onClick={() => setRenaming(c)}
                    className="inline-flex items-center gap-1 rounded-md border border-border px-2.5 py-1.5 text-xs hover:border-gold/50 disabled:opacity-50"
                  >
                    <Pencil className="h-3 w-3" /> Rename
                  </button>
                  <button
                    type="button"
                    disabled={locked || removeCat.isPending}
                    onClick={() => {
                      if (c.roomCount > 0) {
                        toast.error(`${c.roomCount} physical room${c.roomCount === 1 ? "" : "s"} still use "${c.name}". Reassign them in the Rooms tab first.`);
                        return;
                      }
                      if (confirm(`Delete room category "${c.name}" and its rate overrides?`)) {
                        removeCat.mutate(c.name);
                      }
                    }}
                    className="inline-flex items-center gap-1 rounded-md border border-destructive/40 px-2.5 py-1.5 text-xs text-destructive hover:bg-destructive/10 disabled:opacity-50"
                  >
                    <Trash2 className="h-3 w-3" /> Delete
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {renaming && (
        <RenameCategoryDialog
          propertyId={propertyId}
          category={renaming}
          onClose={() => setRenaming(null)}
          onRenamed={() => {
            setRenaming(null);
            onChanged();
          }}
        />
      )}
    </div>
  );
}

function RenameCategoryDialog({
  propertyId,
  category,
  onClose,
  onRenamed,
}: {
  propertyId: string;
  category: ConsolidatedRoomCategory;
  onClose: () => void;
  onRenamed: () => void;
}) {
  const [newName, setNewName] = useState(category.name);
  const { data: impact, isLoading } = useQuery({
    queryKey: ["rename-category-impact", propertyId, category.name],
    queryFn: () => getRenameCategoryImpact(category.name, propertyId),
  });

  const rename = useMutation({
    mutationFn: () => renameRoomCategory(category.name, newName, propertyId),
    onSuccess: (res) => {
      toast.success(
        `Renamed "${category.name}" → "${newName.trim()}" (${res.rooms_updated} rooms, ${res.overrides_updated} overrides updated)`,
      );
      onRenamed();
    },
    onError: (e: any) => toast.error(e.message || "Rename failed"),
  });

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Rename Room Category</DialogTitle>
          <DialogDescription>
            Atomically rename "{category.name}" across rooms, rates, overrides, OTA mappings, and FabHotel rate rules for this property.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <label className="block space-y-1">
            <span className="text-[11px] uppercase tracking-wider text-muted-foreground">New Category Name</span>
            <input
              className={inputCls}
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              autoFocus
            />
          </label>

          <div className="rounded-lg border border-border bg-secondary/30 p-3 text-xs space-y-1.5">
            {isLoading ? (
              <div className="flex items-center gap-2 text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> Checking impact…
              </div>
            ) : (
              <>
                <div>Will update <strong>{impact?.roomsCount ?? category.roomCount}</strong> physical room(s) and <strong>{impact?.futureOverridesCount ?? 0}</strong> future date override(s).</div>
                {((impact?.fabhotelsRulesCount ?? 0) > 0 || (impact?.integrationsCount ?? 0) > 0) && (
                  <div className="text-gold">
                    Also updating {impact?.fabhotelsRulesCount ?? 0} FabHotel rate rule(s) and {impact?.integrationsCount ?? 0} OTA room mapping(s) automatically.
                  </div>
                )}
              </>
            )}
            <div className="flex items-start gap-1.5 text-[11px] text-muted-foreground pt-1 border-t border-border/60">
              <AlertTriangle className="h-3.5 w-3.5 text-amber-400 shrink-0 mt-0.5" />
              <span>Historical bookings and quotes keep their original booked room label for audit accuracy.</span>
            </div>
          </div>
        </div>

        <DialogFooter className="gap-2">
          <button
            type="button"
            disabled={rename.isPending || !newName.trim() || newName.trim() === category.name}
            onClick={() => rename.mutate()}
            className="inline-flex items-center gap-1.5 rounded-md gold-gradient px-4 py-2 text-xs font-medium text-charcoal disabled:opacity-50"
          >
            {rename.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Confirm Rename
          </button>
          <button type="button" onClick={onClose} className="rounded-md border border-border px-3 py-2 text-xs">
            Cancel
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function BlockReasonsTab({ propertyId }: { propertyId: string }) {
  const qc = useQueryClient();
  const locked = !propertyId || propertyId === "all";
  const [newLabel, setNewLabel] = useState("");
  const { data: rows = [], isLoading } = useQuery({
    queryKey: ["master-data", "block_reason", propertyId || "none"],
    queryFn: () => listMasterData("block_reason", propertyId),
    enabled: !locked,
  });

  const invalidate = () => qc.invalidateQueries({ queryKey: ["master-data", "block_reason"] });

  const create = useMutation({
    mutationFn: () => {
      if (locked) throw new Error("Select a specific property to add a block reason.");
      const label = newLabel.trim();
      if (!label) throw new Error("Reason label is required.");
      const value = label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || `reason_${Date.now()}`;
      return createMasterData({
        category: "block_reason",
        value,
        label,
        sort_order: rows.length + 1,
        property_id: propertyId,
      });
    },
    onSuccess: () => {
      setNewLabel("");
      invalidate();
      toast.success("Block reason added");
    },
    onError: (e: any) => toast.error(e.message || "Failed to add block reason"),
  });

  const update = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Partial<Pick<MasterDataRow, "label" | "sort_order" | "active">> }) =>
      updateMasterData(id, patch),
    onSuccess: () => {
      invalidate();
      toast.success("Updated");
    },
    onError: (e: any) => toast.error(e.message || "Failed to update"),
  });

  const del = useMutation({
    mutationFn: deleteMasterData,
    onSuccess: () => {
      invalidate();
      toast.success("Deleted");
    },
    onError: (e: any) => toast.error(e.message || "Failed to delete"),
  });

  return (
    <div className="luxe-card rounded-xl p-5 space-y-4">
      <div>
        <h3 className="font-display text-lg">Block Reasons</h3>
        <p className="text-xs text-muted-foreground">
          Used in House View when blocking a room. Properties with no custom reasons fall back to system defaults.
        </p>
      </div>

      {locked ? (
        <p className="text-xs text-amber-400">Select a specific property above to manage Block Reasons.</p>
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            <input
              className={cn(inputCls, "flex-1 min-w-[200px]")}
              placeholder="e.g. Deep Cleaning"
              value={newLabel}
              onChange={(e) => setNewLabel(e.target.value)}
            />
            <button
              type="button"
              onClick={() => create.mutate()}
              disabled={create.isPending || !newLabel.trim()}
              className="inline-flex items-center gap-1.5 rounded-md gold-gradient px-4 py-2 text-xs font-medium text-charcoal disabled:opacity-50"
            >
              {create.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />} Add Reason
            </button>
          </div>

          {isLoading ? (
            <div className="p-8 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-gold" /></div>
          ) : rows.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border p-4 text-xs text-muted-foreground">
              No custom block reasons for this property yet. House View is currently using defaults (Maintenance, AC Repair, Plumbing, Deep Cleaning, Owner Use, Other).
            </div>
          ) : (
            <div className="divide-y divide-border rounded-lg border border-border overflow-hidden">
              {rows.map((r) => (
                <div key={r.id} className="flex flex-wrap items-center gap-2 p-2.5 bg-card/40">
                  <input
                    className="flex-1 min-w-[160px] bg-input/60 border border-border rounded-md px-2 py-1.5 text-sm"
                    defaultValue={r.label}
                    onBlur={(e) => {
                      const next = e.target.value.trim();
                      if (next && next !== r.label) update.mutate({ id: r.id, patch: { label: next } });
                    }}
                  />
                  <input
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    className="w-16 bg-input/60 border border-border rounded-md px-2 py-1.5 text-xs"
                    defaultValue={r.sort_order}
                    onBlur={(e) => {
                      const v = Number(e.target.value.replace(/[^0-9]/g, "") || "0");
                      if (v !== r.sort_order) update.mutate({ id: r.id, patch: { sort_order: v } });
                    }}
                    title="Sort order"
                  />
                  <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <input
                      type="checkbox"
                      className="h-4 w-4 accent-gold"
                      checked={r.active}
                      onChange={(e) => update.mutate({ id: r.id, patch: { active: e.target.checked } })}
                    />
                    Active
                  </label>
                  <button
                    type="button"
                    onClick={() => { if (confirm(`Delete block reason "${r.label}"?`)) del.mutate(r.id); }}
                    className="p-1.5 rounded hover:bg-destructive/10 text-muted-foreground hover:text-destructive"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
