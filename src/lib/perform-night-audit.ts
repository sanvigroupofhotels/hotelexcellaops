/**
 * Treebo-style "Perform Night Audit" — one-click advance.
 *
 * - Refuses if Pending Check-ins or Pending Check-outs exist.
 * - Outstanding dues do NOT block the audit (informational only).
 * - Opens (or resumes) a session for the current business date, then
 *   immediately closes it with a snapshot of totals. Business Date advances
 *   by +1 atomically inside `closeSession()`.
 *
 * This is the ONLY caller-facing way to advance Business Date.
 */
import { supabase } from "@/integrations/supabase/client";
import { computeEodCashBookSummary } from "@/lib/cash-report";
import { hasAdministratorAccess, isSuperAdminCaller } from "@/lib/access-policy";
import { getPendingForAudit } from "@/lib/night-audit-api";
import { openOrResumeSession, closeSession, NightAuditPendingError } from "@/lib/night-audit-sessions-api";
import { countOccupiedRoomsOnDate } from "@/lib/room-counts";
import { groupStayItems, groupStayAssignments } from "@/lib/stay-segments";


export interface PerformResult {
  ok: boolean;
  previousBusinessDate?: string;
  newBusinessDate?: string;
  pendingCheckIns?: number;
  pendingCheckOuts?: number;
  reason?: "pending";
}

export async function performNightAuditNow(
  opts: { notes?: string; propertyId?: string; skipContinueServiceTasks?: boolean } = {},
): Promise<PerformResult> {
  const concretePropertyId = opts.propertyId && opts.propertyId !== "all" ? opts.propertyId : "hotel-excella";
  const pending = await getPendingForAudit(undefined, undefined, concretePropertyId);
  if (pending.pendingCheckIns.length > 0 || pending.pendingCheckOuts.length > 0) {
    return {
      ok: false,
      reason: "pending",
      pendingCheckIns: pending.pendingCheckIns.length,
      pendingCheckOuts: pending.pendingCheckOuts.length,
    };
  }
  const bd = pending.businessDate;
  const totals = await snapshotEodTotals(bd, concretePropertyId);
  // Optional operational notes (generator down, room under maintenance, etc.)
  // Persisted into session.totals so they surface in Audit History + EOD Report.
  const notes = (opts.notes ?? "").trim();
  if (notes) (totals as any).notes = notes;
  (totals as any).property_id = concretePropertyId;
  const session = await openOrResumeSession(undefined, concretePropertyId);
  const { newBusinessDate } = await closeSession({
    sessionId: session.id,
    totals,
    propertyId: concretePropertyId,
    skipContinueServiceTasks: opts.skipContinueServiceTasks,
  });
  return { ok: true, previousBusinessDate: bd, newBusinessDate };
}

export function getTodayKolkataYmd(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export function addDaysYmd(ymd: string, delta: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

export function diffDaysYmd(fromYmd: string, toYmd: string): number {
  const [y1, m1, d1] = fromYmd.split("-").map(Number);
  const [y2, m2, d2] = toYmd.split("-").map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000);
}

export function canShowBulkNightAudit(
  businessDate?: string | null,
  todayYmd: string = getTodayKolkataYmd(),
): boolean {
  if (!businessDate) return false;
  return diffDaysYmd(businessDate, todayYmd) >= 2;
}

export interface BulkNightAuditProgress {
  currentDay: number;
  totalDays: number;
  closingDate: string;
}

export interface BulkNightAuditResult {
  ok: boolean;
  propertyId: string;
  startBusinessDate: string;
  targetDate: string;
  finalBusinessDate: string;
  closedDates: string[];
  blockedOnDate?: string;
  pendingCheckIns?: number;
  pendingCheckOuts?: number;
}

export interface BulkNightAuditDeps {
  verifyRole?: () => Promise<{ roles: string[]; email: string | null }>;
  getCurrentBusinessDate?: (propertyId: string) => Promise<string>;
  performSingleDay?: (opts: {
    notes: string;
    propertyId: string;
    skipContinueServiceTasks: boolean;
  }) => Promise<PerformResult>;
  generateContinueTasks?: (businessDate: string, propertyId: string) => Promise<unknown>;
  todayYmd?: string;
}

async function verifyBulkNightAuditCallerRole(): Promise<{ roles: string[]; email: string | null }> {
  const { data: userData, error: userErr } = await supabase.auth.getUser();
  if (userErr || !userData?.user?.id) {
    throw new Error("Unauthorized: Please sign in to run Bulk Night Audit.");
  }
  const { data: roleRows, error: roleErr } = await supabase
    .from("user_roles" as any)
    .select("role")
    .eq("user_id", userData.user.id);
  if (roleErr) throw roleErr;
  const roles = ((roleRows as any[]) ?? []).map((r) => String(r?.role ?? ""));
  return { roles, email: userData.user.email ?? null };
}

/**
 * Sequential day-by-day Bulk Night Audit (Catch-Up) for Admin / Owner / Super Admin.
 * Advances one Business Date at a time through the canonical session close flow,
 * stops cleanly on any pending check-in/check-out blocker, and runs housekeeping
 * continue-service task generation once for the final Business Date reached.
 */
export async function performBulkNightAudit(
  opts: {
    propertyId: string;
    targetDate: string;
    reason: string;
    onProgress?: (progress: BulkNightAuditProgress) => void;
  },
  deps: BulkNightAuditDeps = {},
): Promise<BulkNightAuditResult> {
  const caller = await (deps.verifyRole ?? verifyBulkNightAuditCallerRole)();
  if (!hasAdministratorAccess(caller.roles) && !isSuperAdminCaller(caller.roles, caller.email)) {
    throw new Error("Forbidden: Only Admin, Owner, or Super Admin can run Bulk Night Audit.");
  }

  const propertyId = String(opts.propertyId ?? "").trim();
  if (!propertyId || propertyId === "all") {
    throw new Error("Select a single property before running Bulk Night Audit.");
  }

  const reason = String(opts.reason ?? "").trim();
  if (!reason) {
    throw new Error("A catch-up reason is required.");
  }

  const todayYmd = deps.todayYmd ?? getTodayKolkataYmd();
  const targetDate = String(opts.targetDate ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(targetDate)) {
    throw new Error("Invalid target Business Date.");
  }
  if (targetDate > todayYmd) {
    throw new Error(
      `Target Business Date (${targetDate}) cannot exceed today's calendar date (${todayYmd}).`,
    );
  }

  const readBd =
    deps.getCurrentBusinessDate ??
    (async (pid: string) => {
      const p = await getPendingForAudit(undefined, undefined, pid);
      return p.businessDate;
    });
  const startBusinessDate = await readBd(propertyId);
  if (targetDate <= startBusinessDate) {
    throw new Error(
      `Target Business Date (${targetDate}) must be after the current Business Date (${startBusinessDate}).`,
    );
  }

  const runSingleDay = deps.performSingleDay ?? performNightAuditNow;
  const runHkTasks =
    deps.generateContinueTasks ??
    (async (bd: string, pid: string) => {
      const { generateContinueServiceTasks } = await import("@/lib/hk-generator");
      await generateContinueServiceTasks(bd, pid);
    });

  const totalDays = diffDaysYmd(startBusinessDate, targetDate);
  const closedDates: string[] = [];
  let currentBd = startBusinessDate;
  let finalBusinessDate = startBusinessDate;
  let blockedOnDate: string | undefined;
  let pendingCheckIns: number | undefined;
  let pendingCheckOuts: number | undefined;

  while (currentBd < targetDate) {
    const dayIndex = closedDates.length + 1;
    opts.onProgress?.({
      currentDay: dayIndex,
      totalDays,
      closingDate: currentBd,
    });

    try {
      const res = await runSingleDay({
        notes: reason,
        propertyId,
        skipContinueServiceTasks: true,
      });

      if (!res.ok) {
        blockedOnDate = currentBd;
        pendingCheckIns = res.pendingCheckIns ?? 0;
        pendingCheckOuts = res.pendingCheckOuts ?? 0;
        break;
      }

      const closedBd = res.previousBusinessDate ?? currentBd;
      const nextBd = res.newBusinessDate ?? addDaysYmd(closedBd, 1);
      closedDates.push(closedBd);
      currentBd = nextBd;
      finalBusinessDate = nextBd;
    } catch (err: any) {
      if (err instanceof NightAuditPendingError || err?.name === "NightAuditPendingError") {
        blockedOnDate = err.businessDate ?? currentBd;
        pendingCheckIns = err.pendingCheckIns?.length ?? 0;
        pendingCheckOuts = err.pendingCheckOuts?.length ?? 0;
        break;
      }
      throw err;
    }
  }

  // Generate continue-service tasks once for the final Business Date reached.
  if (closedDates.length > 0) {
    try {
      await runHkTasks(finalBusinessDate, propertyId);
    } catch {
      // Best-effort — do not roll back completed audit closures
    }
  }

  return {
    ok: !blockedOnDate,
    propertyId,
    startBusinessDate,
    targetDate,
    finalBusinessDate,
    closedDates,
    blockedOnDate,
    pendingCheckIns,
    pendingCheckOuts,
  };
}

/** Lightweight snapshot persisted into night_audit_sessions.totals for the EOD report. */
export async function snapshotEodTotals(businessDate: string, propertyId?: string): Promise<Record<string, any>> {
  // Stays active on the business date: check_in <= bd < check_out, status not cancelled/no-show
  const dayStart = `${businessDate}T00:00:00`;
  const dayEnd = `${businessDate}T23:59:59`;

  let staysQ = supabase
    .from("bookings" as any)
    .select("id,amount,advance_paid,status,room_id,check_in,check_out")
    .lte("check_in", businessDate)
    .gt("check_out", businessDate)
    .not("status", "in", "(Cancelled,No-Show,Draft)");
  let roomsQ = supabase.from("rooms" as any).select("id,room_type,active");
  let itemsQ = supabase.from("booking_items" as any).select("booking_id,position,room_type,rooms,check_in,check_out");
  let assignmentsQ = propertyId
    ? supabase
        .from("booking_room_assignments" as any)
        .select("booking_id,room_id,created_at,bookings!inner(property_id)")
        .eq("bookings.property_id", propertyId)
    : supabase.from("booking_room_assignments" as any).select("booking_id,room_id,created_at");
  let paymentsQ = propertyId
    ? supabase
        .from("booking_payments" as any)
        .select("amount,payment_mode,is_refund,occurred_at,bookings!inner(property_id)")
        .eq("bookings.property_id", propertyId)
        .gte("occurred_at", dayStart)
        .lte("occurred_at", dayEnd)
    : supabase
        .from("booking_payments" as any)
        .select("amount,payment_mode,is_refund,occurred_at")
        .gte("occurred_at", dayStart)
        .lte("occurred_at", dayEnd);

  let cashTxQ = supabase
    .from("cash_transactions" as any)
    .select("id,property_id,kind,amount,occurred_at,active")
    .eq("active", true);

  if (propertyId) {
    staysQ = staysQ.eq("property_id", propertyId);
    roomsQ = roomsQ.eq("property_id", propertyId);
    itemsQ = itemsQ.eq("property_id", propertyId);
    cashTxQ = cashTxQ.eq("property_id", propertyId);
  }

  const [{ data: stays }, { data: rooms }, { data: items }, { data: assignments }, { data: payments }, { data: cashTx }] = await Promise.all([
    staysQ,
    roomsQ,
    itemsQ,
    assignmentsQ,
    paymentsQ,
    cashTxQ,
  ]);

  const activeRooms = (rooms ?? []).filter((r: any) => r.active !== false).length;

  // Shared room-count helper — counts every physical room occupied on the
  // business date across multi-room and unassigned-then-assigned stays.
  const itemsByBooking = groupStayItems((items ?? []) as any[]);
  const assignmentsByBooking = groupStayAssignments((assignments ?? []) as any[]);
  const { occupied } = countOccupiedRoomsOnDate(
    (stays ?? []) as any[],
    itemsByBooking,
    assignmentsByBooking,
    (rooms ?? []) as any[],
    businessDate,
  );

  let roomRevenue = 0;
  let pendingDues = 0;
  for (const s of (stays ?? []) as any[]) {
    const amt = Number(s.amount ?? 0);
    const paid = Number(s.advance_paid ?? 0);
    roomRevenue += amt;
    pendingDues += Math.max(0, amt - paid);
  }


  let cashCollected = 0;
  let cardCollected = 0;
  let onlineCollected = 0;
  for (const p of (payments ?? []) as any[]) {
    const sign = p.is_refund ? -1 : 1;
    const amt = sign * Number(p.amount ?? 0);
    const mode = String(p.payment_mode ?? "").toLowerCase();
    if (mode === "cash") cashCollected += amt;
    else if (mode === "card") cardCollected += amt;
    else onlineCollected += amt;
  }
  const totalCollected = cashCollected + cardCollected + onlineCollected;
  const totalRooms = activeRooms || 0;
  const roomsSold = occupied.size;
  const cashBook = computeEodCashBookSummary((cashTx ?? []) as any[], businessDate, propertyId);

  return {
    business_date: businessDate,
    rooms_total: totalRooms,
    rooms_sold: roomsSold,
    rooms_vacant: Math.max(0, totalRooms - roomsSold),
    occupancy_pct: totalRooms > 0 ? Math.round((roomsSold / totalRooms) * 10000) / 100 : 0,
    revenue_room: roomRevenue,
    revenue_total: roomRevenue,
    cash_collected: cashCollected,
    card_collected: cardCollected,
    online_collected: onlineCollected,
    total_collected: totalCollected,
    pending_dues: pendingDues,
    pending_check_ins: 0,
    pending_check_outs: 0,
    opening_balance: cashBook.opening_balance,
    cashbook_collections: cashBook.cashbook_collections,
    cashbook_expenses: cashBook.cashbook_expenses,
    closing_balance: cashBook.closing_balance,
  };
}
