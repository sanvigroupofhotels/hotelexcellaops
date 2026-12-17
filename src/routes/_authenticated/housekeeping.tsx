/**
 * Housekeeping — Today's Tasks.
 *
 * The one and only surface for the `housekeeping` role. FO Staff / admin
 * also reach it (from House View, or via the sidebar entry) but do not land
 * here after login. Design refs: §5.1, §5.2, §5.3.
 */
import { createFileRoute, Link, Navigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2, ChevronRight, Brush, Sparkles, ArrowLeft, Plus, X, History as HistoryIcon, Camera, CheckCircle2, RotateCcw, WifiOff } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { getBusinessDate } from "@/lib/night-audit-api";
import { listRooms } from "@/lib/rooms-api";
import { listInventoryItems } from "@/lib/inventory-items-api";
import { listLinenTypes } from "@/lib/linen-master-api";
import { listHkIssueTypes } from "@/lib/hk-issue-types-api";
import { listTasksForDate, startTask, completeTask, skipTask, createManualTask, type HkTaskRow, type HkSkipReason, type HkTaskType } from "@/lib/hk-tasks";
import { useHkWorkingAs } from "@/hooks/use-hk-working-as";
import { useCurrentStaff } from "@/hooks/use-current-staff";
import { useUserRole } from "@/hooks/use-role";
import { usePermissions } from "@/hooks/use-permissions";
import { useActivePropertyId } from "@/context/property-context";
import { NumField } from "@/components/num-field";
import { useHkTaskDraftAutoSave, loadHkDraft, clearHkDraft } from "@/hooks/use-hk-task-draft";
import { cn } from "@/lib/utils";
import { FloatingFaceKioskButton } from "@/components/floating-face-kiosk-button";
import { LostAndFoundPanel, RestockRequestsPanel } from "@/components/housekeeping/hk-ops-panels";
import { inspectHousekeepingTask, uploadHkPhoto } from "@/lib/hk-ops-api";
import { StaffVoiceIntakeButton } from "@/components/service-desk/staff-voice-intake";
import {
  enqueueOfflineTaskCompletion,
  flushOfflineTaskQueue,
  isLikelyNetworkError,
  readOfflineTaskQueue,
} from "@/lib/hk-offline-queue";

export const Route = createFileRoute("/_authenticated/housekeeping")({
  component: GatedHousekeepingPage,
});

function GatedHousekeepingPage() {
  const { isKitchen, isLoading: roleLoading } = useUserRole();
  if (!roleLoading && isKitchen) return <Navigate to="/kitchen" replace />;
  return <HousekeepingPage />;
}

function HousekeepingPage() {
  const qc = useQueryClient();
  const activePropertyId = useActivePropertyId();
  const { has } = usePermissions();
  const { data: businessDate } = useQuery({
    queryKey: ["business-date", activePropertyId],
    queryFn: () => getBusinessDate(undefined, activePropertyId),
    staleTime: 30_000,
  });

  const { data: tasks = [], isLoading: tLoading } = useQuery({
    queryKey: ["hk-tasks", businessDate, activePropertyId],
    queryFn: () => listTasksForDate(businessDate as string, undefined, activePropertyId),
    enabled: !!businessDate,
    refetchInterval: 30_000,
  });
  const { data: rooms = [] } = useQuery({
    queryKey: ["rooms", "active", activePropertyId],
    queryFn: () => listRooms(true, activePropertyId),
    staleTime: 60_000,
  });

  const [openTaskId, setOpenTaskId] = useState<string | null>(null);
  const [manualOpen, setManualOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<"tasks" | "lost-found" | "restock">("tasks");
  const [queuedCount, setQueuedCount] = useState(() => readOfflineTaskQueue().length);
  const [syncingQueue, setSyncingQueue] = useState(false);
  const openTask = tasks.find((t) => t.id === openTaskId) ?? null;

  const syncOfflineQueue = async () => {
    setSyncingQueue(true);
    try {
      const res = await flushOfflineTaskQueue((tid, payload) => completeTask(tid, payload));
      setQueuedCount(res.remaining.length);
      if (res.synced > 0) {
        toast.success(`Synced ${res.synced} offline completion(s)`);
        qc.invalidateQueries({ queryKey: ["hk-tasks"] });
        qc.invalidateQueries({ queryKey: ["rooms"] });
      }
      if (res.failed > 0) {
        toast.error(`${res.failed} completion(s) still waiting to sync`);
      }
    } finally {
      setSyncingQueue(false);
    }
  };

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onOnline = () => {
      if (readOfflineTaskQueue().length > 0) void syncOfflineQueue();
    };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const { selected: workingAs, candidates: waCandidates, setSelectedId } = useHkWorkingAs();
  const me = useCurrentStaff();
  const { role } = useUserRole();
  const canCreateManual = role === "admin" || role === "owner" || role === "fo_staff";

  const roomById = useMemo(() => {
    const m = new Map<string, any>();
    for (const r of rooms as any[]) m.set(r.id, r);
    return m;
  }, [rooms]);

  // Room-number filter (lightweight FO helper — quickly locate a room to mark
  // Service Not Required / DND without hunting through the list).
  const [roomFilter, setRoomFilter] = useState<string>("");
  const roomMatches = (t: HkTaskRow) => {
    if (!roomFilter.trim()) return true;
    const n = String(roomById.get(t.room_id)?.room_number ?? "").toLowerCase();
    return n.includes(roomFilter.trim().toLowerCase());
  };
  const byRoomNumber = (a: HkTaskRow, b: HkTaskRow) => {
    const an = String(roomById.get(a.room_id)?.room_number ?? "");
    const bn = String(roomById.get(b.room_id)?.room_number ?? "");
    return an.localeCompare(bn, undefined, { numeric: true });
  };

  const openAll = tasks.filter((t) => t.state === "open" || t.state === "in_progress");
  const done = tasks.filter((t) => t.state === "done" || t.state === "skipped");
  const completedTasks = tasks.filter((t) => t.state === "done");
  const open = openAll.filter(roomMatches).sort(byRoomNumber);
  const checkouts = open.filter((t) => t.type === "checkout_clean");
  const services = open.filter((t) => t.type === "continue_service");

  const inspectMut = useMutation({
    mutationFn: ({ taskId, status }: { taskId: string; status: "approved" | "reclean_needed" }) =>
      inspectHousekeepingTask({
        taskId,
        status,
        inspectorId: me.id ?? "",
        inspectorName: me.name || me.firstName || "Supervisor",
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["hk-tasks"] });
      toast.success("Inspection status saved");
    },
    onError: (e: any) => toast.error(e?.message || "Could not update inspection"),
  });
  const total = tasks.filter((t) => t.state !== "skipped" || t.skipped_reason !== "superseded_by_checkout").length;

  const startMut = useMutation({
    mutationFn: (id: string) => {
      if (!workingAs) throw new Error("Choose 'Working As' first");
      return startTask(id, { id: workingAs.id, name: workingAs.name });
    },
    onSuccess: (_d, id) => { qc.invalidateQueries({ queryKey: ["hk-tasks"] }); setOpenTaskId(id); },
    onError: (e: any, id) => {
      // Duplicate click / race — refetch and, if the task is now in_progress,
      // open it rather than showing a scary error.
      qc.invalidateQueries({ queryKey: ["hk-tasks"] });
      const latest = (qc.getQueryData<HkTaskRow[]>(["hk-tasks", businessDate, activePropertyId]) ?? []).find((t) => t.id === id);
      if (latest?.state === "in_progress") setOpenTaskId(id);
      else toast.error(e.message);
    },
  });

  const skipMut = useMutation({
    mutationFn: async (input: { task: HkTaskRow; reason: HkSkipReason }) => {
      if (!me.id) throw new Error("Not signed in");
      const actor = { id: me.id, name: me.name || me.firstName || "user" };
      await skipTask(input.task.id, input.reason, actor);
      if (input.reason === "not_required" || input.reason === "dnd") {
        // Record an exception row so tomorrow's generator honours it.
        await supabase.from("housekeeping_room_exceptions" as any).upsert({
          room_id: input.task.room_id,
          business_date: input.task.business_date,
          reason: input.reason === "dnd" ? "do_not_disturb" : "service_not_required",
          set_by_user_id: actor.id,
          set_by_name: actor.name,
        } as any, { onConflict: "room_id,business_date" } as any);
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["hk-tasks"] });
      qc.invalidateQueries({ queryKey: ["rooms"] });
      toast.success("Task skipped");
    },
    onError: (e: any) => toast.error(e.message),
  });

  if (openTask) {
    return (
      <TaskScreen
        task={openTask}
        room={roomById.get(openTask.room_id)}
        onClose={() => setOpenTaskId(null)}
        workingAs={workingAs}
        candidates={waCandidates}
        onSelectPerformer={setSelectedId}
        me={{ id: me.id ?? "", name: me.name || me.firstName || "user" }}
      />
    );
  }


  return (
    <div className="min-h-screen bg-background pb-28 md:pb-8">
      <div className="sticky top-[61px] md:top-0 z-20 bg-background/85 backdrop-blur border-b border-border">
        <div className="px-4 py-3 md:py-4 max-w-2xl mx-auto">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Today</div>
              <div className="font-display text-lg md:text-xl leading-tight">
                {businessDate ? formatFriendlyDate(businessDate) : "—"}
              </div>
            </div>
            <div className="flex items-center gap-2">
              {has("reporting.housekeeping.view") && (
                <Link
                  to="/reporting/housekeeping"
                  className="px-2.5 py-1.5 rounded-md border border-border text-muted-foreground text-[11px] flex items-center gap-1 hover:text-foreground hover:border-gold/40"
                  aria-label="Work History"
                  title="Work History"
                >
                  <HistoryIcon className="h-3.5 w-3.5" /> History
                </Link>
              )}
              {canCreateManual && (
                <button
                  onClick={() => setManualOpen(true)}
                  className="px-2.5 py-1.5 rounded-md border border-gold/40 text-gold text-[11px] flex items-center gap-1 hover:bg-gold/5"
                >
                  <Plus className="h-3.5 w-3.5" /> Manual Task
                </button>
              )}
              <div className="text-right">
                <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Progress</div>
                <div className="text-sm">
                  <span className="text-gold font-semibold">{done.length}</span>
                  {" / "}
                  <span>{total || open.length + done.length}</span> Completed
                </div>
              </div>
            </div>
          </div>
          <WorkingAsBar
            candidates={waCandidates}
            selectedId={workingAs?.id ?? null}
            onSelect={setSelectedId}
          />
          <div className="mt-3 flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex gap-1.5">
              {([
                { id: "tasks", label: "Tasks" },
                { id: "lost-found", label: "Lost & Found" },
                { id: "restock", label: "Restock" },
              ] as const).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={cn(
                    "px-3 py-1.5 rounded-full text-xs font-medium border transition",
                    activeTab === tab.id
                      ? "border-gold bg-gold-soft text-gold"
                      : "border-border text-muted-foreground hover:text-foreground",
                  )}
                >
                  {tab.label}
                </button>
              ))}
            </div>
            <StaffVoiceIntakeButton />
          </div>
          {activeTab === "tasks" && openAll.length > 4 && (
            <div className="mt-2 relative">
              <input
                type="search"
                inputMode="numeric"
                value={roomFilter}
                onChange={(e) => setRoomFilter(e.target.value)}
                placeholder="Find room… (e.g. 201)"
                className="w-full bg-input/60 border border-border rounded-md px-3 py-1.5 text-xs"
              />
              {roomFilter && (
                <button
                  type="button"
                  onClick={() => setRoomFilter("")}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-[10px] uppercase tracking-wider text-muted-foreground"
                >Clear</button>
              )}
            </div>
          )}

        </div>
      </div>

      <div className="px-4 py-6 max-w-2xl mx-auto space-y-6">
        {queuedCount > 0 && (
          <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 flex items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 text-amber-800 dark:text-amber-300">
              <WifiOff className="h-4 w-4 shrink-0" />
              <span>{queuedCount} completed task(s) queued offline — waiting to sync.</span>
            </div>
            <button
              type="button"
              disabled={syncingQueue}
              onClick={() => void syncOfflineQueue()}
              className="shrink-0 rounded-md border border-amber-500/50 bg-background/80 px-2.5 py-1 text-[11px] font-semibold hover:bg-background disabled:opacity-50"
            >
              {syncingQueue ? "Syncing…" : "Sync Now"}
            </button>
          </div>
        )}

        {activeTab === "lost-found" ? (
          <LostAndFoundPanel
            propertyId={activePropertyId}
            rooms={rooms as any[]}
            staffId={workingAs?.id ?? me.id ?? null}
            staffName={workingAs?.name ?? me.name ?? me.firstName ?? null}
            canManageStatus={canCreateManual}
          />
        ) : activeTab === "restock" ? (
          <RestockRequestsPanel
            propertyId={activePropertyId}
            rooms={rooms as any[]}
            userId={me.id ?? null}
            staffName={workingAs?.name ?? me.name ?? me.firstName ?? null}
            canManageStatus={canCreateManual}
          />
        ) : (
        <>
        {tLoading && (
          <div className="p-16 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-gold" /></div>
        )}
        {!tLoading && open.length === 0 && (
          <div className="p-16 text-center text-muted-foreground text-sm">All caught up.</div>
        )}

        <Section title="Checkout Rooms" count={checkouts.length} icon={<Brush className="h-4 w-4" />}>
          {checkouts.map((t) => (
            <TaskCard
              key={t.id}
              task={t}
              room={roomById.get(t.room_id)}
              actionLabel={t.state === "in_progress" ? "Continue" : "Start Cleaning"}
              onAction={() => t.state === "in_progress" ? setOpenTaskId(t.id) : startMut.mutate(t.id)}
              busy={startMut.isPending}
            />
          ))}
          {checkouts.length === 0 && <EmptyMini>No checkout rooms right now.</EmptyMini>}
        </Section>

        <Section title="Service Rooms" count={services.length} icon={<Sparkles className="h-4 w-4" />}>
          {services.map((t) => (
            <TaskCard
              key={t.id}
              task={t}
              room={roomById.get(t.room_id)}
              actionLabel={t.state === "in_progress" ? "Continue" : "Start Service"}
              onAction={() => t.state === "in_progress" ? setOpenTaskId(t.id) : startMut.mutate(t.id)}
              busy={startMut.isPending || skipMut.isPending}
              onSkip={(reason) => {
                const label = reason === "dnd" ? "Do Not Disturb" : "Service Not Required";
                const roomLabel = rooms.find((r: any) => r.id === t.room_id)?.room_number ?? "this room";
                if (typeof window !== "undefined" && !window.confirm(`Mark Room ${roomLabel} as "${label}"?`)) return;
                skipMut.mutate({ task: t, reason });
              }}
            />
          ))}
          {services.length === 0 && <EmptyMini>No service rooms in the queue.</EmptyMini>}
        </Section>

        {completedTasks.length > 0 && (
          <Section title="Completed Today" count={completedTasks.length} icon={<CheckCircle2 className="h-4 w-4 text-emerald-500" />}>
            {completedTasks.map((t) => {
              const room = roomById.get(t.room_id);
              return (
                <div key={t.id} className="luxe-card rounded-lg px-4 py-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-sm font-medium">
                      {room?.room_number ?? "?"} · {room?.room_type ?? ""}
                    </div>
                    <div className="text-[11px] text-muted-foreground">
                      Cleaned by {t.performed_by_name ?? "Staff"}
                      {t.inspected_by_name ? ` · Checked by ${t.inspected_by_name}` : ""}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {t.inspection_status === "approved" && (
                      <span className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                        Approved
                      </span>
                    )}
                    {t.inspection_status === "reclean_needed" && (
                      <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                        Reclean Needed
                      </span>
                    )}
                    {canCreateManual && t.inspection_status !== "approved" && (
                      <button
                        type="button"
                        disabled={inspectMut.isPending}
                        onClick={() => inspectMut.mutate({ taskId: t.id, status: "approved" })}
                        className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-2 py-1 text-[10px] font-medium text-emerald-700 dark:text-emerald-300 disabled:opacity-50"
                      >
                        <CheckCircle2 className="h-3 w-3" /> Approve
                      </button>
                    )}
                    {canCreateManual && t.inspection_status !== "reclean_needed" && (
                      <button
                        type="button"
                        disabled={inspectMut.isPending}
                        onClick={() => inspectMut.mutate({ taskId: t.id, status: "reclean_needed" })}
                        className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[10px] text-muted-foreground hover:text-amber-600 disabled:opacity-50"
                      >
                        <RotateCcw className="h-3 w-3" /> Reclean
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </Section>
        )}
        </>
        )}
      </div>
      {manualOpen && (
        <ManualTaskDialog
          businessDate={businessDate as string}
          rooms={rooms as any[]}
          existing={tasks}
          me={{ id: me.id ?? "", name: me.name || me.firstName || "user" }}
          onClose={() => setManualOpen(false)}
          onCreated={() => { qc.invalidateQueries({ queryKey: ["hk-tasks"] }); setManualOpen(false); }}
        />
      )}
      <FloatingFaceKioskButton />
    </div>
  );
}

function ManualTaskDialog({ businessDate, rooms, existing, me, onClose, onCreated }: {
  businessDate: string;
  rooms: any[];
  existing: HkTaskRow[];
  me: { id: string; name: string };
  onClose: () => void;
  onCreated: () => void;
}) {
  const [roomId, setRoomId] = useState("");
  const [type, setType] = useState<HkTaskType>("continue_service");
  const [reason, setReason] = useState("");
  const busyRoomIds = new Set(
    existing.filter((t) => (t.state === "open" || t.state === "in_progress") && t.type === type).map((t) => t.room_id),
  );
  const create = useMutation({
    mutationFn: async () => {
      if (!roomId) throw new Error("Choose a room");
      if (!me.id) throw new Error("Not signed in");
      await createManualTask({ room_id: roomId, business_date: businessDate, type, reason: reason.trim() || null, actor: me });
    },
    onSuccess: () => { toast.success("Manual task created"); onCreated(); },
    onError: (e: any) => toast.error(e.message),
  });
  return (
    <div className="fixed inset-0 z-[80] bg-black/60 flex items-end md:items-center justify-center p-4">
      <div className="w-full max-w-md bg-background border border-border rounded-lg p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div className="font-display text-base">Add Manual Task</div>
          <button onClick={onClose} className="p-1 rounded hover:bg-muted"><X className="h-4 w-4" /></button>
        </div>
        <div className="space-y-2">
          <div>
            <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Task Type</label>
            <div className="mt-1 grid grid-cols-2 gap-2">
              {(["continue_service", "checkout_clean"] as const).map((t) => (
                <button key={t} onClick={() => setType(t)}
                  className={cn(
                    "px-3 py-2 rounded-md border text-sm",
                    type === t ? "border-gold text-gold bg-gold/5" : "border-border text-muted-foreground",
                  )}>{t === "checkout_clean" ? "Checkout Cleaning" : "Room Service"}</button>
              ))}
            </div>
          </div>
          <div>
            <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Room</label>
            <select value={roomId} onChange={(e) => setRoomId(e.target.value)}
              className="w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm mt-1">
              <option value="">Select room…</option>
              {rooms.map((r) => (
                <option key={r.id} value={r.id} disabled={busyRoomIds.has(r.id)}>
                  {r.room_number} · {r.room_type}{busyRoomIds.has(r.id) ? " (already has open task)" : ""}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-[10px] uppercase tracking-wider text-muted-foreground">Reason (optional)</label>
            <input value={reason} onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. VIP re-clean requested by manager"
              className="w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm mt-1" />
          </div>
        </div>
        <button onClick={() => create.mutate()} disabled={create.isPending || !roomId}
          className="w-full py-2.5 rounded-md bg-gold text-charcoal font-medium disabled:opacity-50 flex items-center justify-center gap-2">
          {create.isPending && <Loader2 className="h-4 w-4 animate-spin" />} Create Task
        </button>
      </div>
    </div>
  );
}


function Section({ title, count, icon, children }: { title: string; count: number; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <div>
      <div className="flex items-center gap-2 mb-2 text-[11px] uppercase tracking-wider text-muted-foreground">
        {icon}<span>{title}</span><span className="text-gold">· {count}</span>
      </div>
      <div className="space-y-2">{children}</div>
    </div>
  );
}
function EmptyMini({ children }: { children: React.ReactNode }) {
  return <div className="luxe-card rounded-lg p-4 text-xs text-muted-foreground">{children}</div>;
}

function TaskCard({ task, room, actionLabel, onAction, busy, onSkip }: {
  task: HkTaskRow;
  room: any;
  actionLabel: string;
  onAction: () => void;
  busy?: boolean;
  onSkip?: (reason: HkSkipReason) => void;
}) {
  return (
    <div className="luxe-card rounded-lg overflow-hidden">
      <button
        onClick={onAction}
        disabled={busy}
        className="w-full px-4 py-3 flex items-center justify-between text-left hover:bg-muted/20 transition disabled:opacity-60"
      >
        <div>
          <div className="text-sm font-medium">
            {room?.room_number ?? "?"} · {room?.room_type ?? ""}
          </div>
          <div className="text-[11px] text-muted-foreground mt-0.5">
            {task.state === "in_progress"
              ? `In progress · ${task.performed_by_name ?? ""}`
              : (task.type === "checkout_clean" ? "Ready for cleaning" : "Needs service")}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs text-gold">{actionLabel}</span>
          <ChevronRight className="h-4 w-4 text-gold" />
        </div>
      </button>
      {onSkip && task.state !== "in_progress" && (
        <div className="border-t border-border/60 flex text-[11px]">
          <button
            type="button"
            disabled={busy}
            onClick={(e) => { e.stopPropagation(); onSkip("not_required"); }}
            className="flex-1 py-2 text-muted-foreground hover:text-foreground border-r border-border/60 disabled:opacity-50"
          >
            Service Not Required
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={(e) => { e.stopPropagation(); onSkip("dnd"); }}
            className="flex-1 py-2 text-muted-foreground hover:text-foreground disabled:opacity-50"
          >
            Do Not Disturb
          </button>
        </div>
      )}
    </div>
  );
}

/* ─────────────────────────────  Task Screen  ───────────────────────────── */

function TaskScreen({ task, room, onClose, workingAs, candidates, onSelectPerformer, me }: {
  task: HkTaskRow;
  room: any;
  onClose: () => void;
  workingAs: { id: string; name: string } | null;
  candidates: { id: string; name: string }[];
  onSelectPerformer: (id: string) => void;
  me: { id: string; name: string };
}) {
  const qc = useQueryClient();
  const activePropertyId = useActivePropertyId();
  const [issuePhotoPaths, setIssuePhotoPaths] = useState<string[]>([]);
  const [uploadingIssuePhoto, setUploadingIssuePhoto] = useState(false);
  const issuePhotoRef = useRef<HTMLInputElement | null>(null);
  const { data: consumables = [] } = useQuery({
    queryKey: ["hk-consumables", room?.property_id ?? null],
    queryFn: async () => {
      const items = await listInventoryItems({ propertyId: room?.property_id ?? null });
      return items.filter((i: any) => i.show_in_housekeeping && i.active !== false);
    },
    staleTime: 60_000,
  });
  const { data: linenTypes = [] } = useQuery({
    queryKey: ["hk-linen-types"],
    queryFn: () => listLinenTypes(true),
    staleTime: 60_000,
  });
  const { data: issueTypes = [] } = useQuery({
    queryKey: ["hk-issue-types"],
    queryFn: () => listHkIssueTypes(true),
    staleTime: 60_000,
  });

  // Restore any persisted draft for this (recorder, performer, task) triple.
  // Stale-draft guard: loadHkDraft ignores anything older than 24h and drafts
  // are keyed by taskId, so a task completed on another device (whose row
  // is no longer pending) simply never re-opens this screen.
  const initialDraft = useMemo(
    () => loadHkDraft(me.id, workingAs?.id ?? null, task.id),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const [consumSel, setConsumSel] = useState<Record<string, { on: boolean; qty: number }>>(initialDraft?.consumSel ?? {});
  const [consumEdit, setConsumEdit] = useState<Record<string, boolean>>(initialDraft?.consumEdit ?? {});
  const [linenSel, setLinenSel]   = useState<Record<string, boolean>>(initialDraft?.linenSel ?? {});
  const [issueSel, setIssueSel]   = useState<Record<string, { on: boolean; note: string }>>(initialDraft?.issueSel ?? {});
  const [remarks, setRemarks]     = useState<string>(initialDraft?.remarks ?? "");
  const [saving, setSaving]       = useState(false);
  const [noIssue, setNoIssue]     = useState(initialDraft?.noIssue ?? true);

  useHkTaskDraftAutoSave(me.id, workingAs?.id ?? null, task.id, {
    consumSel, consumEdit, linenSel, issueSel, remarks, noIssue,
  });

  const isCheckout = task.type === "checkout_clean";

  async function onSubmit() {
    if (!workingAs) { toast.error("Choose 'Working As' first"); return; }
    setSaving(true);
    try {
      const consLines = Object.entries(consumSel)
        .filter(([, v]) => v.on && v.qty > 0)
        .map(([id, v]) => {
          const item = (consumables as any[]).find((c) => c.id === id);
          return { inventory_item_id: id, name_at_time: item?.name ?? "", qty: v.qty };
        }).filter((r) => r.inventory_item_id);
      const linenLines = Object.entries(linenSel)
        .filter(([, on]) => on)
        .map(([id]) => {
          const l = (linenTypes as any[]).find((x) => x.id === id);
          return { linen_type_id: id, name_at_time: l?.name ?? "", qty: l?.default_qty ?? 1 };
        });
      const issueLines = noIssue
        ? []
        : Object.entries(issueSel)
            .filter(([, v]) => v.on)
            .map(([id, v]) => {
              const it = (issueTypes as any[]).find((x) => x.id === id);
              return {
                issue_type_id: id,
                label_at_time: it?.label ?? "",
                note: v.note,
                default_complaint_category_id: it?.default_complaint_category_id ?? null,
                photo_paths: issuePhotoPaths,
              };
            });
      const payload = {
        consumables: consLines,
        linen: linenLines,
        issues: issueLines,
        remarks,
        performer: workingAs,
        recorder:  me,
      };
      try {
        await completeTask(task.id, payload);
        toast.success(isCheckout ? "Cleaning complete" : "Service complete");
        clearHkDraft(me.id, workingAs?.id ?? null, task.id);
        qc.invalidateQueries({ queryKey: ["hk-tasks"] });
        qc.invalidateQueries({ queryKey: ["rooms"] });
        onClose();
      } catch (e: any) {
        if (isLikelyNetworkError(e)) {
          enqueueOfflineTaskCompletion({
            taskId: task.id,
            roomLabel: room?.room_number ?? "Room",
            payload,
          });
          clearHkDraft(me.id, workingAs?.id ?? null, task.id);
          toast.info("Saved offline — will sync automatically when Wi-Fi returns");
          onClose();
          return;
        }
        throw e;
      }
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="min-h-screen bg-background pb-28 md:pb-8">
      <div className="sticky top-[61px] md:top-0 z-20 bg-background/85 backdrop-blur border-b border-border">
        <div className="px-4 py-3 max-w-2xl mx-auto space-y-2">
          <div className="flex items-center gap-3">
            <button onClick={onClose} className="p-1.5 rounded-md hover:bg-muted"><ArrowLeft className="h-4 w-4" /></button>
            <div className="flex-1">
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
                {isCheckout ? "Checkout Cleaning" : "Room Service"}
              </div>
              <div className="font-display text-base leading-tight">
                {room?.room_number ?? "?"} · {room?.room_type ?? ""}
              </div>
            </div>
            <div className="text-right leading-tight">
              <div className="text-[9px] uppercase tracking-wider text-muted-foreground">Performing</div>
              <div className="text-xs text-gold font-medium max-w-[140px] truncate">{workingAs?.name ?? "—"}</div>
            </div>
          </div>
          <WorkingAsBar
            candidates={candidates}
            selectedId={workingAs?.id ?? null}
            onSelect={onSelectPerformer}
            compact
          />
        </div>
      </div>



      <div className="px-4 py-6 max-w-2xl mx-auto space-y-5">
        <BlockTitle n={1}>Consumables Refilled</BlockTitle>
        <div className="luxe-card rounded-lg p-3 space-y-2">
          {(consumables as any[]).length === 0 && (
            <div className="text-xs text-muted-foreground">No housekeeping consumables configured. Ask admin to enable items under Inventory.</div>
          )}
          {(consumables as any[]).map((it) => {
            const defaultQty = Number(it.hk_default_qty ?? 1) || 1;
            const sel = consumSel[it.id] ?? { on: false, qty: defaultQty };
            const isEditing = consumEdit[it.id] === true;
            return (
              <div key={it.id} className="space-y-1">
                <label className="flex items-center gap-3 text-sm py-1">
                  <input
                    type="checkbox"
                    className="h-5 w-5"
                    checked={sel.on}
                    onChange={(e) => setConsumSel((s) => ({ ...s, [it.id]: { on: e.target.checked, qty: sel.qty } }))}
                  />
                  <span className="flex-1">{it.name}</span>
                  <span className="text-[11px] text-muted-foreground">× {sel.qty}</span>
                  {sel.on && (
                    <button
                      type="button"
                      onClick={(e) => { e.preventDefault(); setConsumEdit((s) => ({ ...s, [it.id]: !isEditing })); }}
                      className="text-[10px] uppercase tracking-wider text-gold px-2 py-0.5 rounded border border-border"
                    >
                      {isEditing ? "Done" : "Edit"}
                    </button>
                  )}
                </label>
                {sel.on && isEditing && (
                  <div className="ml-8 w-28">
                    <NumField
                      value={sel.qty}
                      min={0}
                      onChange={(v) => setConsumSel((s) => ({ ...s, [it.id]: { on: sel.on, qty: v } }))}
                      decimal
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <BlockTitle n={2}>Linen Changed</BlockTitle>
        <div className="luxe-card rounded-lg p-3 space-y-2">
          {(linenTypes as any[]).length === 0 && (
            <div className="text-xs text-muted-foreground">No linen types configured. Admin can add them under Masters.</div>
          )}
          {(linenTypes as any[]).map((l) => (
            <label key={l.id} className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={!!linenSel[l.id]}
                onChange={(e) => setLinenSel((s) => ({ ...s, [l.id]: e.target.checked }))} />
              <span className="flex-1">{l.name}</span>
              <span className="text-[10px] uppercase tracking-wider text-muted-foreground">auto qty {l.default_qty}</span>
            </label>
          ))}
        </div>

        <BlockTitle n={3}>Issues</BlockTitle>
        <div className="luxe-card rounded-lg p-3 space-y-2">
          <label className="flex items-center gap-2 text-sm">
            <input type="radio" name="hk-noissue" checked={noIssue} onChange={() => setNoIssue(true)} />
            <span>No Issue</span>
          </label>
          {(issueTypes as any[]).map((it) => {
            const sel = issueSel[it.id] ?? { on: false, note: "" };
            return (
              <div key={it.id} className="space-y-1">
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={sel.on}
                    onChange={(e) => {
                      setNoIssue(false);
                      setIssueSel((s) => ({ ...s, [it.id]: { on: e.target.checked, note: sel.note } }));
                    }}
                  />
                  <span>{it.label}</span>
                </label>
                {sel.on && (
                  <input
                    type="text"
                    value={sel.note}
                    onChange={(e) => setIssueSel((s) => ({ ...s, [it.id]: { on: sel.on, note: e.target.value } }))}
                    placeholder="Short note (optional)"
                    className="w-full ml-6 bg-input/60 border border-border rounded-md px-2 py-1 text-base md:text-xs"
                  />
                )}
              </div>
            );
          })}
          {!noIssue && (
            <div className="pt-2 border-t border-border/50 flex flex-wrap items-center gap-2">
              <input
                ref={issuePhotoRef}
                type="file"
                accept="image/*"
                capture="environment"
                className="hidden"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (!file) return;
                  setUploadingIssuePhoto(true);
                  try {
                    const p = await uploadHkPhoto({ propertyId: activePropertyId, folder: "issues", file });
                    setIssuePhotoPaths((prev) => [...prev, p]);
                    toast.success("Issue photo attached");
                  } catch (err: any) {
                    toast.error(err?.message || "Photo upload failed");
                  } finally {
                    setUploadingIssuePhoto(false);
                  }
                }}
              />
              <button
                type="button"
                disabled={uploadingIssuePhoto}
                onClick={() => issuePhotoRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-md border border-border px-2.5 py-1.5 text-xs hover:bg-muted disabled:opacity-50"
              >
                {uploadingIssuePhoto ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Camera className="h-3.5 w-3.5 text-gold" />}
                Attach Issue Photo
              </button>
              {issuePhotoPaths.length > 0 && (
                <span className="text-[11px] text-emerald-700 dark:text-emerald-300">
                  {issuePhotoPaths.length} photo(s) attached
                </span>
              )}
            </div>
          )}
        </div>

        <BlockTitle n={4}>Remarks (optional)</BlockTitle>
        <textarea
          value={remarks}
          onChange={(e) => setRemarks(e.target.value)}
          rows={2}
          className="w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm"
          placeholder="Anything else"
        />

        <div className="text-[11px] text-muted-foreground pt-2 flex justify-between">
          <span>Performed by: <span className="text-foreground">{workingAs?.name ?? "—"}</span></span>
          <span>Recorded by: <span className="text-foreground">{me.name}</span></span>
        </div>

        <button
          disabled={saving}
          onClick={onSubmit}
          className={cn(
            "w-full rounded-md gold-gradient py-3 text-sm font-medium text-charcoal",
            "hover:shadow-[0_0_18px_oklch(0.82_0.13_82/0.35)] disabled:opacity-50",
          )}
        >
          {saving ? "Saving…" : isCheckout ? "Finish Cleaning" : "Finish Service"}
        </button>
      </div>
    </div>
  );
}

function BlockTitle({ n, children }: { n: number; children: React.ReactNode }) {
  return (
    <div className="text-[11px] uppercase tracking-wider text-muted-foreground">
      {n}. {children}
    </div>
  );
}

/**
 * Horizontal one-tap chip row for switching the Working-As performer.
 * Order comes from useHkWorkingAs (logged-in first → housekeeping → fo_staff).
 */
function WorkingAsBar({ candidates, selectedId, onSelect, compact }: {
  candidates: { id: string; name: string }[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  compact?: boolean;
}) {
  if (candidates.length === 0) return null;
  return (
    <div className={compact ? "" : "mt-1"}>
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Working as</div>
      <div className="-mx-1 flex gap-1.5 overflow-x-auto no-scrollbar pb-1">
        {candidates.map((c) => {
          const active = c.id === selectedId;
          return (
            <button
              key={c.id}
              type="button"
              onClick={() => onSelect(c.id)}
              className={
                "shrink-0 rounded-full px-3 py-1.5 text-xs border transition " +
                (active
                  ? "bg-gold text-charcoal border-gold font-semibold shadow-[0_0_10px_oklch(0.82_0.13_82/0.35)]"
                  : "bg-input/40 text-foreground border-border hover:bg-muted/40")
              }
            >
              {c.name}
            </button>
          );
        })}
      </div>
    </div>
  );
}


function formatFriendlyDate(d: string): string {
  try {
    const dt = new Date(`${d}T00:00:00`);
    return dt.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" });
  } catch { return d; }
}
