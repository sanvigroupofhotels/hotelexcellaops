import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Camera, CheckCircle2, Image as ImageIcon, Loader2, PackagePlus, Plus, X, XCircle } from "lucide-react";
import { toast } from "sonner";
import {
  createHkRestockRequest,
  createLostAndFoundItem,
  getHkPhotoSignedUrl,
  listHkRestockRequests,
  listLostAndFoundItems,
  LOST_AND_FOUND_CATEGORIES,
  updateHkRestockStatus,
  updateLostAndFoundStatus,
  uploadHkPhoto,
  type HkRestockPriority,
  type LostAndFoundStatus,
} from "@/lib/hk-ops-api";
import { cn } from "@/lib/utils";

export function LostAndFoundPanel({
  propertyId,
  rooms,
  staffId,
  staffName,
  canManageStatus,
}: {
  propertyId: string;
  rooms: Array<{ id: string; room_number: string }>;
  staffId?: string | null;
  staffName?: string | null;
  canManageStatus: boolean;
}) {
  const qc = useQueryClient();
  const [statusFilter, setStatusFilter] = useState<"all" | LostAndFoundStatus>("stored");
  const [adding, setAdding] = useState(false);
  const [desc, setDesc] = useState("");
  const [category, setCategory] = useState<string>("General");
  const [roomId, setRoomId] = useState("");
  const [location, setLocation] = useState("");
  const [notes, setNotes] = useState("");
  const [photoPath, setPhotoPath] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const itemsQ = useQuery({
    queryKey: ["lost-and-found", propertyId],
    queryFn: () => listLostAndFoundItems(propertyId),
  });

  const roomById = new Map(rooms.map((r) => [r.id, r.room_number]));
  const items = (itemsQ.data ?? []).filter((it) => statusFilter === "all" || it.status === statusFilter);

  const createMut = useMutation({
    mutationFn: () =>
      createLostAndFoundItem({
        property_id: propertyId,
        room_id: roomId || null,
        item_description: desc,
        category,
        found_location: location || null,
        found_by_staff_id: staffId ?? null,
        found_by_name: staffName ?? null,
        photo_path: photoPath,
        notes: notes || null,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["lost-and-found"] });
      setAdding(false);
      setDesc("");
      setRoomId("");
      setLocation("");
      setNotes("");
      setPhotoPath(null);
      toast.success("Lost & Found item logged");
    },
    onError: (e: any) => toast.error(e?.message || "Could not save item"),
  });

  const statusMut = useMutation({
    mutationFn: ({ id, status, claimed_by_name }: { id: string; status: LostAndFoundStatus; claimed_by_name?: string }) =>
      updateLostAndFoundStatus(id, { status, claimed_by_name }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["lost-and-found"] });
      toast.success("Item status updated");
    },
    onError: (e: any) => toast.error(e?.message || "Could not update status"),
  });

  async function handlePhotoUpload(file: File) {
    setUploading(true);
    try {
      const path = await uploadHkPhoto({ propertyId, folder: "lost-and-found", file });
      setPhotoPath(path);
      toast.success("Photo attached");
    } catch (e: any) {
      toast.error(e?.message || "Photo upload failed");
    } finally {
      setUploading(false);
    }
  }

  async function handleViewPhoto(path: string) {
    const url = await getHkPhotoSignedUrl(path);
    if (!url) {
      toast.error("Could not load photo");
      return;
    }
    setPreviewUrl(url);
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex gap-1.5 flex-wrap">
          {(["stored", "claimed", "disposed", "all"] as const).map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={cn(
                "px-2.5 py-1 rounded-full text-[11px] font-medium border capitalize transition",
                statusFilter === st
                  ? "border-gold bg-gold-soft text-gold"
                  : "border-border text-muted-foreground hover:text-foreground",
              )}
            >
              {st}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => setAdding((v) => !v)}
          className="inline-flex items-center gap-1 rounded-md border border-gold/50 bg-gold-soft px-3 py-1.5 text-xs font-semibold text-gold"
        >
          {adding ? <X className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
          {adding ? "Close" : "Log Item"}
        </button>
      </div>

      {adding && (
        <div className="luxe-card rounded-xl p-4 space-y-3 border border-gold/30">
          <input
            value={desc}
            onChange={(e) => setDesc(e.target.value)}
            placeholder="Item description * (e.g. Black iPhone charger)"
            className="w-full rounded-md border border-border bg-input/60 px-3 py-2 text-base md:text-sm"
          />
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="rounded-md border border-border bg-input/60 px-3 py-2 text-base md:text-sm"
            >
              {LOST_AND_FOUND_CATEGORIES.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
            <select
              value={roomId}
              onChange={(e) => setRoomId(e.target.value)}
              className="rounded-md border border-border bg-input/60 px-3 py-2 text-base md:text-sm"
            >
              <option value="">Room (optional)</option>
              {rooms.map((r) => (
                <option key={r.id} value={r.id}>Room {r.room_number}</option>
              ))}
            </select>
            <input
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              placeholder="Location (e.g. Lobby, Under bed)"
              className="rounded-md border border-border bg-input/60 px-3 py-2 text-base md:text-sm"
            />
          </div>
          <input
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Notes (optional)"
            className="w-full rounded-md border border-border bg-input/60 px-3 py-2 text-base md:text-sm"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                capture="environment"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handlePhotoUpload(f);
                  e.target.value = "";
                }}
              />
              <button
                type="button"
                disabled={uploading}
                onClick={() => fileRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-xs hover:bg-muted disabled:opacity-50"
              >
                {uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Camera className="h-3.5 w-3.5 text-gold" />}
                {photoPath ? "Photo Attached" : "Attach Photo"}
              </button>
            </div>
            <button
              type="button"
              disabled={!desc.trim() || createMut.isPending || uploading}
              onClick={() => createMut.mutate()}
              className="rounded-md gold-gradient px-4 py-1.5 text-xs font-semibold text-charcoal disabled:opacity-50"
            >
              {createMut.isPending ? "Saving…" : "Save Item"}
            </button>
          </div>
        </div>
      )}

      {itemsQ.isLoading ? (
        <div className="py-10 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-gold" /></div>
      ) : items.length === 0 ? (
        <div className="luxe-card rounded-xl p-8 text-center text-xs text-muted-foreground">
          No {statusFilter === "all" ? "" : `${statusFilter} `}lost &amp; found items yet.
        </div>
      ) : (
        <div className="space-y-2">
          {items.map((it) => (
            <div key={it.id} className="luxe-card rounded-xl p-3.5 space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-sm font-medium">{it.item_description}</div>
                  <div className="text-[11px] text-muted-foreground">
                    {it.category}
                    {it.room_id ? ` · Room ${roomById.get(it.room_id) ?? "?"}` : ""}
                    {it.found_location ? ` · ${it.found_location}` : ""}
                    {it.found_by_name ? ` · Found by ${it.found_by_name}` : ""}
                  </div>
                  {it.claimed_by_name && (
                    <div className="text-[11px] text-emerald-700 dark:text-emerald-400">
                      Claimed by {it.claimed_by_name}
                    </div>
                  )}
                </div>
                <span className={cn(
                  "shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider border",
                  it.status === "stored" && "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300",
                  it.status === "claimed" && "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
                  it.status === "disposed" && "border-border bg-muted text-muted-foreground",
                )}>
                  {it.status}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                {it.photo_path && (
                  <button
                    type="button"
                    onClick={() => void handleViewPhoto(it.photo_path!)}
                    className="inline-flex items-center gap-1 rounded-md border border-border px-2.5 py-1 text-[11px] hover:bg-muted"
                  >
                    <ImageIcon className="h-3 w-3 text-gold" /> View Photo
                  </button>
                )}
                {canManageStatus && it.status === "stored" && (
                  <>
                    <button
                      type="button"
                      disabled={statusMut.isPending}
                      onClick={() => {
                        const who = window.prompt("Name of guest / person claiming item:");
                        if (!who?.trim()) return;
                        statusMut.mutate({ id: it.id, status: "claimed", claimed_by_name: who.trim() });
                      }}
                      className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300 disabled:opacity-50"
                    >
                      <CheckCircle2 className="h-3 w-3" /> Mark Claimed
                    </button>
                    <button
                      type="button"
                      disabled={statusMut.isPending}
                      onClick={() => {
                        if (!window.confirm("Mark this item as disposed?")) return;
                        statusMut.mutate({ id: it.id, status: "disposed" });
                      }}
                      className="inline-flex items-center gap-1 rounded-md border border-border px-2.5 py-1 text-[11px] text-muted-foreground hover:text-destructive disabled:opacity-50"
                    >
                      <XCircle className="h-3 w-3" /> Dispose
                    </button>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {previewUrl && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/80 p-4"
          onClick={() => setPreviewUrl(null)}
        >
          <div className="relative max-w-md w-full" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => setPreviewUrl(null)}
              className="absolute -top-10 right-0 rounded-full bg-black/70 p-2 text-white"
            >
              <X className="h-4 w-4" />
            </button>
            <img src={previewUrl} alt="Lost & Found" className="w-full rounded-xl border border-border object-contain max-h-[80vh]" />
          </div>
        </div>
      )}
    </div>
  );
}

export function RestockRequestsPanel({
  propertyId,
  rooms,
  userId,
  staffName,
  canManageStatus,
}: {
  propertyId: string;
  rooms: Array<{ id: string; room_number: string }>;
  userId?: string | null;
  staffName?: string | null;
  canManageStatus: boolean;
}) {
  const qc = useQueryClient();
  const [itemName, setItemName] = useState("");
  const [qty, setQty] = useState("2");
  const [priority, setPriority] = useState<HkRestockPriority>("normal");
  const [roomId, setRoomId] = useState("");
  const [notes, setNotes] = useState("");

  const reqQ = useQuery({
    queryKey: ["hk-restock-requests", propertyId],
    queryFn: () => listHkRestockRequests(propertyId),
  });

  const roomById = new Map(rooms.map((r) => [r.id, r.room_number]));
  const rows = reqQ.data ?? [];

  const createMut = useMutation({
    mutationFn: () =>
      createHkRestockRequest({
        property_id: propertyId,
        room_id: roomId || null,
        item_name: itemName,
        quantity: Number(qty) || 1,
        priority,
        requested_by_user_id: userId ?? null,
        requested_by_name: staffName ?? null,
        notes: notes || null,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["hk-restock-requests"] });
      setItemName("");
      setQty("2");
      setRoomId("");
      setNotes("");
      toast.success("Restock request sent");
    },
    onError: (e: any) => toast.error(e?.message || "Could not submit request"),
  });

  const statusMut = useMutation({
    mutationFn: ({ id, status }: { id: string; status: "fulfilled" | "cancelled" }) =>
      updateHkRestockStatus(id, { status, fulfilled_by_name: staffName ?? null }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["hk-restock-requests"] });
      toast.success("Request updated");
    },
    onError: (e: any) => toast.error(e?.message || "Could not update request"),
  });

  return (
    <div className="space-y-4">
      <div className="luxe-card rounded-xl p-4 space-y-3 border border-gold/20">
        <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
          <PackagePlus className="h-3.5 w-3.5 text-gold" /> Request Linen or Amenity Restock
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
          <input
            value={itemName}
            onChange={(e) => setItemName(e.target.value)}
            placeholder="Item * (e.g. Bath Towels, Soap)"
            className="sm:col-span-2 rounded-md border border-border bg-input/60 px-3 py-2 text-base md:text-sm"
          />
          <input
            type="number"
            min={1}
            value={qty}
            onChange={(e) => setQty(e.target.value)}
            placeholder="Qty"
            className="rounded-md border border-border bg-input/60 px-3 py-2 text-base md:text-sm"
          />
          <select
            value={priority}
            onChange={(e) => setPriority(e.target.value as HkRestockPriority)}
            className="rounded-md border border-border bg-input/60 px-3 py-2 text-base md:text-sm"
          >
            <option value="low">Low</option>
            <option value="normal">Normal</option>
            <option value="urgent">Urgent</option>
          </select>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <select
            value={roomId}
            onChange={(e) => setRoomId(e.target.value)}
            className="rounded-md border border-border bg-input/60 px-3 py-2 text-base md:text-sm"
          >
            <option value="">Floor / Store (optional)</option>
            {rooms.map((r) => (
              <option key={r.id} value={r.id}>Room {r.room_number}</option>
            ))}
          </select>
          <input
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Notes (optional)"
            className="sm:col-span-2 rounded-md border border-border bg-input/60 px-3 py-2 text-base md:text-sm"
          />
        </div>
        <div className="flex justify-end">
          <button
            type="button"
            disabled={!itemName.trim() || createMut.isPending}
            onClick={() => createMut.mutate()}
            className="rounded-md gold-gradient px-4 py-1.5 text-xs font-semibold text-charcoal disabled:opacity-50"
          >
            {createMut.isPending ? "Sending…" : "Send Request"}
          </button>
        </div>
      </div>

      {reqQ.isLoading ? (
        <div className="py-10 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-gold" /></div>
      ) : rows.length === 0 ? (
        <div className="luxe-card rounded-xl p-8 text-center text-xs text-muted-foreground">
          No restock requests yet.
        </div>
      ) : (
        <div className="space-y-2">
          {rows.map((r) => (
            <div key={r.id} className="luxe-card rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-sm font-medium">
                  {r.quantity}× {r.item_name}
                  <span className={cn(
                    "ml-2 rounded-full px-2 py-0.5 text-[10px] uppercase font-semibold border",
                    r.priority === "urgent" && "border-destructive/40 bg-destructive/10 text-destructive",
                    r.priority === "normal" && "border-border text-muted-foreground",
                    r.priority === "low" && "border-border/60 text-muted-foreground/70",
                  )}>
                    {r.priority}
                  </span>
                </div>
                <div className="text-[11px] text-muted-foreground">
                  {r.room_id ? `Room ${roomById.get(r.room_id) ?? "?"}` : "Floor / Store"}
                  {r.requested_by_name ? ` · By ${r.requested_by_name}` : ""}
                  {r.fulfilled_by_name ? ` · Fulfilled by ${r.fulfilled_by_name}` : ""}
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span className={cn(
                  "rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase border",
                  r.status === "pending" && "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300",
                  r.status === "fulfilled" && "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
                  r.status === "cancelled" && "border-border text-muted-foreground",
                )}>
                  {r.status}
                </span>
                {canManageStatus && r.status === "pending" && (
                  <>
                    <button
                      type="button"
                      disabled={statusMut.isPending}
                      onClick={() => statusMut.mutate({ id: r.id, status: "fulfilled" })}
                      className="rounded-md border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300 disabled:opacity-50"
                    >
                      Fulfil
                    </button>
                    <button
                      type="button"
                      disabled={statusMut.isPending}
                      onClick={() => statusMut.mutate({ id: r.id, status: "cancelled" })}
                      className="rounded-md border border-border px-2 py-1 text-[11px] text-muted-foreground hover:text-destructive disabled:opacity-50"
                    >
                      Cancel
                    </button>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
