import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Loader2,
  Printer,
  RefreshCw,
  Sparkles,
  Volume2,
  VolumeX,
  Wrench,
} from "lucide-react";
import { Topbar } from "@/components/topbar";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { useActivePropertyId, useProperty } from "@/context/property-context";
import { useUserRole } from "@/hooks/use-role";
import { usePermissions } from "@/hooks/use-permissions";
import { useAuth } from "@/lib/auth";
import { listRooms } from "@/lib/rooms-api";
import { formatSlaCountdown } from "@/lib/guest-service-desk";
import {
  applyEarlyLateCheckDecision,
  parseEarlyLateApprovalTicket,
  type EarlyLateApprovalMeta,
  type EarlyLateDecision,
} from "@/lib/early-late-approval";
import { Input } from "@/components/ui/input";
import { StaffVoiceIntakeButton } from "@/components/service-desk/staff-voice-intake";
import { RoomQrPlacardsModal } from "@/components/service-desk/room-qr-placard";
import { getBrandingSettings } from "@/lib/app-settings-api";
import {
  getServiceDeskSoundEnabled,
  playServiceDeskChime,
  setServiceDeskSoundEnabled,
} from "@/lib/service-desk-audio";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/operations/service-desk")({
  validateSearch: (search: Record<string, unknown>) => ({
    requestId: typeof search.requestId === "string" ? search.requestId : undefined,
  }),
  component: ServiceDeskBoard,
  head: () => ({
    meta: [{ title: "Service Desk — Hotel Excella Operations" }],
  }),
});

type FilterTab = "open" | "in_progress" | "breached" | "completed";
type DepartmentFilter = "all" | "Housekeeping" | "Maintenance" | "Front Office";

interface ServiceBoardRow {
  id: string;
  table: "hk_restock_requests" | "housekeeping_tasks" | "complaints";
  roomId: string | null;
  roomNumber: string;
  title: string;
  department: "Housekeeping" | "Maintenance" | "Front Office";
  sourceLabel: string;
  rawStatus: string;
  bucket: "open" | "in_progress" | "completed";
  createdAt: string;
  slaDueAt: string | null;
  assignee: string | null;
  earlyLateMeta?: EarlyLateApprovalMeta | null;
}

function sourceDisplay(rawSource?: string | null, textHint?: string | null): string {
  const s = (rawSource ?? "").toLowerCase();
  const h = (textHint ?? "").toLowerCase();
  if (s === "guest_portal" || h.includes("guest portal")) return "Guest Portal";
  if (s === "guest_voice" || h.includes("guest voice")) return "Guest Voice";
  if (s === "guest_chat" || h.includes("guest chat")) return "Guest Chat";
  if (s === "guest_qr" || h.includes("guest qr") || h.includes("room ") && h.includes("qr")) return "Guest QR";
  if (s === "staff_voice" || h.includes("staff voice")) return "Staff Voice";
  if (s === "portal") return "Portal";
  return "Staff";
}

export function ServiceDeskBoard() {
  const qc = useQueryClient();
  const { requestId: highlightId } = Route.useSearch();
  const activePropertyId = useActivePropertyId();
  const { activeProperty, isAllPropertiesMode } = useProperty();
  const { isKitchen, isHousekeeping, canManage } = useUserRole();
  const { has } = usePermissions();
  const canReassign = canManage || has("complaints.assign") || has("housekeeping.work");
  const { user } = useAuth();

  const [tab, setTab] = useState<FilterTab>("open");
  const [deptFilter, setDeptFilter] = useState<DepartmentFilter>("all");
  const [placardsOpen, setPlacardsOpen] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(() => getServiceDeskSoundEnabled());
  const [customFeeTargetId, setCustomFeeTargetId] = useState<string | null>(null);
  const [customFeeValue, setCustomFeeValue] = useState("");
  const [declineTargetId, setDeclineTargetId] = useState<string | null>(null);
  const [declineReason, setDeclineReason] = useState("");
  const [now, setNow] = useState(() => new Date());
  const initializedRef = useRef(false);
  const seenIdsRef = useRef<Set<string>>(new Set());
  const seenBreachedRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), 15_000);
    return () => window.clearInterval(t);
  }, []);

  const propFilter = isAllPropertiesMode ? undefined : activePropertyId;

  const { data: rooms = [] } = useQuery({
    queryKey: ["service-desk", "rooms", propFilter ?? "all"],
    queryFn: () => listRooms(false, propFilter),
  });
  const { data: staffOptions = [] } = useQuery({
    queryKey: ["service-desk", "staff-options", propFilter ?? "all"],
    enabled: canReassign,
    queryFn: async () => {
      const [{ data: profiles }, { data: roleRows }] = await Promise.all([
        supabase.from("profiles").select("id, display_name, email, assigned_property_id").order("display_name"),
        supabase.from("user_roles").select("user_id, role").in("role", ["fo_staff", "housekeeping", "admin", "owner"]),
      ]);
      const eligibleIds = new Set((roleRows ?? []).map((r: any) => String(r.user_id)));
      return ((profiles ?? []) as any[])
        .filter(
          (p) =>
            eligibleIds.has(p.id) &&
            (!propFilter || !p.assigned_property_id || p.assigned_property_id === propFilter),
        )
        .map((p) => ({
          id: String(p.id),
          name: String(p.display_name || p.email || "Staff").trim(),
        }));
    },
    staleTime: 60_000,
  });
  const { data: branding } = useQuery({
    queryKey: ["branding-settings", activePropertyId],
    queryFn: () => getBrandingSettings(activePropertyId),
    staleTime: 60_000,
  });

  const { data: assignedRoomIds } = useQuery({
    queryKey: ["service-desk", "hk-assignments", user?.id, activePropertyId],
    enabled: isHousekeeping && !canManage && Boolean(user?.id),
    queryFn: async () => {
      const { data } = await supabase
        .from("housekeeping_room_assignments" as any)
        .select("room_id")
        .eq("user_id", user!.id);
      return new Set(((data ?? []) as any[]).map((r) => String(r.room_id)));
    },
  });

  const { data: rows = [], isLoading, refetch, isFetching } = useQuery({
    queryKey: ["service-desk", "board", propFilter ?? "all"],
    refetchInterval: 20_000,
    queryFn: async (): Promise<ServiceBoardRow[]> => {
      const roomsList = rooms.length > 0 ? rooms : await listRooms(false, propFilter);
      const roomById = new Map(roomsList.map((r) => [r.id, r]));

      let qRestock = supabase
        .from("hk_restock_requests" as any)
        .select("*")
        .order("created_at", { ascending: false })
        .limit(100);
      if (propFilter) qRestock = qRestock.eq("property_id", propFilter);

      let qTasks = supabase
        .from("housekeeping_tasks" as any)
        .select("*")
        .order("created_at", { ascending: false })
        .limit(100);

      let qComplaints = supabase
        .from("complaints" as any)
        .select("*")
        .order("created_at", { ascending: false })
        .limit(100);
      if (propFilter) qComplaints = qComplaints.eq("property_id", propFilter);

      const [r1, r2, r3] = await Promise.all([qRestock, qTasks, qComplaints]);
      const out: ServiceBoardRow[] = [];

      for (const x of (r1.data ?? []) as any[]) {
        const rm = x.room_id ? roomById.get(x.room_id) : null;
        if (propFilter && x.property_id !== propFilter) continue;
        const st = String(x.status ?? "pending");
        const bucket: ServiceBoardRow["bucket"] =
          st === "fulfilled" || st === "cancelled" ? "completed" : "open";
        out.push({
          id: x.id,
          table: "hk_restock_requests",
          roomId: x.room_id ?? null,
          roomNumber: rm?.room_number ?? "—",
          title: `${Number(x.quantity) > 1 ? `${x.quantity} × ` : ""}${x.item_name}`,
          department: "Housekeeping",
          sourceLabel: sourceDisplay(x.request_source, x.notes),
          rawStatus: st,
          bucket,
          createdAt: x.created_at,
          slaDueAt: x.sla_due_at ?? null,
          assignee: x.fulfilled_by_name ?? null,
        });
      }

      for (const x of (r2.data ?? []) as any[]) {
        const rm = x.room_id ? roomById.get(x.room_id) : null;
        if (propFilter && !rm) continue;
        const src = sourceDisplay(x.request_source, x.remarks);
        if (src === "Staff" && !x.sla_due_at) continue; // Keep Service Desk focused on service requests/tasks with SLA/guest/voice origin
        const st = String(x.state ?? "open");
        const bucket: ServiceBoardRow["bucket"] =
          st === "done" || st === "skipped"
            ? "completed"
            : st === "in_progress"
              ? "in_progress"
              : "open";
        out.push({
          id: x.id,
          table: "housekeeping_tasks",
          roomId: x.room_id ?? null,
          roomNumber: rm?.room_number ?? "—",
          title: x.remarks || "Room Cleaning",
          department: "Housekeeping",
          sourceLabel: src,
          rawStatus: st,
          bucket,
          createdAt: x.created_at,
          slaDueAt: x.sla_due_at ?? null,
          assignee: x.performed_by_name ?? null,
        });
      }

      const complaintBookingIds = Array.from(
        new Set(
          ((r3.data ?? []) as any[])
            .map((x) => x.booking_id)
            .filter((id): id is string => typeof id === "string" && id.length > 0),
        ),
      );
      const bookingRoomNumberById = new Map<string, string>();
      if (complaintBookingIds.length > 0) {
        const [{ data: assignRows }, { data: bookingRows }] = await Promise.all([
          supabase
            .from("booking_room_assignments" as any)
            .select("booking_id, room_id, rooms(room_number)")
            .in("booking_id", complaintBookingIds)
            .is("released_at", null),
          supabase
            .from("bookings" as any)
            .select("id, room_id")
            .in("id", complaintBookingIds),
        ]);
        for (const a of (assignRows ?? []) as any[]) {
          const bid = String(a.booking_id ?? "");
          if (!bid || bookingRoomNumberById.has(bid)) continue;
          const relRoom = Array.isArray(a.rooms) ? a.rooms[0]?.room_number : a.rooms?.room_number;
          const fallbackRoom = a.room_id ? roomById.get(String(a.room_id))?.room_number : undefined;
          const rn = String(relRoom || fallbackRoom || "").trim();
          if (rn) bookingRoomNumberById.set(bid, rn);
        }
        for (const b of (bookingRows ?? []) as any[]) {
          const bid = String(b.id ?? "");
          if (!bid || bookingRoomNumberById.has(bid) || !b.room_id) continue;
          const rn = roomById.get(String(b.room_id))?.room_number;
          if (rn) bookingRoomNumberById.set(bid, rn);
        }
      }

      for (const x of (r3.data ?? []) as any[]) {
        const st = String(x.status ?? "Open");
        const low = st.toLowerCase();
        const bucket: ServiceBoardRow["bucket"] =
          low === "resolved" || low === "closed"
            ? "completed"
            : low === "in progress"
              ? "in_progress"
              : "open";
        const desc = String(x.description ?? "");
        const earlyLateMeta = parseEarlyLateApprovalTicket(desc);
        const rmMatch = desc.match(/Room\s+([A-Za-z0-9-]+)/i);
        const checkedInRoom = x.booking_id ? bookingRoomNumberById.get(String(x.booking_id)) : undefined;
        const metaRoom = earlyLateMeta?.roomNumber && earlyLateMeta.roomNumber !== "—" ? earlyLateMeta.roomNumber : "";
        out.push({
          id: x.id,
          table: "complaints",
          roomId: null,
          roomNumber: metaRoom || rmMatch?.[1] || checkedInRoom || "—",
          title: earlyLateMeta
            ? `${earlyLateMeta.kind === "early_check_in" ? "Early Check-in" : "Late Check-out"} at ${earlyLateMeta.expected12h} · ${earlyLateMeta.guestName} (${earlyLateMeta.bookingReference})`
            : `${x.category ?? "Issue"}: ${desc.slice(0, 80)}`,
          department: earlyLateMeta ? "Front Office" : "Maintenance",
          sourceLabel: sourceDisplay(x.request_source, desc),
          rawStatus: st,
          bucket,
          createdAt: x.created_at,
          slaDueAt: x.sla_due_at ?? null,
          assignee: x.assigned_to_name ?? null,
          earlyLateMeta,
        });
      }

      out.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      return out;
    },
  });

  useEffect(() => {
    if (!highlightId || rows.length === 0) return;
    const match = rows.find((r) => r.id === highlightId);
    if (!match) return;
    if (match.bucket === "completed") setTab("completed");
    else if (match.bucket === "in_progress") setTab("in_progress");
    else setTab("open");
    window.setTimeout(() => {
      document.querySelector(`[data-sd-id="${CSS.escape(highlightId)}"]`)?.scrollIntoView({
        behavior: "smooth",
        block: "center",
      });
    }, 60);
  }, [highlightId, rows]);

  const updateMut = useMutation({
    mutationFn: async (opts: { row: ServiceBoardRow; action: "start" | "complete" }) => {
      const actor = (user?.user_metadata as any)?.display_name || user?.email || "Staff";
      const nowIso = new Date().toISOString();
      if (opts.row.table === "hk_restock_requests") {
        const { error } = await supabase
          .from("hk_restock_requests" as any)
          .update({
            status: opts.action === "complete" ? "fulfilled" : "pending",
            fulfilled_by_name: opts.action === "complete" ? actor : null,
            fulfilled_at: opts.action === "complete" ? nowIso : null,
          } as any)
          .eq("id", opts.row.id);
        if (error) throw error;
      } else if (opts.row.table === "housekeeping_tasks") {
        const { error } = await supabase
          .from("housekeeping_tasks" as any)
          .update({
            state: opts.action === "complete" ? "done" : "in_progress",
            ...(opts.action === "start" ? { started_at: nowIso } : { finished_at: nowIso }),
            performed_by_name: actor,
          } as any)
          .eq("id", opts.row.id);
        if (error) throw error;
      } else {
        const { error } = await supabase
          .from("complaints" as any)
          .update({
            status: opts.action === "complete" ? "Resolved" : "In Progress",
          } as any)
          .eq("id", opts.row.id);
        if (error) throw error;
      }
    },
    onSuccess: () => {
      toast.success("Service ticket updated");
      qc.invalidateQueries({ queryKey: ["service-desk"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Could not update ticket"),
  });

  const earlyLateMut = useMutation({
    mutationFn: async (opts: {
      row: ServiceBoardRow;
      decision: EarlyLateDecision;
      customFee?: number;
      declineReason?: string;
    }) => {
      if (!opts.row.earlyLateMeta) throw new Error("Missing approval metadata");
      const actor = (user?.user_metadata as any)?.display_name || user?.email || "Front Office";
      await applyEarlyLateCheckDecision({
        ticketId: opts.row.id,
        meta: opts.row.earlyLateMeta,
        decision: opts.decision,
        customFee: opts.customFee,
        declineReason: opts.declineReason,
        actorName: actor,
      });
    },
    onSuccess: () => {
      setCustomFeeTargetId(null);
      setCustomFeeValue("");
      setDeclineTargetId(null);
      setDeclineReason("");
      toast.success("Early/Late check request updated");
      void qc.invalidateQueries({ queryKey: ["service-desk", "board"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to process approval"),
  });

  const reassignMut = useMutation({
    mutationFn: async (opts: { row: ServiceBoardRow; staff: { id: string; name: string } | null }) => {
      if (opts.row.table === "complaints") {
        const { error } = await supabase
          .from("complaints" as any)
          .update({
            assigned_to_staff_id: opts.staff?.id ?? null,
            assigned_to_name: opts.staff?.name ?? null,
          } as any)
          .eq("id", opts.row.id);
        if (error) throw error;
      } else if (opts.row.table === "hk_restock_requests") {
        const { error } = await supabase
          .from("hk_restock_requests" as any)
          .update({
            fulfilled_by: opts.staff?.id ?? null,
            fulfilled_by_name: opts.staff?.name ?? null,
          } as any)
          .eq("id", opts.row.id);
        if (error) throw error;
      } else {
        const { error } = await supabase
          .from("housekeeping_tasks" as any)
          .update({
            performed_by: opts.staff?.id ?? null,
            performed_by_name: opts.staff?.name ?? null,
          } as any)
          .eq("id", opts.row.id);
        if (error) throw error;
      }
    },
    onSuccess: (_data, vars) => {
      void qc.invalidateQueries({ queryKey: ["service-desk"] });
      toast.success(vars.staff ? `Reassigned ticket to ${vars.staff.name}` : "Cleared ticket assignee");
    },
    onError: (e: any) => toast.error(e?.message ?? "Could not reassign ticket"),
  });

  const scopedRows = useMemo(() => {
    if (!isHousekeeping || canManage || !assignedRoomIds || assignedRoomIds.size === 0) return rows;
    return rows.filter((r) => !r.roomId || assignedRoomIds.has(r.roomId));
  }, [rows, isHousekeeping, canManage, assignedRoomIds]);

  const breachedCount = useMemo(
    () =>
      scopedRows.filter(
        (r) => r.bucket !== "completed" && formatSlaCountdown(r.slaDueAt, now)?.tone === "breached",
      ).length,
    [scopedRows, now],
  );

  useEffect(() => {
    if (isLoading) return;
    const currentIds = new Set(scopedRows.map((r) => r.id));
    const currentBreached = new Set(
      scopedRows
        .filter((r) => r.bucket !== "completed" && formatSlaCountdown(r.slaDueAt, now)?.tone === "breached")
        .map((r) => r.id),
    );
    if (!initializedRef.current) {
      initializedRef.current = true;
      seenIdsRef.current = currentIds;
      seenBreachedRef.current = currentBreached;
      return;
    }
    let hasNewTicket = false;
    for (const r of scopedRows) {
      if (r.bucket !== "completed" && !seenIdsRef.current.has(r.id)) {
        hasNewTicket = true;
        break;
      }
    }
    let hasNewBreach = false;
    for (const bid of currentBreached) {
      if (!seenBreachedRef.current.has(bid)) {
        hasNewBreach = true;
        break;
      }
    }
    seenIdsRef.current = currentIds;
    seenBreachedRef.current = currentBreached;
    if (soundEnabled) {
      if (hasNewTicket) playServiceDeskChime("new_ticket");
      else if (hasNewBreach) playServiceDeskChime("sla_breach");
    }
  }, [scopedRows, isLoading, now, soundEnabled]);

  const openCount = useMemo(() => scopedRows.filter((r) => r.bucket === "open").length, [scopedRows]);
  const inProgressCount = useMemo(() => scopedRows.filter((r) => r.bucket === "in_progress").length, [scopedRows]);
  const resolvedTodayCount = useMemo(() => {
    const todayIst = now.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
    return scopedRows.filter(
      (r) => r.bucket === "completed" && new Date(r.createdAt).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }) === todayIst,
    ).length;
  }, [scopedRows, now]);

  const filtered = useMemo(() => {
    return scopedRows.filter((r) => {
      if (deptFilter !== "all" && r.department !== deptFilter) return false;
      const sla = r.bucket !== "completed" ? formatSlaCountdown(r.slaDueAt, now) : null;
      if (tab === "breached") return r.bucket !== "completed" && sla?.tone === "breached";
      return r.bucket === tab;
    });
  }, [scopedRows, deptFilter, tab, now]);

  if (isKitchen) {
    return (
      <div className="p-8 text-sm text-muted-foreground">
        Service Desk is not available for third-party kitchen accounts.
      </div>
    );
  }

  return (
    <div>
      <Topbar title="Service Desk" subtitle="Live SLA queue across Housekeeping, Amenities & Maintenance" />
      <div className="px-4 md:px-8 py-6 max-w-[1200px] space-y-4">
        {/* KPI Ticker Summary Bar */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <div className="luxe-card rounded-xl p-3.5">
            <div className="text-[11px] uppercase tracking-wider text-muted-foreground">Open Tickets</div>
            <div className="font-display text-2xl text-foreground tabular-nums mt-0.5">{openCount}</div>
          </div>
          <div className="luxe-card rounded-xl p-3.5">
            <div className="text-[11px] uppercase tracking-wider text-muted-foreground">In Progress</div>
            <div className="font-display text-2xl text-gold tabular-nums mt-0.5">{inProgressCount}</div>
          </div>
          <div
            className={cn(
              "luxe-card rounded-xl p-3.5 transition",
              breachedCount > 0 && "border-rose-500/60 bg-rose-500/10 ring-1 ring-rose-500/40",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] uppercase tracking-wider text-muted-foreground">SLA Breached</span>
              {breachedCount > 0 && (
                <span className="inline-flex h-2 w-2 rounded-full bg-rose-500 animate-ping" />
              )}
            </div>
            <div className={cn("font-display text-2xl tabular-nums mt-0.5", breachedCount > 0 ? "text-rose-400" : "text-foreground")}>
              {breachedCount}
            </div>
          </div>
          <div className="luxe-card rounded-xl p-3.5">
            <div className="text-[11px] uppercase tracking-wider text-muted-foreground">Resolved Today</div>
            <div className="font-display text-2xl text-emerald-400 tabular-nums mt-0.5">{resolvedTodayCount}</div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ["open", "Open"],
                ["in_progress", "In Progress"],
                ["breached", "Breached"],
                ["completed", "Completed"],
              ] as const
            ).map(([k, label]) => (
                <Button
                key={k}
                size="sm"
                variant={tab === k ? "default" : "outline"}
                onClick={() => setTab(k)}
                className="gap-1.5"
              >
                {label}
                {k === "breached" && breachedCount > 0 && (
                  <span className="inline-flex items-center justify-center rounded-full bg-destructive text-destructive-foreground px-1.5 py-0 text-[10px] font-semibold animate-pulse">
                    {breachedCount}
                  </span>
                )}
              </Button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                const next = !soundEnabled;
                setSoundEnabled(next);
                setServiceDeskSoundEnabled(next);
                if (next) playServiceDeskChime("new_ticket");
              }}
              className="gap-1.5"
              aria-label={soundEnabled ? "Mute Service Desk chimes" : "Enable Service Desk chimes"}
            >
              {soundEnabled ? (
                <Volume2 className="h-3.5 w-3.5 text-gold" />
              ) : (
                <VolumeX className="h-3.5 w-3.5 text-muted-foreground" />
              )}
              Sound: {soundEnabled ? "ON" : "OFF"}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => setPlacardsOpen(true)}
              className="gap-1.5"
            >
              <Printer className="h-3.5 w-3.5 text-gold" />
              Print QR Placards
            </Button>
            <StaffVoiceIntakeButton />
            <Button
              size="sm"
              variant="outline"
              onClick={() => void refetch()}
              disabled={isFetching}
              className="gap-1.5"
            >
              <RefreshCw className={cn("h-3.5 w-3.5", isFetching && "animate-spin")} />
              Refresh
            </Button>
          </div>
        </div>

        {/* Department Filter */}
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              ["all", "All Departments"],
              ["Housekeeping", "Housekeeping"],
              ["Maintenance", "Maintenance"],
              ["Front Office", "Front Office"],
            ] as const
          ).map(([dKey, dLabel]) => (
            <button
              key={dKey}
              type="button"
              onClick={() => setDeptFilter(dKey)}
              className={cn(
                "rounded-full border px-3 py-1 text-xs font-medium transition",
                deptFilter === dKey
                  ? "border-gold bg-gold-soft text-gold"
                  : "border-border bg-card text-muted-foreground hover:border-gold/40 hover:text-foreground",
              )}
            >
              {dLabel}
            </button>
          ))}
        </div>

        {isLoading ? (
          <div className="p-12 flex justify-center">
            <Loader2 className="h-6 w-6 animate-spin text-gold" />
          </div>
        ) : filtered.length === 0 ? (
          <div className="luxe-card rounded-xl p-8 text-center text-sm text-muted-foreground">
            No service requests in this view.
          </div>
        ) : (
          <div className="space-y-2.5">
            {filtered.map((r) => {
              const sla = r.bucket !== "completed" ? formatSlaCountdown(r.slaDueAt, now) : null;
              const isHighlighted = highlightId === r.id;
              return (
                <div
                  key={`${r.table}-${r.id}`}
                  data-sd-id={r.id}
                  className={cn(
                    "luxe-card rounded-xl p-4 overflow-hidden flex flex-col sm:flex-row sm:items-center justify-between gap-3",
                    isHighlighted && "ring-2 ring-gold",
                  )}
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-sm text-foreground">
                        Room {r.roomNumber}
                      </span>
                      <span className="inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-[10.5px] text-muted-foreground">
                        {r.department === "Housekeeping" ? (
                          <Sparkles className="h-3 w-3 text-gold" />
                        ) : (
                          <Wrench className="h-3 w-3 text-gold" />
                        )}
                        {r.department}
                      </span>
                      <span className="rounded-full bg-secondary px-2 py-0.5 text-[10.5px] text-muted-foreground">
                        {r.sourceLabel}
                      </span>
                      {sla && (
                        <span
                          className={cn(
                            "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[10.5px] font-semibold tabular-nums",
                            sla.tone === "breached"
                              ? "border-rose-500/50 bg-rose-500/15 text-rose-400 animate-pulse"
                              : sla.tone === "warn"
                                ? "border-amber-500/50 bg-amber-500/15 text-amber-400"
                                : "border-emerald-500/40 bg-emerald-500/15 text-emerald-400",
                          )}
                        >
                          {sla.tone === "breached" ? (
                            <span className="h-1.5 w-1.5 rounded-full bg-rose-500 shrink-0" />
                          ) : sla.tone === "warn" ? (
                            <AlertTriangle className="h-3 w-3 shrink-0" />
                          ) : (
                            <Clock className="h-3 w-3 shrink-0" />
                          )}
                          {sla.label}
                        </span>
                      )}
                    </div>
                    <div className="text-sm text-foreground break-words">{r.title}</div>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                      <span>
                        Status: {r.rawStatus} · Created {new Date(r.createdAt).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "short" })}
                      </span>
                      {canReassign && staffOptions.length > 0 ? (
                        <select
                          aria-label="Assign staff"
                          value={staffOptions.find((s) => s.name === r.assignee)?.id ?? "__unassigned__"}
                          disabled={reassignMut.isPending}
                          onChange={(e) => {
                            const val = e.target.value;
                            const staff = val === "__unassigned__" ? null : (staffOptions.find((s) => s.id === val) ?? null);
                            reassignMut.mutate({ row: r, staff });
                          }}
                          className="h-7 rounded-md border border-border bg-background/80 px-2 text-[11px] text-foreground max-w-[180px] focus:outline-none focus:ring-1 focus:ring-gold disabled:opacity-50"
                        >
                          <option value="__unassigned__">Unassigned</option>
                          {staffOptions.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name}
                            </option>
                          ))}
                        </select>
                      ) : (
                        r.assignee ? <span>· {r.assignee}</span> : null
                      )}
                    </div>
                  </div>

                  {r.bucket !== "completed" && r.earlyLateMeta ? (
                    <div className="flex flex-col gap-2 w-full sm:w-auto sm:shrink-0 sm:items-end min-w-0">
                      <div className="text-xs font-medium text-gold">
                        Standard Fee: ₹{Math.round(r.earlyLateMeta.standardFee).toLocaleString("en-IN")}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button
                          size="sm"
                          disabled={earlyLateMut.isPending}
                          onClick={() => earlyLateMut.mutate({ row: r, decision: "approve_standard" })}
                          className="gold-gradient text-charcoal text-xs h-8"
                        >
                          Approve (₹{Math.round(r.earlyLateMeta.standardFee).toLocaleString("en-IN")})
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={earlyLateMut.isPending}
                          onClick={() => {
                            setCustomFeeTargetId(customFeeTargetId === r.id ? null : r.id);
                            setDeclineTargetId(null);
                            setCustomFeeValue(String(Math.round(r.earlyLateMeta!.standardFee)));
                          }}
                          className="text-xs h-8"
                        >
                          Custom Fee
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={earlyLateMut.isPending}
                          onClick={() => earlyLateMut.mutate({ row: r, decision: "approve_waived" })}
                          className="text-xs h-8"
                        >
                          Waived (₹0)
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={earlyLateMut.isPending}
                          onClick={() => {
                            setDeclineTargetId(declineTargetId === r.id ? null : r.id);
                            setCustomFeeTargetId(null);
                          }}
                          className="text-xs h-8 text-destructive hover:text-destructive"
                        >
                          Decline
                        </Button>
                      </div>
                      {customFeeTargetId === r.id && (
                        <div className="flex flex-wrap items-center gap-1.5 w-full sm:w-auto">
                          <Input
                            type="number"
                            min="0"
                            value={customFeeValue}
                            onChange={(e) => setCustomFeeValue(e.target.value)}
                            placeholder="Custom ₹"
                            className="h-8 flex-1 min-w-[110px] sm:w-28 sm:flex-none text-xs"
                          />
                          <Button
                            size="sm"
                            disabled={earlyLateMut.isPending}
                            onClick={() =>
                              earlyLateMut.mutate({
                                row: r,
                                decision: "approve_custom",
                                customFee: Math.max(0, Number(customFeeValue) || 0),
                              })
                            }
                            className="h-8 text-xs shrink-0 gold-gradient text-charcoal"
                          >
                            Apply
                          </Button>
                        </div>
                      )}
                      {declineTargetId === r.id && (
                        <div className="flex flex-wrap items-center gap-1.5 w-full sm:w-auto">
                          <Input
                            value={declineReason}
                            onChange={(e) => setDeclineReason(e.target.value)}
                            placeholder="Reason (optional)"
                            className="h-8 flex-1 min-w-[140px] sm:w-44 sm:flex-none text-xs"
                          />
                          <Button
                            size="sm"
                            variant="destructive"
                            disabled={earlyLateMut.isPending}
                            onClick={() =>
                              earlyLateMut.mutate({
                                row: r,
                                decision: "decline",
                                declineReason,
                              })
                            }
                            className="h-8 text-xs shrink-0"
                          >
                            Confirm Decline
                          </Button>
                        </div>
                      )}
                    </div>
                  ) : r.bucket !== "completed" && (
                    <div className="flex items-center gap-2 shrink-0">
                      {r.bucket === "open" && r.table !== "hk_restock_requests" && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={updateMut.isPending}
                          onClick={() => updateMut.mutate({ row: r, action: "start" })}
                        >
                          Acknowledge &amp; Start
                        </Button>
                      )}
                      <Button
                        size="sm"
                        disabled={updateMut.isPending}
                        onClick={() => updateMut.mutate({ row: r, action: "complete" })}
                        className="gold-gradient text-charcoal gap-1"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        {r.table === "hk_restock_requests" ? "Mark Fulfilled" : "Mark Resolved"}
                      </Button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
      <RoomQrPlacardsModal
        open={placardsOpen}
        onOpenChange={setPlacardsOpen}
        rooms={rooms}
        propertyId={activePropertyId}
        propertyName={activeProperty?.name}
        receptionPhone={branding?.phone}
      />
    </div>
  );
}
