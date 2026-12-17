import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, RotateCcw, Search, ShieldCheck, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useActivePropertyId, useProperty } from "@/context/property-context";
import {
  getDaysRemainingBeforePurge,
  listBookings,
  restoreBooking,
  SOFT_DELETE_RETENTION_DAYS,
} from "@/lib/bookings-api";
import {
  DEFAULT_AUDIT_LOG_RETENTION,
  getAuditLogRetention,
  getRecycleBinRetention,
  setAuditLogRetention,
  setRecycleBinRetention,
} from "@/lib/app-settings-api";
import { AdminOnly } from "@/components/admin-only";

export const Route = createFileRoute("/_authenticated/settings/recycle-bin")({
  head: () => ({
    meta: [
      { title: "Recycle Bin — HEOS Settings" },
      { name: "description", content: "Restore soft-deleted bookings within the configured retention window." },
    ],
  }),
  component: () => <AdminOnly><SettingsRecycleBinPage /></AdminOnly>,
});

function SettingsRecycleBinPage() {
  const qc = useQueryClient();
  const activePropertyId = useActivePropertyId();
  const { properties } = useProperty();
  const [search, setSearch] = useState("");
  const [customDays, setCustomDays] = useState<number | "">("");
  const [auditDays, setAuditDays] = useState<number | "">("");

  const { data: retentionSetting } = useQuery({
    queryKey: ["app-settings", "recycle-bin-retention"],
    queryFn: getRecycleBinRetention,
  });
  const retentionDays = Math.max(1, Math.round(Number(retentionSetting?.retention_days) || SOFT_DELETE_RETENTION_DAYS));

  useEffect(() => {
    if (retentionSetting?.retention_days != null) {
      setCustomDays(retentionSetting.retention_days);
    } else {
      setCustomDays(SOFT_DELETE_RETENTION_DAYS);
    }
  }, [retentionSetting?.retention_days]);

  const saveRetentionMut = useMutation({
    mutationFn: (days: number) => setRecycleBinRetention({ retention_days: days }),
    onSuccess: (_data, days) => {
      qc.invalidateQueries({ queryKey: ["app-settings", "recycle-bin-retention"] });
      toast.success(`Recycle Bin retention updated to ${Math.max(1, Math.min(365, Math.round(days)))} days`);
    },
    onError: (e: any) => toast.error(e?.message ?? "Could not save retention period"),
  });

  const { data: auditRetentionSetting } = useQuery({
    queryKey: ["app-settings", "audit-log-retention"],
    queryFn: getAuditLogRetention,
  });
  const auditRetentionDays = Math.max(
    30,
    Math.min(3650, Math.round(Number(auditRetentionSetting?.retention_days) || DEFAULT_AUDIT_LOG_RETENTION.retention_days)),
  );

  useEffect(() => {
    if (auditRetentionSetting?.retention_days != null) {
      setAuditDays(auditRetentionSetting.retention_days);
    } else {
      setAuditDays(DEFAULT_AUDIT_LOG_RETENTION.retention_days);
    }
  }, [auditRetentionSetting?.retention_days]);

  const saveAuditRetentionMut = useMutation({
    mutationFn: (days: number) => setAuditLogRetention({ retention_days: days }),
    onSuccess: (_data, days) => {
      qc.invalidateQueries({ queryKey: ["app-settings", "audit-log-retention"] });
      toast.success(`Audit log retention updated to ${Math.max(30, Math.min(3650, Math.round(days)))} days`);
    },
    onError: (e: any) => toast.error(e?.message ?? "Could not save audit retention period"),
  });

  const { data: deleted = [], isLoading } = useQuery({
    queryKey: ["bookings-recycle-bin", activePropertyId],
    queryFn: () => listBookings(activePropertyId, { onlyDeleted: true }),
  });

  const propertyNames = useMemo(
    () => new Map(properties.map((p) => [p.id, p.name])),
    [properties],
  );

  const restoreMut = useMutation({
    mutationFn: (bookingId: string) => restoreBooking(bookingId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["bookings"] });
      qc.invalidateQueries({ queryKey: ["bookings-recycle-bin"] });
      qc.invalidateQueries({ queryKey: ["room-type-availability"] });
      qc.invalidateQueries({ queryKey: ["operational-window"] });
      toast.success("Booking restored to active stays");
    },
    onError: (e: any) => toast.error(e?.message ?? "Could not restore booking"),
  });

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return deleted;
    return deleted.filter(
      (b) =>
        b.booking_reference.toLowerCase().includes(q) ||
        b.guest_name.toLowerCase().includes(q) ||
        (b.phone ?? "").toLowerCase().includes(q) ||
        (b.deletion_reason ?? "").toLowerCase().includes(q),
    );
  }, [deleted, search]);

  return (
    <div className="space-y-4">
      <div className="luxe-card rounded-xl p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <Trash2 className="h-5 w-5 text-gold mt-0.5 shrink-0" />
            <div>
              <h3 className="font-display text-lg md:text-xl">Recycle Bin</h3>
              <p className="text-xs text-muted-foreground mt-1">
                Soft-deleted bookings are retained for {retentionDays} days before permanent database purge. Restoring returns the booking to active lists so staff can reassign a room.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/20 px-3 py-1.5">
              <span className="text-xs text-muted-foreground whitespace-nowrap">Retention Period:</span>
              <input
                type="number"
                min={1}
                max={365}
                aria-label="Retention Period (days)"
                value={customDays}
                onChange={(e) => setCustomDays(e.target.value === "" ? "" : Number(e.target.value))}
                className="w-20 rounded-md border border-border bg-input/60 px-2 py-1 text-xs text-foreground outline-none focus:border-gold"
              />
              <span className="text-xs text-muted-foreground">days</span>
              <button
                type="button"
                onClick={() => saveRetentionMut.mutate(Number(customDays) || SOFT_DELETE_RETENTION_DAYS)}
                disabled={saveRetentionMut.isPending || customDays === "" || customDays === retentionDays}
                className="rounded-md border border-gold/40 bg-gold-soft/30 px-3 py-1 text-xs font-medium text-gold hover:bg-gold-soft/50 disabled:opacity-50"
              >
                {saveRetentionMut.isPending ? "Saving…" : "Save"}
              </button>
            </div>

            <div className="flex items-center gap-2 px-3 py-2 rounded-md bg-input/60 border border-border w-full sm:w-64">
              <Search className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
              <input
                placeholder="Search ref, guest, reason…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="bg-transparent text-xs outline-none flex-1 placeholder:text-muted-foreground/60"
              />
            </div>
          </div>
        </div>

        {isLoading ? (
          <div className="py-12 flex justify-center">
            <Loader2 className="h-5 w-5 animate-spin text-gold" />
          </div>
        ) : filtered.length === 0 ? (
          <div className="py-12 text-center text-xs text-muted-foreground">
            Recycle bin is empty. No bookings are scheduled for deletion.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs min-w-[760px]">
              <thead className="text-left text-[10px] uppercase tracking-wider text-muted-foreground border-b border-border">
                <tr>
                  <th className="py-2 pr-3">Reference</th>
                  <th className="py-2 pr-3">Guest &amp; Phone</th>
                  <th className="py-2 pr-3">Stay &amp; Property</th>
                  <th className="py-2 pr-3">Deleted At &amp; Reason</th>
                  <th className="py-2 pr-3">Retention</th>
                  <th className="py-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((b) => {
                  const daysLeft = getDaysRemainingBeforePurge(b.deleted_at, Date.now(), retentionDays);
                  const propLabel = propertyNames.get(b.property_id) ?? b.property_id;
                  return (
                    <tr key={b.id} className="border-b border-border/60 last:border-0 align-top">
                      <td className="py-3 pr-3 font-medium whitespace-nowrap">
                        <Link to="/bookings/$id" params={{ id: b.id }} className="text-gold hover:underline">
                          {b.booking_reference}
                        </Link>
                      </td>
                      <td className="py-3 pr-3">
                        <div className="font-medium text-foreground">{b.guest_name}</div>
                        <div className="text-muted-foreground">{b.phone || "—"}</div>
                      </td>
                      <td className="py-3 pr-3">
                        <div className="whitespace-nowrap">
                          {new Date(b.check_in).toLocaleDateString("en-IN", { day: "2-digit", month: "short" })} –{" "}
                          {new Date(b.check_out).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })}
                        </div>
                        <div className="text-muted-foreground">{propLabel}</div>
                      </td>
                      <td className="py-3 pr-3 max-w-[260px]">
                        <div className="text-muted-foreground whitespace-nowrap">
                          {b.deleted_at ? new Date(b.deleted_at).toLocaleString("en-IN") : "—"}
                        </div>
                        <span className="mt-1 inline-flex items-center rounded-full border border-destructive/40 bg-destructive/10 px-2 py-0.5 text-[10px] text-destructive">
                          {b.deletion_reason || "No reason recorded"}
                        </span>
                      </td>
                      <td className="py-3 pr-3 whitespace-nowrap">
                        <span className={daysLeft <= 7 ? "text-destructive font-medium" : "text-amber-400 font-medium"}>
                          {daysLeft} {daysLeft === 1 ? "day" : "days"} left
                        </span>
                      </td>
                      <td className="py-3 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => restoreMut.mutate(b.id)}
                          disabled={restoreMut.isPending}
                          className="inline-flex items-center gap-1.5 rounded-md border border-gold/40 bg-gold-soft/30 px-3 py-1.5 text-xs font-medium text-gold hover:bg-gold-soft/50 disabled:opacity-60"
                        >
                          <RotateCcw className="h-3.5 w-3.5" /> Restore Booking
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="luxe-card rounded-xl p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <ShieldCheck className="h-5 w-5 text-gold mt-0.5 shrink-0" />
            <div>
              <h3 className="font-display text-lg md:text-xl">Audit Trail Retention</h3>
              <p className="text-xs text-muted-foreground mt-1">
                System and booking activity audit logs are retained for {auditRetentionDays} days (~{(auditRetentionDays / 365).toFixed(1)} years) before automated archival cleanup.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {[
              { label: "1 Year", days: 365 },
              { label: "3 Years", days: 1095 },
              { label: "5 Years", days: 1825 },
            ].map((preset) => (
              <button
                key={preset.days}
                type="button"
                onClick={() => setAuditDays(preset.days)}
                className={`rounded-md border px-2.5 py-1 text-xs transition-colors ${
                  auditDays === preset.days
                    ? "border-gold bg-gold-soft/40 text-gold font-medium"
                    : "border-border bg-muted/20 text-muted-foreground hover:border-gold/40"
                }`}
              >
                {preset.label}
              </button>
            ))}

            <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/20 px-3 py-1.5">
              <span className="text-xs text-muted-foreground whitespace-nowrap">Audit Retention:</span>
              <input
                type="number"
                min={30}
                max={3650}
                aria-label="Audit Retention (days)"
                value={auditDays}
                onChange={(e) => setAuditDays(e.target.value === "" ? "" : Number(e.target.value))}
                className="w-24 rounded-md border border-border bg-input/60 px-2 py-1 text-xs text-foreground outline-none focus:border-gold"
              />
              <span className="text-xs text-muted-foreground">days</span>
              <button
                type="button"
                onClick={() => saveAuditRetentionMut.mutate(Number(auditDays) || DEFAULT_AUDIT_LOG_RETENTION.retention_days)}
                disabled={saveAuditRetentionMut.isPending || auditDays === "" || auditDays === auditRetentionDays}
                className="rounded-md border border-gold/40 bg-gold-soft/30 px-3 py-1 text-xs font-medium text-gold hover:bg-gold-soft/50 disabled:opacity-50"
              >
                {saveAuditRetentionMut.isPending ? "Saving…" : "Save"}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
