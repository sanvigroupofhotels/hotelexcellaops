import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Topbar } from "@/components/topbar";
import { AdminOnly } from "@/components/admin-only";
import { supabase } from "@/integrations/supabase/client";
import { useUserRole } from "@/hooks/use-role";
import { useAuth } from "@/lib/auth";
import { isAuditSuperAdminEmail } from "@/lib/audit-admin-policy";
import { restoreAuditEntryFn, softDeleteAuditEntryFn } from "@/lib/audit-admin.functions";
import { scopedPropertyFilter, useProperty } from "@/context/property-context";
import { getPropertyDisplayName } from "@/lib/property-domain";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Badge } from "@/components/ui/badge";
import { downloadCSV } from "@/lib/csv";
import { toast } from "sonner";
import { Download, EyeOff, Loader2, RotateCcw } from "lucide-react";

export const Route = createFileRoute("/_authenticated/reporting/activity")({
  head: () => ({ meta: [
    { title: "Activity Tracking | HEOS" },
    { name: "description", content: "Review hotel-scoped staff actions and operational history in HEOS." },
    { property: "og:title", content: "Activity Tracking | HEOS" },
    { property: "og:description", content: "Review hotel-scoped staff actions and operational history in HEOS." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
  component: () => <AdminOnly><ActivityTracking /></AdminOnly>,
});

type Row = {
  id: string;
  occurred_at: string;
  actor_id: string | null;
  actor_name: string | null;
  actor_role: string | null;
  page: string | null;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  entity_reference: string | null;
  summary: string | null;
  source: string;
  correlation_id: string | null;
  property_key?: string | null;
  deleted_at?: string | null;
  deleted_by?: string | null;
  before_state: any;
  after_state: any;
  metadata: any;
};

const EVENT_FAMILY_CHIPS = [
  { label: "All Events", prefix: "" },
  { label: "Housekeeping (hk_*)", prefix: "hk_" },
  { label: "Laundry (laundry_*)", prefix: "laundry_" },
  { label: "Finance (finance_*)", prefix: "finance_" },
  { label: "Bookings (booking_*)", prefix: "booking_" },
  { label: "Payments (payment_*)", prefix: "payment_" },
] as const;

const SOURCES = ["all", "manual", "house_view", "guest_portal", "ota", "night_audit", "system", "api"];
const ACTION_OPTIONS = [
  "",
  "user_logged_in", "user_logged_out",
  "booking_created", "booking_updated", "booking_moved", "booking_cancelled", "booking_no_show",
  "guest_checked_in", "guest_checked_out", "guest_check_in_reverted", "guest_check_out_reverted",
  "payment_recorded", "payment_refunded", "payment_written_off",
  "night_audit_started", "night_audit_completed", "night_audit_reopened",
  "customer_created", "customer_updated", "customer_merged", "customer_documents_uploaded",
  "user_created", "user_role_changed", "user_permission_granted", "user_permission_revoked",
  "user_disabled", "user_enabled",
];

function ActivityTracking() {
  const qc = useQueryClient();
  const { user } = useAuth();
  const isSuperAdmin = isAuditSuperAdminEmail(user?.email);
  const { canManage } = useUserRole();
  const { activePropertyId, isAllPropertiesMode } = useProperty();
  const [auditTab, setAuditTab] = useState<"active" | "hidden">("active");
  const effectiveTab = isSuperAdmin ? auditTab : "active";
  const softDeleteFn = useServerFn(softDeleteAuditEntryFn);
  const restoreFn = useServerFn(restoreAuditEntryFn);

  const hideMut = useMutation({
    mutationFn: (id: string) => softDeleteFn({ data: { target: "activity_log", id } }),
    onSuccess: () => {
      toast.success("Audit entry moved to Recycle Bin");
      qc.invalidateQueries({ queryKey: ["activity-log"] });
      setSelected(null);
    },
    onError: (e: any) => toast.error(e?.message || "Could not hide audit entry"),
  });

  const restoreMut = useMutation({
    mutationFn: (id: string) => restoreFn({ data: { target: "activity_log", id } }),
    onSuccess: () => {
      toast.success("Audit entry restored to Active Logs");
      qc.invalidateQueries({ queryKey: ["activity-log"] });
      setSelected(null);
    },
    onError: (e: any) => toast.error(e?.message || "Could not restore audit entry"),
  });

  const [from, setFrom] = useState<string>(() => {
    const d = new Date(); d.setDate(d.getDate() - 7);
    return d.toISOString().slice(0, 10);
  });
  const [to, setTo] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [source, setSource] = useState<string>("all");
  const [action, setAction] = useState<string>("");
  const [page, setPage] = useState<string>("");
  const [actor, setActor] = useState<string>("");
  const [selected, setSelected] = useState<Row | null>(null);

  // User filter — sourced from profiles (User Management). Admins/Owners only.
  const { data: users = [] } = useQuery({
    queryKey: ["activity-users"],
    enabled: canManage,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("profiles" as any)
        .select("id,display_name,email")
        .order("display_name", { ascending: true });
      if (error) throw error;
      return ((data ?? []) as unknown) as Array<{ id: string; display_name: string | null; email: string | null }>;
    },
  });

  const { data = [], isLoading, refetch, isFetching } = useQuery({
    queryKey: ["activity-log", { from, to, source, action, page, actor, canManage, activePropertyId, effectiveTab }],
    queryFn: async () => {
      let q = supabase
        .from("activity_log" as any)
        .select("*")
        .gte("occurred_at", `${from}T00:00:00`)
        .lte("occurred_at", `${to}T23:59:59`)
        .order("occurred_at", { ascending: false })
        .limit(500);
      if (effectiveTab === "hidden" && isSuperAdmin) {
        q = q.not("deleted_at", "is", null);
      } else {
        q = q.is("deleted_at", null);
      }
      const scoped = scopedPropertyFilter(activePropertyId);
      if (scoped) q = q.eq("property_key", scoped);
      if (source !== "all") q = q.eq("source", source);
      if (action.trim()) q = q.ilike("action", `%${action.trim()}%`);
      if (page.trim()) q = q.ilike("page", `%${page.trim()}%`);
      if (actor.trim() && canManage) {
        // actor holds either a UUID (from the dropdown) or a free-text name.
        if (/^[0-9a-f-]{36}$/i.test(actor.trim())) q = q.eq("actor_id", actor.trim());
        else q = q.ilike("actor_name", `%${actor.trim()}%`);
      }
      const { data, error } = await q;
      if (error) throw error;
      return (data ?? []) as unknown as Row[];
    },
  });

  const exportCsv = () => {
    const rows = data.map((r) => ({
      time: r.occurred_at,
      actor: r.actor_name ?? "",
      role: r.actor_role ?? "",
      page: r.page ?? "",
      action: r.action,
      entity_type: r.entity_type ?? "",
      entity_ref: r.entity_reference ?? "",
      source: r.source,
      correlation_id: r.correlation_id ?? "",
      summary: r.summary ?? "",
    }));
    downloadCSV("activity-log", rows);
  };

  return (
    <div className="space-y-4">
      <Topbar title={isSuperAdmin && effectiveTab === "hidden" ? "Audit Recycle Bin" : "Activity Tracking"} />
      <div className="px-4">
        <div className="flex flex-wrap items-center gap-2 mb-3">
          <Button
            type="button"
            size="sm"
            variant={effectiveTab === "active" ? "default" : "outline"}
            onClick={() => setAuditTab("active")}
          >
            Active Logs
          </Button>
          {isSuperAdmin && (
            <Button
              type="button"
              size="sm"
              variant={effectiveTab === "hidden" ? "default" : "outline"}
              onClick={() => setAuditTab("hidden")}
            >
              <EyeOff className="h-3.5 w-3.5 mr-1.5" />
              Hidden / Recycle Bin
            </Button>
          )}
          <div className="flex flex-wrap items-center gap-1.5 ml-auto">
            {EVENT_FAMILY_CHIPS.map((chip) => {
              const active = action === chip.prefix;
              return (
                <button
                  key={chip.label}
                  type="button"
                  onClick={() => setAction(active && chip.prefix ? "" : chip.prefix)}
                  className={`rounded-full border px-2.5 py-1 text-[11px] transition ${
                    active
                      ? "border-gold/60 bg-gold-soft text-gold font-medium"
                      : "border-border bg-secondary/40 text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {chip.label}
                </button>
              );
            })}
          </div>
        </div>
        <div className="luxe-card p-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
            <div><label className="text-xs text-muted-foreground">From</label>
              <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
            <div><label className="text-xs text-muted-foreground">To</label>
              <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></div>
            <div><label className="text-xs text-muted-foreground">Source</label>
              <Select value={source} onValueChange={setSource}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{SOURCES.map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}</SelectContent>
              </Select></div>
            <div className="sm:col-span-2 lg:col-span-1"><label className="text-xs text-muted-foreground">Action</label>
              <div className="flex flex-wrap gap-2">
                <Select value={action || "__any__"} onValueChange={(v) => setAction(v === "__any__" ? "" : v)}>
                  <SelectTrigger className="w-full sm:w-[150px]"><SelectValue /></SelectTrigger>
                  <SelectContent className="max-h-72">
                    <SelectItem value="__any__">Any</SelectItem>
                    {ACTION_OPTIONS.filter(Boolean).map((a) => (
                      <SelectItem key={a} value={a}>{a}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Input className="min-w-[120px] flex-1" placeholder="or contains…" value={action} onChange={(e) => setAction(e.target.value)} />
              </div></div>
            <div><label className="text-xs text-muted-foreground">Page</label>
              <Input placeholder="e.g. House View" value={page} onChange={(e) => setPage(e.target.value)} /></div>
            {canManage && (
              <div><label className="text-xs text-muted-foreground">User</label>
                <Select value={actor || "__any__"} onValueChange={(v) => setActor(v === "__any__" ? "" : v)}>
                  <SelectTrigger><SelectValue placeholder="All users" /></SelectTrigger>
                  <SelectContent className="max-h-72">
                    <SelectItem value="__any__">All users</SelectItem>
                    {users.map((u) => (
                      <SelectItem key={u.id} value={u.id}>
                        {u.display_name || u.email || u.id.slice(0, 8)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select></div>
            )}
          </div>
          <div className="flex gap-2 mt-3">
            <Button onClick={() => refetch()} disabled={isFetching}>
              {isFetching ? <Loader2 className="h-4 w-4 animate-spin" /> : "Apply"}
            </Button>
            <Button variant="outline" onClick={exportCsv} disabled={!data.length}>
              <Download className="h-4 w-4 mr-2" />Export CSV
            </Button>
            {!canManage && (
              <span className="text-xs text-muted-foreground self-center ml-2">Showing your activity only</span>
            )}
          </div>
        </div>

        <div className="luxe-card mt-4 overflow-x-auto">
          {isLoading ? (
            <div className="p-8 text-center text-muted-foreground"><Loader2 className="h-5 w-5 animate-spin inline" /></div>
          ) : !data.length ? (
            <div className="p-8 text-center text-muted-foreground">No activity in this range.</div>
          ) : (
            <table className="w-full text-sm">
              <thead className="text-xs uppercase tracking-wider text-muted-foreground border-b border-border/60">
                <tr>
                  <th className="text-left p-3">Time</th>
                  {isAllPropertiesMode && <th className="text-left p-3">Property</th>}
                  {canManage && <th className="text-left p-3">User</th>}
                  {canManage && <th className="text-left p-3">Role</th>}
                  <th className="text-left p-3">Page</th>
                  <th className="text-left p-3">Action</th>
                  <th className="text-left p-3">Reference</th>
                  <th className="text-left p-3">Source</th>
                  <th className="text-left p-3">Details</th>
                  <th className="text-left p-3">Correlation</th>
                  {isSuperAdmin && <th className="text-right p-3">Audit Control</th>}
                </tr>
              </thead>
              <tbody>
                {data.map((r) => (
                  <tr key={r.id} className="border-b border-border/30 hover:bg-muted/30 cursor-pointer"
                      onClick={() => setSelected(r)}>
                    <td className="p-3 whitespace-nowrap">{new Date(r.occurred_at).toLocaleString()}</td>
                    {isAllPropertiesMode && (
                      <td className="p-3 whitespace-nowrap">
                        {r.property_key ? (
                          <Badge variant="outline" className="border-gold/30 text-gold">
                            {getPropertyDisplayName(r.property_key)}
                          </Badge>
                        ) : "—"}
                      </td>
                    )}
                    {canManage && <td className="p-3">{r.actor_name ?? "—"}</td>}
                    {canManage && <td className="p-3"><Badge variant="outline">{r.actor_role ?? "—"}</Badge></td>}
                    <td className="p-3">{r.page ?? "—"}</td>
                    <td className="p-3 font-mono text-xs">{r.action}</td>
                    <td className="p-3">{r.entity_reference ?? r.entity_type ?? "—"}</td>
                    <td className="p-3"><Badge variant="secondary">{r.source}</Badge></td>
                    <td className="p-3 text-muted-foreground">{r.summary ?? ""}</td>
                    <td className="p-3 font-mono text-[10px] text-muted-foreground">{r.correlation_id ? r.correlation_id.slice(0, 8) : "—"}</td>
                    {isSuperAdmin && (
                      <td className="p-3 text-right" onClick={(e) => e.stopPropagation()}>
                        {effectiveTab === "hidden" ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={restoreMut.isPending}
                            onClick={() => restoreMut.mutate(r.id)}
                            className="h-7 px-2 text-xs"
                          >
                            <RotateCcw className="h-3 w-3 mr-1" /> Restore
                          </Button>
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={hideMut.isPending}
                            onClick={() => {
                              if (!confirm("Hide this audit log entry?")) return;
                              hideMut.mutate(r.id);
                            }}
                            className="h-7 px-2 text-xs text-muted-foreground hover:text-destructive"
                          >
                            <EyeOff className="h-3 w-3 mr-1" /> Hide
                          </Button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      <Sheet open={!!selected} onOpenChange={(o) => !o && setSelected(null)}>
        <SheetContent className="w-full sm:max-w-xl overflow-y-auto">
          <SheetHeader><SheetTitle>Activity detail</SheetTitle></SheetHeader>
          {selected && (
            <div className="space-y-4 mt-4 text-sm">
              <div className="grid grid-cols-2 gap-2">
                <div><span className="text-muted-foreground">Time</span><div>{new Date(selected.occurred_at).toLocaleString()}</div></div>
                <div><span className="text-muted-foreground">Action</span><div className="font-mono">{selected.action}</div></div>
                <div><span className="text-muted-foreground">Page</span><div>{selected.page ?? "—"}</div></div>
                <div><span className="text-muted-foreground">Source</span><div>{selected.source}</div></div>
                {canManage && <div><span className="text-muted-foreground">Actor</span><div>{selected.actor_name ?? "—"}</div></div>}
                {canManage && <div><span className="text-muted-foreground">Role</span><div>{selected.actor_role ?? "—"}</div></div>}
                <div className="col-span-2"><span className="text-muted-foreground">Entity</span>
                  <div>{selected.entity_type ?? "—"} · {selected.entity_reference ?? selected.entity_id ?? ""}</div></div>
                {selected.summary && <div className="col-span-2"><span className="text-muted-foreground">Summary</span><div>{selected.summary}</div></div>}
                {selected.correlation_id && (
                  <div className="col-span-2"><span className="text-muted-foreground">Correlation ID</span>
                    <div className="font-mono text-xs">{selected.correlation_id}</div></div>
                )}
              </div>
              {selected.before_state && (
                <div>
                  <div className="text-xs uppercase text-muted-foreground mb-1">Before</div>
                  <pre className="text-xs bg-muted/50 rounded p-3 overflow-x-auto">{JSON.stringify(selected.before_state, null, 2)}</pre>
                </div>
              )}
              {selected.after_state && (
                <div>
                  <div className="text-xs uppercase text-muted-foreground mb-1">After</div>
                  <pre className="text-xs bg-muted/50 rounded p-3 overflow-x-auto">{JSON.stringify(selected.after_state, null, 2)}</pre>
                </div>
              )}
              {selected.metadata && (
                <div>
                  <div className="text-xs uppercase text-muted-foreground mb-1">Metadata</div>
                  <pre className="text-xs bg-muted/50 rounded p-3 overflow-x-auto">{JSON.stringify(selected.metadata, null, 2)}</pre>
                </div>
              )}
            </div>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}
