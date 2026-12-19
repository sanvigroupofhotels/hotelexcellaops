import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  computeCopilotAuditKpis,
  filterCopilotInteractions,
  type CopilotInteractionRow,
} from "@/routes/_authenticated/operations.copilot-log";

const sampleRows: CopilotInteractionRow[] = [
  {
    id: "1",
    staff_name: "Suresh",
    staff_role: "fo_staff",
    input_mode: "voice",
    raw_prompt: "Book Oak Room for Ramesh 9876543210",
    extracted_intent: { intent: "create" },
    resulting_booking_reference: "HEXB-1001",
    created_at: "2026-12-19T04:00:00Z",
  },
  {
    id: "2",
    staff_name: "Dileep",
    staff_role: "owner",
    input_mode: "text",
    raw_prompt: "Check vacancy for tomorrow",
    extracted_intent: { intent: "query" },
    resulting_booking_reference: null,
    created_at: "2026-12-18T04:00:00Z",
  },
  {
    id: "3",
    staff_name: "Suresh",
    staff_role: "fo_staff",
    input_mode: "text",
    raw_prompt: "Check in HEXB-1001",
    extracted_intent: { intent: "check_in" },
    resulting_booking_reference: "HEXB-1001",
    created_at: "2026-12-10T04:00:00Z",
  },
];

describe("Super Admin Copilot Audit Viewer UI", () => {
  it("computes KPI stats accurately", () => {
    const kpis = computeCopilotAuditKpis(sampleRows);
    expect(kpis).toEqual({
      total: 3,
      voiceCount: 1,
      textCount: 2,
      voicePct: 33,
      textPct: 67,
      convertedCount: 2,
      uniqueStaffCount: 2,
    });
  });

  it("filters by staff member, input mode, date preset, and search text", () => {
    const now = new Date("2026-12-19T06:00:00Z");
    expect(filterCopilotInteractions(sampleRows, { staffFilter: "Suresh", now })).toHaveLength(2);
    expect(filterCopilotInteractions(sampleRows, { modeFilter: "voice", now })).toHaveLength(1);
    expect(filterCopilotInteractions(sampleRows, { datePreset: "today", now })).toHaveLength(1);
    expect(filterCopilotInteractions(sampleRows, { datePreset: "yesterday", now })).toHaveLength(1);
    expect(filterCopilotInteractions(sampleRows, { datePreset: "last7", now })).toHaveLength(2);
    expect(filterCopilotInteractions(sampleRows, { searchText: "vacancy", now })).toHaveLength(1);
  });

  it("wires clickable booking links and CSV export in operations.copilot-log.tsx", () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/_authenticated/operations.copilot-log.tsx"),
      "utf8",
    );
    expect(src).toContain('to="/bookings/$id"');
    expect(src).toContain("Export CSV");
  });
});
