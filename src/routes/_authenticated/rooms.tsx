import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Topbar } from "@/components/topbar";
import { AdminOnly } from "@/components/admin-only";
import { listRooms, createRoom, updateRoom, deleteRoom, type RoomRow } from "@/lib/rooms-api";
import { resolveConcretePropertyId, useActivePropertyId, useProperty } from "@/context/property-context";
import { usePropertyRoomTypes } from "@/hooks/use-property-room-types";
import { getGuestPortalUrl, getPropertyDisplayName } from "@/lib/property-domain";
import { Loader2, Plus, Trash2, Pencil, Save, X, QrCode, Copy, RefreshCw, Printer, Tag, Shield } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { parseRoomGuideNotes, type RoomGuideNotes } from "@/lib/guest-service-desk";
import { RoomQrPlacardsModal } from "@/components/service-desk/room-qr-placard";
import { getBrandingSettings } from "@/lib/app-settings-api";
import { listRoomRates, listRateOverrides } from "@/lib/rates-api";
import { listMasterData, createMasterData, updateMasterData, deleteMasterData } from "@/lib/master-data-api";
import { useUserRole } from "@/hooks/use-role";
import {
  AddCategoryRateDialog,
  DeleteCategoryDialog,
  RenameCategoryDialog,
} from "@/components/rooms/room-category-dialogs";
import { toast } from "sonner";
import { cn, toLocalYMD } from "@/lib/utils";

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
  const isGroupView = rawPropertyId === "all";
  const { properties, activeProperty } = useProperty();
  const { role } = useUserRole();
  const isSuperAdmin = role === "admin";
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
  const { data: roomRates = [] } = useQuery({
    queryKey: ["room-rates", propertyId || "none"],
    queryFn: () => listRoomRates(propertyId),
    enabled: Boolean(propertyId),
  });
  const todayYmd = toLocalYMD();
  const { data: futureOverrides = [] } = useQuery({
    queryKey: ["rate-overrides", propertyId || "none", "future", todayYmd],
    queryFn: () => listRateOverrides({ from: todayYmd, propertyId }),
    enabled: Boolean(propertyId),
  });
  const [editing, setEditing] = useState<RoomRow | null>(null);
  const [guideRoom, setGuideRoom] = useState<RoomRow | null>(null);
  const [placardsOpen, setPlacardsOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [addCatOpen, setAddCatOpen] = useState(false);
  const [renameCat, setRenameCat] = useState<string | null>(null);
  const [deleteCat, setDeleteCat] = useState<string | null>(null);
  const { data: branding } = useQuery({
    queryKey: ["branding-settings", propertyId],
    queryFn: () => getBrandingSettings(propertyId),
    staleTime: 60_000,
  });

  const refresh = () => { qc.invalidateQueries({ queryKey: ["rooms"] }); };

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
  const rateByCategory = new Map<string, number>();
  for (const rr of roomRates) {
    rateByCategory.set(rr.room_type.trim().toLowerCase(), Number(rr.default_rate) || 0);
  }
  const categoryList = Array.from(
    new Set([
      ...roomRates.map((rr) => rr.room_type.trim()),
      ...rooms.map((r) => r.room_type.trim()),
    ]),
  ).filter(Boolean);
  const canMutateCategories = !isGroupView && Boolean(propertyId);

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
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
          <Stat label="Total Rooms" value={rooms.length} />
          {countsByType.map((c) => (
            <Stat key={c.label} label={c.label} value={c.count} />
          ))}
        </div>

        {/* Room Categories Management */}
        <div className="luxe-card rounded-xl p-4 sm:p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-display text-base sm:text-lg flex items-center gap-2">
                <Tag className="h-4 w-4 text-gold" /> Room Categories
              </h3>
              <p className="text-xs text-muted-foreground">
                Add, rename, or remove sellable room categories for {propertyName}.
              </p>
            </div>
            <button
              type="button"
              disabled={!canMutateCategories}
              onClick={() => setAddCatOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-md gold-gradient px-3 py-1.5 text-xs font-medium text-charcoal disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" /> Add Category
            </button>
          </div>
          {isGroupView && (
            <div className="text-xs text-amber-400">
              Group View active — select a specific hotel in the top switcher to add, rename, or delete categories.
            </div>
          )}
          {!propertyId ? (
            <div className="text-xs text-muted-foreground">Select a property to view categories.</div>
          ) : categoryList.length === 0 ? (
            <div className="text-xs text-muted-foreground">No room categories yet.</div>
          ) : (
            <div className="divide-y divide-border rounded-md border border-border">
              {categoryList.map((cat) => {
                const roomCount = rooms.filter((r) => r.room_type === cat).length;
                const savedRate = rateByCategory.get(cat.toLowerCase());
                return (
                  <div key={cat} className="px-3 py-2.5 flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-medium">{cat}</span>
                        {savedRate == null ? (
                          <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-400">
                            No rate set
                          </span>
                        ) : (
                          <span className="text-xs text-muted-foreground tabular-nums">
                            Default ₹{savedRate.toLocaleString("en-IN")}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-muted-foreground">
                        {roomCount} physical room{roomCount === 1 ? "" : "s"}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={!canMutateCategories}
                        onClick={() => setRenameCat(cat)}
                        className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2.5 py-1 text-xs hover:border-gold/50 disabled:opacity-50"
                        title={`Rename ${cat}`}
                      >
                        <Pencil className="h-3 w-3" /> Rename
                      </button>
                      <button
                        type="button"
                        disabled={!canMutateCategories}
                        onClick={() => setDeleteCat(cat)}
                        className="inline-flex items-center gap-1 rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1 text-xs text-destructive hover:bg-destructive/20 disabled:opacity-50"
                        title={`Delete ${cat}`}
                      >
                        <Trash2 className="h-3 w-3" /> Delete
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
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

        {/* Block Reasons Management (Super Admin writes only; Owner read-only) */}
        <BlockReasonsCard
          propertyId={propertyId}
          propertyName={propertyName}
          isGroupView={isGroupView}
          isSuperAdmin={isSuperAdmin}
        />
      </div>
      {addCatOpen && propertyId && (
        <AddCategoryRateDialog propertyId={propertyId} onClose={() => setAddCatOpen(false)} />
      )}
      {renameCat && propertyId && (
        <RenameCategoryDialog
          propertyId={propertyId}
          oldName={renameCat}
          roomsCount={rooms.filter((r) => r.room_type.trim().toLowerCase() === renameCat.trim().toLowerCase()).length}
          futureOverridesCount={
            futureOverrides.filter((o) => o.room_type.trim().toLowerCase() === renameCat.trim().toLowerCase()).length
          }
          onClose={() => setRenameCat(null)}
        />
      )}
      {deleteCat && propertyId && (
        <DeleteCategoryDialog
          propertyId={propertyId}
          categoryName={deleteCat}
          roomsUsingCount={rooms.filter((r) => r.room_type === deleteCat).length}
          hasRateRow={rateByCategory.has(deleteCat.toLowerCase())}
          onClose={() => setDeleteCat(null)}
        />
      )}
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

function BlockReasonsCard({
  propertyId,
  propertyName,
  isGroupView,
  isSuperAdmin,
}: {
  propertyId: string;
  propertyName: string;
  isGroupView: boolean;
  isSuperAdmin: boolean;
}) {
  const qc = useQueryClient();
  const [newLabel, setNewLabel] = useState("");
  const { data: rows = [], isLoading } = useQuery({
    queryKey: ["master-data", "block_reason", propertyId || "none"],
    queryFn: () => listMasterData("block_reason", propertyId),
    enabled: Boolean(propertyId),
  });

  const canEdit = isSuperAdmin && !isGroupView && Boolean(propertyId);
  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ["master-data", "block_reason"] });
  };

  const createMut = useMutation({
    mutationFn: () => {
      const label = newLabel.trim();
      const value = label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || label;
      return createMasterData({
        property_id: propertyId,
        category: "block_reason",
        value,
        label,
        sort_order: (rows.at(-1)?.sort_order ?? 0) + 10,
      });
    },
    onSuccess: () => {
      setNewLabel("");
      invalidate();
      toast.success("Block reason added");
    },
    onError: (e: any) => toast.error(e?.message ?? "Could not add block reason"),
  });

  const updateMut = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: { label?: string; active?: boolean } }) =>
      updateMasterData(id, patch),
    onSuccess: () => invalidate(),
    onError: (e: any) => toast.error(e?.message ?? "Could not update block reason"),
  });

  const delMut = useMutation({
    mutationFn: (id: string) => deleteMasterData(id),
    onSuccess: () => {
      invalidate();
      toast.success("Block reason deleted");
    },
    onError: (e: any) => toast.error(e?.message ?? "Could not delete block reason"),
  });

  return (
    <div className="luxe-card rounded-xl p-4 sm:p-5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-display text-base sm:text-lg flex items-center gap-2">
            <Shield className="h-4 w-4 text-gold" /> Block Reasons
          </h3>
          <p className="text-xs text-muted-foreground">
            Reasons shown in the House View Block Room dropdown for {propertyName}.
          </p>
        </div>
        {!isSuperAdmin && (
          <span className="rounded-full border border-border bg-secondary/40 px-2.5 py-0.5 text-[10px] uppercase tracking-wider text-muted-foreground">
            Super Admin only to edit
          </span>
        )}
      </div>

      {isGroupView && (
        <div className="text-xs text-amber-400">
          Group View active — select a specific hotel in the top switcher to manage block reasons.
        </div>
      )}

      {isSuperAdmin && (
        <div className="flex flex-col sm:flex-row gap-2">
          <input
            className={inputCls}
            disabled={!canEdit}
            placeholder="e.g. Pest Control, Electrical Work"
            value={newLabel}
            onChange={(e) => setNewLabel(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && newLabel.trim() && canEdit) createMut.mutate();
            }}
          />
          <button
            type="button"
            disabled={!canEdit || !newLabel.trim() || createMut.isPending}
            onClick={() => createMut.mutate()}
            className="shrink-0 inline-flex items-center justify-center gap-1.5 rounded-md gold-gradient px-4 py-2 text-xs font-medium text-charcoal disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" /> Add Reason
          </button>
        </div>
      )}

      {!propertyId ? (
        <div className="text-xs text-muted-foreground">Select a property to view block reasons.</div>
      ) : isLoading ? (
        <div className="py-4 flex justify-center">
          <Loader2 className="h-4 w-4 animate-spin text-gold" />
        </div>
      ) : rows.length === 0 ? (
        <div className="text-xs text-muted-foreground">
          No custom block reasons configured for {propertyName}. House View uses the default presets (Maintenance, AC Repair, Plumbing, Deep Cleaning, Owner Use).
        </div>
      ) : (
        <div className="divide-y divide-border rounded-md border border-border">
          {rows.map((r) => (
            <div key={r.id} className="px-3 py-2 flex flex-wrap items-center justify-between gap-2">
              {canEdit ? (
                <input
                  className="w-full sm:w-auto sm:flex-1 min-w-0 bg-input/60 border border-border rounded-md px-2 py-1 text-sm"
                  defaultValue={r.label}
                  onBlur={(e) => {
                    const v = e.target.value.trim();
                    if (v && v !== r.label) updateMut.mutate({ id: r.id, patch: { label: v } });
                  }}
                />
              ) : (
                <span className={cn("text-sm", !r.active && "line-through text-muted-foreground")}>{r.label}</span>
              )}
              <div className="flex items-center gap-2 shrink-0">
                {canEdit ? (
                  <>
                    <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                      <input
                        type="checkbox"
                        className="h-4 w-4 accent-gold"
                        checked={r.active}
                        onChange={(e) => updateMut.mutate({ id: r.id, patch: { active: e.target.checked } })}
                      />
                      Active
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        if (confirm(`Delete block reason "${r.label}"?`)) delMut.mutate(r.id);
                      }}
                      className="p-1.5 rounded hover:bg-destructive/10 text-muted-foreground hover:text-destructive"
                      title={`Delete ${r.label}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </>
                ) : (
                  <span className="text-[11px] text-muted-foreground">{r.active ? "Active" : "Inactive"}</span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
