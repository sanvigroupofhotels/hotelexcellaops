import { createFileRoute, Link, Navigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Topbar } from "@/components/topbar";
import { listBookings } from "@/lib/bookings-api";
import { listLeads } from "@/lib/leads.functions";
import { useActivePropertyId, useProperty } from "@/context/property-context";
import { useRealtimeInvalidate } from "@/hooks/use-realtime";
import {
  buildCrmCsv,
  computeCrmAnalytics,
  CRM_DATE_PRESETS,
  type ChannelMetric,
  type CrmDatePreset,
  type FunnelStageMetric,
  type ReturningGuestMetric,
} from "@/lib/crm-analytics";
import { waLink } from "@/lib/whatsapp-pitch";
import {
  AlertTriangle,
  BarChart3,
  Download,
  ExternalLink,
  IndianRupee,
  MessageCircle,
  RefreshCw,
  Repeat,
  TrendingUp,
  Users,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";

/** Legacy /analytics URL — redirect to CRM Analytics. */
export const Route = createFileRoute("/_authenticated/analytics")({
  component: () => <Navigate to="/reporting/crm-analytics" replace />,
});

type DrilldownState =
  | { kind: "leads"; title: string; subtitle: string; rows: any[] }
  | { kind: "bookings"; title: string; subtitle: string; rows: any[] }
  | { kind: "guests"; title: string; subtitle: string; rows: ReturningGuestMetric[] }
  | null;

const inr = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;

function downloadCsv(filename: string, csv: string) {
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function Analytics() {
  const activePropertyId = useActivePropertyId();
  const { activeProperty, isAllPropertiesMode } = useProperty();
  const propertyScope = isAllPropertiesMode ? undefined : activePropertyId;
  const listLeadsFn = useServerFn(listLeads);

  const [preset, setPreset] = useState<CrmDatePreset>("30d");
  const [drilldown, setDrilldown] = useState<DrilldownState>(null);

  useRealtimeInvalidate(["leads", "bookings"], ["crm-leads", "crm-bookings"], "crm-analytics");

  const leadsQ = useQuery({
    queryKey: ["crm-leads", activePropertyId],
    queryFn: () => listLeadsFn({ data: propertyScope ? { property_id: propertyScope } : {} }),
  });

  const bookingsQ = useQuery({
    queryKey: ["crm-bookings", activePropertyId],
    queryFn: () => listBookings(activePropertyId),
  });

  const analytics = useMemo(
    () =>
      computeCrmAnalytics({
        leads: (leadsQ.data ?? []) as any[],
        bookings: (bookingsQ.data ?? []) as any[],
        preset,
      }),
    [leadsQ.data, bookingsQ.data, preset],
  );

  const isLoading = leadsQ.isLoading || bookingsQ.isLoading;
  const isError = leadsQ.isError || bookingsQ.isError;
  const propertyLabel = isAllPropertiesMode ? "All Properties" : (activeProperty?.name ?? "Hotel Excella");

  const openFunnelStage = (stage: FunnelStageMetric) => {
    setDrilldown({
      kind: "leads",
      title: stage.label,
      subtitle: `${stage.count} inquiries · ${propertyLabel}`,
      rows: stage.leads,
    });
  };

  const openChannel = (ch: ChannelMetric) => {
    setDrilldown({
      kind: "bookings",
      title: `${ch.channel} Bookings`,
      subtitle: `${ch.bookingsCount} bookings · ${ch.roomNights} room nights · ${inr(ch.revenue)}`,
      rows: ch.bookings,
    });
  };

  const openReturningGuests = () => {
    setDrilldown({
      kind: "guests",
      title: "Returning Guests Leaderboard",
      subtitle: `${analytics.returningGuests.length} returning guests · ${propertyLabel}`,
      rows: analytics.returningGuests,
    });
  };

  const handleExportDrilldown = () => {
    if (!drilldown) return;
    if (drilldown.kind === "leads") {
      const csv = buildCrmCsv(
        ["Guest Name", "Phone", "Status", "Inbox Stage", "Room Type", "Check-In", "Check-Out", "Offer Price", "Lost Reason"],
        drilldown.rows.map((l) => [
          l.guest_name ?? "",
          l.phone ?? "",
          l.status ?? "",
          l.inbox_stage ?? "",
          l.room_type_name ?? "",
          l.check_in ?? "",
          l.check_out ?? "",
          l.offer_price ?? "",
          l.lost_reason ?? "",
        ]),
      );
      downloadCsv(`crm-leads-${preset}.csv`, csv);
      return;
    }
    if (drilldown.kind === "bookings") {
      const csv = buildCrmCsv(
        ["Booking Ref", "Guest Name", "Phone", "Channel", "Status", "Check-In", "Check-Out", "Amount", "Advance Paid"],
        drilldown.rows.map((b) => [
          b.booking_reference ?? "",
          b.guest_name ?? "",
          b.phone ?? "",
          b.lead_source ?? "Direct",
          b.status ?? "",
          b.check_in ?? "",
          b.check_out ?? "",
          b.amount ?? 0,
          b.advance_paid ?? 0,
        ]),
      );
      downloadCsv(`crm-bookings-${preset}.csv`, csv);
      return;
    }
    const csv = buildCrmCsv(
      ["Guest Name", "Phone", "Total Stays", "Total Spend", "Last Stay Date"],
      drilldown.rows.map((g) => [g.guestName, g.phone ?? "", g.totalStays, g.totalSpend, g.lastStayDate]),
    );
    downloadCsv(`crm-returning-guests-${preset}.csv`, csv);
  };

  return (
    <>
      <Topbar
        title="CRM Analytics"
        subtitle={`${propertyLabel} · Live inquiry funnel, channel attribution & repeat guest LTV`}
      />
      <div className="px-4 md:px-8 py-6 md:py-8 max-w-[1360px] space-y-6 pb-20">
        {/* Date Presets & Scope Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {CRM_DATE_PRESETS.map((p) => (
              <button
                key={p.key}
                type="button"
                onClick={() => setPreset(p.key)}
                className={cn(
                  "rounded-lg px-3 py-1.5 text-xs font-medium border transition",
                  preset === p.key
                    ? "gold-gradient text-charcoal border-gold/60 font-semibold"
                    : "border-border bg-card text-muted-foreground hover:text-foreground",
                )}
              >
                {p.label}
              </button>
            ))}
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              void leadsQ.refetch();
              void bookingsQ.refetch();
            }}
            className="text-xs"
          >
            <RefreshCw className="h-3.5 w-3.5 mr-1.5" /> Refresh
          </Button>
        </div>

        {/* Loading Skeleton */}
        {isLoading && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="luxe-card rounded-xl p-5 h-28 animate-pulse bg-muted/40" />
              ))}
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="luxe-card rounded-xl p-5 h-64 animate-pulse bg-muted/30" />
              <div className="luxe-card rounded-xl p-5 h-64 animate-pulse bg-muted/30" />
            </div>
          </div>
        )}

        {/* Error State */}
        {!isLoading && isError && (
          <div className="luxe-card rounded-xl p-8 text-center space-y-3 border border-destructive/40">
            <AlertTriangle className="h-8 w-8 text-destructive mx-auto" />
            <h3 className="font-display text-lg">Unable to load CRM Analytics</h3>
            <p className="text-xs text-muted-foreground max-w-md mx-auto">
              {(leadsQ.error as any)?.message || (bookingsQ.error as any)?.message || "A database query failed."}
            </p>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                void leadsQ.refetch();
                void bookingsQ.refetch();
              }}
            >
              Retry
            </Button>
          </div>
        )}

        {/* Empty State */}
        {!isLoading && !isError && analytics.totalInquiries === 0 && analytics.totalBookings === 0 && (
          <div className="luxe-card rounded-xl p-10 text-center space-y-3">
            <BarChart3 className="h-8 w-8 text-gold mx-auto opacity-80" />
            <h3 className="font-display text-lg">No CRM activity in this date window</h3>
            <p className="text-xs text-muted-foreground max-w-md mx-auto">
              There are no recorded inquiries or bookings for {propertyLabel} in the selected window.
            </p>
            {preset !== "all" && (
              <Button type="button" size="sm" variant="outline" onClick={() => setPreset("all")}>
                Switch to All Time
              </Button>
            )}
          </div>
        )}

        {/* Live Data Content */}
        {!isLoading && !isError && (analytics.totalInquiries > 0 || analytics.totalBookings > 0) && (
          <>
            {/* 4 Executive KPI Cards */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <button
                type="button"
                onClick={() => openFunnelStage(analytics.funnel[0])}
                className="luxe-card rounded-xl p-4 text-left hover:border-gold/50 transition"
              >
                <div className="flex items-center gap-2 text-[11px] uppercase tracking-wider text-muted-foreground mb-1.5">
                  <TrendingUp className="h-3.5 w-3.5 text-gold" /> Total Inquiries
                </div>
                <div className="text-2xl font-display tabular-nums">{analytics.totalInquiries}</div>
                <div className="text-[11px] text-muted-foreground mt-1 tabular-nums">
                  Active: {analytics.activeFollowUps} · Lost: {analytics.lostOrAbandoned}
                </div>
              </button>

              <button
                type="button"
                onClick={() => openFunnelStage(analytics.funnel[2])}
                className="luxe-card rounded-xl p-4 text-left hover:border-gold/50 transition"
              >
                <div className="flex items-center gap-2 text-[11px] uppercase tracking-wider text-muted-foreground mb-1.5">
                  <Users className="h-3.5 w-3.5 text-emerald-500" /> Conversion Rate
                </div>
                <div className="text-2xl font-display tabular-nums">{analytics.conversionRatePct}%</div>
                <div className="text-[11px] text-muted-foreground mt-1 tabular-nums">
                  {analytics.convertedLeads} of {analytics.totalInquiries} inquiries booked
                </div>
              </button>

              <button
                type="button"
                onClick={() =>
                  setDrilldown({
                    kind: "bookings",
                    title: "All Live Bookings",
                    subtitle: `${analytics.totalBookings} bookings · ${inr(analytics.totalRevenue)}`,
                    rows: analytics.allFilteredBookings,
                  })
                }
                className="luxe-card rounded-xl p-4 text-left hover:border-gold/50 transition"
              >
                <div className="flex items-center gap-2 text-[11px] uppercase tracking-wider text-muted-foreground mb-1.5">
                  <IndianRupee className="h-3.5 w-3.5 text-gold" /> Booking Revenue
                </div>
                <div className="text-2xl font-display tabular-nums">{inr(analytics.totalRevenue)}</div>
                <div className="text-[11px] text-muted-foreground mt-1 tabular-nums">
                  {analytics.totalBookings} bookings · ABV {inr(analytics.avgBookingValue)}
                </div>
              </button>

              <button
                type="button"
                onClick={openReturningGuests}
                className="luxe-card rounded-xl p-4 text-left hover:border-gold/50 transition"
              >
                <div className="flex items-center gap-2 text-[11px] uppercase tracking-wider text-muted-foreground mb-1.5">
                  <Repeat className="h-3.5 w-3.5 text-sky-400" /> Repeat Guest Share
                </div>
                <div className="text-2xl font-display tabular-nums">{analytics.repeatGuestSharePct}%</div>
                <div className="text-[11px] text-muted-foreground mt-1 tabular-nums">
                  {analytics.repeatGuestCount} returning · {analytics.firstTimeGuestCount} first-time
                </div>
              </button>
            </div>

            {/* Retention & Recovery Intelligence */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="luxe-card rounded-xl p-4">
                <div className="text-[11px] uppercase tracking-wider text-muted-foreground mb-1.5">
                  Repeat-Booking Rate
                </div>
                <div className="text-2xl font-display tabular-nums">{analytics.retention.repeatBookingRatePct}%</div>
                <div className="text-[11px] text-muted-foreground mt-1 tabular-nums">
                  {analytics.retention.allTimeRepeatGuestsCount} of {analytics.retention.totalDistinctGuests} distinct guests
                </div>
              </div>

              <div className="luxe-card rounded-xl p-4">
                <div className="text-[11px] uppercase tracking-wider text-muted-foreground mb-1.5">
                  Avg. Days Between Stays
                </div>
                <div className="text-2xl font-display tabular-nums">
                  {analytics.retention.avgDaysBetweenStays !== null ? `${analytics.retention.avgDaysBetweenStays}d` : "—"}
                </div>
                <div className="text-[11px] text-muted-foreground mt-1 tabular-nums">
                  {analytics.retention.medianDaysBetweenStays !== null
                    ? `Median gap ${analytics.retention.medianDaysBetweenStays} days`
                    : "Needs ≥ 2 stays"}
                </div>
              </div>

              <div className="luxe-card rounded-xl p-4">
                <div className="text-[11px] uppercase tracking-wider text-muted-foreground mb-1.5">
                  Abandoned Recovery
                </div>
                <div className="text-2xl font-display tabular-nums">{analytics.retention.abandonedRecoveryRatePct}%</div>
                <div className="text-[11px] text-muted-foreground mt-1 tabular-nums">
                  {analytics.retention.abandonedRecoveredCount} of {analytics.retention.abandonedEnquiriesCount} abandoned
                </div>
              </div>

              <div className="luxe-card rounded-xl p-4">
                <div className="text-[11px] uppercase tracking-wider text-muted-foreground mb-1.5">
                  OTA → Direct Repeat
                </div>
                <div className="text-2xl font-display tabular-nums">{analytics.retention.otaToDirectRepeatCount}</div>
                <div className="text-[11px] text-muted-foreground mt-1 tabular-nums">
                  {analytics.retention.otaToDirectRepeatPct}% of {analytics.retention.otaFirstGuestsCount} OTA-first guests
                </div>
              </div>
            </div>

            {/* Lead Funnel + Channel Performance */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              {/* Visual Lead Funnel */}
              <div className="luxe-card rounded-xl p-5 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="font-display text-lg">Lead Conversion Funnel</h3>
                    <p className="text-xs text-muted-foreground">Click any stage to inspect inquiries & export CSV</p>
                  </div>
                </div>
                <div className="space-y-3">
                  {analytics.funnel.map((stage) => {
                    const barColor =
                      stage.key === "converted"
                        ? "bg-emerald-500"
                        : stage.key === "lost"
                          ? "bg-destructive/80"
                          : stage.key === "followup"
                            ? "bg-amber-500"
                            : "bg-gold";
                    return (
                      <button
                        key={stage.key}
                        type="button"
                        onClick={() => openFunnelStage(stage)}
                        className="w-full text-left rounded-lg border border-border/70 bg-secondary/20 p-3 hover:border-gold/50 transition"
                      >
                        <div className="flex items-center justify-between text-xs mb-1.5">
                          <span className="font-medium text-foreground">{stage.label}</span>
                          <span className="tabular-nums text-muted-foreground">
                            <strong className="text-foreground">{stage.count}</strong> ({stage.pctOfTotal}%)
                          </span>
                        </div>
                        <div className="h-2 rounded-full bg-muted overflow-hidden">
                          <div
                            className={cn("h-full rounded-full transition-all", barColor)}
                            style={{ width: `${Math.max(stage.count > 0 ? 4 : 0, stage.pctOfTotal)}%` }}
                          />
                        </div>
                      </button>
                    );
                  })}
                </div>
                {analytics.lostReasons.length > 0 && (
                  <div className="pt-2 border-t border-border/60">
                    <div className="text-[11px] uppercase tracking-wider text-muted-foreground mb-2">
                      Lost / Abandoned Breakdown
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {analytics.lostReasons.slice(0, 6).map((r) => (
                        <span
                          key={r.reason}
                          className="rounded-full border border-border bg-secondary/40 px-2.5 py-0.5 text-[11px] text-muted-foreground tabular-nums"
                        >
                          {r.reason}: <strong className="text-foreground">{r.count}</strong>
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Channel & Source Performance */}
              <div className="luxe-card rounded-xl p-5 space-y-4">
                <div>
                  <h3 className="font-display text-lg">Channel &amp; Source Performance</h3>
                  <p className="text-xs text-muted-foreground">Click a channel to inspect bookings &amp; export CSV</p>
                </div>
                <div className="space-y-2.5">
                  {analytics.channels.map((ch) => (
                    <button
                      key={ch.channel}
                      type="button"
                      onClick={() => openChannel(ch)}
                      className="w-full text-left rounded-lg border border-border/70 bg-secondary/20 p-3 hover:border-gold/50 transition"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs mb-1.5">
                        <div className="flex items-center gap-2 font-medium text-foreground">
                          {ch.badge && (
                            <span className="rounded px-1 py-0 text-[9px] font-bold bg-amber-600 text-white border border-amber-800">
                              {ch.badge}
                            </span>
                          )}
                          <span>{ch.channel}</span>
                        </div>
                        <span className="tabular-nums font-semibold text-gold">{inr(ch.revenue)}</span>
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-muted-foreground tabular-nums mb-1.5">
                        <span>
                          {ch.bookingsCount} booking{ch.bookingsCount === 1 ? "" : "s"} · {ch.roomNights} nights
                        </span>
                        <span>
                          ABV {inr(ch.abv)} · {ch.sharePct}% share
                        </span>
                      </div>
                      <div className="h-1.5 rounded-full bg-muted overflow-hidden">
                        <div
                          className="h-full rounded-full bg-gold"
                          style={{ width: `${Math.max(ch.revenue > 0 ? 3 : 0, ch.sharePct)}%` }}
                        />
                      </div>
                    </button>
                  ))}
                  {analytics.channels.length === 0 && (
                    <div className="text-xs text-muted-foreground italic py-6 text-center">
                      No live bookings in the selected window.
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Guest Cohort & Returning Guests Leaderboard */}
            <div className="luxe-card rounded-xl p-5 space-y-4">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div>
                  <h3 className="font-display text-lg">Top Returning Guests</h3>
                  <p className="text-xs text-muted-foreground">
                    Computed from live non-cancelled stays ({analytics.repeatGuestCount} returning vs{" "}
                    {analytics.firstTimeGuestCount} first-time in window)
                  </p>
                </div>
                {analytics.returningGuests.length > 0 && (
                  <Button type="button" size="sm" variant="outline" onClick={openReturningGuests} className="text-xs">
                    View All ({analytics.returningGuests.length})
                  </Button>
                )}
              </div>

              {analytics.returningGuests.length === 0 ? (
                <div className="text-xs text-muted-foreground italic py-6 text-center">
                  No returning guests with 2+ stays in this scope yet.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-border text-[11px] uppercase tracking-wider text-muted-foreground">
                        <th className="text-left py-2 pr-3">Guest</th>
                        <th className="text-left py-2 px-3">Phone</th>
                        <th className="text-right py-2 px-3">Stays</th>
                        <th className="text-right py-2 px-3">Total Spend</th>
                        <th className="text-right py-2 px-3">Last Stay</th>
                        <th className="text-right py-2 pl-3">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {analytics.returningGuests.slice(0, 10).map((g) => (
                        <tr key={g.guestKey} className="border-b border-border/50 last:border-0 hover:bg-secondary/20">
                          <td className="py-2.5 pr-3 font-medium text-foreground">{g.guestName}</td>
                          <td className="py-2.5 px-3 font-mono text-muted-foreground">{g.phone ?? "—"}</td>
                          <td className="py-2.5 px-3 text-right tabular-nums">{g.totalStays}</td>
                          <td className="py-2.5 px-3 text-right tabular-nums font-medium text-gold">{inr(g.totalSpend)}</td>
                          <td className="py-2.5 px-3 text-right tabular-nums text-muted-foreground">{g.lastStayDate || "—"}</td>
                          <td className="py-2.5 pl-3 text-right">
                            <div className="inline-flex items-center gap-2">
                              {g.phone && (
                                <a
                                  href={waLink(g.phone, `Namaste ${g.guestName}, thank you for staying with Hotel Excella!`)}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="text-emerald-500 hover:text-emerald-400"
                                  title="WhatsApp Guest"
                                >
                                  <MessageCircle className="h-3.5 w-3.5" />
                                </a>
                              )}
                              <button
                                type="button"
                                onClick={() =>
                                  setDrilldown({
                                    kind: "bookings",
                                    title: `${g.guestName} — Stay History`,
                                    subtitle: `${g.totalStays} stays · ${inr(g.totalSpend)}`,
                                    rows: g.bookings,
                                  })
                                }
                                className="text-gold hover:underline"
                              >
                                Stays
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* Interactive Slide-Over Drill-Down Drawer */}
      {drilldown && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-xs"
          onClick={() => setDrilldown(null)}
        >
          <div
            className="h-full w-full max-w-2xl bg-card border-l border-border p-5 flex flex-col gap-4 overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 border-b border-border pb-3">
              <div>
                <h3 className="font-display text-xl">{drilldown.title}</h3>
                <p className="text-xs text-muted-foreground mt-0.5">{drilldown.subtitle}</p>
              </div>
              <div className="flex items-center gap-2">
                <Button type="button" size="sm" variant="outline" onClick={handleExportDrilldown} className="text-xs">
                  <Download className="h-3.5 w-3.5 mr-1.5" /> Export CSV
                </Button>
                <button
                  type="button"
                  onClick={() => setDrilldown(null)}
                  className="p-1.5 rounded-md hover:bg-accent"
                  aria-label="Close drawer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto">
              {drilldown.rows.length === 0 ? (
                <div className="text-xs text-muted-foreground italic py-10 text-center">No matching records.</div>
              ) : drilldown.kind === "leads" ? (
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-border text-[11px] uppercase text-muted-foreground">
                      <th className="text-left py-2 pr-2">Guest</th>
                      <th className="text-left py-2 px-2">Phone</th>
                      <th className="text-left py-2 px-2">Status</th>
                      <th className="text-left py-2 px-2">Dates</th>
                      <th className="text-right py-2 pl-2">Link</th>
                    </tr>
                  </thead>
                  <tbody>
                    {drilldown.rows.map((l: any) => (
                      <tr key={l.id} className="border-b border-border/50 last:border-0">
                        <td className="py-2 pr-2 font-medium">{l.guest_name || "Guest"}</td>
                        <td className="py-2 px-2 font-mono text-muted-foreground">{l.phone ?? "—"}</td>
                        <td className="py-2 px-2">{l.inbox_stage || l.status}</td>
                        <td className="py-2 px-2 tabular-nums text-muted-foreground">
                          {l.check_in ? `${l.check_in} → ${l.check_out ?? ""}` : "—"}
                        </td>
                        <td className="py-2 pl-2 text-right">
                          <Link
                            to="/whatsapp-inbox"
                            search={{ leadId: l.id } as any}
                            className="inline-flex items-center gap-1 text-gold hover:underline"
                          >
                            Inbox <ExternalLink className="h-3 w-3" />
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : drilldown.kind === "bookings" ? (
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-border text-[11px] uppercase text-muted-foreground">
                      <th className="text-left py-2 pr-2">Ref</th>
                      <th className="text-left py-2 px-2">Guest</th>
                      <th className="text-left py-2 px-2">Source</th>
                      <th className="text-left py-2 px-2">Dates</th>
                      <th className="text-right py-2 pl-2">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {drilldown.rows.map((b: any) => (
                      <tr key={b.id} className="border-b border-border/50 last:border-0">
                        <td className="py-2 pr-2 font-mono">
                          <Link
                            to="/bookings/$id"
                            params={{ id: b.id }}
                            className="text-gold hover:underline"
                          >
                            {b.booking_reference || b.id.slice(0, 8)}
                          </Link>
                        </td>
                        <td className="py-2 px-2 font-medium">{b.guest_name}</td>
                        <td className="py-2 px-2 text-muted-foreground">{b.lead_source || "Direct"}</td>
                        <td className="py-2 px-2 tabular-nums text-muted-foreground">
                          {b.check_in} → {b.check_out}
                        </td>
                        <td className="py-2 pl-2 text-right tabular-nums font-medium">{inr(Number(b.amount ?? 0))}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-border text-[11px] uppercase text-muted-foreground">
                      <th className="text-left py-2 pr-2">Guest</th>
                      <th className="text-left py-2 px-2">Phone</th>
                      <th className="text-right py-2 px-2">Stays</th>
                      <th className="text-right py-2 px-2">Spend</th>
                      <th className="text-right py-2 pl-2">Last Stay</th>
                    </tr>
                  </thead>
                  <tbody>
                    {drilldown.rows.map((g) => (
                      <tr key={g.guestKey} className="border-b border-border/50 last:border-0">
                        <td className="py-2 pr-2 font-medium">{g.guestName}</td>
                        <td className="py-2 px-2 font-mono text-muted-foreground">{g.phone ?? "—"}</td>
                        <td className="py-2 px-2 text-right tabular-nums">{g.totalStays}</td>
                        <td className="py-2 px-2 text-right tabular-nums font-medium text-gold">{inr(g.totalSpend)}</td>
                        <td className="py-2 pl-2 text-right tabular-nums text-muted-foreground">{g.lastStayDate || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
