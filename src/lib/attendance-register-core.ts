import type { AttendanceStatus } from "@/lib/staff-hr-api";

export type RegisterDayMark =
  | "Present"
  | "Absent"
  | "HalfDay"
  | "Leave"
  | "Blank"
  | "Uncertain";

export interface ExtractedRegisterRow {
  rawName: string;
  designation: string | null;
  days: Record<number, RegisterDayMark>;
  writtenTotal: number | null;
  remarks: string | null;
  confidence: "high" | "medium" | "low";
  uncertainDays: number[];
}

export interface ExtractedAttendanceRegister {
  isValidRegister: boolean;
  rejectionReason?: string;
  month: number;
  year: number;
  propertyHint: string | null;
  rotationDegrees: 0 | 90 | 180 | 270;
  rows: ExtractedRegisterRow[];
  ignoredNotes: string[];
}

export interface StaffMatchInput {
  id: string;
  name: string;
  property_id?: string | null;
  designation?: string | null;
  department?: string | null;
}

export interface StaffMatchCandidate {
  id: string;
  name: string;
  designation: string | null;
  department: string | null;
  score: number;
}

export interface StaffMatchResult {
  status: "matched" | "ambiguous" | "unmatched";
  staffId: string | null;
  isFuzzyMatch?: boolean;
  candidates: StaffMatchCandidate[];
}

export interface ExistingAttendanceRecord {
  staff_id: string;
  date: string;
  status: AttendanceStatus;
  punch_method?: string | null;
}

export interface ExistingAttendanceConflict {
  staffId: string;
  date: string;
  existingStatus: AttendanceStatus;
  punchMethod: string | null;
}

export interface RegisterDiffEntry {
  staffId: string;
  date: string;
  status: AttendanceStatus;
  hasConflict: boolean;
  existingStatus?: AttendanceStatus;
  existingPunchMethod?: string | null;
}

export interface RegisterApplyDiff {
  entriesToWrite: RegisterDiffEntry[];
  skippedBlankCount: number;
  skippedExistingCount: number;
  conflicts: ExistingAttendanceConflict[];
}

export function daysInMonth(year: number, month: number): number {
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    return 31;
  }
  return new Date(year, month, 0).getDate();
}

export function formatMonthKey(year: number, month: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}`;
}

export function formatIsoDate(year: number, month: number, day: number): string {
  return `${formatMonthKey(year, month)}-${String(day).padStart(2, "0")}`;
}

export function normalizeRegisterMark(raw: unknown): RegisterDayMark {
  if (raw === null || raw === undefined) return "Blank";
  const s = String(raw).trim();
  if (!s) return "Blank";

  const upper = s.toUpperCase();
  if (
    upper === "-" ||
    upper === "--" ||
    upper === "---" ||
    upper === "—" ||
    upper === "–" ||
    upper === "BLANK" ||
    upper === "SKIP" ||
    upper === "NONE" ||
    upper === "N/A" ||
    upper === "WO" ||
    upper === "WEEKOFF" ||
    upper === "WEEK OFF"
  ) {
    return "Blank";
  }

  if (
    upper === "X" ||
    upper === "P" ||
    upper === "PRESENT" ||
    upper === "✓" ||
    upper === "✔" ||
    upper === "1"
  ) {
    return "Present";
  }

  if (upper === "A" || upper === "ABSENT" || upper === "0") {
    return "Absent";
  }

  if (
    upper === "H" ||
    upper === "HD" ||
    upper === "HALF" ||
    upper === "HALFDAY" ||
    upper === "HALF DAY" ||
    upper === "HALF_DAY" ||
    upper === "0.5"
  ) {
    return "HalfDay";
  }

  if (
    upper === "L" ||
    upper === "LEAVE" ||
    upper === "CL" ||
    upper === "SL"
  ) {
    return "Leave";
  }

  if (
    upper === "?" ||
    upper === "UNCERTAIN" ||
    upper === "OVERWRITTEN" ||
    upper === "SCRIBBLED" ||
    upper === "BLURRY"
  ) {
    return "Uncertain";
  }

  return "Uncertain";
}

function stripJsonFences(rawText: string): string {
  const trimmed = String(rawText ?? "").trim();
  if (!trimmed) return "";
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch?.[1]) return fenceMatch[1].trim();
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return trimmed;
}

export function normalizeExtractedRegisterJson(
  rawText: string,
  fallbackYear?: number,
  fallbackMonth?: number,
): ExtractedAttendanceRegister {
  const cleaned = stripJsonFences(rawText);
  let parsed: any;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new Error("Could not parse attendance register scan output as JSON.");
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Attendance register scan returned an unexpected format.");
  }

  if (parsed.is_valid_register === false) {
    throw new Error(
      String(parsed.rejection_reason ?? "").trim() ||
        "The uploaded image does not appear to be a staff attendance register.",
    );
  }

  const rawMonth = Number(parsed.month);
  const rawYear = Number(parsed.year);
  const month =
    Number.isInteger(rawMonth) && rawMonth >= 1 && rawMonth <= 12
      ? rawMonth
      : fallbackMonth && fallbackMonth >= 1 && fallbackMonth <= 12
        ? fallbackMonth
        : new Date().getMonth() + 1;
  const year =
    Number.isInteger(rawYear) && rawYear >= 2020 && rawYear <= 2100
      ? rawYear
      : fallbackYear && fallbackYear >= 2020 && fallbackYear <= 2100
        ? fallbackYear
        : new Date().getFullYear();

  const maxDays = daysInMonth(year, month);
  const rawRows = Array.isArray(parsed.rows) ? parsed.rows : [];
  if (rawRows.length === 0) {
    throw new Error("No staff attendance rows were detected in this image.");
  }

  const rows: ExtractedRegisterRow[] = [];
  for (const r of rawRows) {
    if (!r || typeof r !== "object") continue;
    const rawName = String(r.raw_name ?? r.rawName ?? r.name ?? "").trim();
    if (!rawName) continue;

    const uncertainSet = new Set<number>(
      Array.isArray(r.uncertain_days ?? r.uncertainDays)
        ? (r.uncertain_days ?? r.uncertainDays)
            .map((d: unknown) => Number(d))
            .filter((d: number) => Number.isInteger(d) && d >= 1 && d <= maxDays)
        : [],
    );

    const days: Record<number, RegisterDayMark> = {};
    const rawDays = r.days && typeof r.days === "object" ? r.days : {};
    for (let d = 1; d <= maxDays; d++) {
      const val = rawDays[String(d)] ?? rawDays[d];
      const mark = uncertainSet.has(d) ? "Uncertain" : normalizeRegisterMark(val);
      days[d] = mark;
      if (mark === "Uncertain") uncertainSet.add(d);
    }

    const wtRaw = r.written_total ?? r.writtenTotal;
    const wtNum = wtRaw === null || wtRaw === undefined || wtRaw === "" ? null : Number(wtRaw);
    const writtenTotal = wtNum !== null && Number.isFinite(wtNum) && wtNum >= 0 ? wtNum : null;

    const confRaw = String(r.confidence ?? "medium").trim().toLowerCase();
    const confidence: "high" | "medium" | "low" =
      confRaw === "high" || confRaw === "low" ? confRaw : "medium";

    rows.push({
      rawName,
      designation: r.designation ? String(r.designation).trim() : null,
      days,
      writtenTotal,
      remarks: r.remarks ? String(r.remarks).trim() : null,
      confidence,
      uncertainDays: Array.from(uncertainSet).sort((a, b) => a - b),
    });
  }

  if (rows.length === 0) {
    throw new Error("No valid named staff rows were found in the attendance register.");
  }

  const rotRaw = Number(parsed.rotation_degrees ?? parsed.rotationDegrees ?? 0);
  const rotationDegrees: 0 | 90 | 180 | 270 =
    rotRaw === 90 || rotRaw === 180 || rotRaw === 270 ? rotRaw : 0;

  const ignoredNotes = Array.isArray(parsed.ignored_notes ?? parsed.ignoredNotes)
    ? (parsed.ignored_notes ?? parsed.ignoredNotes)
        .map((n: unknown) => String(n ?? "").trim())
        .filter(Boolean)
    : [];

  return {
    isValidRegister: true,
    month,
    year,
    propertyHint: parsed.property_hint ? String(parsed.property_hint).trim() : null,
    rotationDegrees,
    rows,
    ignoredNotes,
  };
}

export function countRowPresentEquivalent(days: Record<number, RegisterDayMark>): number {
  let total = 0;
  for (const mark of Object.values(days)) {
    if (mark === "Present") total += 1;
    else if (mark === "HalfDay") total += 0.5;
  }
  return total;
}

export function hasWrittenTotalMismatch(
  days: Record<number, RegisterDayMark>,
  writtenTotal: number | null,
): boolean {
  if (writtenTotal === null || !Number.isFinite(writtenTotal)) return false;
  return Math.abs(countRowPresentEquivalent(days) - writtenTotal) > 0.01;
}

function normalizeStaffText(s: string): string {
  return s
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizePhoneticText(s: string): string {
  return normalizeStaffText(s)
    .replace(/ksh/g, "x")
    .replace(/sh/g, "s")
    .replace(/ph/g, "f")
    .replace(/ee/g, "i")
    .replace(/oo/g, "u")
    .replace(/aa/g, "a")
    .replace(/v/g, "w")
    .replace(/(.)\1+/g, "$1");
}

function levenshteinSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const m = a.length;
  const n = b.length;
  const dp: number[] = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const temp = dp[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
      prev = temp;
    }
  }
  return 1 - dp[n] / Math.max(m, n);
}

function extractParenTokens(s: string): string[] {
  const matches = s.toLowerCase().match(/\(([^)]+)\)/g) ?? [];
  return matches
    .map((m) => m.slice(1, -1).replace(/[^a-z0-9\s]/g, " ").trim())
    .filter(Boolean);
}

function scoreNameMatch(rawName: string, staffName: string): number {
  const rawFull = rawName.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  const staffFull = staffName.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  if (!rawFull || !staffFull) return 0;
  if (rawFull === staffFull) return 1.0;

  const rawCore = normalizeStaffText(rawName);
  const staffCore = normalizeStaffText(staffName);
  if (!rawCore || !staffCore) return 0;
  if (rawCore === staffCore) {
    // Check if parenthetical qualifiers disagree (e.g. "old" vs "new")
    const rawTags = extractParenTokens(rawName);
    const staffTags = extractParenTokens(staffName);
    if (rawTags.length > 0 && staffTags.length > 0) {
      const tagOverlap = rawTags.some((t) => staffTags.includes(t));
      return tagOverlap ? 0.98 : 0.78;
    }
    return 0.95;
  }

  const rawTokens = rawCore.split(" ").filter(Boolean);
  const staffTokens = staffCore.split(" ").filter(Boolean);
  const rawPhonetic = normalizePhoneticText(rawName);
  const staffPhonetic = normalizePhoneticText(staffName);

  if (rawPhonetic && staffPhonetic && rawPhonetic === staffPhonetic) {
    return 0.92;
  }

  // Initial + surname match (including phonetic equivalence): e.g. "M. Laxmi" vs "M Lakshmi"
  if (rawTokens.length >= 2 && staffTokens.length >= 2) {
    const rawPhonTokens = rawPhonetic.split(" ").filter(Boolean);
    const staffPhonTokens = staffPhonetic.split(" ").filter(Boolean);
    const rawLast = rawPhonTokens[rawPhonTokens.length - 1] ?? rawTokens[rawTokens.length - 1];
    const staffLast = staffPhonTokens[staffPhonTokens.length - 1] ?? staffTokens[staffTokens.length - 1];
    const rawFirst = rawTokens[0];
    const staffFirst = staffTokens[0];
    const lastSim = levenshteinSimilarity(rawLast, staffLast);
    if (
      lastSim >= 0.85 &&
      (rawFirst === staffFirst ||
        (rawFirst.length === 1 && staffFirst.startsWith(rawFirst)) ||
        (staffFirst.length === 1 && rawFirst.startsWith(staffFirst)))
    ) {
      return lastSim === 1 ? 0.9 : 0.86;
    }
  }

  // Token overlap (e.g. "Chinna" vs "Chinna Rao", or "Suresh" vs "K Suresh")
  const rawPhonTokens = rawPhonetic.split(" ").filter(Boolean);
  const staffPhonTokens = staffPhonetic.split(" ").filter(Boolean);
  const shared = rawPhonTokens.filter(
    (t) => t.length >= 2 && staffPhonTokens.some((st) => levenshteinSimilarity(t, st) >= 0.85),
  );
  if (shared.length > 0) {
    const coverage = shared.length / Math.max(rawPhonTokens.length, staffPhonTokens.length);
    return 0.74 + coverage * 0.16;
  }

  // Substring containment (only for reasonably specific names >= 4 chars)
  if (
    Math.min(rawCore.length, staffCore.length) >= 4 &&
    (staffCore.includes(rawCore) || rawCore.includes(staffCore))
  ) {
    return 0.78;
  }

  // General edit-distance fallback for minor typos (strict >= 0.82 to prevent false positives)
  const fullSim = Math.max(
    levenshteinSimilarity(rawCore, staffCore),
    levenshteinSimilarity(rawPhonetic, staffPhonetic),
  );
  if (fullSim >= 0.82) {
    return fullSim * 0.92;
  }

  return 0;
}

export function matchStaffForRegisterRow(
  rawName: string,
  staffList: StaffMatchInput[],
): StaffMatchResult {
  const scored: StaffMatchCandidate[] = staffList
    .map((s) => ({
      id: s.id,
      name: s.name,
      designation: s.designation ?? null,
      department: s.department ?? null,
      score: Math.round(scoreNameMatch(rawName, s.name) * 1000) / 1000,
    }))
    .filter((c) => c.score > 0.5)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));

  if (scored.length === 0) {
    return { status: "unmatched", staffId: null, candidates: [] };
  }

  const top = scored[0];
  const second = scored[1];
  const closeRunnerUp = second && top.score - second.score < 0.08;

  if (top.score >= 0.78 && !closeRunnerUp) {
    return {
      status: "matched",
      staffId: top.id,
      isFuzzyMatch: top.score < 0.95,
      candidates: scored.slice(0, 5),
    };
  }

  return {
    status: "ambiguous",
    staffId: null,
    isFuzzyMatch: false,
    candidates: scored.slice(0, 5),
  };
}

export function buildRegisterApplyDiff(input: {
  year: number;
  month: number;
  rows: Array<{
    staffId: string | null;
    days: Record<number, RegisterDayMark>;
  }>;
  existingAttendance: ExistingAttendanceRecord[];
  overwriteExisting?: boolean;
}): RegisterApplyDiff {
  const overwrite = input.overwriteExisting === true;
  const maxDays = daysInMonth(input.year, input.month);

  const existingByKey = new Map<string, ExistingAttendanceRecord>();
  for (const rec of input.existingAttendance) {
    existingByKey.set(`${rec.staff_id}::${rec.date}`, rec);
  }

  const entriesToWrite: RegisterDiffEntry[] = [];
  const conflicts: ExistingAttendanceConflict[] = [];
  let skippedBlankCount = 0;
  let skippedExistingCount = 0;

  for (const row of input.rows) {
    if (!row.staffId) continue;
    for (let day = 1; day <= maxDays; day++) {
      const mark = row.days[day] ?? "Blank";
      if (mark === "Blank" || mark === "Uncertain") {
        skippedBlankCount += 1;
        continue;
      }

      const date = formatIsoDate(input.year, input.month, day);
      const existing = existingByKey.get(`${row.staffId}::${date}`);
      if (existing) {
        conflicts.push({
          staffId: row.staffId,
          date,
          existingStatus: existing.status,
          punchMethod: existing.punch_method ?? null,
        });
        if (!overwrite) {
          skippedExistingCount += 1;
          continue;
        }
        entriesToWrite.push({
          staffId: row.staffId,
          date,
          status: mark,
          hasConflict: true,
          existingStatus: existing.status,
          existingPunchMethod: existing.punch_method ?? null,
        });
      } else {
        entriesToWrite.push({
          staffId: row.staffId,
          date,
          status: mark,
          hasConflict: false,
        });
      }
    }
  }

  return {
    entriesToWrite,
    skippedBlankCount,
    skippedExistingCount,
    conflicts,
  };
}
