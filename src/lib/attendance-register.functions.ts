import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  daysInMonth,
  formatIsoDate,
  formatMonthKey,
  matchStaffForRegisterRow,
  normalizeExtractedRegisterJson,
  type ExistingAttendanceRecord,
  type ExtractedAttendanceRegister,
  type StaffMatchInput,
  type StaffMatchResult,
} from "@/lib/attendance-register-core";
import { getPayrollMonthLock, type PayrollMonthLockRow } from "@/lib/staff-hr-api";

async function assertAttendanceRegisterAuthorized(
  callerSupabase: any,
  dbAdmin: any,
  userId: string,
  propertyId: string,
): Promise<string> {
  const cleanPropertyId = String(propertyId ?? "").trim();
  if (!cleanPropertyId || cleanPropertyId === "all") {
    throw new Error("Please select a specific hotel property before scanning an attendance register.");
  }

  const [
    { data: roleRows, error: roleErr },
    { data: perms, error: permErr },
    { data: hasAccess, error: accessErr },
  ] = await Promise.all([
    dbAdmin.from("user_roles").select("role").eq("user_id", userId),
    callerSupabase.rpc("my_permissions"),
    callerSupabase.rpc("has_property_access", { p_property_id: cleanPropertyId }),
  ]);

  if (roleErr) throw roleErr;
  if (permErr) throw permErr;
  if (accessErr) throw accessErr;

  const roles = ((roleRows ?? []) as Array<{ role?: string | null }>).map((r) =>
    String(r.role ?? "").trim().toLowerCase(),
  );
  if (!roles.includes("admin") && !roles.includes("owner")) {
    throw new Error("Forbidden: Admin or Owner role required to modify attendance via register scan.");
  }

  const permSet = new Set(
    ((perms ?? []) as any[]).map((p) =>
      typeof p === "string" ? p : String(p?.permission_key ?? p?.key ?? ""),
    ),
  );
  if (!permSet.has("staff.attendance")) {
    throw new Error("Forbidden: staff.attendance permission required.");
  }
  if (!hasAccess) {
    throw new Error("Forbidden: you do not have access to this property.");
  }

  return cleanPropertyId;
}

export interface ScanAttendanceRegisterResponse {
  propertyId: string;
  monthKey: string;
  extraction: ExtractedAttendanceRegister;
  staff: Array<StaffMatchInput & { default_shift_id?: string | null }>;
  matches: StaffMatchResult[];
  existingAttendance: ExistingAttendanceRecord[];
  payrollLock: PayrollMonthLockRow | null;
}

export const scanAttendanceRegister = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        imageData: z
          .string()
          .trim()
          .refine((v) => v.startsWith("data:image/"), "A valid image data URL is required."),
        propertyId: z.string().trim().min(1),
      })
      .parse(input),
  )
  .handler(async ({ data, context }): Promise<ScanAttendanceRegisterResponse> => {
    const dbAdmin = supabaseAdmin as any;
    const cleanPropertyId = await assertAttendanceRegisterAuthorized(
      context.supabase,
      dbAdmin,
      context.userId,
      data.propertyId,
    );

    const gatewayKey = process.env.LOVABLE_API_KEY;
    if (!gatewayKey) {
      throw new Error("LOVABLE_API_KEY not configured");
    }

    const systemPrompt = `You are a high-precision OCR & attendance register parser for Indian hotel staff muster rolls.
Carefully inspect the uploaded photo (which may be rotated 90°, 180°, or 270° — mentally orient it upright before reading).

First, verify whether the image is a staff attendance register / muster roll.
- If it is NOT an attendance register (e.g., selfie, UPI payment receipt, ID card, food bill, random photo), return:
  {"is_valid_register": false, "rejection_reason": "<short reason>"}

If it IS an attendance register, extract the structured data carefully:
1. Header:
   - Detect handwritten Month and Year (e.g. "Dec 2026" -> month: 12, year: 2026).
   - Detect "Name of the Office" if written ("property_hint"), otherwise null. Do NOT guess a hotel name if blank.
   - Report "rotation_degrees" (0, 90, 180, or 270) needed to orient the image upright.
2. Staff rows (read every named row in order):
   - "raw_name": exact name written (keep initials & qualifiers like "M. Laxmi (old)", "V. Laxmi (new)", "Suresh", "Chinna").
   - "designation": role/designation if written, else null.
   - "days": object mapping day numbers ("1".."31") to the mark in that cell:
     - IMPORTANT Indian register convention: "X", tick mark ("✓"), or "P" means "Present" (NOT Absent!).
     - "A" = "Absent"
     - "H" or "HD" = "HalfDay"
     - "L" = "Leave"
     - Empty cell OR continuous horizontal dash / line ("—", "-") = "Blank" (not marked / not yet joined)
     - Overwritten, scribbled, smudged, or ambiguous mark = "Uncertain" (also list that day number in "uncertain_days").
   - "written_total": numeric value from "Actual number of days worked" column if readable (e.g. 31, 15, 13), else null.
   - "remarks": text from Remarks column or extra notes on that row (e.g. "+ OT?"), else null.
   - "confidence": "high" | "medium" | "low".
   - "uncertain_days": array of integer day numbers where the mark was overwritten, unclear, or affected by bleed-through.
3. Ignore bleed-through from reverse pages and list unrelated margin notes (such as salary advances like "Chinna — 30/12/26 1000/-") in "ignored_notes" instead of treating them as attendance marks.

Return ONLY valid JSON (no markdown fences):
{
  "is_valid_register": true,
  "month": 12,
  "year": 2026,
  "property_hint": string | null,
  "rotation_degrees": 0 | 90 | 180 | 270,
  "rows": [
    {
      "raw_name": string,
      "designation": string | null,
      "days": { "1": "Present" | "Absent" | "HalfDay" | "Leave" | "Blank" | "Uncertain" },
      "written_total": number | null,
      "remarks": string | null,
      "confidence": "high" | "medium" | "low",
      "uncertain_days": number[]
    }
  ],
  "ignored_notes": string[]
}`;

    const aiRes = await fetch("https://ai.gateway.lovable.dev/v1/chat/completions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${gatewayKey}`,
      },
      body: JSON.stringify({
        model: "google/gemini-2.5-flash",
        messages: [
          { role: "system", content: systemPrompt },
          {
            role: "user",
            content: [
              {
                type: "text",
                text: "Extract the attendance register table, month/year, day-by-day marks, written totals, uncertain cells, and ignored margin notes. Return JSON only.",
              },
              { type: "image_url", image_url: { url: data.imageData } },
            ],
          },
        ],
        temperature: 0,
      }),
    });

    if (!aiRes.ok) {
      const errText = await aiRes.text();
      throw new Error(`Attendance register scan failed (${aiRes.status}): ${errText.slice(0, 200)}`);
    }

    const aiJson: any = await aiRes.json();
    const rawContent: string = aiJson?.choices?.[0]?.message?.content ?? "";
    const extraction = normalizeExtractedRegisterJson(rawContent);
    const mKey = formatMonthKey(extraction.year, extraction.month);
    const fromDate = formatIsoDate(extraction.year, extraction.month, 1);
    const toDate = formatIsoDate(
      extraction.year,
      extraction.month,
      daysInMonth(extraction.year, extraction.month),
    );

    const { data: staffRows, error: stErr } = await dbAdmin
      .from("staff")
      .select("id, property_id, name, designation, department, default_shift_id")
      .eq("property_id", cleanPropertyId)
      .eq("active", true)
      .order("name");

    if (stErr) throw stErr;

    const scopedStaff = (staffRows ?? []) as Array<
      StaffMatchInput & { default_shift_id?: string | null }
    >;
    const staffIds = scopedStaff.map((s) => s.id);

    const [attResult, payrollLock] = await Promise.all([
      staffIds.length > 0
        ? dbAdmin
            .from("staff_attendance")
            .select("staff_id, date, status, punch_method")
            .in("staff_id", staffIds)
            .gte("date", fromDate)
            .lte("date", toDate)
        : Promise.resolve({ data: [], error: null }),
      getPayrollMonthLock(cleanPropertyId, mKey, dbAdmin),
    ]);

    if (attResult.error) throw attResult.error;

    const matches = extraction.rows.map((row) =>
      matchStaffForRegisterRow(row.rawName, scopedStaff),
    );

    return {
      propertyId: cleanPropertyId,
      monthKey: mKey,
      extraction,
      staff: scopedStaff,
      matches,
      existingAttendance: (attResult.data ?? []) as ExistingAttendanceRecord[],
      payrollLock,
    };
  });

export interface ApplyAttendanceEntryInput {
  staffId: string;
  date: string;
  status: "Present" | "Absent" | "HalfDay" | "Leave";
  matchConfirmed?: boolean;
  matchKind?: "exact" | "fuzzy" | "manual";
}

export interface ApplyAttendanceRegisterResult {
  appliedCount: number;
  skippedCount: number;
  skippedExistingCount: number;
  errors: string[];
}

export async function executeApplyAttendanceRegisterServer(input: {
  callerSupabase: any;
  supabaseAdmin: any;
  userId: string;
  propertyId: string;
  month: string;
  overwriteExisting?: boolean;
  entries: ApplyAttendanceEntryInput[];
}): Promise<ApplyAttendanceRegisterResult> {
  const cleanPropertyId = await assertAttendanceRegisterAuthorized(
    input.callerSupabase,
    input.supabaseAdmin,
    input.userId,
    input.propertyId,
  );
  const overwriteExisting = input.overwriteExisting === true;

  if (!/^\d{4}-\d{2}$/.test(input.month)) {
    throw new Error("Invalid month format (expected YYYY-MM).");
  }

  const lock = await getPayrollMonthLock(cleanPropertyId, input.month, input.supabaseAdmin);
  if (lock?.status === "locked") {
    throw new Error(
      `Payroll month ${input.month} is locked for this property. Unlock it before applying register attendance.`,
    );
  }

  if (input.entries.length === 0) {
    return { appliedCount: 0, skippedCount: 0, skippedExistingCount: 0, errors: [] };
  }

  for (const entry of input.entries) {
    if (entry.matchConfirmed === false) {
      throw new Error(
        `Unconfirmed staff match for ${entry.staffId} cannot be applied without explicit user confirmation.`,
      );
    }
    if (entry.matchKind !== "exact" && entry.matchConfirmed !== true) {
      throw new Error(
        `Explicit match confirmation (matchConfirmed: true) is required for ${entry.staffId}.`,
      );
    }
  }

  const uniqueStaffIds = Array.from(new Set(input.entries.map((e) => e.staffId)));
  const { data: staffRows, error: staffErr } = await input.supabaseAdmin
    .from("staff")
    .select("id, property_id, default_shift_id")
    .eq("property_id", cleanPropertyId)
    .in("id", uniqueStaffIds);

  if (staffErr) throw staffErr;

  const staffMap = new Map<string, { id: string; default_shift_id: string | null }>();
  for (const s of staffRows ?? []) {
    if (s.property_id === cleanPropertyId) {
      staffMap.set(s.id, { id: s.id, default_shift_id: s.default_shift_id ?? null });
    }
  }

  for (const sid of uniqueStaffIds) {
    if (!staffMap.has(sid)) {
      throw new Error(
        `Forbidden: staff member ${sid} does not belong to property ${cleanPropertyId}.`,
      );
    }
  }

  const uniqueDates = Array.from(new Set(input.entries.map((e) => e.date)));
  const { data: existingRows, error: existErr } = await input.supabaseAdmin
    .from("staff_attendance")
    .select("staff_id, date, status, punch_method")
    .in("staff_id", uniqueStaffIds)
    .in("date", uniqueDates);

  if (existErr) throw existErr;

  const existingSet = new Set<string>(
    ((existingRows ?? []) as Array<{ staff_id: string; date: string }>).map(
      (r) => `${r.staff_id}::${r.date}`,
    ),
  );

  const rowsToUpsert: Array<Record<string, unknown>> = [];
  let skippedExistingCount = 0;
  const errors: string[] = [];

  for (const entry of input.entries) {
    if (!entry.date.startsWith(`${input.month}-`)) {
      errors.push(`Date ${entry.date} is outside selected month ${input.month}.`);
      continue;
    }
    const key = `${entry.staffId}::${entry.date}`;
    if (existingSet.has(key) && !overwriteExisting) {
      skippedExistingCount += 1;
      continue;
    }
    const staffInfo = staffMap.get(entry.staffId)!;
    rowsToUpsert.push({
      user_id: input.userId,
      staff_id: entry.staffId,
      date: entry.date,
      status: entry.status,
      shift_id: staffInfo.default_shift_id,
      punch_method: "manual",
      notes: `Register scan ${input.month}`,
    });
  }

  let appliedCount = 0;
  if (rowsToUpsert.length > 0) {
    const { error: upsertErr } = await input.supabaseAdmin
      .from("staff_attendance")
      .upsert(rowsToUpsert, { onConflict: "staff_id,date" });
    if (upsertErr) {
      throw upsertErr;
    }
    appliedCount = rowsToUpsert.length;

    try {
      const { error: activityErr } = await input.supabaseAdmin
        .from("activity_log")
        .insert({
          action: "attendance_register_applied",
          page: "/attendance",
          source: "manual",
          entity_type: "staff_attendance",
          property_key: cleanPropertyId,
          actor_id: input.userId,
          summary: `Applied ${appliedCount} attendance mark(s) from register scan (${input.month}), skipped ${skippedExistingCount} existing`,
          metadata: {
            property_id: cleanPropertyId,
            month: input.month,
            applied_count: appliedCount,
            skipped_existing_count: skippedExistingCount,
            overwrite_existing: overwriteExisting,
          },
        });
      if (activityErr) {
        console.warn("Failed to log attendance_register_applied activity:", activityErr);
      }
    } catch (activityEx) {
      console.warn("Failed to log attendance_register_applied activity:", activityEx);
    }
  }

  return {
    appliedCount,
    skippedCount: skippedExistingCount + errors.length,
    skippedExistingCount,
    errors,
  };
}

export const applyAttendanceRegister = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        propertyId: z.string().trim().min(1),
        month: z.string().regex(/^\d{4}-\d{2}$/),
        overwriteExisting: z.boolean().optional().default(false),
          entries: z
          .array(
            z.object({
              staffId: z.string().uuid(),
              date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
              status: z.enum(["Present", "Absent", "HalfDay", "Leave"]),
              matchConfirmed: z.boolean(),
              matchKind: z.enum(["exact", "fuzzy", "manual"]).optional(),
            }),
          )
          .max(2000),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    return executeApplyAttendanceRegisterServer({
      callerSupabase: context.supabase,
      supabaseAdmin: supabaseAdmin as any,
      userId: context.userId,
      propertyId: data.propertyId,
      month: data.month,
      overwriteExisting: data.overwriteExisting ?? false,
      entries: data.entries,
    });
  });
