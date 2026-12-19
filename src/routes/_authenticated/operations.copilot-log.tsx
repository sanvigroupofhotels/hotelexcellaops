import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  Bot,
  ChevronDown,
  ChevronRight,
  Download,
  Loader2,
  MessageSquare,
  Mic,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";
import { Topbar } from "@/components/topbar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useActivePropertyId, useProperty } from "@/context/property-context";
import { useUserRole } from "@/hooks/use-role";
import { useAuth } from "@/lib/auth";
import { isSuperAdminPaymentEmail } from "@/lib/payment-ocr-validation";
import { listCopilotInteractions } from "@/lib/copilot.functions";
import { downloadCSV } from "@/lib/csv";

export const Route = createFileRoute("/_authenticated/operations/copilot-log")({
  component: CopilotAuditLogPage,
  head: () => ({
    meta: [{ title: "Copilot Audit Log — Hotel Excella" }],
  }),
});

export type CopilotAuditDatePreset = "all" | "today" | "yesterday" | "last7";

export interface CopilotInteractionRow {
  id: string;
  property_id?: string;
  user_id?: string | null;
  staff_name: string;
  staff_role: string;
  input_mode: "voice" | "text" | string;
  raw_prompt: string;
  extracted_intent?: Record<string, unknown> | null;
  resulting_booking_reference?: string | null;
  resulting_booking_id?: string | null;
  created_at: string;
}

export function computeCopilotAuditKpis(rows: CopilotInteractionRow[]): {
  total: number;
  voiceCount: number;
  textCount: number;
  voicePct: number;
  textPct: number;
  convertedCount: number;
  uniqueStaffCount: number;
} {
  const total = rows.length;
  const voiceCount = rows.filter((r) => r.input_mode === "voice").length;
  const textCount = total - voiceCount;
  const voicePct = total > 0 ? Math.round((voiceCount / total) * 100) : 0;
  const textPct = total > 0 ? 100 - voicePct : 0;
  const convertedCount = rows.filter((r) => Boolean(r.resulting_booking_reference)).length;
  const uniqueStaffCount = new Set(rows.map((r) => r.staff_name).filter(Boolean)).size;
  return { total, voiceCount, textCount, voicePct, textPct, convertedCount, uniqueStaffCount };
}

export function filterCopilotInteractions(
  rows: CopilotInteractionRow[],
  opts: {
    staffFilter?: string;
    modeFilter?: "all" | "voice" | "text";
    datePreset?: CopilotAuditDatePreset;
    searchText?: string;
    now?: Date;
  },
): CopilotInteractionRow[] {
  const staff = (opts.staffFilter ?? "all").trim();
  const mode = opts.modeFilter ?? "all";
  const preset = opts.datePreset ?? "all";
  const q = (opts.searchText ?? "").trim().toLowerCase();
  const now = opts.now ?? new Date();

  const fmtKolkataYmd = (d: Date) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(d);
  const todayYmd = fmtKolkataYmd(now);
  const yesterdayYmd = fmtKolkataYmd(new Date(now.getTime() - 86_400_000));
  const sevenDaysAgoYmd = fmtKolkataYmd(new Date(now.getTime() - 6 * 86_400_000));

  return rows.filter((r) => {
    if (staff !== "all" && r.staff_name !== staff) return false;
    if (mode !== "all" && r.input_mode !== mode) return false;
    if (preset !== "all") {
      const rowYmd = fmtKolkataYmd(new Date(r.created_at));
      if (preset === "today" && rowYmd !== todayYmd) return false;
      if (preset === "yesterday" && rowYmd !== yesterdayYmd) return false;
      if (preset === "last7" && rowYmd < sevenDaysAgoYmd) return false;
    }
    if (q) {
      const hay = `${r.staff_name} ${r.staff_role} ${r.raw_prompt} ${r.resulting_booking_reference ?? ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function flattenIntentEntries(intent: Record<string, unknown>): Array<{ key: string; value: string }> {
  const entries: Array<{ key: string; value: string }> = [];
  for (const [k, v] of Object.entries(intent)) {
    if (v === null || v === undefined || v === "") continue;
    if (typeof v === "object" && !Array.isArray(v)) {
      for (const [nk, nv] of Object.entries(v as Record<string, unknown>)) {
        if (nv !== null && nv !== undefined && nv !== "") {
          entries.push({ key: `${k}.${nk}`, value: typeof nv === "object" ? JSON.stringify(nv) : String(nv) });
        }
      }
    } else {
      entries.push({ key: k, value: Array.isArray(v) ? JSON.stringify(v) : String(v) });
    }
  }
  return entries;
}

function CopilotAuditLogPage() {
  const activePropertyId = useActivePropertyId();
  const { isAllPropertiesMode } = useProperty();
  const { role, isAdmin, isLoading: roleLoading } = useUserRole();
  const { user } = useAuth();
  const isSuperAdmin = isSuperAdminPaymentEmail(user?.email, role);
  const canView = isSuperAdmin || isAdmin;

  const fetchLogs = useServerFn(listCopilotInteractions);
  const [searchText, setSearchText] = useState("");
  const [staffFilter, setStaffFilter] = useState("all");
  const [modeFilter, setModeFilter] = useState<"all" | "voice" | "text">("all");
  const [datePreset, setDatePreset] = useState<CopilotAuditDatePreset>("all");
  const [expandedIntents, setExpandedIntents] = useState<Record<string, boolean>>({});

  const { data: rows = [], isLoading, refetch, isFetching } = useQuery({
    queryKey: ["copilot-interactions", isAllPropertiesMode ? "all" : activePropertyId],
    enabled: canView,
    queryFn: () =>
      fetchLogs({
        data: {
          property_id: isAllPropertiesMode ? undefined : activePropertyId,
          limit: 300,
        },
      }),
  });

  const typedRows = rows as CopilotInteractionRow[];
  const staffOptions = useMemo(
    () => Array.from(new Set(typedRows.map((r) => r.staff_name).filter(Boolean))).sort(),
    [typedRows],
  );
  const filtered = useMemo(
    () =>
      filterCopilotInteractions(typedRows, {
        staffFilter,
        modeFilter,
        datePreset,
        searchText,
      }),
    [typedRows, staffFilter, modeFilter, datePreset, searchText],
  );
  const kpis = useMemo(() => computeCopilotAuditKpis(filtered), [filtered]);

  if (roleLoading) {
    return (
      <div className="p-12 flex justify-center">
        <Loader2 className="h-5 w-5 animate-spin text-gold" />
      </div>
    );
  }

  if (!canView) {
    return (
      <>
        <Topbar title="Copilot Audit Log" />
        <div className="px-4 md:px-8 py-12 text-center space-y-2">
          <ShieldAlert className="h-6 w-6 text-amber-400 mx-auto" />
          <p className="text-sm text-muted-foreground">Super Admin / Admin access only.</p>
        </div>
      </>
    );
  }

  const handleExportCsv = () => {
    downloadCSV(
      `copilot-audit-log-${new Date().toISOString().slice(0, 10)}.csv`,
      filtered.map((r) => ({
        timestamp: r.created_at,
        staff_name: r.staff_name,
        staff_role: r.staff_role,
        input_mode: r.input_mode,
        raw_prompt: r.raw_prompt,
        intent: r.extracted_intent ? JSON.stringify(r.extracted_intent) : "",
        resulting_booking_reference: r.resulting_booking_reference ?? "",
      })),
    );
  };

  return (
    <>
      <Topbar title="Copilot Audit Log" />
      <div className="px-4 md:px-8 py-6 max-w-6xl mx-auto space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-xl flex items-center gap-2">
              <Bot className="h-5 w-5 text-gold" /> Copilot Staff Interactions
            </h2>
            <p className="text-xs text-muted-foreground">
              Audit dashboard of staff voice &amp; text prompts, extracted intents, and converted bookings.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" onClick={handleExportCsv} disabled={filtered.length === 0} className="gap-1.5">
              <Download className="h-3.5 w-3.5" /> Export CSV
            </Button>
            <Button size="sm" variant="outline" onClick={() => void refetch()} disabled={isFetching} className="gap-1.5">
              <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} />
              Refresh
            </Button>
          </div>
        </div>

        {/* KPI Stats Bar */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="luxe-card rounded-xl p-3.5">
            <div className="text-[11px] uppercase tracking-wider text-muted-foreground">Total Interactions</div>
            <div className="text-2xl font-display font-semibold mt-1">{kpis.total}</div>
          </div>
          <div className="luxe-card rounded-xl p-3.5">
            <div className="text-[11px] uppercase tracking-wider text-muted-foreground">Voice vs Text</div>
            <div className="text-lg font-display font-semibold mt-1">
              {kpis.voiceCount} Voice ({kpis.voicePct}%) · {kpis.textCount} Text ({kpis.textPct}%)
            </div>
          </div>
          <div className="luxe-card rounded-xl p-3.5">
            <div className="text-[11px] uppercase tracking-wider text-muted-foreground">Converted Bookings</div>
            <div className="text-2xl font-display font-semibold text-emerald-400 mt-1">{kpis.convertedCount}</div>
          </div>
          <div className="luxe-card rounded-xl p-3.5">
            <div className="text-[11px] uppercase tracking-wider text-muted-foreground">Unique Staff Users</div>
            <div className="text-2xl font-display font-semibold text-gold mt-1">{kpis.uniqueStaffCount}</div>
          </div>
        </div>

        {/* Filters */}
        <div className="luxe-card rounded-xl p-3.5 flex flex-wrap items-center gap-2.5">
          <Input
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder="Search staff, prompt, booking ref..."
            className="h-8 w-56 text-xs"
          />
          <select
            aria-label="Filter by staff member"
            value={staffFilter}
            onChange={(e) => setStaffFilter(e.target.value)}
            className="h-8 rounded-md border border-input bg-background px-2.5 text-xs"
          >
            <option value="all">All Staff ({staffOptions.length})</option>
            {staffOptions.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
          <select
            aria-label="Filter by input mode"
            value={modeFilter}
            onChange={(e) => setModeFilter(e.target.value as "all" | "voice" | "text")}
            className="h-8 rounded-md border border-input bg-background px-2.5 text-xs"
          >
            <option value="all">All Modes</option>
            <option value="voice">Voice</option>
            <option value="text">Text</option>
          </select>
          <div className="flex items-center gap-1 ml-auto">
            {(
              [
                ["today", "Today"],
                ["yesterday", "Yesterday"],
                ["last7", "Last 7 Days"],
                ["all", "All Time"],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => setDatePreset(val)}
                className={`px-2.5 py-1 rounded text-xs border transition-colors ${
                  datePreset === val
                    ? "bg-gold text-charcoal border-gold font-medium"
                    : "border-border text-muted-foreground hover:text-foreground"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {isLoading ? (
          <div className="p-12 flex justify-center">
            <Loader2 className="h-6 w-6 animate-spin text-gold" />
          </div>
        ) : filtered.length === 0 ? (
          <div className="luxe-card rounded-xl p-8 text-center text-sm text-muted-foreground">
            No Copilot interactions match the current filters.
          </div>
        ) : (
          <div className="space-y-2.5">
            {filtered.map((r) => {
              const isExpanded = !!expandedIntents[r.id];
              const intentEntries = r.extracted_intent ? flattenIntentEntries(r.extracted_intent) : [];
              const targetBookingParam = r.resulting_booking_id || r.resulting_booking_reference;
              return (
                <div key={r.id} className="luxe-card rounded-xl p-4 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-foreground">{r.staff_name}</span>
                      <span className="rounded-full border border-border px-2 py-0.5 text-[10.5px] text-muted-foreground">
                        {r.staff_role}
                      </span>
                      <span className="inline-flex items-center gap-1 rounded-full bg-secondary px-2 py-0.5 text-[10.5px] text-muted-foreground">
                        {r.input_mode === "voice" ? <Mic className="h-3 w-3 text-gold" /> : <MessageSquare className="h-3 w-3 text-gold" />}
                        {r.input_mode}
                      </span>
                      {r.resulting_booking_reference && targetBookingParam && (
                        <Link
                          to="/bookings/$id"
                          params={{ id: targetBookingParam }}
                          className="rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10.5px] font-mono text-emerald-400 hover:bg-emerald-500/25"
                        >
                          {r.resulting_booking_reference}
                        </Link>
                      )}
                    </div>
                    <span className="text-[11px] text-muted-foreground tabular-nums">
                      {new Date(r.created_at).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "short" })}
                    </span>
                  </div>
                  <div className="text-sm text-foreground bg-secondary/30 rounded-md px-3 py-2 border border-border/60">
                    {r.raw_prompt}
                  </div>
                  {intentEntries.length > 0 && (
                    <div>
                      <button
                        type="button"
                        onClick={() => setExpandedIntents((prev) => ({ ...prev, [r.id]: !prev[r.id] }))}
                        className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-gold"
                      >
                        {isExpanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                        Extracted Intent ({intentEntries.length} fields)
                      </button>
                      {isExpanded && (
                        <div className="mt-1.5 grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1 rounded-md bg-black/20 px-3 py-2 text-[11px]">
                          {intentEntries.map((e) => (
                            <div key={e.key} className="flex items-baseline gap-1.5 min-w-0">
                              <span className="text-muted-foreground shrink-0">{e.key}:</span>
                              <span className="text-foreground truncate">{e.value}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
}
