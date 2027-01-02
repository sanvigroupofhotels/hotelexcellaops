import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { searchBookings, normDigits as searchNormDigits } from "@/lib/booking-search";
import { useServerFn } from "@tanstack/react-start";
import React, { useMemo, useState, memo, useCallback, useEffect, useRef } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Topbar } from "@/components/topbar";
import { listRooms, listMaintenance } from "@/lib/rooms-api";
import { loadOperationalWindow, operationalWindow } from "@/lib/operational-window";
import { useRealtimeInvalidate } from "@/hooks/use-realtime";
import { listBookingItems } from "@/lib/booking-items-api";
import { supabase } from "@/integrations/supabase/client";
import { updateBookingStay } from "@/lib/booking-stay";
import { listAvailableRoomsForStay, type AvailableRoomRow } from "@/lib/room-availability";
import { ChevronLeft, ChevronRight, Loader2, X, Phone, Hotel, UtensilsCrossed, AlertTriangle, FileText, Plus, Ban, MessageCircle, Link2, ShieldCheck, Move, BarChart3, ChevronDown, BedDouble, Moon, Wallet, Mail, CheckCircle2, Pencil, Copy, Check } from "lucide-react";
import { NightAuditDialog } from "@/components/night-audit-dialog";
import { useOpsTimeLabels } from "@/lib/check-times";
import {
  cn,
  toLocalYMD,
  smartArrival,
  isExpectedArrivalEligible,
  formatShortArrivalTimeIST,
  arrivalIsoToISTTimeInput,
  buildISTExpectedArrivalIso,
} from "@/lib/utils";
import { toast } from "sonner";
import { AddBookingPaymentModal } from "@/components/add-booking-payment-modal";
import { InvoiceDialog } from "@/components/invoice-dialog";
import { listBookingPayments } from "@/lib/booking-payments-api";
import { bookingWhatsAppLink, paymentReminderMessage } from "@/lib/booking-messages";
import { issueBookingToken } from "@/lib/portal.functions";
import { BlockRoomDialog } from "@/components/block-room-dialog";
import { useCheckInController } from "@/lib/check-in-flow";
import { useUserRole } from "@/hooks/use-role";
import { ChargeFormDialog } from "@/components/in-house-charges-section";
import { FoodOrderCheckoutBlockerDialog } from "@/components/kitchen/food-order-checkout-blocker-dialog";
import { OverpaymentRefundDialog, extractOverpaymentAmount } from "@/components/overpayment-refund-dialog";
import type { ActiveFoodOrderBlockerItem } from "@/lib/checkout-validation";
import { useChargeCategories } from "@/hooks/use-charge-categories";
import { MetricCard, Money } from "@/components/money";
import { useIsMobile } from "@/hooks/use-mobile";
import { useLongPress, emitLongPressDebug } from "@/hooks/use-long-press";
import { LongPressDebugOverlay } from "@/components/long-press-debug-overlay";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  groupStayAssignments, groupStayItems, pairStaySlotsToRooms,
  segmentCoversDate, segmentOverlapsRange, segmentsOverlap, stayRoomTypesMatch, slotEndExclusive,
} from "@/lib/stay-segments";
import { computeHouseViewInsights, buildExtraMattressesWhatsAppMessage } from "@/lib/house-view-insights";
import { countOccupiedRoomsOnDate, sumCommittedRoomsOnDate, computeDailyOccupancyInfoMap } from "@/lib/room-counts";
import { earlyCheckInFraction, placeHouseViewChips, resolveHouseViewChipRoomLabel } from "@/lib/house-view-placement";
import { houseViewGroupLayout } from "@/lib/house-view-group-layout";
import { BOOKING_CANCELLATION_DENIED } from "@/lib/booking-cancellation-access";
import { useProperty } from "@/context/property-context";
import { formatGuestParty } from "@/lib/pricing";
import { computeFabHotelsRateDiscrepancy } from "@/lib/fabhotels-rates";
import { getFabHotelsRates } from "@/lib/app-settings-api";
import { listBookingActivities } from "@/lib/booking-activities-api";
import { listGuestDocuments } from "@/lib/guest-documents-api";
import { ManualCheckinRequestDialog } from "@/components/bookings/manual-checkin-request-dialog";
import {
  FabHotelsPriceAdjustmentDialog,
  FabHotelsResolveDiscrepancyDialog,
} from "@/components/bookings/fabhotels-price-adjustment-dialog";



export const Route = createFileRoute("/_authenticated/house-view")({
  head: () => ({ meta: [
    { title: "House View | HEOS" },
    { name: "description", content: "HEOS room occupancy and booking timeline." },
    { property: "og:title", content: "House View | HEOS" },
    { property: "og:description", content: "HEOS room occupancy and booking timeline." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
  component: HouseView,
});

const RANGE_OPTIONS = [7, 10, 14, 30] as const;
const CELL_W_BY_RANGE: Record<number, number> = { 7: 130, 10: 128, 14: 112, 30: 96 };
const CELL_W_MOB = 128;
const ROOM_COL_W = 54;

/** Compute desktop cell width: 7-day view fits container width with no horizontal scroll. */
export function computeHouseViewDesktopCellW(dayCount: number, containerWidth: number): number {
  const fallback = CELL_W_BY_RANGE[dayCount] ?? 130;
  if (dayCount !== 7 || containerWidth <= 0) return fallback;
  return Math.max(96, Math.floor((containerWidth - ROOM_COL_W - 2) / dayCount));
}
const DATE_HEADER_H = 46;

/** Pure helper computing day-key -> rounded occupancy % (0 when total active rooms = 0). */
export function computeDailyOccupancyMap(
  bookings: any[],
  itemsByBooking: Map<string, any[]>,
  _assignmentsByBooking: Map<string, any[]>,
  rooms: any[],
  dayKeys: readonly string[],
): Map<string, number> {
  const map = new Map<string, number>();
  const total = rooms.length;
  for (const dk of dayKeys) {
    if (!total) {
      map.set(dk, 0);
      continue;
    }
    const committed = sumCommittedRoomsOnDate(bookings, itemsByBooking, dk);
    map.set(dk, Math.round((committed / total) * 100));
  }
  return map;
}
const GROUP_HEADER_H = 28;
const LONG_PRESS_DELAY_MS = 500;
const LONG_PRESS_MOVE_TOLERANCE = 24; // px — tolerate real mobile finger jitter before treating it as scroll

export function isFabHotelsBooking(b: any): boolean {
  const hay = `${b?.lead_source ?? ""} ${b?.source_channel ?? ""} ${b?.ota_provider ?? ""} ${b?.source ?? ""} ${b?.booking_reference ?? ""}`.toLowerCase();
  return hay.includes("fabhotel") || hay.includes("ota:fab") || /\bfab\b/.test(hay);
}

export function isHotelzifyBooking(b: any): boolean {
  const hay = `${b?.lead_source ?? ""} ${b?.source_channel ?? ""} ${b?.ota_provider ?? ""} ${b?.source ?? ""} ${b?.booking_reference ?? ""} ${b?.notes ?? ""} ${b?.internal_notes ?? ""}`.toLowerCase();
  return hay.includes("hotelzify");
}

export function isDilipBooking(b: any, dilipUserIds?: ReadonlySet<string>): boolean {
  if (dilipUserIds && b?.user_id && dilipUserIds.has(String(b.user_id))) return true;
  const hay = `${b?.lead_source ?? ""} ${b?.source_channel ?? ""} ${b?.source ?? ""} ${b?.created_by_name ?? ""} ${b?.internal_notes ?? ""} ${b?.notes ?? ""}`.toLowerCase();
  return /\b(dileep|dilip)\b/.test(hay);
}

export function isShobhanBooking(b: any, shobhanUserIds?: ReadonlySet<string>): boolean {
  if (shobhanUserIds && b?.user_id && shobhanUserIds.has(String(b.user_id))) return true;
  const hay = `${b?.lead_source ?? ""} ${b?.source_channel ?? ""} ${b?.source ?? ""} ${b?.created_by_name ?? ""} ${b?.internal_notes ?? ""} ${b?.notes ?? ""}`.toLowerCase();
  return /\bshobhan\b/.test(hay);
}

export function isFrontOfficeBooking(b: any, foUserIds?: ReadonlySet<string>): boolean {
  const lead = String(b?.lead_source ?? "").trim().toLowerCase();
  if (lead === "walk-in" || lead === "walk in") return true;
  if (foUserIds && b?.user_id && foUserIds.has(String(b.user_id))) return true;
  return false;
}

export type HouseViewSourceBadge = {
  code: "FH" | "H" | "D" | "S" | "W";
  label: string;
  title: string;
};

/**
 * Resolve at most ONE source/owner badge for a House View chip.
 * `lead_source` is always #1 priority when present (including `"Direct"` or
 * other explicit channels like Booking Engine / WhatsApp / MakeMyTrip, which
 * return `null` rather than falling back to creator `S`/`D`/`W`), so editing
 * `lead_source` immediately updates the badge.
 */
export function resolveHouseViewBadge(
  b: any,
  sets?: {
    dilipUserIds?: ReadonlySet<string>;
    shobhanUserIds?: ReadonlySet<string>;
    foUserIds?: ReadonlySet<string>;
  },
): HouseViewSourceBadge | null {
  const lead = String(b?.lead_source ?? "").trim();
  const leadLc = lead.toLowerCase();

  if (lead) {
    if (leadLc.includes("fabhotel") || leadLc.includes("fab hotel") || leadLc.includes("ota:fab") || /\bfab\b/.test(leadLc)) {
      return { code: "FH", label: "FabHotels", title: "FabHotels OTA Booking" };
    }
    if (leadLc.includes("hotelzify") || leadLc.includes("hotelsify")) {
      return { code: "H", label: "Hotelzify", title: "Hotelzify OTA Booking" };
    }
    if (/\b(dileep|dilip)\b/.test(leadLc)) {
      return { code: "D", label: "Dileep", title: "Dileep (Owner) Booking" };
    }
    if (/\bshobhan\b/.test(leadLc)) {
      return { code: "S", label: "Shobhan", title: "Shobhan (Super Admin) Booking" };
    }
    if (leadLc === "walk-in" || leadLc === "walk in") {
      return { code: "W", label: "Front Office", title: "Front Office / Walk-In Booking" };
    }
    return null;
  }

  if (isFabHotelsBooking(b)) return { code: "FH", label: "FabHotels", title: "FabHotels OTA Booking" };
  if (isHotelzifyBooking(b)) return { code: "H", label: "Hotelzify", title: "Hotelzify OTA Booking" };
  if (isDilipBooking(b, sets?.dilipUserIds)) return { code: "D", label: "Dileep", title: "Dileep (Owner) Booking" };
  if (isShobhanBooking(b, sets?.shobhanUserIds)) return { code: "S", label: "Shobhan", title: "Shobhan (Super Admin) Booking" };
  if (isFrontOfficeBooking(b, sets?.foUserIds)) return { code: "W", label: "Front Office", title: "Front Office / Walk-In Booking" };
  return null;
}

const MOVE_ELIGIBLE_STATUSES = new Set([
  "pending",
  "confirmed",
  "advance paid",
  "full paid",
  "checked in",
  "draft",
  "reserved",
]);
const MOVE_CLOSED_STATUSES = new Set(["checked out", "cancelled", "no show", "stay completed"]);

function dateKey(d: Date) {
  const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, "0"), day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}
function addDays(d: Date, n: number) { const r = new Date(d); r.setDate(r.getDate() + n); return r; }
function fmtShort(d: Date) { return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short" }); }
function fmtFull(d: string) { return new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }); }
function normalizeMoveStatus(status: string | null | undefined) {
  return String(status ?? "").toLowerCase().replace(/[\s-]+/g, " ").trim();
}

/**
 * House View virtual allocation treats only booking_room_assignments as a hard
 * room assignment. `bookings.room_id` is kept as a legacy/detail-page mirror and
 * can be populated by prefill flows; using it here makes unassigned bookings
 * stick to a previous visual lane instead of being packed into the first clean
 * lane.
 */
function withoutLegacyRoomId<T extends { room_id?: string | null }>(booking: T): T & { room_id: null } {
  return { ...booking, room_id: null };
}

function todayKolkataKey() {
  const parts = new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** YYYY-MM-DD arithmetic helpers for drag-and-drop date shifts. */
function ymdAddDays(ymd: string, n: number): string {
  const d = new Date(ymd + "T00:00:00");
  d.setDate(d.getDate() + n);
  return dateKey(d);
}
function ymdDiffDays(a: string, b: string): number {
  // a - b in whole days
  const da = new Date(a + "T00:00:00").getTime();
  const db = new Date(b + "T00:00:00").getTime();
  return Math.round((da - db) / (24 * 60 * 60 * 1000));
}

/**
 * Pill colors keyed by booking state.
 *
 * Blue ("Confirmed & Committed") indicates the booking has crossed the
 * commitment threshold: either money has changed hands OR the guest has
 * explicitly chosen Pay-at-Hotel and confirmed. Operationally these are
 * equivalent — room inventory is held and the guest has committed.
 */
export function blockClasses(b: { status: string; advance_paid?: number | null; pay_at_hotel?: boolean | null; _itemStatus?: string | null }): string {
  // A multi-room booking is a collection of independent rooms: when THIS room's
  // booking item has its own operational state, that wins over the parent
  // booking status so an un-checked-in room is never painted green.
  const itemStatus = String(b._itemStatus ?? "").trim();
  const status = itemStatus || b.status;
  switch (status) {
    case "Checked-In":
      return "bg-green-500/85 text-white border-green-700";
    case "Checked-Out":
    case "Stay Completed":
      return "bg-gray-400/70 text-white border-gray-600 dark:bg-gray-500/70 dark:border-gray-400";
    case "Advance Paid":
    case "Full Paid":
      return "bg-blue-500/85 text-white border-blue-700";
    case "Cancelled":
      return "bg-destructive/40 text-foreground border-destructive/60 line-through";
    case "No-Show":
      return "bg-destructive/60 text-white border-destructive line-through";
    case "Confirmed":
      // Confirmed turns blue once an advance is collected or the parent booking
      // is already Advance Paid / Full Paid / Checked-In; otherwise stays white.
      if (
        Number(b.advance_paid || 0) > 0 ||
        b.status === "Full Paid" ||
        b.status === "Advance Paid" ||
        b.status === "Checked-In"
      ) {
        return "bg-blue-500/85 text-white border-blue-700";
      }
      return "bg-white text-gray-900 border-gray-500 dark:bg-zinc-100 dark:text-zinc-900 dark:border-zinc-400";
    case "Pending":
    default:
      return "bg-white text-gray-900 border-gray-500 dark:bg-zinc-100 dark:text-zinc-900 dark:border-zinc-400";
  }
}

function HouseView() {
  const { activePropertyId, activeProperty } = useProperty();
  // Business date is the source of truth for "today" in operations.
  // Fall back to system date until the query resolves so the grid still renders.
  const { data: businessDate } = useQuery({
    queryKey: ["business-date", activePropertyId],
    queryFn: async () => {
      const { getBusinessDate } = await import("@/lib/night-audit-api");
      return getBusinessDate(undefined, activePropertyId);
    },
    staleTime: 60_000,
  });
  const { data: creatorProfileSets } = useQuery({
    queryKey: ["houseview-creator-profile-sets"],
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<{
      dilipUserIds: Set<string>;
      shobhanUserIds: Set<string>;
      foUserIds: Set<string>;
    }> => {
      const dilipUserIds = new Set<string>();
      const shobhanUserIds = new Set<string>();
      const foUserIds = new Set<string>();
      try {
        const [{ data: profiles }, { data: roles }] = await Promise.all([
          supabase.from("profiles").select("id, display_name, username, email"),
          supabase.from("user_roles").select("user_id, role").in("role", ["fo_staff", "reception"]),
        ]);
        for (const p of (profiles ?? []) as any[]) {
          const hay = `${p?.display_name ?? ""} ${p?.username ?? ""} ${p?.email ?? ""}`;
          if (/\b(dileep|dilip)\b/i.test(hay)) dilipUserIds.add(String(p.id));
          if (/\bshobhan\b/i.test(hay)) shobhanUserIds.add(String(p.id));
        }
        for (const r of (roles ?? []) as any[]) {
          if (r?.user_id && !dilipUserIds.has(String(r.user_id)) && !shobhanUserIds.has(String(r.user_id))) {
            foUserIds.add(String(r.user_id));
          }
        }
      } catch {
        // non-fatal
      }
      return { dilipUserIds, shobhanUserIds, foUserIds };
    },
  });
  const dilipUserIds = creatorProfileSets?.dilipUserIds;
  const shobhanUserIds = creatorProfileSets?.shobhanUserIds;
  const foUserIds = creatorProfileSets?.foUserIds;
  const [boundBusinessDate, setBoundBusinessDate] = useState<string | null>(null);
  const [anchor, setAnchor] = useState(() => {
    const t = new Date();
    t.setHours(0, 0, 0, 0);
    t.setDate(t.getDate() - 1);
    return t;
  });
  const [dayCount, setDayCount] = useState<number>(() => {
    if (typeof window === "undefined") return 7;
    try {
      const saved = Number(window.localStorage.getItem("heos_houseview_range"));
      return (RANGE_OPTIONS as readonly number[]).includes(saved) ? saved : 7;
    } catch {
      return 7;
    }
  });
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem("heos_houseview_range", String(dayCount));
    } catch {
      /* ignore storage quota errors */
    }
  }, [dayCount]);
  const [gridEl, setGridEl] = useState<HTMLDivElement | null>(null);
  const [gridContainerW, setGridContainerW] = useState<number>(0);
  useEffect(() => {
    if (!gridEl) return;
    const measure = () => setGridContainerW(gridEl.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(gridEl);
    return () => ro.disconnect();
  }, [gridEl]);
  const desktopCellW = computeHouseViewDesktopCellW(dayCount, gridContainerW);
  // When business date arrives or rolls forward (e.g. Night Audit), snap the grid
  // anchor to one day BEFORE business date so reception can still complete
  // pending check-outs / actions from the previous day.
  if (businessDate && boundBusinessDate !== businessDate) {
    setBoundBusinessDate(businessDate);
    const d = new Date(businessDate + "T00:00:00");
    if (!isNaN(d.getTime())) { d.setDate(d.getDate() - 1); setAnchor(d); }
  }
  const [selected, setSelected] = useState<any | null>(null);
  const [selectedBlock, setSelectedBlock] = useState<any | null>(null);
  const [editBlock, setEditBlock] = useState<any | null>(null);
  const [vacantAction, setVacantAction] = useState<{ room: any; date: string } | null>(null);
  const [statsOpen, setStatsOpen] = useState(false);
  useEffect(() => {
    if (!statsOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setStatsOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [statsOpen]);
  const [copiedMattresses, setCopiedMattresses] = useState(false);
  const [insightsDate, setInsightsDate] = useState<string | null>(null);
  const [searchQ, setSearchQ] = useState("");
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const [auditOpen, setAuditOpen] = useState(false);
  const [legendOpen, setLegendOpen] = useState(false);
  const [legendDialogOpen, setLegendDialogOpen] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());
  // Mobile move-booking dialog (long-press fallback for drag-and-drop)
  const isMobile = useIsMobile();

  // FAB auto-hide while scrolling the grid (mobile UX polish).
  // Performance: do NOT use setState here — scroll fires dozens of times per
  // second and would re-render the entire HouseView (and every chip) per tick.
  // Toggle a class on the FAB element directly via a ref instead.
  const fabRef = useRef<HTMLAnchorElement | null>(null);
  const fabSecondaryRef = useRef<HTMLAnchorElement | null>(null);
  useEffect(() => {
    if (!isMobile) return;
    const grid = document.querySelector("[data-house-grid]");
    if (!grid) return;
    let t: any = null;
    const show = () => {
      fabRef.current?.classList.remove("fab-hidden");
      fabSecondaryRef.current?.classList.remove("fab-hidden");
    };
    const hide = () => {
      fabRef.current?.classList.add("fab-hidden");
      fabSecondaryRef.current?.classList.add("fab-hidden");
    };
    const onScroll = () => {
      hide();
      if (t) clearTimeout(t);
      t = setTimeout(show, 700);
    };
    grid.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      grid.removeEventListener("scroll", onScroll);
      window.removeEventListener("scroll", onScroll);
      if (t) clearTimeout(t);
    };
  }, [isMobile]);

  const [moveDialog, setMoveDialog] = useState<{
    bookingId: string; guestName: string; oldRoomId: string | null;
    checkIn: string; checkOut: string; status: string; virtual?: boolean; propertyId?: string | null;
  } | null>(null);
  function openMoveDialogForBooking(b: any, roomId: string) {
    emitLongPressDebug({ kind: "dialog-open", id: b.id, reason: `Move dialog for ${b.guest_name || b.id} (${b.status}${b._virtual ? " · unassigned" : ""})` });
    setMoveDialog({
      bookingId: b.id, guestName: b.guest_name,
      oldRoomId: b._virtual ? null : roomId,
      checkIn: b._bookingCheckIn ?? b.check_in,
      checkOut: b._bookingCheckOut ?? b.check_out,
      status: b.status,
      virtual: !!b._virtual,
    });
  }


  const { data: rooms = [], isLoading: lr } = useQuery({ queryKey: ["rooms", "active", activePropertyId], queryFn: () => listRooms(true, activePropertyId) });
  // Property room categories are data, not a hard-coded floor plan. Hotel
  // Excella retains its Oak/Mapple labels; Sunrise Inn gets its Deluxe tracks.
  const roomGroups = useMemo(() => {
    const groups = new Map<string, any[]>();
    for (const room of rooms as any[]) {
      const type = String(room.room_type || "Standard").trim() || "Standard";
      groups.set(type, [...(groups.get(type) ?? []), room]);
    }
    return [...groups.entries()].map(([label, groupedRooms]) => ({
      key: label.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "standard",
      label: label.endsWith("Rooms") ? label : `${label} Rooms`,
      rooms: groupedRooms,
    }));
  }, [rooms]);
  const toggleGroup = useCallback((key: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }, []);
  const queryWindow = operationalWindow(dateKey(anchor), dayCount);
  useRealtimeInvalidate(
    ["bookings", "booking_items", "booking_room_assignments", "booking_charges", "food_orders", "booking_payments"],
    ["bookings", "booking-charges", "booking-payments", "booking-items", "booking-room-assignments", "booking-activities"],
    "house-view-window",
    activePropertyId,
  );
  const { data: cohort, isLoading: lb, error: windowError } = useQuery({
    queryKey: ["bookings", "house-view", queryWindow.start, queryWindow.end, activePropertyId],
    queryFn: () => loadOperationalWindow(queryWindow.start, queryWindow.end, activePropertyId),
  });
  const { bookings = [], allItems = [], allAssignments = [], allCharges = [] } = cohort ?? {};
  const { data: blocks = [] } = useQuery({
    queryKey: ["room_maintenance", "active", activePropertyId],
    queryFn: async () => (await listMaintenance(undefined, activePropertyId)).filter((m: any) => m.active !== false),
  });
  useEffect(() => {
    if (windowError) toast.error("Unable to load House View. Please retry; rooms may not be shown.");
  }, [windowError]);
  const chargesByBooking = useMemo(() => {
    const m = new Map<string, number>();
    for (const c of allCharges as any[]) {
      m.set(c.booking_id, (m.get(c.booking_id) ?? 0) + Number(c.amount || 0));
    }
    return m;
  }, [allCharges]);
  const isLoading = lr || lb;

  const days = useMemo(() => Array.from({ length: dayCount }, (_, i) => addDays(anchor, i)), [anchor, dayCount]);
  const dayKeys = useMemo(() => days.map(dateKey), [days]);
  const rangeStart = dayKeys[0];
  const rangeEnd = dateKey(addDays(anchor, dayCount));

  // Breakfast / Pet lookup: bookingId -> flag (any item with breakfast=true / pet_size != none)
  const breakfastByBooking = useMemo(() => {
    const m = new Map<string, boolean>();
    for (const it of allItems as any[]) {
      if (it.breakfast_included) m.set(it.booking_id, true);
    }
    return m;
  }, [allItems]);
  const petByBooking = useMemo(() => {
    const m = new Map<string, boolean>();
    for (const it of allItems as any[]) {
      const ps = String(it.pet_size ?? "none").toLowerCase();
      if (ps && ps !== "none") m.set(it.booking_id, true);
    }
    return m;
  }, [allItems]);

  // UAT-036: Late checkout visual — per booking, take the "most extended"
  // slot across all its stay items. `upto-2pm` → 0.25 of next-day cell,
  // `2-4pm` → 0.50, `after-4pm` → 0.75. Rendered by extending the chip's
  // width on the departure slot only (see BookingChip).
  const lateFractionByBooking = useMemo(() => {
    const rank: Record<string, number> = { "upto-2pm": 0.25, "2-4pm": 0.5, "after-4pm": 0.75 };
    const m = new Map<string, number>();
    for (const it of allItems as any[]) {
      if (!it.late_check_out || !it.late_check_out_slot) continue;
      const f = rank[String(it.late_check_out_slot)] ?? 0;
      if (f <= 0) continue;
      const prev = m.get(it.booking_id) ?? 0;
      if (f > prev) m.set(it.booking_id, f);
    }
    return m;
  }, [allItems]);

  // Early Check-In visual: extend the chip slightly into the previous day cell
  // (0.25..0.75) as a visual reminder of tomorrow's early arrival, when the
  // previous night in the same room is free and not off-screen.
  const earlyFractionByBooking = useMemo(() => {
    const m = new Map<string, number>();
    for (const it of allItems as any[]) {
      const f = earlyCheckInFraction(it.early_check_in_slot, it.early_check_in);
      if (f <= 0) continue;
      const prev = m.get(it.booking_id) ?? 0;
      if (f > prev) m.set(it.booking_id, f);
    }
    return m;
  }, [allItems]);

  const itemsByBooking = useMemo(() => groupStayItems(allItems as any[]), [allItems]);
  const assignmentsByBooking = useMemo(() => groupStayAssignments(allAssignments as any[]), [allAssignments]);

  const visibleBookings = useMemo(
    () => (bookings as any[]).filter((b) => {
      if (b.status === "Cancelled" || b.status === "No-Show") return false;
      const { slots } = pairStaySlotsToRooms(withoutLegacyRoomId(b), itemsByBooking, assignmentsByBooking, rooms as any[], {
        businessDate: businessDate ?? null,
        includeItemAssignmentFallback: true,
      });
      return slots.some((slot) => segmentOverlapsRange(slot, rangeStart, rangeEnd));
    }),
    [bookings, itemsByBooking, assignmentsByBooking, rooms, rangeStart, rangeEnd, businessDate],
  );

  // Blocks (maintenance) visible in range
  const visibleBlocks = useMemo(
    () => (blocks as any[]).filter((m) => m.start_date < rangeEnd && m.end_date > rangeStart),
    [blocks, rangeStart, rangeEnd],
  );

  // UAT-036 follow-up: outgoing-late map keyed by `${roomId}|${checkoutDate}`.
  // Value = fractional next-day extension (0..0.75) contributed by a booking
  // that vacates the room on that date with a Late Check-out slot. The next
  // booking starting on that same date in the same room shifts its left edge
  // by this fraction so the two chips never visually overlap.
  // Initial outgoing-late map from PAIRED (assigned) segments only. The final
  // map (which also accounts for virtual placements below) is computed inside
  // `byRoomAndOutgoing` and re-exposed via `outgoingLateByRoomDay`.
  const outgoingLateByRoomDayFromPaired = useMemo(() => {
    const m = new Map<string, number>();
    for (const b of visibleBookings) {
      const f = lateFractionByBooking.get(b.id) ?? 0;
      if (f <= 0) continue;
      const { paired } = pairStaySlotsToRooms(withoutLegacyRoomId(b), itemsByBooking, assignmentsByBooking, rooms as any[], {
        businessDate: businessDate ?? null,
        includeItemAssignmentFallback: true,
      });
      for (const { room_id: rid, slot } of paired) {
        const endDay = slotEndExclusive(slot);
        const key = `${rid}|${endDay}`;
        const prev = m.get(key) ?? 0;
        if (f > prev) m.set(key, f);
      }
    }
    return m;
  }, [visibleBookings, lateFractionByBooking, itemsByBooking, assignmentsByBooking, rooms, businessDate]);

  /**
   * Place bookings into rooms. Multi-room aware with per-type placeholders:
   *   - For each booking, render once per ASSIGNED room.
   *   - Compute the remaining-rooms-by-type from booking_items minus already-assigned
   *     rooms of that type. For each remaining slot, place a VIRTUAL placeholder
   *     into the first vacant room of the matching type (falls back to any vacant
   *     room when no type match is available).
   *   - Bookings with no items default to 1 virtual placeholder (any vacant room).
   */
  const byRoomAndOutgoing = useMemo(() => placeHouseViewChips({
    bookings: visibleBookings,
    itemsByBooking,
    assignmentsByBooking,
    rooms: rooms as any[],
    blocks: visibleBlocks as any[],
    rangeStart,
    rangeEndExclusive: rangeEnd,
    lateFractionByBooking,
    outgoingLateSeed: outgoingLateByRoomDayFromPaired,
    businessDate: businessDate ?? null,
  }), [visibleBookings, rooms, itemsByBooking, assignmentsByBooking, rangeStart, rangeEnd, visibleBlocks, outgoingLateByRoomDayFromPaired, lateFractionByBooking, businessDate]);

  const byRoom = byRoomAndOutgoing.byRoom;
  const outgoingLateByRoomDay = byRoomAndOutgoing.outgoingLateByRoomDay;
  /**
   * UAT-053 — Room Pending arrivals. Unassigned stay slots that had no clean
   * visual lane (e.g. every room of the type is occupied overnight and only
   * frees up through today's checkouts). They are rendered in a dedicated
   * "Room Pending" section so the arrival never disappears from the board.
   * These are display-only: `booking_items.assigned_room_id` stays NULL until
   * Reception assigns a room.
   */
  const pendingArrivals = byRoomAndOutgoing.pendingArrivals;



  const blocksByRoom = useMemo(() => {
    const m = new Map<string, any[]>();
    for (const x of visibleBlocks) {
      const arr = m.get(x.room_id) ?? [];
      arr.push(x); m.set(x.room_id, arr);
    }
    return m;
  }, [visibleBlocks]);

  // Pre-bucket bookings/blocks by (roomId, startDayKey) and per-room covered
  // day-keys. This converts the inner per-cell .filter()/.some() loops into
  // O(1) Map lookups, which is the main reason House View scrolling lagged
  // on mobile once the booking count grew.
  const startingByRoomDay = useMemo(() => {
    const m = new Map<string, any[]>();
    for (const [rid, arr] of byRoom) {
      for (const b of arr) {
        const startKey = b.check_in < rangeStart ? rangeStart : b.check_in;
        const key = rid + "|" + startKey;
        const list = m.get(key) ?? [];
        list.push(b);
        m.set(key, list);
      }
    }
    return m;
  }, [byRoom, rangeStart]);

  const blockStartingByRoomDay = useMemo(() => {
    const m = new Map<string, any[]>();
    for (const [rid, arr] of blocksByRoom) {
      for (const x of arr) {
        const startKey = x.start_date < rangeStart ? rangeStart : x.start_date;
        const key = rid + "|" + startKey;
        const list = m.get(key) ?? [];
        list.push(x);
        m.set(key, list);
      }
    }
    return m;
  }, [blocksByRoom, rangeStart]);

  const coveredDaysByRoom = useMemo(() => {
    const m = new Map<string, Set<string>>();
    const addRange = (rid: string, fromKey: string, toExclKey: string) => {
      const set = m.get(rid) ?? new Set<string>();
      const start = dayKeys.indexOf(fromKey < rangeStart ? rangeStart : fromKey);
      const endIdx = dayKeys.indexOf(toExclKey);
      const end = endIdx < 0 ? dayCount : endIdx;
      for (let i = Math.max(0, start); i < end; i++) set.add(dayKeys[i]);
      m.set(rid, set);
    };
    for (const [rid, arr] of byRoom) {
      for (const b of arr) addRange(rid, b.check_in, slotEndExclusive(b));
    }
    for (const [rid, arr] of blocksByRoom) {
      for (const x of arr) addRange(rid, x.start_date, x.end_date);
    }
    return m;
  }, [byRoom, blocksByRoom, dayKeys, rangeStart]);


  // -------- Drag & drop: move a booking to a new room and/or new date --------
  // All move/edit call sites (desktop DnD, mobile dialog, popup, booking page,
  // edit page) MUST go through `updateBookingStay` — single source of truth.
  const qcMove = useQueryClient();
  // Drag-target highlighting: while a chip is being dragged we precompute the
  // set of rooms that are valid destinations for its CURRENT stay dates so cell
  // backgrounds can show green (available) vs red (occupied/blocked).
  const [dragAvail, setDragAvail] = useState<{ bookingId: string; availableRoomIds: Set<string> } | null>(null);

  const moveMutation = useMutation({
    mutationFn: async (opts: {
      bookingId: string;
      oldRoomId?: string | null;
      newRoomId?: string | null;
      newCheckIn: string;
      newCheckOut: string;
      historicalCorrection?: boolean;
    }) => {
      return await updateBookingStay({
        booking_id: opts.bookingId,
        old_room_id: opts.oldRoomId ?? undefined,
        new_room_id: opts.newRoomId ?? undefined,
        new_check_in: opts.newCheckIn,
        new_check_out: opts.newCheckOut,
        historical_correction: opts.historicalCorrection,
        source: "house_view",
        page: "House View",
      });
    },
    onSuccess: async (res) => {
      toast.success("Booking moved");
      // v1.1 UAT-008 — one shared helper drives every post-mutation refresh.
      // Pricing was already recomputed by `updateBookingStay` itself; we
      // just fan out the standard invalidation set so House View pills,
      // popup, stay summary, dues, and edit page all show the new totals
      // immediately without any manual Edit Booking save.
      if (res?.booking_id) {
        const { refreshAfterBookingMutation } = await import("@/lib/booking-pricing-sync");
        await refreshAfterBookingMutation(qcMove, res.booking_id, { skipPricing: true });
      } else {
        qcMove.invalidateQueries({ queryKey: ["bookings"] });
        qcMove.invalidateQueries({ queryKey: ["booking-room-assignments-all"] });
      }
    },

    onError: (e: any) => {
      // Messages from `updateBookingStay` are already business-friendly.
      toast.error(String(e?.message ?? "Could not move booking"));
    },
  });

  const [pendingDrop, setPendingDrop] = useState<{
    bookingId: string;
    guestName: string;
    bookingReference: string;
    status: string;
    roomCategory: string;
    oldRoomId: string | null;
    oldRoomLabel: string;
    newRoomId: string | null;
    newRoomLabel: string;
    oldCheckIn: string;
    oldCheckOut: string;
    newCheckIn: string;
    newCheckOut: string;
    virtual: boolean;
  } | null>(null);

  /** Snap a dragged pill back to its origin when the drop is rejected or invalid. */
  function snapBack(bookingId: string) {
    const el = document.querySelector(`[data-booking-pill="${bookingId}"]`) as HTMLElement | null;
    if (!el) return;
    el.style.transition = "transform 220ms ease";
    el.style.transform = "translate(0,0)";
    window.setTimeout(() => {
      el.style.transition = "";
      el.style.transform = "";
    }, 260);
  }

  function handleDropOnCell(targetRoomId: string, targetDate: string, payload: string) {
    try {
      const parsed = JSON.parse(payload) as {
        bookingId: string; oldRoomId: string | null; checkIn: string; checkOut: string;
        status?: string; virtual?: boolean;
      };
      // Future / Arriving / Upcoming bookings: ignore room change on drop —
      // only the date shift applies. Checked-In may change room but its
      // check-in date is IMMUTABLE, so we suppress the date delta so
      // reception can drop the chip onto any cell of the destination room
      // (including cells later than the current check-in) — e.g. moving a
      // guest BACK into a previously-occupied room on a follow-up date.
      // Virtual (unassigned) chips: date-only; old/new room untouched.
      const status = normalizeMoveStatus(parsed.status);
      const roomChangeAllowed = status === "checked in" && !parsed.virtual;
      const effectiveTargetRoom = roomChangeAllowed ? targetRoomId : (parsed.oldRoomId ?? null);
      const delta = roomChangeAllowed ? 0 : ymdDiffDays(targetDate, parsed.checkIn);
      const newCheckIn = ymdAddDays(parsed.checkIn, delta);
      const newCheckOut = ymdAddDays(parsed.checkOut, delta);
      if ((parsed.oldRoomId ?? null) === effectiveTargetRoom && newCheckIn === parsed.checkIn) return;
      // Pre-flight visual rejection — keep server-side validation as the source of truth.
      if (roomChangeAllowed && dragAvail && dragAvail.bookingId === parsed.bookingId && !dragAvail.availableRoomIds.has(targetRoomId)) {
        toast.error("Cannot move booking. Destination room is already occupied or blocked for the selected dates.");
        snapBack(parsed.bookingId);
        return;
      }
      const bk = (bookings as any[]).find((x) => x.id === parsed.bookingId);
      const oldRoomObj = parsed.oldRoomId ? (rooms as any[]).find((r) => r.id === parsed.oldRoomId) : null;
      const newRoomObj = effectiveTargetRoom ? (rooms as any[]).find((r) => r.id === effectiveTargetRoom) : null;
      setPendingDrop({
        bookingId: parsed.bookingId,
        guestName: String(bk?.guest_name ?? "Guest"),
        bookingReference: String(bk?.booking_reference ?? ""),
        status: String(bk?.status ?? parsed.status ?? ""),
        roomCategory: String(bk?.room_details ?? oldRoomObj?.room_type ?? newRoomObj?.room_type ?? "Room"),
        oldRoomId: parsed.virtual ? null : parsed.oldRoomId,
        oldRoomLabel: parsed.virtual || !oldRoomObj ? "Unassigned" : `Room ${oldRoomObj.room_number}`,
        newRoomId: parsed.virtual ? null : effectiveTargetRoom,
        newRoomLabel: parsed.virtual || !newRoomObj ? "Unassigned" : `Room ${newRoomObj.room_number}`,
        oldCheckIn: parsed.checkIn,
        oldCheckOut: parsed.checkOut,
        newCheckIn,
        newCheckOut,
        virtual: Boolean(parsed.virtual),
      });
    } catch {
      toast.error("Invalid drag payload");
    }
  }

  function getMoveEligibility(b: any, roomId: string) {
    const status = normalizeMoveStatus(b.status);
    if (MOVE_CLOSED_STATUSES.has(status)) {
      return { eligible: false, reason: "Closed bookings cannot be moved" };
    }
    if (!MOVE_ELIGIBLE_STATUSES.has(status)) {
      return { eligible: false, reason: `Status ${b.status || "—"} is not movable` };
    }
    if (b._virtual) {
      // Unassigned booking — no room yet. Allow long-press / drag as a date-only reschedule.
      return { eligible: true, reason: "Long-press to reschedule (no room assigned)" };
    }
    if (!roomId) {
      return { eligible: false, reason: "Missing current room assignment" };
    }
    return { eligible: true, reason: "Long-press to move" };
  }

  // --- Stable chip callbacks (perf): keep memo(BookingChip) effective by not
  // recreating closures on every parent render. Chips pass (b, roomId) up.
  const handleChipSelect = useCallback((b: any) => setSelected(b), []);
  const handleChipLongPress = useCallback((b: any, roomId: string) => {
    emitLongPressDebug({ kind: "dialog-open", id: b.id, reason: `Move dialog for ${b.guest_name || b.id} (${b.status}${b._virtual ? " · unassigned" : ""})` });
    setMoveDialog({
      bookingId: b.id, guestName: b.guest_name,
      oldRoomId: b._virtual ? null : roomId,
      checkIn: b._bookingCheckIn ?? b.check_in,
      checkOut: b._bookingCheckOut ?? b.check_out,
      status: b.status,
      virtual: !!b._virtual,
      propertyId: b.property_id ?? activePropertyId ?? null,
    });
  }, [activePropertyId]);
  const handleChipDragStartAvail = useCallback((b: any, payload: string) => {
    listAvailableRoomsForStay({
      check_in: b.check_in,
      check_out: b.check_out,
      exclude_booking_id: b.id,
      property_id: b.property_id ?? activePropertyId ?? undefined,
    })
      .then((rs: AvailableRoomRow[]) => {
        setDragAvail({ bookingId: b.id, availableRoomIds: new Set(rs.map((x) => x.id)) });
      })
      .catch(() => { /* highlighting is optional */ });
    return payload;
  }, []);
  const handleChipDragEnd = useCallback(() => setDragAvail(null), []);







  // -------- House Overview stats (for selected insightsDate, defaulting to businessDate) --------
  const todayKey = businessDate ?? dateKey(new Date());
  const effectiveInsightsDate = insightsDate ?? todayKey;
  const insightsDateObj = new Date(effectiveInsightsDate + "T00:00:00");
  const insightsDateLabel = isNaN(insightsDateObj.getTime())
    ? effectiveInsightsDate
    : insightsDateObj.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });

  const occupancyByDay = useMemo(
    () => computeDailyOccupancyMap(bookings as any[], itemsByBooking, assignmentsByBooking, rooms as any[], dayKeys),
    [bookings, itemsByBooking, assignmentsByBooking, rooms, dayKeys],
  );
  const occupancyInfoByDay = useMemo(
    () => computeDailyOccupancyInfoMap(bookings as any[], itemsByBooking, rooms as any[], dayKeys),
    [bookings, itemsByBooking, rooms, dayKeys],
  );

  const todayInsights = useMemo(
    () =>
      computeHouseViewInsights({
        targetDate: todayKey,
        bookings: bookings as any[],
        itemsByBooking,
        assignmentsByBooking,
        rooms: rooms as any[],
        blocks: blocks as any[],
        chargesByBooking,
        breakfastByBooking,
        businessDate: businessDate ?? null,
      }),
    [todayKey, bookings, itemsByBooking, assignmentsByBooking, rooms, blocks, chargesByBooking, breakfastByBooking, businessDate],
  );

  const modalInsights = useMemo(
    () =>
      effectiveInsightsDate === todayKey
        ? todayInsights
        : computeHouseViewInsights({
            targetDate: effectiveInsightsDate,
            bookings: bookings as any[],
            itemsByBooking,
            assignmentsByBooking,
            rooms: rooms as any[],
            blocks: blocks as any[],
            chargesByBooking,
            breakfastByBooking,
            businessDate: businessDate ?? null,
          }),
    [effectiveInsightsDate, todayKey, todayInsights, bookings, itemsByBooking, assignmentsByBooking, rooms, blocks, chargesByBooking, breakfastByBooking, businessDate],
  );

  const extraBedsToday = occupancyInfoByDay.get(effectiveInsightsDate)?.extraAdults ?? 0;

  // ---------- Search (shared search service) ----------
  // House View does not implement search semantics — it consumes the shared
  // service (holder, primary occupant, mobile, reference, assigned room,
  // company / group) and uses the result purely for navigation.
  const navigate = useNavigate();
  const normPhone = searchNormDigits;
  const [debouncedQ, setDebouncedQ] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(searchQ.trim()), 200);
    return () => clearTimeout(t);
  }, [searchQ]);
  const { data: searchMatches = [] } = useQuery({
    queryKey: ["booking-search", activePropertyId, debouncedQ],
    queryFn: () => searchBookings(debouncedQ, { propertyId: activePropertyId }),
    enabled: debouncedQ.length >= 2,
    staleTime: 15_000,
  });

  function openBooking(b: { id: string }) {
    setSearchQ("");
    setDebouncedQ("");
    navigate({ to: "/bookings/$id", params: { id: b.id } });
  }

  const todayLabel = (businessDate ? new Date(businessDate + "T00:00:00") : new Date())
    .toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
  const systemLabel = new Date().toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });

  // Single shared search box (same search service + results) used in the
  // desktop control bar and the mobile row — only one is visible per breakpoint.
  const renderSearch = (variant: "desktop" | "mobile") => (
    <div className="relative">
      <input
        type="text"
        aria-label="Search House View bookings"
        value={searchQ}
        onChange={(e) => setSearchQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && searchMatches.length > 0) openBooking(searchMatches[0]);
          if (e.key === "Escape") setSearchQ("");
        }}
        placeholder={variant === "desktop" ? "Search guest, mobile, ref, FabHotels ID, room…" : "Search guest, occupant, mobile, ref, FabHotels ID, room, company…"}
        className="w-full min-w-0 h-9 md:h-10 bg-input/60 border border-border md:border-gold/40 rounded-md pl-8 pr-8 text-sm placeholder:text-muted-foreground/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/50"
      />
      <svg className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"><circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" /></svg>
      {searchQ && (
        <button onClick={() => setSearchQ("")} className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-muted-foreground hover:text-foreground">
          <X className="h-4 w-4" />
        </button>
      )}
      {searchQ.trim() && searchMatches.length > 0 && (
        <div className="absolute left-0 right-0 z-40 mt-1 luxe-card rounded-md max-h-80 overflow-auto shadow-xl">
          {searchMatches.map((m) => (
            <button key={m.id} onClick={() => openBooking(m)}
              className="w-full text-left px-3 py-2 border-b border-border last:border-b-0 hover:bg-gold-soft/20">
              <div className="text-sm font-medium">
                {m.guest_name}{" "}
                <span className="text-[11px] text-muted-foreground">
                  · {m.booking_reference}
                  {m.external_ref ? ` · Ext ${m.external_ref}` : ""}
                </span>
              </div>
              <div className="text-[11px] text-muted-foreground tabular">
                {m.phone ? `+${normPhone(m.phone).replace(/^91/, "91 ")}` : "—"} · {fmtFull(m.check_in)} → {fmtFull(m.check_out)}
                {m.roomNumbers.length > 0 ? ` · Room ${m.roomNumbers.join(", ")}` : ""}
              </div>
              {(m.occupants.length > 0 || m.company) && (
                <div className="text-[10px] text-muted-foreground/80 truncate">
                  {m.company ? `${m.company}` : ""}
                  {m.company && m.occupants.length > 0 ? " · " : ""}
                  {m.occupants.length > 0 ? `Occupants: ${m.occupants.join(", ")}` : ""}
                </div>
              )}
            </button>
          ))}
        </div>
      )}
      {searchQ.trim() && searchMatches.length === 0 && (
        <div className="absolute left-0 right-0 z-40 mt-1 luxe-card rounded-md p-3 text-xs text-muted-foreground">No matching bookings.</div>
      )}
    </div>
  );

  const goToday = () => { const d = businessDate ? new Date(businessDate + "T00:00:00") : new Date(); d.setHours(0,0,0,0); d.setDate(d.getDate() - 1); setAnchor(d); };
  const renderNav = (variant: "desktop" | "mobile") => (
    <div className={cn("flex min-w-0 items-center gap-1.5", variant === "mobile" ? "luxe-card rounded-xl p-1.5 justify-between" : "shrink-0")}>
      <Button variant="outline" size="icon" onClick={() => setAnchor((d) => addDays(d, -1))} aria-label="Previous day" className="h-9 w-8 shrink-0 hover:border-gold/40"><ChevronLeft className="h-4 w-4" /></Button>
      <div className="flex min-w-0 items-center gap-1.5 justify-center">
        <Button variant="outline" onClick={goToday} className="h-9 px-2.5 text-xs hover:border-gold/40">Today</Button>
        <input type="date"
          aria-label="House View date"
          value={dateKey(anchor)}
          onChange={(e) => {
            if (!e.target.value) return;
            const d = new Date(e.target.value + "T00:00:00");
            if (!isNaN(d.getTime())) { d.setHours(0,0,0,0); setAnchor(d); }
          }}
          className="h-9 min-w-0 w-36 bg-input/60 border border-border rounded-md px-2 py-1 text-xs md:text-sm" />
      </div>
      <Button variant="outline" size="icon" onClick={() => setAnchor((d) => addDays(d, 1))} aria-label="Next day" className="h-9 w-8 shrink-0 hover:border-gold/40"><ChevronRight className="h-4 w-4" /></Button>
    </div>
  );

  return (
    <>
      <LongPressDebugOverlay />

      <Topbar title="House View" hideOnMobile subtitle={`${activeProperty?.name ?? "Hotel"} · Business Date: ${todayLabel}${businessDate && businessDate !== dateKey(new Date()) ? ` · System: ${systemLabel}` : ""}`}
        search={false}
        action={
          <Button variant="outline" onClick={() => setAuditOpen(true)}
            className="h-9 px-3 border-gold/40 bg-gold-soft/30 text-xs hover:bg-gold-soft/50 gap-1.5"
            title="Perform Night Audit">
            <ShieldCheck className="h-3.5 w-3.5" /> Night Audit
          </Button>
        } />
      <div className="px-3 md:px-6 pt-1.5 md:pt-3 pb-28 md:pb-6 max-w-[1600px] space-y-1.5 md:space-y-3">

        <NightAuditPendingBanner onOpen={() => setAuditOpen(true)} businessDate={businessDate} />

        {/* Mobile controls retain their existing order with always-visible Night Audit trigger. */}
        <div className="md:hidden grid grid-cols-[auto_auto_minmax(0,1fr)] items-stretch gap-2">
          <Button variant="outline" size="icon"
            onClick={() => setStatsOpen(true)}
            className="shrink-0 h-9 w-9 rounded-md border border-gold/40 bg-gold-soft/30 hover:bg-gold-soft/50 flex items-center justify-center"
            title="House Overview Stats"
            aria-label="House Overview Stats"
          >
            <BarChart3 className="h-4 w-4 text-gold" />
          </Button>
          <Button variant="outline"
            onClick={() => setAuditOpen(true)}
            className="shrink-0 h-9 px-2.5 rounded-md border border-gold/40 bg-gold-soft/30 hover:bg-gold-soft/50 flex items-center justify-center gap-1.5 text-xs font-medium"
            title="Perform Night Audit"
            aria-label="Night Audit"
          >
            <Moon className="h-3.5 w-3.5 text-gold" />
            <span>Night Audit</span>
          </Button>
          <div className="flex-1 min-w-0">{renderSearch("mobile")}</div>
        </div>
        <div className="md:hidden flex items-center gap-1.5">
          <div className="flex-1 min-w-0">{renderNav("mobile")}</div>
          <select
            aria-label="House View day range"
            value={dayCount}
            onChange={(e) => setDayCount(Number(e.target.value))}
            className="h-9 shrink-0 rounded-md border border-border bg-card px-2 text-xs font-medium text-gold focus:outline-none focus:ring-1 focus:ring-gold/50"
          >
            {RANGE_OPTIONS.map((opt) => (
              <option key={opt} value={opt} className="bg-card text-foreground">
                {opt}D
              </option>
            ))}
          </select>
        </div>
        <div className="hidden md:block" data-house-desktop-controls>
          <div className="flex flex-wrap items-center gap-2">
            <div className="shrink-0">{renderNav("desktop")}</div>
            <select
              aria-label="House View day range"
              value={dayCount}
              onChange={(e) => setDayCount(Number(e.target.value))}
              className="h-9 shrink-0 rounded-md border border-border bg-card px-2.5 text-xs font-medium text-gold hover:border-gold/40 focus:outline-none focus:ring-1 focus:ring-gold/50"
            >
              {RANGE_OPTIONS.map((opt) => (
                <option key={opt} value={opt} className="bg-card text-foreground">
                  {opt}D
                </option>
              ))}
            </select>
            <div className="flex-1 min-w-[180px]">{renderSearch("desktop")}</div>
            <Button variant="outline" type="button" onClick={() => setLegendOpen((v) => !v)} aria-expanded={legendOpen} aria-controls="house-view-desktop-legend"
              className="h-9 shrink-0 gap-1 px-2.5 text-xs text-muted-foreground hover:border-gold/40 hover:text-foreground">
              Legend <ChevronDown className={cn("h-3 w-3 transition-transform", legendOpen && "rotate-180")} />
            </Button>
            <Button
              variant="outline"
              size={todayInsights.pendingDues.totalDueToday > 0 ? "sm" : "icon"}
              onClick={() => { setInsightsDate(todayKey); setStatsOpen(true); }}
              title={`House Overview Stats · Due Today ₹${todayInsights.pendingDues.totalDueToday.toLocaleString("en-IN")}`}
              aria-label="House Overview Stats"
              className="h-9 shrink-0 border-gold/40 bg-gold-soft/30 hover:bg-gold-soft/50 gap-1.5"
            >
              <BarChart3 className="h-4 w-4 text-gold" />
              {todayInsights.pendingDues.totalDueToday > 0 && (
                <span className="text-[11px] font-semibold text-amber-300 tabular-nums">
                  Due ₹{todayInsights.pendingDues.totalDueToday.toLocaleString("en-IN")}
                </span>
              )}
            </Button>
          </div>
          {legendOpen && (
            <div id="house-view-desktop-legend" className="border-y border-border py-3 mt-2">
              <div className="font-display text-sm text-foreground mb-2">House View Legend</div>
              <HouseViewLegendContent />
            </div>
          )}
        </div>
        <NightAuditDialog open={auditOpen} onClose={() => setAuditOpen(false)} />
        <Dialog open={legendDialogOpen} onOpenChange={setLegendDialogOpen}>
          <DialogContent className="max-w-xl max-h-[85dvh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>House View Legend</DialogTitle>
              <DialogDescription className="sr-only">Booking statuses and room indicators</DialogDescription>
            </DialogHeader>
            <HouseViewLegendContent />
          </DialogContent>
        </Dialog>


        {/* Grid */}
        {isLoading ? (
          <div className="p-12 flex justify-center"><Loader2 className="h-6 w-6 animate-spin text-gold" /></div>
        ) : (
          <div
            ref={setGridEl}
            className="luxe-card rounded-xl p-0 overflow-auto relative z-0 isolate max-h-[calc(100vh-180px)] md:max-h-[calc(100vh-220px)]"
            data-house-grid
          >
            <table className={cn("border-separate border-spacing-0", !isMobile && dayCount === 7 ? "w-full min-w-0 table-fixed" : "min-w-fit")}>
              <thead>
                <tr>
                  <th
                    className="sticky left-0 top-0 z-[35] bg-card border-b-2 border-r-2 border-border px-2 py-2 text-[10px] uppercase tracking-wider text-muted-foreground text-center shadow-[2px_0_4px_-2px_rgba(0,0,0,0.45)]"
                    style={{ width: ROOM_COL_W, minWidth: ROOM_COL_W, height: DATE_HEADER_H }}
                  >
                    <div className="flex flex-col items-center justify-center gap-0.5">
                      <span>Room</span>
                      <Button variant="ghost"
                        type="button"
                        onClick={(e) => { e.stopPropagation(); setLegendDialogOpen(true); }}
                        className="md:hidden h-8 px-2 gap-1 text-xs normal-case tracking-normal text-muted-foreground hover:text-gold hover:bg-gold-soft/30"
                        title="Show legend"
                        aria-label="Show legend"
                      >
                        Legend <ChevronDown className="h-3 w-3" />
                      </Button>
                    </div>
                  </th>
                  {days.map((d, i) => {
                    const dk = dayKeys[i];
                    const isToday = dk === todayKey;
                    const info = occupancyInfoByDay.get(dk) ?? { pct: occupancyByDay.get(dk) ?? 0, paidConfirmed: 0, totalBooked: 0, extraAdults: 0, breakfastCount: 0, confirmed: 0, total: 0 };
                    const isLast = i === days.length - 1;
                    return (
                      <th key={d.toISOString()}
                        className={cn("sticky top-0 z-[32] border-b-2 border-r-2 border-border px-1.5 py-1 text-[10px] uppercase tracking-wider text-center",
                          isToday ? "house-business-date-header border-gold/60" : "bg-card text-muted-foreground",
                          isLast && "border-r-0")}
                        style={{ minWidth: isMobile ? CELL_W_MOB : desktopCellW, width: isMobile ? CELL_W_MOB : desktopCellW, height: DATE_HEADER_H }}>
                        <div className={cn("text-xs font-semibold tabular-nums leading-tight", isToday ? "text-current" : "text-foreground")}>
                          {d.getDate()} {d.toLocaleDateString("en-IN", { weekday: "short" })}
                        </div>
                        <div className={cn("text-[10px] font-medium tabular-nums leading-none mt-0.5", isToday ? "text-current opacity-90" : "text-muted-foreground")}>
                          {info.pct}% ({info.paidConfirmed ?? info.confirmed}/{info.totalBooked ?? info.total})
                        </div>
                        {((info.extraAdults ?? 0) > 0 || (info.breakfastCount ?? 0) > 0) && (
                          <div className="mt-1 flex flex-wrap items-center justify-center gap-1">
                            {(info.extraAdults ?? 0) > 0 && (
                              <div
                                className="inline-flex items-center gap-0.5 rounded-full bg-amber-500/15 border border-amber-500/30 px-1.5 py-0.5 text-[9px] font-semibold text-amber-700 dark:text-amber-400 leading-none"
                                title={`${info.extraAdults} extra adult(s) requiring extra beds`}
                              >
                                <span className="text-[10px] leading-none">🛏️</span>
                                <span>{info.extraAdults} Extra</span>
                              </div>
                            )}
                            {(info.breakfastCount ?? 0) > 0 && (
                              <div
                                className="inline-flex items-center gap-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-700 dark:text-emerald-400 leading-none"
                                title={`${info.breakfastCount} breakfast(s) promised`}
                              >
                                <UtensilsCrossed className="h-2.5 w-2.5 shrink-0" />
                                <span>{info.breakfastCount}</span>
                              </div>
                            )}
                          </div>
                        )}
                      </th>
                    );
                  })}
                </tr>
              </thead>
              {/* UAT-053 — Room Pending: unassigned arrivals with no free lane
                  (rooms free up through today's checkouts). Display-only; the
                  booking stays operationally unassigned until Reception acts. */}
              {pendingArrivals.length > 0 && (
                <tbody>
                  <tr>
                    <td
                      colSpan={days.length + 1}
                      className="sticky left-0 z-[31] bg-card border-b border-amber-500/40 p-0"
                      style={{ top: DATE_HEADER_H, height: GROUP_HEADER_H }}
                    >
                      <div
                        className="inline-flex h-full items-center gap-2 pl-3 pr-3 py-1.5 text-[11px] uppercase tracking-wider font-semibold text-amber-600 dark:text-amber-400 bg-card"
                        style={{ position: "sticky", left: ROOM_COL_W }}
                      >
                        <BedDouble className="h-3.5 w-3.5" />
                        <span>Room Pending</span>
                        <span className="text-muted-foreground font-normal normal-case tracking-normal">({pendingArrivals.length})</span>
                      </div>
                    </td>
                  </tr>
                  {pendingArrivals.map((p) => {
                    const startCol = p.check_in < rangeStart ? 0 : dayKeys.indexOf(p.check_in);
                    const endIdx = dayKeys.indexOf(slotEndExclusive(p));
                    const endCol = endIdx < 0 ? dayCount : endIdx;
                    const span = Math.max(1, endCol - Math.max(0, startCol));
                    const cellW = isMobile ? CELL_W_MOB : desktopCellW;
                    const turnoverLabel = p.turnoverRooms.length
                      ? `Expected turnover rooms: ${p.turnoverRooms.map((t) => t.room_number ?? "—").join(", ")}`
                      : "No turnover room identified yet";
                    return (
                      <tr key={`pending-${p.key}`}>
                        <td
                          className="sticky left-0 z-[30] bg-card border-b border-r-2 border-border px-2 py-1.5 text-[10px] align-middle text-center text-amber-600 dark:text-amber-400 shadow-[2px_0_4px_-2px_rgba(0,0,0,0.4)]"
                          style={{ width: ROOM_COL_W, minWidth: ROOM_COL_W }}
                        >
                          TBA
                        </td>
                        {days.map((_d, i) => (
                          <td key={i}
                            className={cn("relative border-b border-r border-border/40 align-top h-[44px] p-0",
                              i === days.length - 1 && "border-r-0")}
                            style={{ minWidth: cellW, width: cellW, contain: "style" } as React.CSSProperties}
                          >
                            {i === Math.max(0, startCol) && (
                              <button
                                type="button"
                                onClick={() => handleChipSelect({ ...p.booking, room_id: null, check_in: p.check_in, check_out: p.check_out, _virtual: true, _pending: true })}
                                className="absolute top-0.5 bottom-0.5 rounded-xl border-2 border-dashed border-amber-500/70 bg-amber-500/10 text-foreground px-2.5 text-[11px] text-left flex items-center gap-1 overflow-hidden hover:ring-2 hover:ring-gold/50 transition"
                                style={{ left: 2, width: `calc(${span} * ${cellW}px - 4px)`, zIndex: 20 }}
                                title={`Room Pending · ${p.booking.guest_name ?? "Guest"}${p.room_type ? ` · ${p.room_type}` : ""} · Check-in ${fmtFull(p.check_in)} · ${turnoverLabel}${p.tbaReason ? ` · ${p.tbaReason}` : ""}`}
                              >
                                <BedDouble className="h-3 w-3 shrink-0 opacity-80" />
                                <div className="min-w-0 flex-1 leading-tight">
                                  <div className="truncate font-medium">{p.booking.guest_name ?? "Guest"} *</div>
                                  {p.tbaReason && (
                                    <div className="truncate text-[10px] text-muted-foreground">{p.tbaReason}</div>
                                  )}
                                </div>
                                {p.turnoverRooms.length > 0 && (
                                  <span className="ml-auto shrink-0 text-[10px] opacity-80 tabular-nums">
                                    ⇄ {p.turnoverRooms.slice(0, 3).map((t) => t.room_number ?? "—").join(",")}
                                  </span>
                                )}
                              </button>
                            )}
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                </tbody>
              )}

              {roomGroups.map((group) => {
                  const isCollapsed = collapsedGroups.has(group.key);
                  return (
                    <tbody key={`grp-${group.key}`}>
                      <tr>
                        <td
                          colSpan={days.length + 1}
                          className="sticky left-0 z-[31] bg-card border-b border-gold/30 p-0"
                          style={{ top: DATE_HEADER_H, height: GROUP_HEADER_H }}
                        >
                          <button
                            type="button"
                            onClick={() => toggleGroup(group.key)}
                            className="inline-flex h-full items-center gap-2 pl-3 pr-3 py-1.5 text-[11px] uppercase tracking-wider font-semibold text-gold hover:bg-gold-soft/20 text-left bg-card"
                            style={{ position: "sticky", left: ROOM_COL_W }}
                            aria-expanded={!isCollapsed}
                          >
                            <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", isCollapsed && "-rotate-90")} />
                            <span>{group.label}</span>
                            <span className="text-muted-foreground font-normal normal-case tracking-normal">({group.rooms.length})</span>
                          </button>
                        </td>
                      </tr>
                      {!isCollapsed && group.rooms.map((r: any) => {
                        const coveredSet = coveredDaysByRoom.get(r.id);
                        return (
                          <tr key={r.id} className="group">
                            <td
                              className="sticky left-0 z-[30] bg-card border-b border-r-2 border-border px-2 py-1.5 text-sm align-middle text-center shadow-[2px_0_4px_-2px_rgba(0,0,0,0.4)]"
                              style={{ width: ROOM_COL_W, minWidth: ROOM_COL_W }}
                            >
                              <div className="font-medium tabular-nums">{r.room_number}</div>
                            </td>
                      {/* Per-day cells with relative wrapper so we can position pills absolutely */}
                      {days.map((d, i) => {
                        const dk = dayKeys[i];
                        const isToday = dk === todayKey;
                        // Render pills only in the start cell to span across
                        const bdKey = r.id + "|" + dk;
                        const startingBookings = startingByRoomDay.get(bdKey);
                        // Only groups containing a visible multi-day stay need separate tracks.
                        const stackedGroup = (startingBookings?.length ?? 0) > 1
                          && (startingBookings ?? []).some((b) => slotEndExclusive(b) > dateKey(addDays(d, 1)));
                        const groupTrackCount = (startingBookings?.length ?? 0) > 3 ? 3 : (startingBookings?.length ?? 0);
                        const startingBlocks = blockStartingByRoomDay.get(bdKey);
                        const isCovered = coveredSet ? coveredSet.has(dk) : false;
                        const dragHL = dragAvail
                          ? (dragAvail.availableRoomIds.has(r.id)
                              ? "ring-1 ring-inset ring-emerald-500/60 bg-emerald-500/5"
                              : "ring-1 ring-inset ring-rose-500/50 bg-rose-500/5")
                          : "";
                        return (
                          <td key={i}
                            className={cn(
                              "relative border-b border-r border-border/40 align-top h-[36px] p-0 group/cell",
                              isToday && "house-business-date-cell",
                              !isToday && (i % 2 === 0 ? "bg-secondary/[0.04]" : "bg-secondary/[0.015]"),
                              i === days.length - 1 && "border-r-0",
                              dragHL,
                            )}
                            style={{
                              minWidth: isMobile ? CELL_W_MOB : desktopCellW,
                              width: isMobile ? CELL_W_MOB : desktopCellW,
                              // NOTE: `contain: layout` establishes a new stacking context per
                              // cell, which scopes the chip's z-index to its starting cell —
                              // adjacent cells (later in DOM order) then paint over the chip
                              // portion that visually spans into them, so only the first day
                              // received pointer events. Use `contain: style` only: it preserves
                              // style-scoping perf benefits without creating a stacking context,
                              // so chips remain a single hit-target across their full width.
                              contain: "style",
                            } as React.CSSProperties}

                            onDragOver={(e) => {
                              if (e.dataTransfer.types.includes("application/x-booking-move")) {
                                e.preventDefault();
                                e.dataTransfer.dropEffect = dragAvail && !dragAvail.availableRoomIds.has(r.id) ? "none" : "move";
                              }
                            }}
                            onDrop={(e) => {
                              const payload = e.dataTransfer.getData("application/x-booking-move");
                              if (!payload) return;
                              e.preventDefault();
                              handleDropOnCell(r.id, dk, payload);
                              setDragAvail(null);
                            }}
                          >
                            <div className="relative h-full" style={{ minHeight: stackedGroup ? Math.max(40, groupTrackCount * 32) : 40 }}>
                              {/* Vacant action button — visible when no booking/block covers this day */}
                              {!isCovered && (
                                <button
                                  onClick={() => setVacantAction({ room: r, date: dk })}
                                  className="absolute inset-1 rounded-md border border-dashed border-border opacity-0 group-hover/cell:opacity-100 hover:border-gold/50 hover:bg-gold-soft/20 text-muted-foreground hover:text-gold flex items-center justify-center transition"
                                  title="Vacant — click for actions"
                                  aria-label="Vacant room actions"
                                >
                                  <Plus className="h-3.5 w-3.5" />
                                </button>
                              )}
                              {(() => {
                                const sb = startingBookings ?? [];
                                if (sb.length === 0) return null;
                                const showOverflow = sb.length > 3;
                                const visibleCount = showOverflow ? 2 : sb.length;
                                const slotCount = showOverflow ? 3 : sb.length;
                                const overflowN = sb.length - visibleCount;
                                const isGrouped = sb.length > 1;
                                const cellW = isMobile ? CELL_W_MOB : desktopCellW;
                                const visible = sb.slice(0, visibleCount);
                                return (
                                  <>
                                    {visible.map((b, idx) => {
                                      const startCol = b.check_in < rangeStart ? 0 : dayKeys.indexOf(b.check_in);
                                      const endExclusive = slotEndExclusive(b);
                                      const endIdx = dayKeys.indexOf(endExclusive);
                                      const endCol = endIdx < 0 ? dayCount : endIdx;
                                      const span = Math.max(1, endCol - startCol);
                                      if (span <= 0) return null;
                                      const hasBreakfast = !!breakfastByBooking.get(b.id);
                                      const hasPet = !!petByBooking.get(b.id);
                                      const extraCharges = chargesByBooking.get(b.id) ?? 0;
                                      const balanceDue = (b.status === "Cancelled" || b.status === "No-Show") ? 0 : Math.max(0, Number(b.amount) + extraCharges - Number(b.advance_paid || 0));
                                      const moveEligibility = getMoveEligibility(b, r.id);
                                      const continuesLeft = b.check_in < rangeStart;
                                      const continuesRight = endIdx < 0;
                                      // UAT-036: extend the chip visually into
                                      // the day after its departure when the
                                      // booking has a Late Check-out slot,
                                      // ONLY on the true departure edge (not
                                      // when the chip continues off-screen)
                                      // AND only when this row doesn't have
                                      // multiple bookings sharing the cell
                                      // (grouped rendering would collide).
                                      const lateFractionDays = (!continuesRight && !isGrouped)
                                        ? (lateFractionByBooking.get(b.id) ?? 0)
                                        : 0;
                                      const incomingLateDays = (!continuesLeft && !isGrouped)
                                        ? (outgoingLateByRoomDay.get(`${r.id}|${b.check_in}`) ?? 0)
                                        : 0;
                                      const rawEarlyFraction = earlyFractionByBooking.get(b.id) ?? 0;
                                      const hasPrevNightOccupant = (byRoom.get(r.id) ?? []).some(
                                        (other: any) =>
                                          other !== b &&
                                          other.check_in < b.check_in &&
                                          slotEndExclusive(other) >= b.check_in,
                                      );
                                      const earlyFractionDays =
                                        rawEarlyFraction > 0 &&
                                        !continuesLeft &&
                                        b.check_in > rangeStart &&
                                        !isGrouped &&
                                        incomingLateDays === 0 &&
                                        !hasPrevNightOccupant
                                          ? rawEarlyFraction
                                          : 0;
                                      const mutationCheckIn = b.status === "Checked-In" ? (b._bookingCheckIn ?? b.check_in) : b.check_in;
                                      const mutationCheckOut = b.status === "Checked-In" ? (b._bookingCheckOut ?? b.check_out) : b.check_out;
                                      return (
                                        <BookingChip
                                          key={`${b.id}-${b._slotKey ?? b.check_in}`}
                                          b={b}
                                          roomId={r.id}
                                          span={span}
                                          cellW={cellW}
                                          hasBreakfast={hasBreakfast}
                                          hasPet={hasPet}
                                          sourceBadge={resolveHouseViewBadge(b, { dilipUserIds, shobhanUserIds, foUserIds })}
                                          balanceDue={balanceDue}
                                          moveEligible={moveEligibility.eligible}
                                          moveReason={moveEligibility.reason}
                                          isMobile={isMobile}
                                          highlight={highlightId === b.id}
                                          continuesLeft={continuesLeft}
                                          continuesRight={continuesRight}
                                          origCheckIn={mutationCheckIn}
                                          origCheckOut={mutationCheckOut}
                                          groupSlot={isGrouped ? idx : 0}
                                          groupSlots={isGrouped ? slotCount : 1}
                                          stackedGroup={stackedGroup}
                                          lateFractionDays={lateFractionDays}
                                          earlyFractionDays={earlyFractionDays}
                                          hasEarlyCheckIn={rawEarlyFraction > 0}
                                          incomingLateDays={incomingLateDays}
                                          isHistorical={!!b._historical}
                                          onSelect={handleChipSelect}
                                          onLongPress={handleChipLongPress}
                                          onDragStartAvail={handleChipDragStartAvail}
                                          onDragEnd={handleChipDragEnd}
                                        />
                                      );
                                    })}
                                    {showOverflow && (() => {
                                      const overflowLayout = houseViewGroupLayout(cellW, 1, slotCount - 1, slotCount, stackedGroup);
                                      return (
                                        <button
                                          type="button"
                                          onClick={() => handleChipSelect(sb[visibleCount])}
                                          className="absolute top-0.5 bottom-0.5 rounded-xl border-2 border-opacity-90 px-1 text-[11px] font-medium flex items-center justify-center overflow-hidden bg-secondary/60 text-foreground/80 border-border hover:ring-2 hover:ring-gold/50 transition shadow-[0_1px_1.5px_rgba(0,0,0,0.08)]"
                                          style={{ ...overflowLayout, zIndex: 20 }}
                                          title={`${overflowN} more booking${overflowN > 1 ? "s" : ""} on this day`}
                                        >
                                          +{overflowN}
                                        </button>
                                      );
                                    })()}
                                  </>
                                );
                              })()}


                              {startingBlocks?.map((m: any) => {
                                const startCol = m.start_date < rangeStart ? 0 : dayKeys.indexOf(m.start_date);
                                const outIdx = dayKeys.indexOf(m.end_date);
                                const endCol = outIdx < 0 ? dayCount : outIdx;
                                const span = Math.max(1, endCol - startCol);
                                const cellW = isMobile ? CELL_W_MOB : desktopCellW;
                                return (
                                  <button key={m.id} onClick={() => setSelectedBlock(m)}
                                    className="absolute top-0.5 bottom-0.5 left-0.5 rounded-lg border-2 px-2 text-[11px] text-left flex items-center gap-1 overflow-hidden shadow-sm bg-amber-700 text-white border-amber-900 hover:ring-2 hover:ring-amber-400"
                                    style={{ width: `calc(${span} * ${cellW}px - 4px)`, zIndex: 5 }}
                                    title={`Blocked: ${m.reason || "Maintenance"}`}>
                                    <AlertTriangle className="h-3 w-3 shrink-0" />
                                    <span className="truncate">{m.reason || "Blocked"}</span>
                                  </button>
                                );
                              })}
                            </div>
                          </td>
                        );
                      })}
                            </tr>
                          );
                        })}
                    </tbody>
                  );
                })}
            </table>
          </div>
        )}
      </div>


      {selected && <BookingPopover b={selected} onClose={() => setSelected(null)} rooms={rooms}
        hasBreakfast={!!breakfastByBooking.get(selected.id)} businessDate={todayKey}
        onArrivalUpdated={(iso) => setSelected((prev: any) => (prev && prev.id === selected.id ? { ...prev, expected_arrival_at: iso } : prev))} />}
      {selectedBlock && <BlockPopover m={selectedBlock} onClose={() => setSelectedBlock(null)} rooms={rooms}
        onEdit={() => { setEditBlock(selectedBlock); setSelectedBlock(null); }} />}
      {editBlock && (() => {
        const room = rooms.find((r: any) => r.id === editBlock.room_id);
        return (
          <BlockRoomDialog roomId={editBlock.room_id} roomNumber={room?.room_number ?? ""}
            propertyId={room?.property_id ?? activePropertyId}
            existing={editBlock} onClose={() => setEditBlock(null)} />
        );
      })()}
      {vacantAction && (
        <VacantActionMenu room={vacantAction.room} date={vacantAction.date}
          onBlock={() => {
            // Open BlockRoomDialog with a one-day default starting from the clicked cell
            const next = new Date(vacantAction.date); next.setDate(next.getDate() + 1);
            setEditBlock({
              room_id: vacantAction.room.id,
              start_date: vacantAction.date,
              end_date: toLocalYMD(next),
              reason: "Maintenance",
              active: true,
              blocked_at: new Date().toISOString(),
              id: "", // sentinel — BlockRoomDialog treats falsy id as "new"
            } as any);
            setVacantAction(null);
          }}
          onClose={() => setVacantAction(null)} />
      )}
      {pendingDrop && (
        <MoveBookingConfirmDialog
          pending={pendingDrop}
          submitting={moveMutation.isPending}
          onCancel={() => {
            snapBack(pendingDrop.bookingId);
            setPendingDrop(null);
          }}
          onConfirm={() => {
            const d = pendingDrop;
            moveMutation.mutate(
              {
                bookingId: d.bookingId,
                oldRoomId: d.oldRoomId,
                newRoomId: d.newRoomId,
                newCheckIn: d.newCheckIn,
                newCheckOut: d.newCheckOut,
              },
              {
                onSuccess: () => setPendingDrop(null),
                onError: () => {
                  snapBack(d.bookingId);
                  setPendingDrop(null);
                },
              },
            );
          }}
        />
      )}
      {moveDialog && (
        <MoveBookingDialog
          state={moveDialog}
          minCheckInDate={todayKolkataKey()}
          submitting={moveMutation.isPending}
          onClose={() => setMoveDialog(null)}
          onSubmit={(target) => {
            if (
              target.newRoomId === moveDialog.oldRoomId
              && target.newCheckIn === moveDialog.checkIn
              && target.newCheckOut === moveDialog.checkOut
            ) {
              toast.info("Nothing to change");
              return;
            }
            moveMutation.mutate({
              bookingId: moveDialog.bookingId,
              oldRoomId: moveDialog.oldRoomId,
              newRoomId: target.newRoomId,
              newCheckIn: target.newCheckIn,
              newCheckOut: target.newCheckOut,
              historicalCorrection: target.historicalCorrection,
            }, {
              onSuccess: () => setMoveDialog(null),
            });
          }}
        />
      )}

      {statsOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="House Overview"
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/60 backdrop-blur-sm"
          onClick={() => setStatsOpen(false)}
        >
          <div className="luxe-card rounded-xl w-full max-w-5xl p-4 sm:p-5 space-y-4 max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="font-display text-lg sm:text-xl flex items-center gap-2">
                  <Hotel className="h-5 w-5 text-gold" /> House Overview · {insightsDateLabel}
                </h3>
                <div className="text-[11px] text-muted-foreground mt-0.5">
                  In-House ({modalInsights.occupied}) + Yet to Check In ({modalInsights.reserved}) + Blocked ({modalInsights.blocked}) + Vacant ({modalInsights.trulyVacant}) = {modalInsights.totalRooms} Rooms
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="icon"
                  variant="outline"
                  className="h-7 w-7"
                  aria-label="Insights previous day"
                  onClick={() => setInsightsDate(dateKey(addDays(new Date(effectiveInsightsDate + "T00:00:00"), -1)))}
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 px-2 text-xs"
                  onClick={() => setInsightsDate(todayKey)}
                >
                  Business Date
                </Button>
                <Button
                  type="button"
                  size="icon"
                  variant="outline"
                  className="h-7 w-7"
                  aria-label="Insights next day"
                  onClick={() => setInsightsDate(dateKey(addDays(new Date(effectiveInsightsDate + "T00:00:00"), 1)))}
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </Button>
                <button onClick={() => setStatsOpen(false)} className="p-1 text-muted-foreground hover:text-foreground" aria-label="Close House Overview">
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {effectiveInsightsDate < queryWindow.start || effectiveInsightsDate > queryWindow.end ? (
              <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
                Selected date is outside the currently loaded House View window ({queryWindow.start} to {queryWindow.end}). Navigate the grid to load bookings for this date.
              </div>
            ) : null}

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <Stat label="In-House (Checked-In)" value={modalInsights.occupied} />
              <Stat label="Yet to Check In" value={modalInsights.reserved} />
              <Stat label="Blocked (Maint.)" value={modalInsights.blocked} />
              <Stat label="Truly Vacant" value={modalInsights.trulyVacant} />
              <Stat label="Arrivals" value={`${modalInsights.arrivals.totalRooms} (${modalInsights.arrivals.checkedIn} in / ${modalInsights.arrivals.pending} due)`} />
              <Stat label="Departures" value={`${modalInsights.departures.totalRooms} (${modalInsights.departures.scheduled} due / ${modalInsights.departures.checkedOut} out)`} />
              <Stat label="Committed / In-House %" value={`${modalInsights.committedOccupancyPct}% / ${modalInsights.inHouseOccupancyPct}%`} />
              <Stat label="Extra Beds Today" value={extraBedsToday} />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <MetricCard
                label="Guests In-House (Checked-In)"
                value={`${modalInsights.guestsInHouse.adults}A, ${modalInsights.guestsInHouse.children}C`}
                tone="gold"
                sublabel={[
                  modalInsights.guestsInHouse.roomNumbers.length > 0 ? `Rooms: ${modalInsights.guestsInHouse.roomNumbers.join(", ")}` : null,
                  (modalInsights.guestsInHouse.expectedAdults + modalInsights.guestsInHouse.expectedChildren) > 0
                    ? `Expected (not checked in): ${modalInsights.guestsInHouse.expectedAdults}A, ${modalInsights.guestsInHouse.expectedChildren}C`
                    : null,
                ].filter(Boolean).join(" · ") || undefined}
              />
              <MetricCard
                label="Breakfast Count (Checked-In)"
                value={`${modalInsights.breakfastCount.adults}A, ${modalInsights.breakfastCount.children}C`}
                tone="gold"
                icon={<UtensilsCrossed className="h-3.5 w-3.5" />}
                sublabel={modalInsights.breakfastCount.roomNumbers.length > 0 ? `Rooms: ${modalInsights.breakfastCount.roomNumbers.join(", ")}` : undefined}
              />
            </div>

            {/* Operational Lists: Scheduled for Checkout & Rooms for Housekeeping */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="rounded-lg border border-border bg-background/40 p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wider text-foreground">Scheduled for Checkout</span>
                  <span className="text-xs text-muted-foreground">{modalInsights.scheduledForCheckout.length}</span>
                </div>
                {modalInsights.scheduledForCheckout.length === 0 ? (
                  <p className="text-xs text-muted-foreground italic">No rooms pending checkout on this date.</p>
                ) : (
                  <div className="space-y-1.5 max-h-44 overflow-y-auto">
                    {modalInsights.scheduledForCheckout.map((row, idx) => (
                      <button
                        key={`${row.bookingId}-${row.roomNumber}-${idx}`}
                        type="button"
                        onClick={() => { setStatsOpen(false); navigate({ to: "/bookings/$id", params: { id: row.bookingId } }); }}
                        className="w-full text-left rounded-md border border-border/60 bg-card/60 px-2.5 py-1.5 text-xs hover:border-gold/50 transition flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0 truncate">
                          <span className="font-semibold text-gold">{row.roomNumber === "Unassigned" ? "Unassigned" : `Room ${row.roomNumber}`}</span>
                          {" · "}
                          <span className="text-foreground">{row.guestName}</span>
                          {row.bookingReference && <span className="text-muted-foreground"> ({row.bookingReference})</span>}
                        </div>
                        {row.balanceDue > 0 && (
                          <span className="shrink-0 font-semibold text-amber-400 tabular-nums">
                            Due ₹{Math.round(row.balanceDue).toLocaleString("en-IN")}
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="rounded-lg border border-border bg-background/40 p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wider text-foreground">Rooms for Housekeeping</span>
                  <span className="text-xs text-muted-foreground">{modalInsights.roomsForHousekeeping.length}</span>
                </div>
                {modalInsights.roomsForHousekeeping.length === 0 ? (
                  <p className="text-xs text-muted-foreground italic">No checked-out turnover rooms on this date.</p>
                ) : (
                  <div className="space-y-1.5 max-h-44 overflow-y-auto">
                    {modalInsights.roomsForHousekeeping.map((row) => (
                      <button
                        key={row.roomId}
                        type="button"
                        onClick={() => { setStatsOpen(false); navigate({ to: "/bookings/$id", params: { id: row.bookingId } }); }}
                        className="w-full text-left rounded-md border border-border/60 bg-card/60 px-2.5 py-1.5 text-xs hover:border-gold/50 transition flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0 truncate">
                          <span className="font-semibold text-foreground">Room {row.roomNumber}</span>
                          {" · "}
                          <span className="text-muted-foreground">{row.guestName} ({row.bookingReference})</span>
                        </div>
                        <span className="shrink-0 rounded-full border border-border px-2 py-0.5 text-[10px] capitalize text-muted-foreground">
                          {row.housekeepingStatus}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Pending Dues Breakdown & Extra Mattresses Possibly Needed Today */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 items-start">
              <div className="rounded-lg border border-gold/30 bg-gold-soft/10 p-3 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold uppercase tracking-wider text-gold">Pending Dues to Collect</span>
                  <span className="text-sm font-bold text-foreground tabular-nums">
                    Total: ₹{modalInsights.pendingDues.totalDueToday.toLocaleString("en-IN")}
                  </span>
                </div>
                <div className="grid grid-cols-1 gap-3">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs font-medium">
                      <span>Checkouts Due Today ({modalInsights.pendingDues.checkoutsDueToday.count})</span>
                      <span className="text-amber-400 tabular-nums">
                        ₹{modalInsights.pendingDues.checkoutsDueToday.totalAmount.toLocaleString("en-IN")}
                      </span>
                    </div>
                    {modalInsights.pendingDues.checkoutsDueToday.items.length === 0 ? (
                      <p className="text-[11px] text-muted-foreground italic">None due today.</p>
                    ) : (
                      <div className="space-y-1 max-h-36 overflow-y-auto">
                        {modalInsights.pendingDues.checkoutsDueToday.items.map((d) => (
                          <button
                            key={d.bookingId}
                            type="button"
                            onClick={() => { setStatsOpen(false); navigate({ to: "/bookings/$id", params: { id: d.bookingId } }); }}
                            className="w-full text-left rounded border border-border/60 bg-background/60 px-2.5 py-1.5 text-xs hover:border-gold/50 transition flex items-center justify-between gap-2"
                          >
                            <div className="min-w-0 truncate">
                              <span className="font-medium text-foreground">{d.guestName}</span>
                              <span className="text-muted-foreground"> · {d.roomNumbers.join(", ")} · {d.bookingReference}</span>
                            </div>
                            <span className="shrink-0 font-semibold text-amber-400 tabular-nums">
                              ₹{Math.round(d.balanceDue).toLocaleString("en-IN")}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs font-medium">
                      <span>Continuing In-House ({modalInsights.pendingDues.continuingInHouse.count})</span>
                      <span className="text-amber-400 tabular-nums">
                        ₹{modalInsights.pendingDues.continuingInHouse.totalAmount.toLocaleString("en-IN")}
                      </span>
                    </div>
                    {modalInsights.pendingDues.continuingInHouse.items.length === 0 ? (
                      <p className="text-[11px] text-muted-foreground italic">None pending.</p>
                    ) : (
                      <div className="space-y-1 max-h-36 overflow-y-auto">
                        {modalInsights.pendingDues.continuingInHouse.items.map((d) => (
                          <button
                            key={d.bookingId}
                            type="button"
                            onClick={() => { setStatsOpen(false); navigate({ to: "/bookings/$id", params: { id: d.bookingId } }); }}
                            className="w-full text-left rounded border border-border/60 bg-background/60 px-2.5 py-1.5 text-xs hover:border-gold/50 transition flex items-center justify-between gap-2"
                          >
                            <div className="min-w-0 truncate">
                              <span className="font-medium text-foreground">{d.guestName}</span>
                              <span className="text-muted-foreground"> · {d.roomNumbers.join(", ")} · Out {d.checkOut}</span>
                            </div>
                            <span className="shrink-0 font-semibold text-amber-400 tabular-nums">
                              ₹{Math.round(d.balanceDue).toLocaleString("en-IN")}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                <div className="space-y-1.5 pt-2 border-t border-border/50">
                  <div className="flex items-center justify-between text-xs font-medium">
                    <span>Check-Ins Today ({modalInsights.pendingDues.checkInsDueToday.count})</span>
                    <span className="text-amber-400 tabular-nums">
                      ₹{modalInsights.pendingDues.checkInsDueToday.totalAmount.toLocaleString("en-IN")}
                    </span>
                  </div>
                  {modalInsights.pendingDues.checkInsDueToday.items.length === 0 ? (
                    <p className="text-[11px] text-muted-foreground italic">None due today.</p>
                  ) : (
                    <div className="space-y-1 max-h-36 overflow-y-auto">
                      {modalInsights.pendingDues.checkInsDueToday.items.map((d) => (
                        <button
                          key={d.bookingId}
                          type="button"
                          onClick={() => { setStatsOpen(false); navigate({ to: "/bookings/$id", params: { id: d.bookingId } }); }}
                          className="w-full text-left rounded border border-border/60 bg-background/60 px-2.5 py-1.5 text-xs hover:border-gold/50 transition flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0 truncate">
                            <span className="font-medium text-foreground">{d.guestName}</span>
                            <span className="text-muted-foreground"> · {d.roomNumbers.join(", ")} · {d.bookingReference} · Out {d.checkOut}</span>
                          </div>
                          <span className="shrink-0 font-semibold text-amber-400 tabular-nums">
                            ₹{Math.round(d.balanceDue).toLocaleString("en-IN")}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              <div className="rounded-lg border border-border bg-card/60 p-3 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold uppercase tracking-wider text-gold">
                    Extra Mattresses Possibly Needed Today
                  </span>
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] font-medium text-muted-foreground tabular-nums">
                      Confirmed: {modalInsights.extraMattressesToday.confirmedRooms} · Possible: {modalInsights.extraMattressesToday.possibleRooms}
                    </span>
                    <button
                      type="button"
                      disabled={modalInsights.extraMattressesToday.items.length === 0}
                      aria-label="Copy extra mattresses list"
                      title="Copy WhatsApp list"
                      onClick={async () => {
                        const msg = buildExtraMattressesWhatsAppMessage({
                          dateLabel: insightsDateLabel,
                          propertyName: activeProperty?.name,
                          items: modalInsights.extraMattressesToday.items,
                          totalEstimatedMattresses: modalInsights.extraMattressesToday.totalEstimatedMattresses,
                        });
                        try {
                          await navigator.clipboard.writeText(msg);
                          setCopiedMattresses(true);
                          toast.success("Extra mattresses list copied");
                          setTimeout(() => setCopiedMattresses(false), 2000);
                        } catch {
                          toast.error("Could not copy to clipboard");
                        }
                      }}
                      className="inline-flex h-6 w-6 items-center justify-center rounded border border-border bg-background/60 text-muted-foreground hover:border-gold/50 hover:text-gold disabled:opacity-40 transition"
                    >
                      {copiedMattresses ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                </div>
                {modalInsights.extraMattressesToday.items.length === 0 ? (
                  <p className="text-[11px] text-muted-foreground italic">None needed today.</p>
                ) : (
                  <div className="space-y-1.5 max-h-80 overflow-y-auto">
                    {modalInsights.extraMattressesToday.items.map((m) => (
                      <button
                        key={m.key}
                        type="button"
                        onClick={() => { setStatsOpen(false); navigate({ to: "/bookings/$id", params: { id: m.bookingId } }); }}
                        className="w-full text-left rounded border border-border/60 bg-background/60 px-2.5 py-2 text-xs hover:border-gold/50 transition space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0 truncate">
                            <span className="font-medium text-foreground">{m.guestName}</span>
                            <span className="text-muted-foreground"> · {m.roomNumber} · {m.bookingReference}</span>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <span className={cn(
                              "rounded-full px-2 py-0.5 text-[10px] font-medium border",
                              m.stayState === "in_house"
                                ? "border-border bg-secondary/60 text-foreground"
                                : "border-gold/40 bg-gold-soft text-gold",
                            )}>
                              {m.stayState === "in_house" ? "In-House" : "Arriving"}
                            </span>
                            <span className={cn(
                              "rounded-full px-2 py-0.5 text-[10px] font-medium border",
                              m.kind === "confirmed"
                                ? "border-gold/50 bg-gold-soft text-gold"
                                : "border-border bg-muted/60 text-muted-foreground",
                            )}>
                              {m.kind === "confirmed" ? "Confirmed" : "Possible"}
                            </span>
                          </div>
                        </div>
                        <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                          <span className="truncate">{m.reasonLabel}</span>
                          <span className="shrink-0 font-medium text-foreground tabular-nums">
                            ~{m.estimatedMattresses} {m.estimatedMattresses === 1 ? "mattress" : "mattresses"}
                          </span>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Floating action buttons — two FABs stacked at bottom-right.
          Primary (gold) → Quick Booking (the fast Reception flow).
          Secondary (outline) → Detailed Booking Form (full pricing/inventory editor).
          Visibility toggle is imperative (ref + class) to avoid re-rendering
          the entire House View grid on every scroll tick. */}
      <Link
        ref={fabSecondaryRef as any}
        to="/bookings/new"
        search={{ customerId: undefined, fromQuoteId: undefined } as any}
        title="Detailed Booking"
        aria-label="Detailed Booking"
        className="house-fab fixed z-30 h-10 w-10 md:h-12 md:w-12 rounded-full bg-card border border-gold/40 text-gold shadow-md flex items-center justify-center hover:scale-105 hover:shadow-[0_0_18px_oklch(0.82_0.13_82/0.35)] transition-all duration-200 translate-y-0 opacity-100"
        style={{
          right: "max(0.75rem, env(safe-area-inset-right))",
          bottom: "max(4.25rem, calc(env(safe-area-inset-bottom) + 3.75rem))",
        }}
      >
        <BedDouble className="h-4 w-4 md:h-5 md:w-5" />
      </Link>
      <Link
        ref={fabRef as any}
        to="/bookings/quick"
        title="Quick Booking"
        aria-label="Quick Booking"
        className="house-fab fixed z-30 h-12 w-12 md:h-14 md:w-14 rounded-full gold-gradient text-charcoal shadow-lg flex items-center justify-center hover:scale-105 hover:shadow-[0_0_24px_oklch(0.82_0.13_82/0.45)] transition-all duration-200 translate-y-0 opacity-100"
        style={{
          right: "max(0.75rem, env(safe-area-inset-right))",
          bottom: "max(0.875rem, calc(env(safe-area-inset-bottom) + 0.5rem))",
        }}
      >
        <Plus className="h-5 w-5 md:h-6 md:w-6" />
      </Link>
    </>
  );
}

function Stat({ label, value }: { label: string; value: any }) {
  return <MetricCard label={label} value={value} tone="gold" />;
}
function PaymentPendingIcon({
  onDarkSurface = false,
  title = "Payment Pending",
}: {
  onDarkSurface?: boolean;
  title?: string;
}) {
  return (
    <span
      className={cn(
        "relative inline-flex items-center justify-center shrink-0 h-4 w-4",
        onDarkSurface ? "text-white" : "text-slate-900",
      )}
      aria-label="Payment Pending"
      title={title}
    >
      <Wallet className="h-3.5 w-3.5" strokeWidth={2} />
      <svg
        viewBox="0 0 12 12"
        className="absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 drop-shadow-[0_1px_1px_rgba(0,0,0,0.35)]"
        aria-hidden="true"
      >
        <circle
          cx="6"
          cy="6"
          r="5.2"
          fill="#F59E0B"
          stroke={onDarkSurface ? "#0F172A" : "#FFFFFF"}
          strokeWidth="1.2"
        />
        <path
          d="M6 3.3V6l1.8 1.2"
          fill="none"
          stroke="#0F172A"
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}

function Legend({ cls, label }: { cls: string; label: string }) {
  return <div className="flex items-center gap-1.5"><span className={cn("inline-block h-3 w-6 rounded-full border-2", cls)} />{label}</div>;
}

function HouseViewLegendContent() {
  return <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-x-4 gap-y-2 text-[11px] text-muted-foreground">
    <Legend cls={blockClasses({ status: "Pending" })} label="Pending / Confirmed" />
    <Legend cls={blockClasses({ status: "Advance Paid" })} label="Confirmed & Committed" />
    <Legend cls={blockClasses({ status: "Checked-In" })} label="Checked-In" />
    <Legend cls={blockClasses({ status: "Checked-Out" })} label="Checked-Out / Stay Completed" />
    <Legend cls="bg-amber-700 border-amber-900" label="Blocked / Maintenance" />
    <Legend cls="bg-card border-border border-dashed" label="Unassigned (shown in vacant room)" />
    <div className="flex items-center gap-1.5"><UtensilsCrossed className="h-3 w-3 text-gold" /> Breakfast included</div>
    <div className="flex items-center gap-1.5">
      <PaymentPendingIcon onDarkSurface={false} title="Payment Pending" />
      Payment Pending
    </div>
    <div className="flex items-center gap-1.5"><MessageCircle className="h-3 w-3 text-emerald-600" /> WhatsApp booking</div>
    <div className="flex items-center gap-1.5"><span className="font-semibold text-foreground">*</span> Unassigned / Unconfirmed Booking</div>
    <div className="flex items-center gap-1.5"><span>🐾</span> Pet-Friendly Booking</div>
    <div className="flex items-center gap-1.5"><span className="rounded px-1 py-0 text-[9px] font-bold bg-amber-600 text-white border border-amber-800">FH</span> FabHotels Booking</div>
    <div className="flex items-center gap-1.5"><span className="rounded px-1 py-0 text-[9px] font-bold bg-amber-600 text-white border border-amber-800">H</span> Hotelzify Booking</div>
    <div className="flex items-center gap-1.5"><span className="rounded px-1 py-0 text-[9px] font-bold bg-amber-600 text-white border border-amber-800">D</span> Dileep Booking</div>
    <div className="flex items-center gap-1.5"><span className="rounded px-1 py-0 text-[9px] font-bold bg-amber-600 text-white border border-amber-800">S</span> Shobhan Booking</div>
    <div className="flex items-center gap-1.5"><span className="rounded px-1 py-0 text-[9px] font-bold bg-amber-600 text-white border border-amber-800">W</span> Front Office / Walk-In Booking</div>
    <div className="flex items-center gap-1.5"><span className="rounded px-1 py-0 text-[9px] font-bold bg-slate-800 text-white border border-slate-900/20">3A, 2C</span> Room Guest Count (Adults, Children)</div>
    <div className="flex items-center gap-1.5 text-xs text-muted-foreground sm:col-span-2">
      <span>📊</span>
      <span><strong>Header e.g. 20% (4/23):</strong> Occupancy % (Paid Confirmed Rooms / Total Booked Rooms)</span>
    </div>
  </div>;
}

export function BookingPopover({
  b,
  onClose,
  rooms,
  hasBreakfast,
  businessDate,
  onArrivalUpdated,
}: {
  b: any;
  onClose: () => void;
  rooms: any[];
  hasBreakfast: boolean;
  businessDate?: string;
  onArrivalUpdated?: (iso: string | null) => void;
}) {
  const qc = useQueryClient();
  const { canManage } = useUserRole();
  const opsTimes = useOpsTimeLabels();
  const roomLabel = resolveHouseViewChipRoomLabel(b, rooms);
  const { data: chargesForBooking = [] } = useQuery({
    queryKey: ["booking-charges", b.id],
    queryFn: async () => {
      const { listBookingCharges } = await import("@/lib/booking-charges-api");
      return listBookingCharges(b.id);
    },
  });
  const additionalCharges = (chargesForBooking as any[]).reduce((s, c) => s + Number(c.amount || 0), 0);
  const roomCharges = Number(b.amount) || 0;
  const totalCharges = roomCharges + additionalCharges;
  // UAT-044: signed balance — negative = overpaid (Guest Credit).
  const balance = (b.status === "Cancelled" || b.status === "No-Show") ? 0 : (totalCharges - Number(b.advance_paid || 0));
  const today = businessDate ?? dateKey(new Date());
  // A chip on House View represents ONE physical room. When it is tied to a
  // Booking Item, that room's own lifecycle status drives the popup — a
  // multi-room booking can have room 101 in-house while 102 has departed.
  const chipItemId = ((b as any)._itemId ?? null) as string | null;
  const status = (chipItemId ? ((b as any)._itemStatus ?? b.status) : b.status) as string;

  const [payOpen, setPayOpen] = useState(false);
  const [invoiceOpen, setInvoiceOpen] = useState(false);
  const [arrivalIso, setArrivalIso] = useState<string | null>((b as any).expected_arrival_at ?? null);
  const [editingArrival, setEditingArrival] = useState(false);
  const [arrivalTimeDraft, setArrivalTimeDraft] = useState<string>(() =>
    arrivalIsoToISTTimeInput((b as any).expected_arrival_at),
  );
  const [savingArrival, setSavingArrival] = useState(false);

  useEffect(() => {
    const nextIso = (b as any).expected_arrival_at ?? null;
    setArrivalIso(nextIso);
    setEditingArrival(false);
    setArrivalTimeDraft(arrivalIsoToISTTimeInput(nextIso));
  }, [b?.id, (b as any)?.expected_arrival_at]);

  const saveExpectedArrival = async (nextIso: string | null) => {
    setSavingArrival(true);
    try {
      const previousIso = arrivalIso ?? (b as any).expected_arrival_at ?? null;
      const prevMs = previousIso ? new Date(String(previousIso)).getTime() : NaN;
      const nextMs = nextIso ? new Date(String(nextIso)).getTime() : NaN;
      const changed =
        (Number.isFinite(prevMs) ? prevMs : previousIso) !==
        (Number.isFinite(nextMs) ? nextMs : nextIso);

      const { updateBooking } = await import("@/lib/bookings-api");
      await updateBooking(b.id, { expected_arrival_at: nextIso } as any);
      if (changed) {
        const { logBookingActivity } = await import("@/lib/booking-activities-api");
        const changes = {
          expected_arrival_at: { from: previousIso ?? null, to: nextIso },
        };
        void logBookingActivity({
          booking_id: b.id,
          action: "booking_updated",
          notes: `expected_arrival_at: ${previousIso ?? "—"} → ${nextIso ?? "—"}`,
          metadata: { changes, source: "house_view_popover" },
        }).catch(() => {});
      }
      setArrivalIso(nextIso);
      setArrivalTimeDraft(arrivalIsoToISTTimeInput(nextIso));
      setEditingArrival(false);
      onArrivalUpdated?.(nextIso);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["bookings"] }),
        qc.invalidateQueries({ queryKey: ["booking", b.id] }),
        qc.invalidateQueries({ queryKey: ["booking-activities", b.id] }),
        qc.invalidateQueries({ queryKey: ["house-view"] }),
      ]);
      toast.success(nextIso ? "Expected arrival time updated" : "Expected arrival time cleared");
    } catch (e: any) {
      toast.error(e?.message ?? "Failed to update expected arrival time");
    } finally {
      setSavingArrival(false);
    }
  };
  const [chargeOpen, setChargeOpen] = useState(false);
  const [foodBlocker, setFoodBlocker] = useState<ActiveFoodOrderBlockerItem | null>(null);
  const [overpayRefundAmount, setOverpayRefundAmount] = useState<number | null>(null);
  const skipEarlyConfirmRef = useRef(false);
  const [manualCheckinOpen, setManualCheckinOpen] = useState(false);
  const [priceAdjOpen, setPriceAdjOpen] = useState(false);
  const [resolveDiscrepancyOpen, setResolveDiscrepancyOpen] = useState(false);
  const isFabBooking = isFabHotelsBooking(b);
  const { data: fabHotelRates = [] } = useQuery({
    queryKey: ["fabhotels-rates", b.property_id ?? "default"],
    queryFn: () => getFabHotelsRates(b.property_id),
    enabled: isFabBooking,
  });
  const { data: bookingActivities = [] } = useQuery({
    queryKey: ["booking-activities", b.id],
    queryFn: () => listBookingActivities(b.id),
    enabled: isFabBooking,
  });
  const { data: guestDocs = [] } = useQuery({
    queryKey: ["guest-documents", b.id],
    queryFn: () => listGuestDocuments(b.id),
    enabled: isFabBooking && manualCheckinOpen,
  });
  const issueToken = useServerFn(issueBookingToken);
  const { values: chargeCategories } = useChargeCategories();
  const isCheckedOut = status === "Checked-Out" || status === "Stay Completed";
  const canTransact = status !== "Cancelled" && !isCheckedOut;

  const { data: itemsForBooking = [] } = useQuery({
    queryKey: ["booking-items", b.id],
    queryFn: async () => {
      const { listBookingItems } = await import("@/lib/booking-items-api");
      return listBookingItems(b.id);
    },
  });
  const fabDiscrepancy = useMemo(() => {
    if (!isFabBooking) return null;
    return computeFabHotelsRateDiscrepancy(b, itemsForBooking as any, fabHotelRates, bookingActivities as any);
  }, [isFabBooking, b, itemsForBooking, fabHotelRates, bookingActivities]);
  const { data: assignmentsForBooking = [] } = useQuery({
    queryKey: ["booking-room-assignments", b.id],
    queryFn: async () => {
      const { listAssignments } = await import("@/lib/booking-room-assignments-api");
      return listAssignments(b.id);
    },
  });
  const { data: paymentsForInvoice = [] } = useQuery({
    queryKey: ["booking-payments", b.id],
    queryFn: () => listBookingPayments(b.id),
    enabled: invoiceOpen,
  });

  const refreshRoomState = async () => {

    try {
      const { refreshAfterBookingMutation } = await import("@/lib/booking-pricing-sync");
      await refreshAfterBookingMutation(qc, b.id, { skipPricing: true });
    } catch { /* invalidations below are the safety net */ }
    qc.invalidateQueries({ queryKey: ["bookings"] });
    qc.invalidateQueries({ queryKey: ["booking-items-all"] });
    qc.invalidateQueries({ queryKey: ["booking-room-assignments-all"] });
    qc.invalidateQueries({ queryKey: ["house-view"] });
    qc.invalidateQueries({ queryKey: ["in-house-items"] });
    qc.invalidateQueries({ queryKey: ["night-audit-pending"] });
  };

  const checkIn = useCheckInController({ onCheckedIn: () => onClose() });
  const checkOutMut = useMutation({
    mutationFn: async () => {
      if (skipEarlyConfirmRef.current) {
        skipEarlyConfirmRef.current = false;
      } else {
        const { confirmEarlyCheckout } = await import("@/lib/early-checkout");
        if (!confirmEarlyCheckout(`${b.guest_name} (${b.booking_reference})`, b.check_out, today)) throw new Error("Early check-out cancelled");
      }
      // Room-by-room departure: a chip bound to a Booking Item checks out ONLY
      // that room through the shared per-room engine. The parent booking is
      // derived — it closes only once every applicable room has departed.
      if (chipItemId) {
        const { checkOutBookingItem } = await import("@/lib/booking-item-operations-api");
        const { runCheckoutWithOverride } = await import("@/lib/checkout-validation");
        await runCheckoutWithOverride(b.id, canManage, (o) => checkOutBookingItem(chipItemId, o));
        return;
      }
      const { setBookingStatus } = await import("@/lib/bookings-api");
      const { runCheckoutWithOverride } = await import("@/lib/checkout-validation");
      await runCheckoutWithOverride(b.id, canManage, (o) => setBookingStatus(b.id, "Checked-Out" as any, o));
    },
    onSuccess: async () => {
      toast.success("Checked-out");
      await refreshRoomState();
      onClose();
    },
    onError: (e: any) => {
      if (e?.code === "ACTIVE_FOOD_ORDER_BLOCKER" && e?.foodOrder) {
        setFoodBlocker(e.foodOrder);
        return;
      }
      const overpaid = extractOverpaymentAmount(e);
      if (overpaid && overpaid > 0) {
        setOverpayRefundAmount(overpaid);
        return;
      }
      toast.error(e.message);
    },
  });
  const noShowMut = useMutation({
    mutationFn: async () => {
      const { setBookingStatus } = await import("@/lib/bookings-api");
      await setBookingStatus(b.id, "No-Show" as any);
    },
    onSuccess: async () => {
      toast.success("Marked as No-Show");
      await refreshRoomState();
      onClose();
    },
    onError: (e: any) => toast.error(e.message),
  });

  const handleCheckIn = () => checkIn.start(b.id, chipItemId);


  // Dynamic action button:
  //   Case 1: Balance > 0 (not yet checked-out)  → Add Payment
  //   Case 2: Balance = 0 AND today >= check_in AND not yet in-house  → Check-In
  //   Case 3: status = Checked-In                                     → Check-Out
  //   Case 4: status = Checked-Out / Stay Completed                   → View Booking only
  let primary: { label: string; onClick: () => void; tone?: "gold" | "green" | "blue" } | null = null;
  if (status !== "Checked-Out" && status !== "Stay Completed" && status !== "Cancelled") {
    if (status === "Checked-In" && (balance <= 0 || canManage)) {
      primary = { label: "Check-Out", onClick: () => checkOutMut.mutate(), tone: "blue" };
    } else if (status === "Checked-In" && balance > 0) {
      primary = { label: "Add Payment", onClick: () => setPayOpen(true), tone: "gold" };
    } else if (balance > 0) {
      primary = { label: "Add Payment", onClick: () => setPayOpen(true), tone: "gold" };
    } else if (today >= b.check_in) {
      primary = { label: "Check-In", onClick: handleCheckIn, tone: "green" };
    }
  }

  const toneCls = (t?: string) =>
    t === "green" ? "bg-green-600 text-white hover:bg-green-700" :
    t === "blue" ? "bg-blue-600 text-white hover:bg-blue-700" :
    "gold-gradient text-charcoal";

  const sendWhatsApp = () => {
    if (!b.phone) { toast.error("Customer has no phone number"); return; }
    window.open(bookingWhatsAppLink(b, paymentReminderMessage(b, balance > 0 ? balance : undefined)), "_blank");
  };

  const sharePaymentLink = async () => {
    try {
      // v1.1 UAT-030 — guest-facing URL uses the booking reference.
      await issueToken({ data: { booking_id: b.id } });
      const { getGuestPortalUrl } = await import("@/lib/property-domain");
      const url = getGuestPortalUrl(b.property_id, b.booking_reference);
      const { paymentLinkMessage } = await import("@/lib/booking-messages");
      const text = paymentLinkMessage(b, url);
      try { await navigator.clipboard.writeText(url); toast.success("Payment link copied"); } catch { /* noop */ }
      if (b.phone) window.open(bookingWhatsAppLink(b, text), "_blank");
    } catch (e: any) {
      toast.error(e?.message || "Could not generate payment link");
    }
  };

  return (
    <>
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm" onClick={onClose}>
      <div className="luxe-card rounded-xl w-full max-w-md p-5 space-y-3" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between">
          <div>
            <h3 className="font-display text-xl">{b.guest_name}</h3>
            <div className="text-xs text-muted-foreground font-mono">{b.booking_reference}</div>
          </div>
          <div className="flex items-center gap-1">
            <button onClick={sendWhatsApp} disabled={!b.phone} title="WhatsApp" aria-label="WhatsApp"
              className="p-1.5 rounded-md text-green-600 hover:bg-green-600/10 disabled:opacity-40 disabled:pointer-events-none">
              <MessageCircle className="h-4 w-4" />
            </button>
            <button onClick={sharePaymentLink} disabled={b.status === "Cancelled"} title="Share Guest Portal" aria-label="Share Guest Portal"
              className="p-1.5 rounded-md text-gold hover:bg-gold-soft/40 disabled:opacity-40 disabled:pointer-events-none">
              <Link2 className="h-4 w-4" />
            </button>
            <button onClick={onClose} className="p-1 text-muted-foreground hover:text-foreground"><X className="h-4 w-4" /></button>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2 text-xs">
          <Field label="Room" value={roomLabel} />
          <Field label="Status" value={b.status} />
          <Field label="Check-In" value={`${fmtFull(b.check_in)}, ${opsTimes.checkIn}`} />
          <Field label="Check-Out" value={`${fmtFull(b.check_out)}, ${opsTimes.checkOut}`} />
          <Field label="Guests" value={formatGuestParty(b)} />
          <Field label="Breakfast" value={hasBreakfast ? "Included" : "Not Included"} />
          {(isExpectedArrivalEligible((b as any)._itemStatus ?? b.status)) && (() => {
            const arr = arrivalIso ? smartArrival(arrivalIso) : null;
            const displayVal = arr ? arr.label.replace(/^Arr: /, "") : arrivalIso ? formatShortArrivalTimeIST(arrivalIso) : "-";
            if (editingArrival) {
              return (
                <div className="col-span-2 rounded-md border border-border bg-secondary/30 p-2 space-y-2">
                  <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Expected Arrival</div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <input
                      type="time"
                      aria-label="Expected arrival time input"
                      value={arrivalTimeDraft}
                      onChange={(e) => setArrivalTimeDraft(e.target.value)}
                      disabled={savingArrival}
                      className="rounded border border-border bg-background px-2 py-1 text-xs text-foreground"
                    />
                    <button
                      type="button"
                      disabled={savingArrival || !arrivalTimeDraft}
                      onClick={() => {
                        const iso = buildISTExpectedArrivalIso(String(b.check_in ?? ""), arrivalTimeDraft);
                        if (!iso) {
                          toast.error("Please select a valid arrival time.");
                          return;
                        }
                        void saveExpectedArrival(iso);
                      }}
                      className="rounded bg-gold px-2.5 py-1 text-[11px] font-medium text-charcoal disabled:opacity-50"
                    >
                      {savingArrival ? "Saving…" : "Save"}
                    </button>
                    {arrivalIso && (
                      <button
                        type="button"
                        disabled={savingArrival}
                        onClick={() => void saveExpectedArrival(null)}
                        className="rounded border border-border bg-card px-2 py-1 text-[11px] text-muted-foreground hover:text-foreground disabled:opacity-50"
                      >
                        Clear
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={savingArrival}
                      onClick={() => {
                        setArrivalTimeDraft(arrivalIsoToISTTimeInput(arrivalIso));
                        setEditingArrival(false);
                      }}
                      className="rounded border border-border bg-card px-2 py-1 text-[11px] text-muted-foreground hover:text-foreground disabled:opacity-50"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              );
            }
            return (
              <div>
                <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Expected Arrival</div>
                <div className="flex items-center gap-1.5 text-xs font-medium">
                  <span>{displayVal}</span>
                  <button
                    type="button"
                    aria-label="Edit expected arrival time"
                    title="Edit expected arrival time"
                    onClick={() => {
                      setArrivalTimeDraft(arrivalIsoToISTTimeInput(arrivalIso));
                      setEditingArrival(true);
                    }}
                    className="p-0.5 rounded text-muted-foreground hover:text-gold hover:bg-gold-soft/30"
                  >
                    <Pencil className="h-3 w-3" />
                  </button>
                </div>
              </div>
            );
          })()}
          {(b as any).expected_departure_at && b.status !== "Checked-Out" && b.status !== "Stay Completed" && (
            <Field
              label="Expected Departure"
              value={new Date((b as any).expected_departure_at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}
            />
          )}
          {b.phone && (
            <div>
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Mobile</div>
              <a href={`tel:${b.phone}`} className="text-xs inline-flex items-center gap-1 hover:text-gold">
                <Phone className="h-3 w-3" />{b.phone}
              </a>
            </div>
          )}
        </div>
        {(b as any).special_requests && (
          <div className="rounded-md border border-gold/40 bg-gold-soft/40 px-3 py-2 text-xs">
            <div className="text-[10px] uppercase tracking-wider text-gold mb-1">Special Requests</div>
            <div className="text-foreground whitespace-pre-wrap">{(b as any).special_requests}</div>
          </div>
        )}
        {(b as any).notes && (
          <div className="rounded-md border border-border bg-secondary/40 px-3 py-2 text-xs">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Booking Notes</div>
            <div className="text-foreground whitespace-pre-wrap">{(b as any).notes}</div>
          </div>
        )}
        <div className="rounded-md bg-secondary/40 border border-border px-3 py-2 text-xs space-y-1">
          <div className="flex justify-between items-baseline gap-3"><span className="text-muted-foreground">Room Charges</span><Money value={roomCharges} size="sm" /></div>
          {additionalCharges > 0 && (
            <div className="flex justify-between items-baseline gap-3"><span className="text-muted-foreground">Additional Charges</span><Money value={additionalCharges} size="sm" /></div>
          )}
          <div className="flex justify-between items-baseline gap-3"><span className="text-muted-foreground">Total Charges</span><Money value={totalCharges} size="sm" /></div>
          <div className="flex justify-between items-baseline gap-3"><span className="text-muted-foreground">Advance Paid</span><Money value={Number(b.advance_paid || 0)} size="sm" /></div>
          <div className="flex justify-between items-baseline gap-3 border-t border-border/50 pt-1">
            <span className="font-medium">{balance < 0 ? "Guest Credit" : "Balance Due"}</span>
            <Money value={Math.abs(balance)} size="lg" className={balance < 0 ? "text-success" : "gold-text-gradient"} />
          </div>
        </div>
        {canTransact && (
          <div className="grid grid-cols-2 gap-2 pt-1">
            <button onClick={() => setPayOpen(true)}
              className="inline-flex items-center justify-center gap-1.5 rounded-md border border-gold/40 bg-gold-soft/40 text-gold px-3 py-2 text-xs font-medium hover:bg-gold-soft/70">
              <Plus className="h-3 w-3" /> Add Payment
            </button>
            <button onClick={() => setChargeOpen(true)}
              className="inline-flex items-center justify-center gap-1.5 rounded-md border border-border bg-card px-3 py-2 text-xs font-medium hover:border-gold/40">
              <Plus className="h-3 w-3" /> Add Charge
            </button>
          </div>
        )}
        {fabDiscrepancy &&
          fabDiscrepancy.hasDiscrepancy &&
          !fabDiscrepancy.isResolved &&
          b.status !== "Cancelled" &&
          b.status !== "No-Show" && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs space-y-2">
              <div className="flex items-start gap-2">
                <AlertTriangle className="h-4 w-4 text-amber-500 shrink-0 mt-0.5" />
                <div className="space-y-0.5">
                  <div className="font-semibold text-amber-200">
                    FabHotels Rate Discrepancy ({fabDiscrepancy.occupancyLabel})
                  </div>
                  <div className="text-[11px] text-foreground/90">
                    Booked ₹{fabDiscrepancy.bookedRateInclGst.toLocaleString("en-IN")}/night vs Agreed ₹
                    {fabDiscrepancy.agreedRateInclGst.toLocaleString("en-IN")}/night · Shortfall{" "}
                    <strong className="text-amber-300">
                      ₹{fabDiscrepancy.totalShortfallInclGst.toLocaleString("en-IN")} Incl. GST
                    </strong>
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => setPriceAdjOpen(true)}
                  className="flex-1 inline-flex items-center justify-center gap-1 rounded-md gold-gradient text-charcoal px-2.5 py-1.5 text-[11px] font-semibold hover:opacity-95"
                >
                  <Mail className="h-3 w-3" /> Request Price Adjustment
                </button>
                <button
                  type="button"
                  onClick={() => setResolveDiscrepancyOpen(true)}
                  className="inline-flex items-center justify-center gap-1 rounded-md border border-amber-500/40 bg-background/80 px-2.5 py-1.5 text-[11px] font-medium text-foreground hover:border-amber-400"
                >
                  <CheckCircle2 className="h-3 w-3 text-emerald-500" /> Mark Resolved
                </button>
              </div>
            </div>
          )}
        <div className="flex flex-wrap gap-2 pt-1">
          <Link to="/bookings/$id" params={{ id: b.id }} className="flex-1 text-center rounded-md border border-border bg-card px-3 py-2 text-xs hover:border-gold/40">View Booking</Link>
          {isFabBooking && b.status === "Checked-In" && (
            <button
              type="button"
              onClick={() => setManualCheckinOpen(true)}
              className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-md border border-gold/40 bg-card px-3 py-2 text-xs font-medium text-foreground hover:border-gold hover:bg-gold/5"
            >
              <Mail className="h-3 w-3 text-gold" /> Request Fab check-in
            </button>
          )}
          {isCheckedOut && (
            <button onClick={() => setInvoiceOpen(true)}
              className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-md border border-gold/40 bg-gold-soft text-gold px-3 py-2 text-xs font-medium hover:bg-gold/20">
              <FileText className="h-3 w-3" /> Invoice
            </button>
          )}
          {primary && (
            <button onClick={primary.onClick}
              disabled={checkIn.isWorking || checkOutMut.isPending || noShowMut.isPending}
              className={cn("flex-1 text-center rounded-md px-3 py-2 text-xs font-medium disabled:opacity-60", toneCls(primary.tone))}>
              {(checkIn.isWorking || checkOutMut.isPending) ? "Working…" : primary.label}
            </button>
          )}
          {canTransact && status !== "Checked-In" && today > b.check_out && (
            <Button variant="outline"
              onClick={() => {
                if (!canManage) { toast.error(BOOKING_CANCELLATION_DENIED); return; }
                if (!confirm("Mark this booking as No-Show?")) return;
                noShowMut.mutate();
              }}
              disabled={noShowMut.isPending}
              className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-md border border-destructive/40 bg-destructive/10 text-destructive px-3 py-2 text-xs font-medium hover:bg-destructive/20 disabled:opacity-60">
              {noShowMut.isPending ? "Working…" : "Mark No-Show"}
            </Button>
          )}
        </div>
      </div>
    </div>
    {payOpen && (
      <AddBookingPaymentModal
        bookingId={b.id} customerId={b.customer_id} maxAmount={Math.max(0, balance)}
        onClose={() => setPayOpen(false)}
        onSaved={() => onClose()}
      />
    )}
    {invoiceOpen && (
      <InvoiceDialog booking={b} items={itemsForBooking as any} payments={paymentsForInvoice}
        onClose={() => setInvoiceOpen(false)} />
    )}
    <ChargeFormDialog
      key={chargeOpen ? `open-${(b as any)._itemId ?? "any"}` : "closed"}
      open={chargeOpen}
      onOpenChange={setChargeOpen}
      bookingId={b.id}
      categories={chargeCategories}
      editing={null}
      defaultItemId={(b as any)._itemId ?? null}
    />

    <FoodOrderCheckoutBlockerDialog
      blocker={foodBlocker}
      bookingId={b.id}
      onClose={() => setFoodBlocker(null)}
      onResolved={() => {
        setFoodBlocker(null);
        void refreshRoomState();
        checkOutMut.mutate();
      }}
    />

    <OverpaymentRefundDialog
      open={overpayRefundAmount != null && overpayRefundAmount > 0}
      amount={overpayRefundAmount ?? 0}
      bookingId={b.id}
      customerId={b.customer_id}
      onClose={() => setOverpayRefundAmount(null)}
      onRefundedAndContinue={() => {
        skipEarlyConfirmRef.current = true;
        setTimeout(() => checkOutMut.mutate(), 250);
      }}
    />

    {checkIn.dialogs}
    {isFabBooking && (
      <ManualCheckinRequestDialog
        open={manualCheckinOpen}
        onClose={() => setManualCheckinOpen(false)}
        onOpenManageDocuments={() => {
          setManualCheckinOpen(false);
          toast.info("Open Booking Detail to manage guest documents");
        }}
        booking={b}
        guestDocs={guestDocs}
        activities={bookingActivities}
      />
    )}
    {fabDiscrepancy && (
      <>
        <FabHotelsPriceAdjustmentDialog
          open={priceAdjOpen}
          onClose={() => setPriceAdjOpen(false)}
          booking={b}
          discrepancy={fabDiscrepancy}
          activities={bookingActivities}
        />
        <FabHotelsResolveDiscrepancyDialog
          open={resolveDiscrepancyOpen}
          onClose={() => setResolveDiscrepancyOpen(false)}
          bookingId={b.id}
        />
      </>
    )}
    </>
  );
}

function BlockPopover({ m, onClose, rooms, onEdit }: { m: any; onClose: () => void; rooms: any[]; onEdit: () => void }) {
  const room = rooms.find((r: any) => r.id === m.room_id);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm" onClick={onClose}>
      <div className="luxe-card rounded-xl w-full max-w-sm p-5 space-y-3" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between">
          <h3 className="font-display text-xl flex items-center gap-2"><AlertTriangle className="h-4 w-4 text-amber-600" /> Blocked Room</h3>
          <button onClick={onClose} className="p-1 text-muted-foreground hover:text-foreground"><X className="h-4 w-4" /></button>
        </div>
        <div className="grid grid-cols-2 gap-2 text-xs">
          <Field label="Room" value={room ? `Room ${room.room_number}` : "—"} />
          <Field label="From" value={fmtFull(m.start_date)} />
          <Field label="To" value={fmtFull(m.end_date)} />
        </div>
        <div className="text-sm">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Reason</div>
          <div>{m.reason || "Maintenance"}</div>
        </div>
        {(m.blocked_at || m.unblocked_at) && (
          <div className="rounded-md border border-border bg-secondary/30 p-2 text-[11px] text-muted-foreground space-y-0.5">
            {m.blocked_at && <div>Blocked: {new Date(m.blocked_at).toLocaleString("en-IN")}</div>}
            {m.unblocked_at && <div>Unblocked: {new Date(m.unblocked_at).toLocaleString("en-IN")}</div>}
          </div>
        )}
        <button onClick={onEdit} className="w-full gold-gradient text-charcoal rounded-md px-3 py-2 text-xs font-medium">
          Edit / Unblock
        </button>
      </div>
    </div>
  );
}

function VacantActionMenu({ room, date, onBlock, onClose }: { room: any; date: string; onBlock: () => void; onClose: () => void }) {
  const next = new Date(date); next.setDate(next.getDate() + 1);
  const nextKey = toLocalYMD(next);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm" onClick={onClose}>
      <div className="luxe-card rounded-xl w-full max-w-sm p-5 space-y-3" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between">
          <div>
            <h3 className="font-display text-xl">Vacant · Room {room.room_number}</h3>
            <div className="text-xs text-muted-foreground">{room.room_type} · {fmtFull(date)}</div>
          </div>
          <button onClick={onClose} className="p-1 text-muted-foreground hover:text-foreground"><X className="h-4 w-4" /></button>
        </div>
        <Link
          to="/bookings/new"
          search={{ roomType: room.room_type, checkIn: date, checkOut: nextKey }}
          onClick={onClose}
          className="w-full inline-flex items-center justify-center gap-2 gold-gradient text-charcoal rounded-md px-3 py-2.5 text-sm font-medium"
        >
          <Plus className="h-4 w-4" /> Create Booking
        </Link>
        <button
          onClick={onBlock}
          className="w-full inline-flex items-center justify-center gap-2 rounded-md border border-amber-600/40 bg-amber-600/10 text-amber-800 dark:text-amber-300 px-3 py-2.5 text-sm font-medium hover:bg-amber-600/20"
        >
          <Ban className="h-4 w-4" /> Block Room
        </button>
      </div>
    </div>
  );
}

function Field({ label, value, icon }: { label: string; value: string; icon?: any }) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className="text-xs flex items-center gap-1">{icon}{value}</div>
    </div>
  );
}

export function NightAuditStatusBanner({
  ciN,
  coN,
  bd,
  isOverdue,
  onOpen,
}: {
  ciN: number;
  coN: number;
  bd?: string | null;
  isOverdue: boolean;
  onOpen: () => void;
}) {
  if (!isOverdue) return null;
  const bdLabel = bd
    ? new Date(bd + "T00:00:00").toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })
    : null;
  if (ciN + coN === 0) {
    return (
      <div className="luxe-card rounded-xl p-3 border-emerald-500/40 bg-emerald-500/10 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-emerald-500 text-sm">
          <ShieldCheck className="h-4 w-4 text-gold shrink-0" />
          <span className="font-medium">✓ No pending conflicts · Ready to Perform Night Audit</span>
          {bdLabel && <span className="text-xs text-emerald-500/80">· Business Date: {bdLabel}</span>}
        </div>
        <button
          type="button"
          onClick={onOpen}
          className="rounded-md gold-gradient px-3 py-1.5 text-xs font-medium text-charcoal shrink-0"
        >
          Perform Night Audit
        </button>
      </div>
    );
  }
  return (
    <div className="luxe-card rounded-xl p-3 border-warning/40 bg-warning/10 flex items-center justify-between gap-3">
      <div className="flex items-center gap-2 text-warning text-sm">
        <AlertTriangle className="h-4 w-4" />
        <span className="font-medium">Night Audit Pending</span>
        <span className="text-xs text-warning/80">
          {bdLabel ? `· Business Date: ${bdLabel} ` : ""}· Check-Ins: <b className="tabular-nums">{ciN}</b> · Check-Outs: <b className="tabular-nums">{coN}</b>
        </span>
      </div>
      <button onClick={onOpen}
        className="rounded-md gold-gradient px-3 py-1.5 text-xs font-medium text-charcoal">
        Resolve
      </button>
    </div>
  );
}

function NightAuditPendingBanner({ onOpen, businessDate }: { onOpen: () => void; businessDate?: string }) {
  const { activePropertyId } = useProperty();
  const { data } = useQuery({
    queryKey: ["night-audit-pending", activePropertyId],
    queryFn: async () => {
      const { getPendingForAudit } = await import("@/lib/night-audit-api");
      return getPendingForAudit(undefined, undefined, activePropertyId);
    },
    refetchOnWindowFocus: false,
    staleTime: 60_000,
  });
  const ciN = data?.pendingCheckIns.length ?? 0;
  const coN = data?.pendingCheckOuts.length ?? 0;
  const bd = data?.businessDate ?? businessDate;
  // Audit is only "pending" once the calendar has actually moved past the
  // business date past the 6am grace window. Same-day pending check-ins
  // during regular operating hours must NOT surface as an audit blocker.
  const isOverdue = (() => {
    if (!bd) return false;
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hour12: false,
    }).formatToParts(new Date());
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
    const todayYMD = `${get("year")}-${get("month")}-${get("day")}`;
    const hour = parseInt(get("hour") || "0", 10);
    if (todayYMD <= bd) return false;
    // > 1 day past → definitely overdue regardless of hour.
    const bdDate = new Date(bd + "T00:00:00");
    const nextYMD = new Date(bdDate); nextYMD.setDate(nextYMD.getDate() + 1);
    const nextStr = `${nextYMD.getFullYear()}-${String(nextYMD.getMonth() + 1).padStart(2, "0")}-${String(nextYMD.getDate()).padStart(2, "0")}`;
    if (todayYMD > nextStr) return true;
    return hour >= 6;
  })();
  return <NightAuditStatusBanner ciN={ciN} coN={coN} bd={bd} isOverdue={isOverdue} onOpen={onOpen} />;
}

interface MoveDialogState {
  bookingId: string;
  guestName: string;
  oldRoomId: string | null;
  checkIn: string;
  checkOut: string;
  status: string;
  virtual?: boolean;
  propertyId?: string | null;
}

function MoveBookingDialog({
  state, minCheckInDate, submitting, onClose, onSubmit,
}: {
  state: MoveDialogState;
  minCheckInDate: string;
  submitting: boolean;
  onClose: () => void;
  onSubmit: (v: { newRoomId: string | null; newCheckIn: string; newCheckOut: string; historicalCorrection?: boolean }) => void;
}) {
  const isCheckedIn = state.status === "Checked-In";
  // Only Checked-In bookings (with a real room) can change room. Arriving / Upcoming
  // / Future / Unassigned bookings are date-only moves — Target room is hidden.
  const allowRoomChange = isCheckedIn && !state.virtual && !!state.oldRoomId;
  const [newCheckIn, setNewCheckIn] = useState(state.checkIn);
  const [newCheckOut, setNewCheckOut] = useState(state.checkOut);
  const [newRoomId, setNewRoomId] = useState<string | null>(state.oldRoomId);
  const [isHistoricalCorrection, setIsHistoricalCorrection] = useState(false);

  // Only offer rooms that are actually available for the selected stay window (scoped to property).
  const { data: avail = [], isLoading } = useQuery({
    queryKey: ["available-rooms", state.bookingId, state.propertyId ?? "all", newCheckIn, newCheckOut],
    queryFn: () => listAvailableRoomsForStay({
      check_in: newCheckIn,
      check_out: newCheckOut,
      exclude_booking_id: state.bookingId,
      property_id: state.propertyId ?? undefined,
    }),
    enabled: allowRoomChange && !!newCheckIn && !!newCheckOut && newCheckIn < newCheckOut,
    staleTime: 30_000,
  });

  // Always include the current room as an option, even if conflict-checked queries hide it.
  const options = useMemo(() => {
    const set = new Map<string, { id: string; room_number: string; room_type: string | null }>();
    for (const r of avail) set.set(r.id, { id: r.id, room_number: r.room_number, room_type: r.room_type });
    if (state.oldRoomId && !set.has(state.oldRoomId)) {
      set.set(state.oldRoomId, { id: state.oldRoomId, room_number: "(current)", room_type: null });
    }
    return Array.from(set.values()).sort((a, b) => a.room_number.localeCompare(b.room_number, undefined, { numeric: true }));
  }, [avail, state.oldRoomId]);

  const validDates = newCheckIn && newCheckOut && newCheckIn < newCheckOut;
  const nights = validDates ? ymdDiffDays(newCheckOut, newCheckIn) : 0;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <Move className="h-4 w-4 text-gold" /> {allowRoomChange ? "Move Booking" : "Reschedule Booking"}
          </DialogTitle>
          <DialogDescription className="text-xs">
            {state.guestName} · {nights || "—"} night{nights === 1 ? "" : "s"}
            {isCheckedIn && <span className="ml-2 text-amber-600">(Checked-In — check-in date is locked)</span>}
            {!allowRoomChange && <span className="ml-2 text-muted-foreground">· room assigned at check-in</span>}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2">
            <div>
              <Label className="text-xs">Check-in</Label>
              <Input
                type="date"
                value={newCheckIn}
                min={isCheckedIn ? undefined : minCheckInDate}
                disabled={isCheckedIn}
                onChange={(e) => setNewCheckIn(e.target.value)}
              />
            </div>
            <div>
              <Label className="text-xs">Check-out</Label>
              <Input
                type="date"
                value={newCheckOut}
                min={newCheckIn || minCheckInDate}
                onChange={(e) => setNewCheckOut(e.target.value)}
              />
            </div>
          </div>
          {allowRoomChange && (
            <div>
              <Label className="text-xs">Target room {isLoading && <span className="text-muted-foreground">· loading…</span>}</Label>
              <select
                value={newRoomId ?? ""}
                onChange={(e) => setNewRoomId(e.target.value || null)}
                className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
              >
                {options.map((r) => (
                  <option key={r.id} value={r.id}>
                    Room {r.room_number}{r.room_type ? ` · ${r.room_type}` : ""}{r.id === state.oldRoomId ? " (current)" : ""}
                  </option>
                ))}
              </select>
              <p className="text-[10px] text-muted-foreground mt-1">
                Only available rooms are listed. Occupied and blocked rooms are hidden.
              </p>
              <div className="flex items-center space-x-2 pt-2">
                <Checkbox
                  id="historical-correction"
                  checked={isHistoricalCorrection}
                  onCheckedChange={(v) => setIsHistoricalCorrection(!!v)}
                />
                <Label htmlFor="historical-correction" className="text-xs text-muted-foreground font-normal cursor-pointer">
                  Historical correction (reassign entire stay to new room instead of mid-stay split)
                </Label>
              </div>
            </div>
          )}
        </div>
        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="outline" size="sm" onClick={onClose} disabled={submitting}>Cancel</Button>
          <Button
            size="sm"
            disabled={submitting || !validDates}
            onClick={() => onSubmit({ newRoomId, newCheckIn, newCheckOut, historicalCorrection: isHistoricalCorrection })}
            className="gold-gradient text-charcoal hover:opacity-90"
          >
            {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : "Move"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// =============================================================================
// BookingChip — one chip on the House View grid.
// Extracted so each chip can own a useLongPress hook independently.
// =============================================================================
interface BookingChipProps {
  b: any;
  roomId: string;
  span: number;
  cellW: number;
  hasBreakfast: boolean;
  hasPet: boolean;
  sourceBadge?: HouseViewSourceBadge | null;
  balanceDue: number;
  moveEligible: boolean;
  moveReason: string;
  isMobile: boolean;
  highlight: boolean;
  continuesLeft: boolean;
  continuesRight: boolean;
  origCheckIn: string;
  origCheckOut: string;
  groupSlot?: number;
  groupSlots?: number;
  stackedGroup?: boolean;
  /** UAT-036: fractional next-day extension for Late Check-out visualization (0..0.75). */
  lateFractionDays?: number;
  /** Fractional previous-day extension for Early Check-In reminder visualization (0..0.75). */
  earlyFractionDays?: number;
  hasEarlyCheckIn?: boolean;
  /** UAT-036 follow-up: fractional inset from left when a previous booking in
   *  the same room has a Late Check-out that extends into this chip's start
   *  cell. Prevents visual overlap by pushing the start edge to the right. */
  incomingLateDays?: number;
  /** Phase 1 polish: historical (closed) occupancy segment — render muted. */
  isHistorical?: boolean;
  onSelect: (b: any) => void;
  onLongPress: (b: any, roomId: string) => void;
  onDragStartAvail: (b: any, payload: string) => string;
  onDragEnd: () => void;
}
export const BookingChip = memo(function BookingChip(props: BookingChipProps) {
  const {
    b, roomId, span, cellW, hasBreakfast, hasPet, sourceBadge = null, balanceDue, moveEligible, moveReason,
    isMobile, highlight, continuesLeft, continuesRight, origCheckIn, origCheckOut,
    groupSlot = 0, groupSlots = 1, stackedGroup = false, lateFractionDays = 0, earlyFractionDays = 0, hasEarlyCheckIn = false, incomingLateDays = 0,
    isHistorical = false,
    onSelect, onLongPress, onDragStartAvail, onDragEnd,
  } = props;

  const dragEnabled = moveEligible && !isHistorical;
  // Per-room occupant (multi-room booking): hide it when it just repeats the booker.
  const occupantRaw = String((b as any)._occupantName ?? "").trim();
  const occupantName = occupantRaw && occupantRaw.toLowerCase() !== String(b.guest_name ?? "").trim().toLowerCase()
    ? occupantRaw
    : "";
  const longPress = useLongPress({
    enabled: dragEnabled && isMobile,
    delayMs: LONG_PRESS_DELAY_MS,
    moveTolerancePx: LONG_PRESS_MOVE_TOLERANCE,
    onTrigger: () => onLongPress(b, roomId),
    debugId: b.id,
    disabledReason: moveReason,
  });
  const adults = Number((b as any)._adults ?? b.adults ?? 0);
  const children = Number((b as any)._children ?? b.children ?? 0);
  const partyParts: string[] = [];
  if (adults > 0) partyParts.push(`${adults}A`);
  if (children > 0) partyParts.push(`${children}C`);
  const guestPill = partyParts.join(", ");
  const isWhiteChip = blockClasses(b).includes("bg-white");
  const arrivalEligible = isExpectedArrivalEligible((b as any)._itemStatus ?? b.status);
  const shortArrivalTime = arrivalEligible ? formatShortArrivalTimeIST((b as any).expected_arrival_at) : null;
  // True caps: rounded only on true check-in / check-out edges.
  const radiusClasses = cn(
    continuesLeft ? "rounded-l-none" : "rounded-l-xl",
    continuesRight ? "rounded-r-none" : "rounded-r-xl",
  );
  return (
    <button
      {...longPress.bind()}
      onClick={() => onSelect(b)}
      data-booking-pill={b.id}
      data-move-eligible={dragEnabled ? "true" : "false"}
      data-booking-status={b.status}
      draggable={dragEnabled && !isMobile}
      onDragStart={(e) => {
        if (!dragEnabled || isMobile) { e.preventDefault(); return; }
        const payload = JSON.stringify({
          bookingId: b.id,
          oldRoomId: b._virtual ? null : roomId,
          checkIn: origCheckIn,
          checkOut: origCheckOut,
          status: b.status,
          virtual: !!b._virtual,
        });
        e.dataTransfer.setData("application/x-booking-move", onDragStartAvail(b, payload));
        e.dataTransfer.effectAllowed = "move";
      }}
      onDragEnd={onDragEnd}
      className={cn(
        "absolute top-0.5 bottom-0.5 border-2 border-opacity-90 px-2.5 text-[11px] text-left flex items-center gap-1 overflow-hidden hover:ring-2 hover:ring-gold/50 transition shadow-[0_1px_1.5px_rgba(0,0,0,0.08)]",
        shortArrivalTime !== null && "pt-2",
        radiusClasses,
        blockClasses(b),
        b._virtual && "border-dashed",
        isHistorical && "opacity-50 grayscale saturate-50 border-dashed",
        dragEnabled && !isMobile && "cursor-grab active:cursor-grabbing",
        // NOTE: `touch-none` was previously applied to mobile-movable chips.
        // It blocks native panning, which is the dominant cause of laggy
        // vertical/horizontal scrolling on Android because most fingers land
        // on a chip. `manipulation` lets the browser pan natively while the
        // long-press hook still triggers (it aborts on >14px finger movement,
        // so a scroll gesture cleanly cancels the long-press timer).
        dragEnabled && isMobile && "select-none",
        highlight && "ring-4 ring-gold animate-pulse",
      )}
      style={(() => {
        if (groupSlots > 1) {
          return {
            ...houseViewGroupLayout(cellW, span, groupSlot, groupSlots, stackedGroup, continuesLeft, continuesRight),
            zIndex: highlight ? 25 : 20,
            touchAction: dragEnabled && isMobile ? "manipulation" : undefined,
          } as React.CSSProperties;
        }
        return {
          left: `calc(${continuesLeft ? 0 : 2}px + ${(incomingLateDays || 0) - (earlyFractionDays || 0)} * ${cellW}px)`,
          width: `calc(${(span + (lateFractionDays || 0) + (earlyFractionDays || 0) - (incomingLateDays || 0))} * ${cellW}px - ${continuesLeft ? 0 : 2}px - ${continuesRight ? 0 : 2}px)`,
          zIndex: highlight ? 25 : 20,
          touchAction: dragEnabled && isMobile ? "manipulation" : undefined,
        } as React.CSSProperties;
      })()}

      title={(b._virtual ? "Unassigned · " : "") + `${b.guest_name}${occupantName ? ` · Occupant: ${occupantName}` : ""}${guestPill ? ` · ${guestPill}` : ""} · ${b._itemStatus || b.status}${shortArrivalTime !== null ? ` · Arrival: ${shortArrivalTime}` : ""}${hasEarlyCheckIn ? " · Early Check-In" : ""}${b._turnoverDeparture ? " · Departing (same-day turnover)" : ""}${b._turnoverArrival ? " · Arriving after today's checkout" : ""}${balanceDue > 0 ? ` · Due ₹${balanceDue.toLocaleString("en-IN")}` : ""}${dragEnabled ? (isMobile ? " · Long-press to move" : " · Drag to move room/dates") : ` · ${moveReason}`}`}
    >
      {shortArrivalTime !== null && (
        <span
          data-testid="chip-expected-arrival"
          className={cn(
            "pointer-events-none absolute top-0.5 leading-none text-[9px] font-semibold tracking-tight",
            continuesLeft ? "left-4" : "left-2",
            isWhiteChip ? "text-slate-700" : "text-white/90",
          )}
        >
          {shortArrivalTime}
        </span>
      )}
      {continuesLeft && <span aria-hidden className="shrink-0 opacity-70 -ml-0.5">‹</span>}
      {hasEarlyCheckIn && (
        <span
          className="shrink-0 rounded px-1 py-0 text-[9px] font-bold leading-tight bg-amber-400 text-slate-950 border border-amber-700/40"
          title="Early Check-In scheduled"
        >
          ECI
        </span>
      )}
      {hasBreakfast && <UtensilsCrossed className="h-3 w-3 shrink-0 opacity-90" />}
      {hasPet && <span className="shrink-0" aria-label="Pet">🐾</span>}
      {sourceBadge && (
        <span
          className="shrink-0 rounded px-1 py-0 text-[9px] font-bold leading-tight bg-amber-600 text-white border border-amber-800 shadow-xs"
          title={sourceBadge.title}
          aria-label={sourceBadge.label}
        >
          {sourceBadge.code}
        </span>
      )}
      {guestPill && (
        <span
          className={cn(
            "shrink-0 rounded px-1 py-0 text-[9px] font-bold tracking-tight shadow-xs border",
            isWhiteChip
              ? "bg-slate-800/85 text-white border-slate-900/20"
              : "bg-black/25 text-white border-white/20",
          )}
          title={`${adults} Adults${children > 0 ? `, ${children} Children` : ""} in this room`}
        >
          {guestPill}
        </span>
      )}
      {balanceDue > 0 && (
        <PaymentPendingIcon
          onDarkSurface={!blockClasses(b).includes("bg-white")}
          title={`Payment Pending · Due ₹${balanceDue.toLocaleString("en-IN")}`}
        />
      )}
      {/whatsapp/i.test(`${b.lead_source ?? ""} ${b.source_channel ?? ""} ${b.special_requests ?? ""} ${b.notes ?? ""}`) && <MessageCircle className="h-3 w-3 shrink-0 text-emerald-600" aria-label="WhatsApp booking" />}
      {/* Booker + per-room occupant (multi-room bookings). */}
      <span className="truncate font-medium">
        {b.guest_name}
        {occupantName ? <span className="opacity-80"> + {occupantName}</span> : null}
        {b._virtual ? " *" : ""}
      </span>
      {continuesRight && <span aria-hidden className="ml-auto shrink-0 opacity-70 -mr-0.5">›</span>}

    </button>
  );
});

function formatMoveDateDisplay(ymd: string): string {
  const d = new Date(`${ymd}T00:00:00`);
  if (Number.isNaN(d.getTime())) return ymd;
  return d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
}

function MoveBookingConfirmDialog({
  pending,
  submitting,
  onCancel,
  onConfirm,
}: {
  pending: {
    guestName: string;
    bookingReference: string;
    status: string;
    roomCategory: string;
    oldRoomLabel: string;
    newRoomLabel: string;
    oldCheckIn: string;
    oldCheckOut: string;
    newCheckIn: string;
    newCheckOut: string;
  };
  submitting: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const oldNights = Math.max(1, ymdDiffDays(pending.oldCheckOut, pending.oldCheckIn));
  const newNights = Math.max(1, ymdDiffDays(pending.newCheckOut, pending.newCheckIn));

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
      onClick={() => !submitting && onCancel()}
    >
      <div
        className="luxe-card rounded-xl w-full max-w-md p-5 space-y-4 border border-gold/40"
        onClick={(e) => e.stopPropagation()}
      >
        <div>
          <h3 className="font-display text-lg text-foreground">Confirm Booking Move</h3>
          <p className="text-xs text-muted-foreground mt-0.5">
            {pending.guestName}
            {pending.bookingReference ? ` · ${pending.bookingReference}` : ""}
          </p>
          <div className="mt-1.5 flex flex-wrap gap-1.5 text-[11px]">
            {pending.status && (
              <span className="rounded-full border border-border px-2 py-0.5 text-muted-foreground">
                {pending.status}
              </span>
            )}
            <span className="rounded-full border border-border px-2 py-0.5 text-muted-foreground">
              {pending.roomCategory}
            </span>
          </div>
        </div>

        <div className="space-y-2.5 text-xs">
          <div className="rounded-lg border border-border bg-secondary/30 p-3 space-y-1">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Current Stay</div>
            <div className="font-medium text-foreground">{pending.oldRoomLabel}</div>
            <div className="text-muted-foreground">
              {formatMoveDateDisplay(pending.oldCheckIn)} → {formatMoveDateDisplay(pending.oldCheckOut)} ({oldNights} night{oldNights === 1 ? "" : "s"})
            </div>
          </div>

          <div className="rounded-lg border border-gold/50 bg-gold-soft/15 p-3 space-y-1">
            <div className="text-[10px] uppercase tracking-wider text-gold">New Stay</div>
            <div className="font-medium text-foreground">{pending.newRoomLabel}</div>
            <div className="text-foreground">
              {formatMoveDateDisplay(pending.newCheckIn)} → {formatMoveDateDisplay(pending.newCheckOut)} ({newNights} night{newNights === 1 ? "" : "s"})
            </div>
          </div>
        </div>

        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="outline" size="sm" disabled={submitting} onClick={onCancel}>
            Cancel
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={submitting}
            onClick={onConfirm}
            className="gold-gradient text-charcoal font-medium"
          >
            {submitting && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}
            Confirm Move
          </Button>
        </div>
      </div>
    </div>
  );
}




