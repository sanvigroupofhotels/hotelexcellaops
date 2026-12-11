/**
 * Employee Self-Service (/my-hr) server functions.
 *
 * Strictly verifies `context.userId` against `staff.auth_user_id` so any role
 * (including `housekeeping` and `fo_staff` blocked by migration 0017's
 * frontdesk_data_restriction on `salary_payments`) can view only their own
 * attendance, leave requests, advances, and salary slips.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { monthRange, remainingAdvanceBalance } from "@/lib/staff-hr-api";

export const getMyHrBundle = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z.object({
      month: z.string().regex(/^\d{4}-\d{2}$/),
    }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { userId } = context;
    const range = monthRange(data.month);

    const { data: staffRow, error: staffErr } = await supabaseAdmin
      .from("staff" as any)
      .select("*")
      .eq("auth_user_id", userId)
      .maybeSingle();

    if (staffErr) throw staffErr;
    if (!staffRow) {
      return {
        linked: false as const,
        staff: null,
        property: null,
        shifts: [],
        attendance: [],
        leaveRequests: [],
        advances: [],
        payments: [],
        unrecoveredAdvanceBalance: 0,
      };
    }

    const s = staffRow as any;
    const dbAdmin = supabaseAdmin as any;
    const [
      { data: propRow },
      { data: shifts },
      { data: attendance },
      { data: leaveRequests },
      { data: advances },
      { data: payments },
    ] = await Promise.all([
      dbAdmin.from("properties").select("id, name, legal_name, address, phone, email").eq("id", s.property_id).maybeSingle(),
      dbAdmin.from("staff_shifts").select("*").eq("property_id", s.property_id).eq("active", true).order("start_time"),
      dbAdmin.from("staff_attendance").select("*").eq("staff_id", s.id).gte("date", range.from).lte("date", range.to).order("date"),
      dbAdmin.from("staff_leave_requests").select("*").eq("staff_id", s.id).order("created_at", { ascending: false }).limit(50),
      dbAdmin.from("salary_advances").select("*").eq("staff_id", s.id).order("advance_date", { ascending: false }),
      dbAdmin.from("salary_payments").select("*").eq("staff_id", s.id).order("month", { ascending: false }).limit(24),
    ]);

    const advList = (advances ?? []) as any[];
    const unrecoveredAdvanceBalance = advList.reduce((sum, a) => sum + remainingAdvanceBalance(a), 0);

    return {
      linked: true as const,
      staff: s,
      property: (propRow ?? null) as {
        id: string;
        name: string;
        legal_name?: string | null;
        address?: string | null;
        phone?: string | null;
        email?: string | null;
      } | null,
      shifts: (shifts ?? []) as any[],
      attendance: (attendance ?? []) as any[],
      leaveRequests: (leaveRequests ?? []) as any[],
      advances: advList,
      payments: (payments ?? []) as any[],
      unrecoveredAdvanceBalance,
    };
  });

export const submitMyLeaveRequest = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z.object({
      leave_type: z.enum(["CL", "SL", "EL", "LWP"]),
      from_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      to_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      reason: z.string().max(500).optional().nullable(),
    }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { userId } = context;
    if (data.to_date < data.from_date) {
      throw new Error("End date must be on or after start date");
    }

    const { data: staffRow, error: staffErr } = await supabaseAdmin
      .from("staff" as any)
      .select("id, property_id, active")
      .eq("auth_user_id", userId)
      .maybeSingle();

    if (staffErr) throw staffErr;
    if (!staffRow) throw new Error("Your login is not linked to a staff profile yet. Ask your Admin.");
    const s = staffRow as any;

    const fromDt = new Date(`${data.from_date}T00:00:00Z`);
    const toDt = new Date(`${data.to_date}T00:00:00Z`);
    const days_count = Math.max(1, Math.round((toDt.getTime() - fromDt.getTime()) / 86400000) + 1);

    const { data: created, error } = await supabaseAdmin
      .from("staff_leave_requests" as any)
      .insert({
        property_id: s.property_id,
        staff_id: s.id,
        leave_type: data.leave_type,
        from_date: data.from_date,
        to_date: data.to_date,
        days_count,
        reason: data.reason?.trim() || null,
        status: "Pending",
        requested_by: userId,
      } as any)
      .select()
      .single();

    if (error) throw error;
    return created as any;
  });

export const cancelMyLeaveRequest = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => z.object({ id: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { userId } = context;
    const { data: staffRow } = await supabaseAdmin
      .from("staff" as any)
      .select("id")
      .eq("auth_user_id", userId)
      .maybeSingle();
    if (!staffRow) throw new Error("Not linked to a staff profile");

    const { error } = await supabaseAdmin
      .from("staff_leave_requests" as any)
      .update({ status: "Cancelled" } as any)
      .eq("id", data.id)
      .eq("staff_id", (staffRow as any).id)
      .eq("status", "Pending");
    if (error) throw error;
  });
