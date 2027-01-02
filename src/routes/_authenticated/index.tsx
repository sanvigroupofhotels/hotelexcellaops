import { createFileRoute, Link, useNavigate, Navigate } from "@tanstack/react-router";
import { lazy, Suspense, useMemo, useState } from "react";
import { motion } from "framer-motion";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { MetricCard, Money } from "@/components/money";
import { Topbar } from "@/components/topbar";
import { loadOperationalWindow, operationalWindow, readWindowPages } from "@/lib/operational-window";
import { listComplaints } from "@/lib/complaints-api";
import { getCurrentCashBalance, listCashTx } from "@/lib/cash-api";
import { listRooms } from "@/lib/rooms-api";
import { supabase } from "@/integrations/supabase/client";
import { useRealtimeInvalidate } from "@/hooks/use-realtime";
import { buildDailyCashReport, computeOpeningBalance, getIstTodayYmd, toIstYmd } from "@/lib/cash-report";
import {
  countRoomsToCleanToday,
  fetchActiveDueCollectionTotal,
  isOperationalBookingStatus,
} from "@/lib/financial-reconciliation";
const AddBookingPaymentModal = lazy(() =>
  import("@/components/add-booking-payment-modal").then((m) => ({ default: m.AddBookingPaymentModal })),
);
import { ChargeFormDialog } from "@/components/in-house-charges-section";
import { useCheckInController } from "@/lib/check-in-flow";
import { useChargeCategories } from "@/hooks/use-charge-categories";
import { useCurrentStaff } from "@/hooks/use-current-staff";
import { useUserRole } from "@/hooks/use-role";
import { useAuth } from "@/lib/auth";
import { isSuperAdminPaymentEmail } from "@/lib/payment-ocr-validation";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { groupStayAssignments, groupStayItems } from "@/lib/stay-segments";
import { useInHouseItems } from "@/lib/in-house";
import { countOccupiedRoomsOnDate } from "@/lib/room-counts";
import { useProperty } from "@/context/property-context";
import { FloatingFaceKioskButton } from "@/components/floating-face-kiosk-button";

import {
  BedDouble, Sunrise, LogIn, IndianRupee, MessageSquareWarning, Brush,
  Plus, Wallet, Tag, Building2, LogOut, FileBarChart,
  TrendingUp, CalendarPlus, PieChart, ClipboardCopy, Receipt, Phone,
} from "lucide-react";

export const Route = createFileRoute("/_authenticated/")({
  head: () => ({ meta: [
    { title: "Dashboard — Hotel Excella Operations" },
    { name: "description", content: "Hotel Excella daily arrivals, occupancy, payments and operational overview." },
    { property: "og:title", content: "Dashboard — Hotel Excella Operations" },
    { property: "og:description", content: "Hotel Excella daily arrivals, occupancy, payments and operational overview." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
  component: HomePageGate,
});

function HomePageGate() {
  // Housekeeping and Kitchen users land on their operational queues — never the finance-heavy dashboard.
  const { isHousekeeping, isKitchen, isLoading: roleLoading } = useUserRole();
  if (roleLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-gold border-t-transparent" />
      </div>
    );
  }
  if (isKitchen) return <Navigate to="/kitchen" replace />;
  if (isHousekeeping) return <Navigate to="/housekeeping" replace />;
  return <HomePage />;
}

type InHouseRoomOption = {
  roomId: string;
  roomNumber: string;
  booking: any;
  total: number;
  paid: number;
  due: number;
};

function HomePage() {
  const { activePropertyId, activeProperty, isLoading: propertyLoading } = useProperty();

  useRealtimeInvalidate(
    ["bookings", "complaints", "booking_charges", "food_orders", "booking_payments", "booking_items", "booking_room_assignments", "cash_transactions", "rooms"],
    ["bookings", "complaints", "all-charge-totals", "cash-tx-home", "cash-current-balance-home", "rooms-home", "booking-items-all-home", "booking-room-assignments-all-home", "booking-payments-today-home", "due-collection-home"],
    "home-dashboard",
    activePropertyId,
  );
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [roomAction, setRoomAction] = useState<"payment" | "charge" | "checkout" | null>(null);
  const [selectedRoomId, setSelectedRoomId] = useState("");
  const [paymentTarget, setPaymentTarget] = useState<InHouseRoomOption | null>(null);
  const [chargeTarget, setChargeTarget] = useState<InHouseRoomOption | null>(null);
  const [arrivalsOpen, setArrivalsOpen] = useState(false);
  const checkIn = useCheckInController();
  const today = getIstTodayYmd();
  const window = operationalWindow(today, 1);
  const { data: cohort, isError: cohortError, error: cohortErrObj } = useQuery({
    queryKey: ["bookings", "dashboard-window", window.start, window.end, activePropertyId],
    queryFn: () => loadOperationalWindow(window.start, window.end, activePropertyId),
    enabled: !propertyLoading,
  });
  const { bookings = [], allItems = [], allAssignments = [], allCharges = [] } = cohort ?? {};
  const chargeTotals = useMemo(() => {
    const totals: Record<string, number> = {};
    for (const c of allCharges) totals[c.booking_id] = (totals[c.booking_id] ?? 0) + Number(c.amount || 0);
    return totals;
  }, [allCharges]);
  const propertyBookingIds = useMemo(() => new Set(bookings.map((b) => b.id)), [bookings]);
  const { data: complaints = [] } = useQuery({
    queryKey: ["complaints", activePropertyId, bookings.length],
    queryFn: () => listComplaints({ propertyId: activePropertyId, propertyBookingIds }),
  });
  const { data: counterCash = 0 } = useQuery({
    queryKey: ["cash-current-balance-home", activePropertyId],
    queryFn: () => getCurrentCashBalance(activePropertyId),
    staleTime: 60_000,
  });
  const { data: rooms = [] } = useQuery({
    queryKey: ["rooms-home", activePropertyId],
    queryFn: () => listRooms(false, activePropertyId),
    staleTime: 60_000,
  });
  const { values: chargeCategories } = useChargeCategories();
  // Revenue / Today's Collection / Payment-mode breakdown source from booking_payments (Payment Reports),
  // NOT from cash_transactions. Filter server-side to today (IST) instead of scanning entire history.
  const todayStartIso = `${today}T00:00:00+05:30`;
  const todayEndIso = `${today}T23:59:59.999+05:30`;
  const { data: bookingPaymentsToday = [], isError: paymentsError } = useQuery({
    queryKey: ["booking-payments-today-home", activePropertyId, today],
    queryFn: () =>
      readWindowPages<any>((from, to) => {
        let q = supabase
          .from("booking_payments" as any)
          .select("amount,occurred_at,payment_mode,is_refund,bookings!inner(property_id,deleted_at)")
          .is("bookings.deleted_at", null)
          .gte("occurred_at", todayStartIso)
          .lte("occurred_at", todayEndIso)
          .order("id")
          .range(from, to);
        if (activePropertyId && activePropertyId !== "all") {
          q = q.eq("bookings.property_id", activePropertyId);
        }
        return q;
      }),
    enabled: !propertyLoading,
    staleTime: 30_000,
  });

  const todayKey = today;
  const itemsByBooking = useMemo(() => groupStayItems(allItems as any[]), [allItems]);
  const assignmentsByBooking = useMemo(() => groupStayAssignments(allAssignments as any[]), [allAssignments]);
  // Shared "Currently In-House" query — single source of truth used by every
  // in-house consumer (Add Charge / Add Payment / Check-Out pickers here,
  // House View filters, and future modules). Do NOT reintroduce a bespoke
  // filter in this file.
  const { data: inHouseItems = [] } = useInHouseItems(activePropertyId);
  const inHouseRooms = useMemo<InHouseRoomOption[]>(() => {
    return inHouseItems
      .map((h) => {
        const booking = bookings.find((b) => b.id === h.bookingId) ?? h.booking;
        const charges = Number((chargeTotals as any)[h.bookingId] ?? 0);
        const total = Number(booking?.amount ?? 0) + charges;
        const paid = Number(booking?.advance_paid ?? 0);
        const due = Math.max(0, total - paid);
        return {
          roomId: h.roomId ?? "",
          roomNumber: h.roomNumber ?? "—",
          booking,
          total, paid, due,
        };
      })
      .filter((r) => !!r.booking)
      .sort((a, b) => a.roomNumber.localeCompare(b.roomNumber, undefined, { numeric: true }));
  }, [inHouseItems, bookings, chargeTotals]);

  const active = bookings.filter((b) => isOperationalBookingStatus(b.status));
  // Occupied rooms: shared helper — distinct PHYSICAL rooms covered today by
  // in-house stays (multi-room aware, ignores Cancelled / Checked-Out).
  const { occupied: occupiedRoomSet } = countOccupiedRoomsOnDate(
    active as any[],
    itemsByBooking,
    assignmentsByBooking,
    rooms as any[],
    todayKey,
  );
  const occupied = occupiedRoomSet.size;
  const arrivalsToday = active.filter((b) => b.check_in === today).length;

  const departuresToday = active.filter((b) => b.check_out === today).length;
  const pendingCheckins = active.filter((b) => b.check_in <= today && !["Checked-In", "Checked-Out", "Stay Completed"].includes(b.status as string)).length;
  const { data: dueCollection = 0, isError: dueError } = useQuery({
    queryKey: ["due-collection-home", activePropertyId],
    queryFn: () => fetchActiveDueCollectionTotal(activePropertyId),
    enabled: !propertyLoading,
    staleTime: 30_000,
  });
  const dueByBooking = new Map<string, number>();
  for (const row of inHouseRooms) if (row.due > 0) dueByBooking.set(row.booking.id, row.due);
  const dueTodayAmount = [...dueByBooking.values()].reduce((sum, due) => sum + due, 0);
  const dueRoomNumbers = inHouseRooms.filter((row) => row.due > 0).map((row) => row.roomNumber);
  const complaintsOpen = complaints.filter((c) => c.status === "Open" || c.status === "In Progress").length;
  const roomsToClean = countRoomsToCleanToday(active as any[], itemsByBooking, assignmentsByBooking, todayKey);

  // New stats — always evaluated in Asia/Kolkata (IST)
  // Collected Today is sourced from booking_payments (Payment Reports) — NOT cashbook.
  const revenueCollectedToday = (bookingPaymentsToday as any[])
    .filter((p) => toIstYmd(p.occurred_at) === todayKey)
    .reduce((s, p) => s + (p.is_refund ? -1 : 1) * Number(p.amount || 0), 0);
  const newBookingsToday = active.filter((b) => toIstYmd(b.created_at) === todayKey).length;
  const totalRooms = rooms.filter((r: any) => r.active !== false).length;
  const occupancyPct = totalRooms > 0 ? Math.round((occupied / totalRooms) * 100) : 0;

  // Front-office / housekeeping must not see management financials (revenue,
  // collections). Admin and owner continue to see the full metric set.
  const { role } = useUserRole();
  const { user } = useAuth();
  const isFrontOffice = role === "fo_staff" || role === "housekeeping";
  const isSuperAdmin = isSuperAdminPaymentEmail(user?.email, role);

  const { data: unverifiedPaymentsCount = 0 } = useQuery({
    queryKey: ["unverified-payments-count", activePropertyId],
    enabled: isSuperAdmin,
    staleTime: 30_000,
    queryFn: async () => {
      const scopedProp = activePropertyId && activePropertyId !== "all" ? activePropertyId : undefined;
      let q = scopedProp
        ? supabase
            .from("booking_payments" as any)
            .select("id, bookings!inner(property_id,deleted_at)", { count: "exact", head: true })
            .is("bookings.deleted_at", null)
            .eq("bookings.property_id", scopedProp)
        : supabase
            .from("booking_payments" as any)
            .select("id, bookings!inner(deleted_at)", { count: "exact", head: true })
            .is("bookings.deleted_at", null);
      const { count } = await q
        .or("ocr_amount_unverified.eq.true,ocr_payee_unverified.eq.true")
        .is("ocr_flag_cleared_at", null);
      return count ?? 0;
    },
  });

  // Cards: counts render plain numbers (no ₹), currency cards opt-in.
  const stats: Array<{ label: string; value: number; icon: any; emoji: string; to: string; currency?: boolean }> = [
    { label: "Occupied Rooms",    value: occupied,                 icon: BedDouble,            emoji: "🏨", to: "/house-view" },
    { label: "Arrivals Today",    value: arrivalsToday,            icon: Sunrise,              emoji: "🟢", to: "/bookings" },
    { label: "Departures Today",  value: departuresToday,          icon: LogOut,               emoji: "🚶", to: "/bookings" },
    { label: "Pending Check-ins", value: pendingCheckins,          icon: LogIn,                emoji: "🔴", to: "/bookings" },
    { label: "Due Collection",    value: dueCollection,            icon: IndianRupee,          emoji: "💰", to: "/dues", currency: true },
    ...(isFrontOffice ? [] : [{ label: "Collected Today", value: revenueCollectedToday, icon: TrendingUp, emoji: "📈", to: "/payments-reports", currency: true }]),
    { label: "New Bookings Today",value: newBookingsToday,         icon: CalendarPlus,         emoji: "🆕", to: "/bookings" },
    { label: "Occupancy %",       value: occupancyPct,             icon: PieChart,             emoji: "📊", to: "/house-view" },
    { label: "Complaints Open",   value: complaintsOpen,           icon: MessageSquareWarning, emoji: "🛎", to: "/complaints" },
    { label: "Rooms To Clean",    value: roomsToClean,             icon: Brush,                emoji: "🧹", to: "/house-view" },
  ];

  const quickActions: Array<{ label: string; icon: any; onClick: () => void; emoji: string }> = [
    { label: "Quick Booking",      emoji: "⚡", icon: Plus,                onClick: () => navigate({ to: "/bookings/quick" }) },
    { label: "House View",         emoji: "🏠", icon: Building2,           onClick: () => navigate({ to: "/house-view" }) },
    { label: "Collect Payment",    emoji: "💰", icon: Wallet,              onClick: () => setRoomAction("payment") },
    { label: "Add In-House Charge",emoji: "🧾", icon: Tag,                 onClick: () => setRoomAction("charge") },
    { label: "Check-In Guest",     emoji: "🚪", icon: LogIn,               onClick: () => setArrivalsOpen(true) },
    { label: "Check-Out Guest",    emoji: "🚶", icon: LogOut,              onClick: () => setRoomAction("checkout") },
    { label: "Raise Complaint",    emoji: "🛎", icon: MessageSquareWarning,onClick: () => navigate({ to: "/complaints", search: { new: "1" } as any }) },
    ...(isFrontOffice ? [] : [{ label: "Add Expense", emoji: "💸", icon: Receipt, onClick: () => navigate({ to: "/cash", search: { new: "expense" } as any }) }]),
  ];

  // Today's arrivals — bookings checking in today that aren't yet in-house.
  const todaysArrivals = useMemo(
    () => bookings.filter((b: any) =>
      b.check_in === today && b.status !== "Cancelled" && b.status !== "Checked-In" && b.status !== "Checked-Out" && b.status !== "Stay Completed"
    ),
    [bookings, today],
  );

  const copyTodaysCashReport = async () => {
    if (isFrontOffice) {
      toast.error("Forbidden: Cash Report is restricted to Admin and Owner.");
      return;
    }
    try {
      const dayYmd = getIstTodayYmd();
      const tx = await listCashTx({ propertyId: activePropertyId });
      const opening = computeOpeningBalance(tx as any, dayYmd);
      const report = buildDailyCashReport(tx as any, dayYmd, opening);
      await navigator.clipboard.writeText(report);
      toast.success("Today's cash report copied");
    } catch (e: any) {
      toast.error(e?.message ?? "Could not copy report");
    }
  };

  const hour = new Date().getHours();
  const timeOfDay = hour < 12 ? "Good Morning" : hour < 17 ? "Good Afternoon" : "Good Evening";
  const staff = useCurrentStaff();
  const greeting = staff.firstName ? `${timeOfDay}, ${staff.firstName}` : timeOfDay;

  return (
    <>
      <Topbar title="Home" subtitle="Operational command centre — today at a glance" />
      <div className="px-4 md:px-8 py-6 pb-28 md:pb-8 space-y-6 max-w-[1400px]">
        {/* Compact Welcome Summary */}
        <motion.section
          initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3 }}
          className="luxe-card rounded-2xl px-5 py-4 md:px-6 md:py-5 flex flex-col md:flex-row md:items-center md:justify-between gap-3"
        >
          <div>
            <p className="text-xs tracking-[0.25em] uppercase text-gold/80">{greeting}</p>
            <p className="text-sm md:text-base text-foreground mt-1">
              <span className="tabular-nums font-medium">{occupied}</span> Occupied ·{" "}
              <span className="tabular-nums font-medium">{arrivalsToday}</span> Arrivals Today ·{" "}
              {!isFrontOffice && (
                <>
                  <span className="tabular-nums font-medium">₹{counterCash.toLocaleString("en-IN")}</span> Counter Cash ·{" "}
                </>
              )}
              <Link to="/dues" search={{ filter: "inhouse" }} className="font-medium hover:text-gold hover:underline">
                <span className="tabular-nums">₹{dueTodayAmount.toLocaleString("en-IN")}</span> Due Today{dueRoomNumbers.length > 0 ? ` (${dueRoomNumbers.join(",")})` : ""}
              </Link>
            </p>
          </div>
          {isSuperAdmin && unverifiedPaymentsCount > 0 && (
            <Link
              to={"/reporting/payments" as any}
              search={{ filter: "unverified" } as any}
              className="inline-flex items-center gap-1.5 self-start md:self-center rounded-full border border-amber-500/50 bg-amber-500/15 px-3 py-1.5 text-xs font-medium text-amber-300 hover:bg-amber-500/25 transition"
            >
              ⚠️ {unverifiedPaymentsCount} Unverified Payment{unverifiedPaymentsCount === 1 ? "" : "s"} Pending Review
            </Link>
          )}
        </motion.section>

        {(cohortError || paymentsError || dueError) && (
          <div role="alert" className="rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
            Failed to load live dashboard figures{(cohortErrObj as any)?.message ? `: ${(cohortErrObj as any).message}` : ". Please refresh or check your connection."}
          </div>
        )}

        {/* Quick actions */}
        <section>
          <h3 className="font-display text-sm uppercase tracking-[0.2em] text-muted-foreground mb-3 text-center">
            Quick Actions
          </h3>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5">
            {quickActions.map((a, i) => (
              <motion.button
                key={a.label}
                initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.03 * i, duration: 0.3 }}
                onClick={a.onClick}
                className="luxe-card rounded-xl p-3 text-center hover:border-gold/40 hover:bg-secondary/40 transition-all flex flex-col items-center justify-center gap-1.5 min-h-[96px]"
              >
                <div className="text-2xl leading-none">{a.emoji}</div>
                <div className="text-[12px] sm:text-sm font-medium leading-tight break-words">{a.label}</div>
              </motion.button>
            ))}
          </div>
        </section>

        {/* Reporting */}
        <section>
          <h3 className="font-display text-sm uppercase tracking-[0.2em] text-muted-foreground mb-3 text-center">
            Reporting
          </h3>
          <div className="flex flex-col sm:flex-row items-center justify-center gap-2.5 max-w-xl mx-auto">
            <button
              onClick={() => navigate({ to: "/reporting" })}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-md border border-border bg-card px-4 py-2.5 text-sm hover:border-gold/40">
              <FileBarChart className="h-4 w-4 text-gold" /> Reporting
            </button>
            {!isFrontOffice && (
              <button
                onClick={copyTodaysCashReport}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-md border border-gold/40 bg-gold-soft/30 px-4 py-2.5 text-sm hover:bg-gold-soft/50">
                <ClipboardCopy className="h-4 w-4" /> Today's Cash Report
              </button>
            )}
          </div>
        </section>

        {/* Stats */}
        <section>
          <h3 className="font-display text-sm uppercase tracking-[0.2em] text-muted-foreground mb-3 text-center">
            Today's Operations
          </h3>
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
            {stats.map((s, i) => (
              <motion.div
                key={s.label}
                initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.04 * i, duration: 0.3 }}
              >
                <MetricCard
                  label={s.label}
                  value={s.label === "Occupancy %" ? `${s.value}%` : s.value}
                  icon={<s.icon className="h-4 w-4" />}
                  emoji={s.emoji}
                  currency={s.currency}
                  onClick={() => navigate({ to: s.to as any })}
                />
              </motion.div>
            ))}
          </div>
        </section>
      </div>

      <RoomActionDialog
        open={!!roomAction}
        action={roomAction}
        rooms={inHouseRooms}
        selectedRoomId={selectedRoomId}
        onSelectedRoomIdChange={setSelectedRoomId}
        onClose={() => { setRoomAction(null); setSelectedRoomId(""); }}
        onContinue={(row) => {
          if (roomAction === "payment") { setPaymentTarget(row); setRoomAction(null); setSelectedRoomId(""); }
          else if (roomAction === "charge") { setChargeTarget(row); setRoomAction(null); setSelectedRoomId(""); }
          else if (roomAction === "checkout") { setRoomAction(null); setSelectedRoomId(""); navigate({ to: "/bookings/$id", params: { id: row.booking.id } }); }
        }}
      />

      {paymentTarget && (
        <Suspense fallback={null}>
          <AddBookingPaymentModal
            bookingId={paymentTarget.booking.id}
            customerId={paymentTarget.booking.customer_id ?? null}
            maxAmount={paymentTarget.due}
            onClose={() => setPaymentTarget(null)}
            onSaved={() => setPaymentTarget(null)}
          />
        </Suspense>
      )}

      <ChargeFormDialog
        key={chargeTarget?.booking.id ?? "home-charge-closed"}
        open={!!chargeTarget}
        onOpenChange={(open) => { if (!open) setChargeTarget(null); }}
        bookingId={chargeTarget?.booking.id ?? "00000000-0000-0000-0000-000000000000"}
        categories={chargeCategories}
        editing={null}
      />

      {/* Today's Arrivals — Check-In flow */}
      <Dialog open={arrivalsOpen} onOpenChange={(o) => { if (!o) setArrivalsOpen(false); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Check-In Guest · Today's Arrivals</DialogTitle>
          </DialogHeader>
          {todaysArrivals.length === 0 ? (
            <div className="rounded-md border border-border bg-secondary/30 p-4 text-sm text-muted-foreground text-center">
              No arrivals scheduled for today.
            </div>
          ) : (
            <div className="divide-y divide-border max-h-[60vh] overflow-y-auto">
              {todaysArrivals.map((b: any) => (
                <button
                  key={b.id}
                  onClick={() => {
                    setArrivalsOpen(false);
                    checkIn.start(b.id);
                  }}
                  className="w-full text-left px-3 py-3 hover:bg-secondary/40 flex items-center justify-between gap-3"
                >
                  <div>
                    <div className="font-medium text-sm">{b.guest_name}</div>
                    {b.phone && (
                      <div className="text-[11px] text-muted-foreground inline-flex items-center gap-1">
                        <Phone className="h-3 w-3" /> {b.phone}
                      </div>
                    )}
                  </div>
                  <span className="text-[10px] uppercase tracking-wider text-gold">{b.status}</span>
                </button>
              ))}
            </div>
          )}
        </DialogContent>
      </Dialog>

      {checkIn.dialogs}
      <FloatingFaceKioskButton />
    </>
  );
}

function RoomActionDialog({
  open, action, rooms, selectedRoomId, onSelectedRoomIdChange, onClose, onContinue,
}: {
  open: boolean;
  action: "payment" | "charge" | "checkout" | null;
  rooms: InHouseRoomOption[];
  selectedRoomId: string;
  onSelectedRoomIdChange: (value: string) => void;
  onClose: () => void;
  onContinue: (row: InHouseRoomOption) => void;
}) {
  const selected = rooms.find((row) => row.roomId === selectedRoomId) ?? null;
  const title = action === "payment" ? "Collect Payment" : action === "charge" ? "Add In-House Charge" : "Check-Out Guest";

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <label className="block">
            <span className="block text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Room Number *</span>
            <select value={selectedRoomId} onChange={(e) => onSelectedRoomIdChange(e.target.value)}
              className="w-full bg-input/60 border border-border rounded-md px-3 py-2 text-sm">
              <option value="">Select in-house room…</option>
              {rooms.map((row) => (
                <option key={row.roomId} value={row.roomId}>{row.roomNumber} - {row.booking.guest_name}</option>
              ))}
            </select>
          </label>

          {selected ? (
            <div className="rounded-md bg-secondary/40 border border-border px-3 py-2 text-xs space-y-1">
              <div className="flex justify-between items-baseline gap-3"><span className="text-muted-foreground">Guest Name</span><span className="font-medium truncate">{selected.booking.guest_name}</span></div>
              <div className="flex justify-between items-baseline gap-3"><span className="text-muted-foreground">Booking Total</span><Money value={selected.total} size="sm" /></div>
              <div className="flex justify-between items-baseline gap-3"><span className="text-muted-foreground">Paid</span><Money value={selected.paid} size="sm" /></div>
              <div className="flex justify-between items-baseline gap-3 border-t border-border/50 pt-1"><span className="font-medium">Due</span><Money value={selected.due} size="md" className="gold-text-gradient" /></div>
            </div>
          ) : rooms.length === 0 ? (
            <div className="rounded-md border border-border bg-secondary/30 p-3 text-sm text-muted-foreground text-center">No in-house rooms right now.</div>
          ) : null}

          <div className="flex justify-end gap-2">
            <button onClick={onClose} className="rounded-md border border-border bg-card px-3 py-2 text-xs">Cancel</button>
            <button onClick={() => selected && onContinue(selected)} disabled={!selected}
              className="rounded-md gold-gradient px-4 py-2 text-xs font-medium text-charcoal disabled:opacity-50">
              Continue
            </button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
