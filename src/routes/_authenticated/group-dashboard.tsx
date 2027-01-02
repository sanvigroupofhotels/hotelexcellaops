import { createFileRoute, Navigate, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  BedDouble,
  Building2,
  CalendarDays,
  Clock,
  CreditCard,
  IndianRupee,
  Layers,
  Loader2,
  LogIn,
  LogOut,
  Receipt,
  Smartphone,
  TrendingUp,
  Users,
  Wallet,
} from "lucide-react";
import { Topbar } from "@/components/topbar";
import { Button } from "@/components/ui/button";
import { MetricCard, Money } from "@/components/money";
import { useProperty } from "@/context/property-context";
import { useUserRole } from "@/hooks/use-role";
import { usePermissions } from "@/hooks/use-permissions";
import { getGroupDashboardMetrics } from "@/lib/owner-dashboard.functions";
import { DEFAULT_PROPERTY_ID, SUNRISE_INN_PROPERTY_ID } from "@/lib/property-domain";
import { cn } from "@/lib/utils";
import { getIstTodayYmd } from "@/lib/cash-report";
import type { PropertyGroupMetrics } from "@/lib/group-dashboard";

export const Route = createFileRoute("/_authenticated/group-dashboard")({
  head: () => ({
    meta: [
      { title: "Group Consolidated Dashboard — Sanvi Group of Hotels" },
      { name: "description", content: "Executive consolidated occupancy, collections, dues, and 7-day trend across Hotel Excella and Hotel The Sunrise Inn." },
      { property: "og:title", content: "Group Consolidated Dashboard — Sanvi Group of Hotels" },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: GroupDashboardGuard,
});

type ViewMode = "today" | "7d";

const inr = (n: number) => `₹${Math.round(Number(n || 0)).toLocaleString("en-IN")}`;
const pct = (n: number) => `${(Number(n) || 0).toFixed(1)}%`;
const fmtDate = (ymd: string) =>
  new Date(`${ymd}T00:00:00`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
const fmtShortDate = (ymd: string) =>
  new Date(`${ymd}T00:00:00`).toLocaleDateString("en-IN", { day: "2-digit", month: "short" });

function GroupDashboardGuard() {
  const { isAdmin, isOwner, isHousekeeping, isLoading: roleLoading } = useUserRole();
  const { has, isLoading: permLoading } = usePermissions();

  if (roleLoading || permLoading) {
    return (
      <div className="p-20 flex justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-gold" />
      </div>
    );
  }

  const allowed = (isAdmin || isOwner) && has("reporting.analytics.view");
  if (!allowed) {
    return <Navigate to={isHousekeeping ? "/housekeeping" : "/"} replace />;
  }

  return <GroupDashboardPage />;
}

function GroupDashboardPage() {
  const navigate = useNavigate();
  const { setActivePropertyId } = useProperty();
  const [selectedDate, setSelectedDate] = useState<string>(() => getIstTodayYmd());
  const [viewMode, setViewMode] = useState<ViewMode>("today");

  const fetchMetrics = useServerFn(getGroupDashboardMetrics);
  const q = useQuery({
    queryKey: ["group-dashboard", selectedDate],
    queryFn: () => fetchMetrics({ data: { business_date: selectedDate } }),
    staleTime: 30_000,
  });

  const drillIntoProperty = (propertyId: string, to: "/" | "/house-view") => {
    setActivePropertyId(propertyId);
    void navigate({ to });
  };

  const drillIntoBooking = (propertyId: string, bookingId: string) => {
    setActivePropertyId(propertyId);
    void navigate({ to: "/bookings/$id", params: { id: bookingId } });
  };

  const data = q.data;
  const excella = data?.properties.find((p) => p.propertyId === DEFAULT_PROPERTY_ID);
  const sunrise = data?.properties.find((p) => p.propertyId === SUNRISE_INN_PROPERTY_ID);

  return (
    <>
      <Topbar
        title="Group Dashboard"
        subtitle="Sanvi Group of Hotels · Consolidated multi-property overview"
      />
      <div className="px-4 md:px-8 py-6 md:py-8 space-y-6 max-w-[1400px]">
        {/* Luxury group badge + Today / 7-Day Trend toggle + business date picker */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="inline-flex items-center gap-2 self-start rounded-full border border-gold/40 bg-gold/10 px-3.5 py-1.5 text-xs font-medium text-gold">
            <Layers className="h-3.5 w-3.5 shrink-0" />
            <span>Group Consolidated View · Sanvi Group of Hotels</span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg border border-border/60 bg-card/60 p-0.5">
              {(["today", "7d"] as ViewMode[]).map((mode) => (
                <Button
                  key={mode}
                  type="button"
                  size="sm"
                  variant={viewMode === mode ? "default" : "ghost"}
                  onClick={() => setViewMode(mode)}
                  className={cn(
                    "h-7 px-3 text-xs",
                    viewMode === mode && "gold-gradient text-charcoal hover:opacity-90",
                  )}
                >
                  {mode === "today" ? "Today" : "7-Day Trend"}
                </Button>
              ))}
            </div>

            <label className="inline-flex items-center gap-2 rounded-lg border border-border/60 bg-card px-2.5 py-1 text-xs text-muted-foreground">
              <CalendarDays className="h-3.5 w-3.5 text-gold" />
              <span className="hidden sm:inline">Business Date</span>
              <input
                aria-label="Selected business date"
                type="date"
                value={selectedDate}
                onChange={(e) => {
                  if (e.target.value) setSelectedDate(e.target.value);
                }}
                className="bg-transparent text-foreground text-xs outline-none"
              />
            </label>
          </div>
        </div>

        {/* Business Date freshness strip */}
        {data && (
          <div
            className={cn(
              "rounded-xl border p-3.5 grid grid-cols-1 sm:grid-cols-3 gap-3 items-center",
              data.auditPending ? "border-amber-500/40 bg-amber-500/5" : "border-emerald-500/30 bg-emerald-500/5",
            )}
          >
            <div className="flex items-center gap-2">
              <CalendarDays className={cn("h-4 w-4", data.auditPending ? "text-amber-500" : "text-emerald-500")} />
              <div>
                <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Snapshot Date</div>
                <div className="text-sm font-medium">{fmtDate(data.activeDate)}</div>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Clock className="h-4 w-4 text-muted-foreground" />
              <div>
                <div className="text-[10px] uppercase tracking-wider text-muted-foreground">PMS Business / IST Date</div>
                <div className="text-sm font-medium">
                  {fmtDate(data.businessDate)} · IST {fmtShortDate(data.calendarDate)}
                </div>
              </div>
            </div>
            <div className="text-xs sm:text-sm sm:text-right">
              {data.auditPending ? (
                <span className="inline-flex items-center gap-1.5 text-amber-600 dark:text-amber-400 font-medium">
                  <AlertTriangle className="h-4 w-4" /> Night Audit pending ({fmtDate(data.businessDate)})
                </span>
              ) : (
                <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                  Read-only executive snapshot · Up to date
                </span>
              )}
            </div>
          </div>
        )}

        {q.isLoading ? (
          <div className="py-20 flex justify-center">
            <Loader2 className="h-6 w-6 animate-spin text-gold" />
          </div>
        ) : q.isError ? (
          <div className="luxe-card rounded-xl border border-destructive/40 p-6 text-sm text-destructive">
            Could not load Group Consolidated metrics. {(q.error as Error)?.message ?? ""}
          </div>
        ) : data ? (
          <>
            {/* Top Group Summary Cards */}
            <section aria-label="Combined Group Metrics" className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <MetricCard
                label="Group Occupancy"
                value={pct(data.occupancy.occupancyPct)}
                icon={<BedDouble className="h-4 w-4" />}
                tone="gold"
                sublabel={`${data.occupancy.occupiedRooms} / ${data.occupancy.totalRooms} rooms occupied`}
              />
              <MetricCard
                label={`Daily Collections (${fmtShortDate(data.activeDate)})`}
                value={data.collections.total}
                icon={<IndianRupee className="h-4 w-4" />}
                currency
                tone="success"
                sublabel={`Cash drawer bal: ${inr(data.collections.cashDrawerBalance)}`}
              />
              <MetricCard
                label="Outstanding Balance Dues"
                value={data.outstandingDues}
                icon={<Receipt className="h-4 w-4" />}
                currency
                tone={data.outstandingDues > 0 ? "warning" : "success"}
                sublabel={`${data.pendingFolioCount} open folio${data.pendingFolioCount === 1 ? "" : "s"}`}
              />
              <MetricCard
                label="In-House Guests"
                value={data.movements.inHouseGuests}
                icon={<Users className="h-4 w-4" />}
                tone="default"
                sublabel={`${data.movements.inHouseStays} checked-in stay${data.movements.inHouseStays === 1 ? "" : "s"}`}
              />
            </section>

            {/* Today's Movement Totals */}
            <section aria-label="Movement Totals" className="grid grid-cols-3 gap-3">
              <div className="luxe-card rounded-xl border border-border/60 p-4 flex items-center justify-between gap-2">
                <div>
                  <div className="text-[11px] uppercase tracking-wider text-muted-foreground">Arrivals</div>
                  <div className="font-display text-2xl tabular-nums text-foreground mt-0.5">
                    {data.movements.arrivalsToday}
                  </div>
                  <div className="text-[11px] text-muted-foreground mt-0.5">
                    {excella?.arrivalsToday ?? 0} HEX · {sunrise?.arrivalsToday ?? 0} TSI
                  </div>
                </div>
                <div className="h-9 w-9 rounded-lg bg-emerald-500/10 text-emerald-500 flex items-center justify-center shrink-0">
                  <LogIn className="h-4 w-4" />
                </div>
              </div>

              <div className="luxe-card rounded-xl border border-border/60 p-4 flex items-center justify-between gap-2">
                <div>
                  <div className="text-[11px] uppercase tracking-wider text-muted-foreground">Departures</div>
                  <div className="font-display text-2xl tabular-nums text-foreground mt-0.5">
                    {data.movements.departuresToday}
                  </div>
                  <div className="text-[11px] text-muted-foreground mt-0.5">
                    {excella?.departuresToday ?? 0} HEX · {sunrise?.departuresToday ?? 0} TSI
                  </div>
                </div>
                <div className="h-9 w-9 rounded-lg bg-amber-500/10 text-amber-500 flex items-center justify-center shrink-0">
                  <LogOut className="h-4 w-4" />
                </div>
              </div>

              <div className="luxe-card rounded-xl border border-border/60 p-4 flex items-center justify-between gap-2">
                <div>
                  <div className="text-[11px] uppercase tracking-wider text-muted-foreground">In-House Guests</div>
                  <div className="font-display text-2xl tabular-nums text-foreground mt-0.5">
                    {data.movements.inHouseGuests}
                  </div>
                  <div className="text-[11px] text-muted-foreground mt-0.5">
                    {excella?.inHouseGuests ?? 0} HEX · {sunrise?.inHouseGuests ?? 0} TSI
                  </div>
                </div>
                <div className="h-9 w-9 rounded-lg bg-gold/15 text-gold flex items-center justify-center shrink-0">
                  <Users className="h-4 w-4" />
                </div>
              </div>
            </section>

            {/* Side-by-Side Hotel Comparison Cards */}
            <section aria-label="Hotel Performance Comparison" className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {data.properties.map((prop) => (
                <PropertySubCard
                  key={prop.propertyId}
                  prop={prop}
                  onOpenDashboard={() => drillIntoProperty(prop.propertyId, "/")}
                  onOpenHouseView={() => drillIntoProperty(prop.propertyId, "/house-view")}
                />
              ))}
            </section>

            {viewMode === "today" ? (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                {/* Collections Mode Breakdown */}
                <section className="lg:col-span-5 luxe-card rounded-xl border border-border/60 p-5 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h2 className="font-display text-lg text-foreground flex items-center gap-2">
                        <Wallet className="h-4 w-4 text-gold" /> Collections Breakdown
                      </h2>
                      <p className="text-xs text-muted-foreground">
                        {fmtDate(data.activeDate)} · Per-mode totals with Excella / Sunrise split
                      </p>
                    </div>
                    <Money value={data.collections.total} size="md" className="text-gold" />
                  </div>

                  <div className="space-y-3">
                    <CollectionModeRow
                      icon={Wallet}
                      label="Cash in drawer"
                      sublabel={`Live Cash Drawer Balance: ${inr(data.collections.cashDrawerBalance)}`}
                      total={data.collections.cash}
                      excellaAmount={excella?.collections.cash ?? 0}
                      sunriseAmount={sunrise?.collections.cash ?? 0}
                      groupTotal={data.collections.total}
                    />
                    <CollectionModeRow
                      icon={Smartphone}
                      label="Counter UPI"
                      total={data.collections.upi}
                      excellaAmount={excella?.collections.upi ?? 0}
                      sunriseAmount={sunrise?.collections.upi ?? 0}
                      groupTotal={data.collections.total}
                    />
                    <CollectionModeRow
                      icon={CreditCard}
                      label="Gateway / Card"
                      sublabel="Card, Razorpay, Bank Transfer"
                      total={data.collections.gatewayCard}
                      excellaAmount={excella?.collections.gatewayCard ?? 0}
                      sunriseAmount={sunrise?.collections.gatewayCard ?? 0}
                      groupTotal={data.collections.total}
                    />
                    {data.collections.other !== 0 && (
                      <CollectionModeRow
                        icon={Building2}
                        label="OTA / Other"
                        total={data.collections.other}
                        excellaAmount={excella?.collections.other ?? 0}
                        sunriseAmount={sunrise?.collections.other ?? 0}
                        groupTotal={data.collections.total}
                      />
                    )}
                  </div>
                </section>

                {/* Top Pending Folios */}
                <section className="lg:col-span-7 luxe-card rounded-xl border border-border/60 p-5 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h2 className="font-display text-lg text-foreground flex items-center gap-2">
                        <Receipt className="h-4 w-4 text-gold" /> Top Pending Folios
                      </h2>
                      <p className="text-xs text-muted-foreground">
                        Active & in-house unpaid balances across both properties
                      </p>
                    </div>
                    <span className="text-xs font-medium text-amber-600 dark:text-amber-400 tabular-nums">
                      Total Due: {inr(data.outstandingDues)}
                    </span>
                  </div>

                  {data.topPendingFolios.length === 0 ? (
                    <div className="rounded-lg border border-border/60 bg-secondary/20 p-6 text-center text-sm text-muted-foreground">
                      No unpaid active folios across either hotel right now.
                    </div>
                  ) : (
                    <div className="divide-y divide-border/60">
                      {data.topPendingFolios.map((folio) => {
                        const isSunrise = folio.propertyId === SUNRISE_INN_PROPERTY_ID;
                        return (
                          <div
                            key={folio.bookingId}
                            className="py-2.5 flex flex-wrap items-center justify-between gap-2 text-sm"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span
                                  className={cn(
                                    "rounded px-1.5 py-0.5 text-[10px] font-semibold tracking-wide",
                                    isSunrise
                                      ? "bg-amber-500/15 text-amber-600 dark:text-amber-300 border border-amber-500/30"
                                      : "bg-gold/15 text-gold border border-gold/30",
                                  )}
                                >
                                  {folio.bookingReference}
                                </span>
                                <span className="font-medium truncate">{folio.guestName}</span>
                                <span className="text-[11px] text-muted-foreground">· {folio.status}</span>
                              </div>
                              <div className="text-[11px] text-muted-foreground mt-0.5">
                                {folio.propertyName} · {fmtShortDate(folio.checkIn)} → {fmtShortDate(folio.checkOut)}
                              </div>
                            </div>
                            <div className="flex items-center gap-3 shrink-0">
                              <div className="text-right">
                                <div className="font-semibold tabular-nums text-amber-600 dark:text-amber-400">
                                  {inr(folio.balance)}
                                </div>
                                <div className="text-[10px] text-muted-foreground tabular-nums">
                                  Paid {inr(folio.paid)} / {inr(folio.totalBill)}
                                </div>
                              </div>
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="h-7 px-2 text-xs border-border/60 hover:border-gold/40"
                                onClick={() => drillIntoBooking(folio.propertyId, folio.bookingId)}
                              >
                                Folio <ArrowRight className="h-3 w-3 ml-1" />
                              </Button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              </div>
            ) : (
              /* 7-Day Trend View */
              <section className="luxe-card rounded-xl border border-border/60 p-5 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="font-display text-lg text-foreground flex items-center gap-2">
                      <TrendingUp className="h-4 w-4 text-gold" /> 7-Day Group Occupancy & Collections Trend
                    </h2>
                    <p className="text-xs text-muted-foreground">
                      Daily physical room occupancy and verified payment collections ending {fmtDate(data.activeDate)}
                    </p>
                  </div>
                </div>

                {(() => {
                  const maxCollections = Math.max(1, ...data.trend7d.map((d) => d.collections));
                  return (
                    <div className="space-y-3">
                      {data.trend7d.map((day) => {
                        const isSelected = day.date === data.activeDate;
                        const collWidth = Math.min(100, Math.round((day.collections / maxCollections) * 100));
                        return (
                          <div
                            key={day.date}
                            className={cn(
                              "rounded-lg border p-3 space-y-2 transition-colors",
                              isSelected ? "border-gold/50 bg-gold/5" : "border-border/60 bg-secondary/10",
                            )}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                              <div className="flex items-center gap-2">
                                <span className="font-medium text-foreground">{fmtDate(day.date)}</span>
                                {isSelected && (
                                  <span className="rounded-full bg-gold/20 px-2 py-0.5 text-[10px] font-semibold text-gold">
                                    Selected
                                  </span>
                                )}
                              </div>
                              <div className="flex flex-wrap items-center gap-3 tabular-nums">
                                <span className="text-foreground font-medium">
                                  Occ: {day.occupiedRooms}/{day.totalRooms} ({pct(day.occupancyPct)})
                                </span>
                                <span className="text-muted-foreground">
                                  HEX {day.excellaOccupied}/{day.excellaRooms} · TSI {day.sunriseOccupied}/{day.sunriseRooms}
                                </span>
                                <span className="font-semibold text-gold">{inr(day.collections)}</span>
                              </div>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                              <div>
                                <div className="flex justify-between text-[10px] text-muted-foreground mb-1">
                                  <span>Occupancy</span>
                                  <span>{pct(day.occupancyPct)}</span>
                                </div>
                                <div className="h-2 rounded bg-secondary/50 overflow-hidden">
                                  <div
                                    className="h-full gold-gradient rounded"
                                    style={{ width: `${Math.min(100, day.occupancyPct)}%` }}
                                  />
                                </div>
                              </div>
                              <div>
                                <div className="flex justify-between text-[10px] text-muted-foreground mb-1">
                                  <span>Collections (HEX {inr(day.excellaCollections)} · TSI {inr(day.sunriseCollections)})</span>
                                  <span>{inr(day.collections)}</span>
                                </div>
                                <div className="h-2 rounded bg-secondary/50 overflow-hidden">
                                  <div
                                    className="h-full bg-emerald-500/80 rounded"
                                    style={{ width: `${collWidth}%` }}
                                  />
                                </div>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  );
                })()}
              </section>
            )}
          </>
        ) : null}
      </div>
    </>
  );
}

function PropertySubCard({
  prop,
  onOpenDashboard,
  onOpenHouseView,
}: {
  prop: PropertyGroupMetrics;
  onOpenDashboard: () => void;
  onOpenHouseView: () => void;
}) {
  return (
    <div className="luxe-card rounded-xl border border-border/60 p-5 space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <span className="rounded bg-gold/15 border border-gold/30 px-2 py-0.5 text-[10px] font-semibold tracking-wider text-gold">
              {prop.code}
            </span>
            <span className="text-[11px] text-muted-foreground">{prop.bookingPrefix}</span>
          </div>
          <h3 className="font-display text-xl text-foreground mt-1">{prop.name}</h3>
        </div>
        <div className="text-right">
          <div className="font-display text-2xl tabular-nums text-gold">
            {prop.occupiedRooms} / {prop.totalRooms}
          </div>
          <div className="text-xs text-muted-foreground tabular-nums">{pct(prop.occupancyPct)} occupied</div>
        </div>
      </div>

      <div className="h-2 rounded-full bg-secondary/50 overflow-hidden">
        <div
          className="h-full gold-gradient rounded-full transition-all"
          style={{ width: `${Math.min(100, prop.occupancyPct)}%` }}
        />
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
        <div className="rounded-lg border border-border/50 bg-secondary/20 p-2.5">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Collections</div>
          <div className="font-semibold tabular-nums text-sm mt-0.5">{inr(prop.collections.total)}</div>
        </div>
        <div className="rounded-lg border border-border/50 bg-secondary/20 p-2.5">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Open Dues</div>
          <div className={cn("font-semibold tabular-nums text-sm mt-0.5", prop.outstandingDues > 0 && "text-amber-600 dark:text-amber-400")}>
            {inr(prop.outstandingDues)}
          </div>
        </div>
        <div className="rounded-lg border border-border/50 bg-secondary/20 p-2.5">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Arr / Dep</div>
          <div className="font-semibold tabular-nums text-sm mt-0.5">
            {prop.arrivalsToday} / {prop.departuresToday}
          </div>
        </div>
        <div className="rounded-lg border border-border/50 bg-secondary/20 p-2.5">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">In-House</div>
          <div className="font-semibold tabular-nums text-sm mt-0.5">
            {prop.inHouseGuests} guests
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={onOpenHouseView}
          className="border-border/60 hover:border-gold/40 text-xs"
        >
          <Building2 className="h-3.5 w-3.5 mr-1.5 text-gold" /> House View
        </Button>
        <Button
          type="button"
          size="sm"
          onClick={onOpenDashboard}
          className="gold-gradient text-charcoal hover:opacity-90 text-xs"
        >
          Open Dashboard <ArrowRight className="h-3.5 w-3.5 ml-1.5" />
        </Button>
      </div>
    </div>
  );
}

function CollectionModeRow({
  icon: Icon,
  label,
  sublabel,
  total,
  excellaAmount,
  sunriseAmount,
  groupTotal,
}: {
  icon: any;
  label: string;
  sublabel?: string;
  total: number;
  excellaAmount: number;
  sunriseAmount: number;
  groupTotal: number;
}) {
  const sharePct = groupTotal > 0 ? Math.max(0, Math.min(100, Math.round((total / groupTotal) * 100))) : 0;
  return (
    <div className="rounded-lg border border-border/60 bg-secondary/15 p-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div className="h-7 w-7 rounded-md bg-gold/10 text-gold flex items-center justify-center shrink-0">
            <Icon className="h-3.5 w-3.5" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-medium text-foreground">{label}</div>
            {sublabel && <div className="text-[11px] text-muted-foreground truncate">{sublabel}</div>}
          </div>
        </div>
        <div className="text-right shrink-0">
          <div className="font-semibold tabular-nums text-sm">{inr(total)}</div>
          <div className="text-[10px] text-muted-foreground tabular-nums">
            HEX {inr(excellaAmount)} · TSI {inr(sunriseAmount)}
          </div>
        </div>
      </div>
      <div className="h-1.5 rounded-full bg-secondary/60 overflow-hidden">
        <div className="h-full gold-gradient rounded-full" style={{ width: `${sharePct}%` }} />
      </div>
    </div>
  );
}
