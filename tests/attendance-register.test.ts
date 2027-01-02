import { describe, expect, it, vi } from "vitest";
import {
  buildRegisterApplyDiff,
  countRowPresentEquivalent,
  hasWrittenTotalMismatch,
  matchStaffForRegisterRow,
  normalizeExtractedRegisterJson,
  normalizeRegisterMark,
} from "@/lib/attendance-register-core";
import { executeApplyAttendanceRegisterServer } from "@/lib/attendance-register.functions";

describe("Attendance Register Core & Server Apply", () => {
  it("maps X to Present, dash/blank to Blank, and overwritten marks to Uncertain", () => {
    expect(normalizeRegisterMark("X")).toBe("Present");
    expect(normalizeRegisterMark("x")).toBe("Present");
    expect(normalizeRegisterMark("✓")).toBe("Present");
    expect(normalizeRegisterMark("P")).toBe("Present");
    expect(normalizeRegisterMark("—")).toBe("Blank");
    expect(normalizeRegisterMark("-")).toBe("Blank");
    expect(normalizeRegisterMark("")).toBe("Blank");
    expect(normalizeRegisterMark(null)).toBe("Blank");
    expect(normalizeRegisterMark("?")).toBe("Uncertain");
    expect(normalizeRegisterMark("overwritten")).toBe("Uncertain");
    expect(normalizeRegisterMark("HD")).toBe("HalfDay");
    expect(normalizeRegisterMark("L")).toBe("Leave");
    expect(normalizeRegisterMark("WO")).toBe("Blank");
    expect(normalizeRegisterMark("WEEKOFF")).toBe("Blank");
  });

  it("rejects non-register images and normalizes valid register JSON", () => {
    expect(() =>
      normalizeExtractedRegisterJson(
        JSON.stringify({
          is_valid_register: false,
          rejection_reason: "Image is a UPI payment screenshot, not an attendance register.",
        }),
      ),
    ).toThrow(/UPI payment screenshot/);

    const valid = normalizeExtractedRegisterJson(
      `\`\`\`json
      {
        "is_valid_register": true,
        "month": 12,
        "year": 2026,
        "rotation_degrees": 90,
        "rows": [
          {
            "raw_name": "Suresh",
            "days": { "1": "—", "16": "X", "17": "X", "20": "overwritten", "35": "X" },
            "written_total": 15,
            "uncertain_days": [20],
            "confidence": "medium"
          }
        ],
        "ignored_notes": ["Chinna — 30/12/26 1000/-"]
      }
      \`\`\``,
    );

    expect(valid.month).toBe(12);
    expect(valid.year).toBe(2026);
    expect(valid.rotationDegrees).toBe(90);
    expect(valid.rows[0].days[1]).toBe("Blank");
    expect(valid.rows[0].days[16]).toBe("Present");
    expect(valid.rows[0].days[20]).toBe("Uncertain");
    expect(valid.rows[0].days[35]).toBeUndefined();
    expect(valid.ignoredNotes).toEqual(["Chinna — 30/12/26 1000/-"]);
  });

  it("flags discrepancy when counted Present days do not match writtenTotal", () => {
    const days: Record<number, any> = {};
    for (let d = 1; d <= 16; d++) days[d] = "Present";
    days[17] = "Blank";
    expect(countRowPresentEquivalent(days)).toBe(16);
    expect(hasWrittenTotalMismatch(days, 15)).toBe(true);
    expect(hasWrittenTotalMismatch(days, 16)).toBe(false);
    expect(hasWrittenTotalMismatch(days, null)).toBe(false);
  });

  it("performs property-scoped fuzzy matching and flags ambiguous duplicate names", () => {
    const excellaStaff = [
      { id: "st-1", name: "M. Laxmi (old)", property_id: "hotel-excella" },
      { id: "st-2", name: "V. Laxmi (new)", property_id: "hotel-excella" },
      { id: "st-3", name: "K. Suresh", property_id: "hotel-excella" },
    ];

    expect(matchStaffForRegisterRow("M. Laxmi (old)", excellaStaff)).toMatchObject({
      status: "matched",
      staffId: "st-1",
    });
    expect(matchStaffForRegisterRow("V. Laxmi (new)", excellaStaff)).toMatchObject({
      status: "matched",
      staffId: "st-2",
    });
    expect(matchStaffForRegisterRow("Suresh", excellaStaff)).toMatchObject({
      status: "matched",
      staffId: "st-3",
    });

    const ambiguous = matchStaffForRegisterRow("Laxmi", excellaStaff);
    expect(ambiguous.status).toBe("ambiguous");
    expect(ambiguous.staffId).toBeNull();
    expect(ambiguous.candidates.map((c) => c.id)).toEqual(["st-1", "st-2"]);

    const lakshmiStaff = [
      { id: "st-m", name: "M Lakshmi", property_id: "hotel-excella" },
      { id: "st-v", name: "V Lakshmi", property_id: "hotel-excella" },
      { id: "st-r", name: "Ramesh", property_id: "hotel-excella" },
      { id: "st-s", name: "Shiva Kumar", property_id: "hotel-excella" },
    ];
    expect(matchStaffForRegisterRow("M. laxmi (old)", lakshmiStaff)).toMatchObject({
      status: "matched",
      staffId: "st-m",
      isFuzzyMatch: true,
    });
    expect(matchStaffForRegisterRow("V. Laxmi (new)", lakshmiStaff)).toMatchObject({
      status: "matched",
      staffId: "st-v",
      isFuzzyMatch: true,
    });
    expect(matchStaffForRegisterRow("Rames", lakshmiStaff)).toMatchObject({
      status: "matched",
      staffId: "st-r",
      isFuzzyMatch: true,
    });
    expect(matchStaffForRegisterRow("Siva", lakshmiStaff)).toMatchObject({
      status: "matched",
      staffId: "st-s",
      isFuzzyMatch: true,
    });
    expect(matchStaffForRegisterRow("Laxmi", lakshmiStaff).status).toBe("ambiguous");

    // False-positive guard: genuinely different names must NOT auto-match
    const distinctStaff = [
      { id: "st-d1", name: "Naresh", property_id: "hotel-excella" },
      { id: "st-d2", name: "Dinesh", property_id: "hotel-excella" },
      { id: "st-d3", name: "Raju", property_id: "hotel-excella" },
      { id: "st-d4", name: "Karan", property_id: "hotel-excella" },
    ];
    expect(matchStaffForRegisterRow("Ramesh", distinctStaff).staffId).toBeNull();
    expect(matchStaffForRegisterRow("Suresh", distinctStaff).staffId).toBeNull();
    expect(matchStaffForRegisterRow("Ravi", distinctStaff).staffId).toBeNull();
    expect(matchStaffForRegisterRow("Kiran", distinctStaff).staffId).toBeNull();
  });

  it("skips Blank/Uncertain cells and protects existing kiosk/manual rows unless overwriteExisting is true", () => {
    const rows = [
      {
        staffId: "st-1",
        days: {
          1: "Present" as const,
          2: "Blank" as const,
          3: "Uncertain" as const,
          4: "Absent" as const,
        },
      },
    ];
    const existingAttendance = [
      { staff_id: "st-1", date: "2026-12-01", status: "Present" as const, punch_method: "kiosk_face" },
    ];

    const safeDiff = buildRegisterApplyDiff({
      year: 2026,
      month: 12,
      rows,
      existingAttendance,
    });
    expect(safeDiff.skippedExistingCount).toBe(1);
    expect(safeDiff.entriesToWrite).toEqual([
      { staffId: "st-1", date: "2026-12-04", status: "Absent", hasConflict: false },
    ]);

    const overwriteDiff = buildRegisterApplyDiff({
      year: 2026,
      month: 12,
      rows,
      existingAttendance,
      overwriteExisting: true,
    });
    expect(overwriteDiff.skippedExistingCount).toBe(0);
    expect(overwriteDiff.entriesToWrite.map((e) => e.date)).toEqual(["2026-12-01", "2026-12-04"]);
  });

  it("enforces property isolation, payroll lock, and overwriteExisting=false on server apply", async () => {
    const upserts: any[] = [];
    const makeCallerSupabase = (hasPerm = true, hasProp = true) => ({
      rpc: vi.fn().mockImplementation(async (fn: string) => {
        if (fn === "my_permissions") return { data: hasPerm ? ["staff.attendance"] : [], error: null };
        if (fn === "has_property_access") return { data: hasProp, error: null };
        return { data: null, error: null };
      }),
    });

    const makeAdmin = (locked: boolean, staffProp = "hotel-excella", role = "admin") => ({
      from: (table: string) => {
        if (table === "user_roles") {
          return {
            select: () => ({
              eq: async () => ({ data: [{ role }], error: null }),
            }),
          };
        }
        if (table === "payroll_month_locks") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: locked ? { id: "lk-1", property_id: "hotel-excella", month: "2026-12", status: "locked" } : null,
                    error: null,
                  }),
                }),
              }),
            }),
          };
        }
        if (table === "staff") {
          return {
            select: () => ({
              eq: () => ({
                in: async () => ({
                  data: staffProp === "hotel-excella" ? [{ id: "st-1", property_id: "hotel-excella", default_shift_id: null }] : [],
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === "staff_attendance") {
          return {
            select: () => ({
              in: () => ({
                in: async () => ({
                  data: [{ staff_id: "st-1", date: "2026-12-01", status: "Present", punch_method: "kiosk_face" }],
                  error: null,
                }),
              }),
            }),
            upsert: async (rows: any[]) => {
              upserts.push(...rows);
              return { error: null };
            },
          };
        }
        if (table === "activity_log") {
          return { insert: async () => ({ error: null }) };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    });

    // Reject non-Admin/Owner callers (e.g. front-office staff even with staff.attendance permission)
    await expect(
      executeApplyAttendanceRegisterServer({
        callerSupabase: makeCallerSupabase(true, true),
        supabaseAdmin: makeAdmin(false, "hotel-excella", "fo_staff"),
        userId: "u-fo",
        propertyId: "hotel-excella",
        month: "2026-12",
        entries: [{ staffId: "st-1", date: "2026-12-02", status: "Present" }],
      }),
    ).rejects.toThrow(/Admin or Owner role required/);

    // Reject unconfirmed fuzzy match server-side (false AND missing matchConfirmed)
    await expect(
      executeApplyAttendanceRegisterServer({
        callerSupabase: makeCallerSupabase(),
        supabaseAdmin: makeAdmin(false),
        userId: "u-1",
        propertyId: "hotel-excella",
        month: "2026-12",
        entries: [
          {
            staffId: "st-1",
            date: "2026-12-02",
            status: "Present",
            matchKind: "fuzzy",
            matchConfirmed: false,
          },
        ],
      }),
    ).rejects.toThrow(/Unconfirmed staff match/);

    await expect(
      executeApplyAttendanceRegisterServer({
        callerSupabase: makeCallerSupabase(),
        supabaseAdmin: makeAdmin(false),
        userId: "u-1",
        propertyId: "hotel-excella",
        month: "2026-12",
        entries: [
          {
            staffId: "st-1",
            date: "2026-12-02",
            status: "Present",
            matchKind: "fuzzy",
          },
        ],
      }),
    ).rejects.toThrow(/Explicit match confirmation/);

    // Reject "all" property
    await expect(
      executeApplyAttendanceRegisterServer({
        callerSupabase: makeCallerSupabase(),
        supabaseAdmin: makeAdmin(false),
        userId: "u-1",
        propertyId: "all",
        month: "2026-12",
        entries: [{ staffId: "st-1", date: "2026-12-02", status: "Present", matchConfirmed: true }],
      }),
    ).rejects.toThrow(/specific hotel property/);

    // Reject locked payroll month
    await expect(
      executeApplyAttendanceRegisterServer({
        callerSupabase: makeCallerSupabase(),
        supabaseAdmin: makeAdmin(true),
        userId: "u-1",
        propertyId: "hotel-excella",
        month: "2026-12",
        entries: [{ staffId: "st-1", date: "2026-12-02", status: "Present", matchConfirmed: true }],
      }),
    ).rejects.toThrow(/locked/);

    // Exact match compatibility (matchKind: "exact") + explicit matchConfirmed: true
    const res = await executeApplyAttendanceRegisterServer({
      callerSupabase: makeCallerSupabase(),
      supabaseAdmin: makeAdmin(false),
      userId: "u-1",
      propertyId: "hotel-excella",
      month: "2026-12",
      entries: [
        { staffId: "st-1", date: "2026-12-01", status: "Absent", matchKind: "exact" },
        { staffId: "st-1", date: "2026-12-02", status: "Present", matchKind: "fuzzy", matchConfirmed: true },
      ],
    });

    expect(res.appliedCount).toBe(1);
    expect(res.skippedExistingCount).toBe(1);
    expect(upserts).toHaveLength(1);
    expect(upserts[0]).toMatchObject({
      staff_id: "st-1",
      date: "2026-12-02",
      status: "Present",
      punch_method: "manual",
      notes: "Register scan 2026-12",
    });
  });

  it("returns cleanly when activity_log insert returns a non-Promise thenable (no .catch) or errors", async () => {
    const makeCallerSupabase = () => ({
      rpc: vi.fn().mockImplementation(async (fn: string) => {
        if (fn === "my_permissions") return { data: ["staff.attendance"], error: null };
        if (fn === "has_property_access") return { data: true, error: null };
        return { data: null, error: null };
      }),
    });

    const makeThenableAdmin = (activityResult: { error: any }, shouldThrowInThen = false) => ({
      from: (table: string) => {
        if (table === "user_roles") {
          return {
            select: () => ({
              eq: async () => ({ data: [{ role: "admin" }], error: null }),
            }),
          };
        }
        if (table === "payroll_month_locks") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({ data: null, error: null }),
                }),
              }),
            }),
          };
        }
        if (table === "staff") {
          return {
            select: () => ({
              eq: () => ({
                in: async () => ({
                  data: [{ id: "st-1", property_id: "hotel-excella", default_shift_id: null }],
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === "staff_attendance") {
          return {
            select: () => ({
              in: () => ({
                in: async () => ({ data: [], error: null }),
              }),
            }),
            upsert: () => ({
              then: (resolve: (v: { error: null }) => void) => Promise.resolve({ error: null }).then(resolve),
            }),
          };
        }
        if (table === "activity_log") {
          return {
            insert: () => ({
              // Deliberately omit .catch() to mirror Supabase PostgrestFilterBuilder thenables
              then: (resolve: (v: { error: any }) => void, reject?: (e: unknown) => void) => {
                if (shouldThrowInThen) {
                  return Promise.reject(new Error("activity_log network failure")).then(resolve, reject);
                }
                return Promise.resolve(activityResult).then(resolve, reject);
              },
            }),
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    });

    const resWithError = await executeApplyAttendanceRegisterServer({
      callerSupabase: makeCallerSupabase(),
      supabaseAdmin: makeThenableAdmin({ error: { message: "RLS denied" } }),
      userId: "u-1",
      propertyId: "hotel-excella",
      month: "2026-12",
      entries: [{ staffId: "st-1", date: "2026-12-03", status: "Present", matchKind: "exact" }],
    });

    expect(resWithError).toEqual({
      appliedCount: 1,
      skippedCount: 0,
      skippedExistingCount: 0,
      errors: [],
    });

    const resWithRejection = await executeApplyAttendanceRegisterServer({
      callerSupabase: makeCallerSupabase(),
      supabaseAdmin: makeThenableAdmin({ error: null }, true),
      userId: "u-1",
      propertyId: "hotel-excella",
      month: "2026-12",
      entries: [{ staffId: "st-1", date: "2026-12-04", status: "Absent", matchKind: "exact" }],
    });

    expect(resWithRejection).toEqual({
      appliedCount: 1,
      skippedCount: 0,
      skippedExistingCount: 0,
      errors: [],
    });
  });
});
