import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  nextDuesSortState,
  sortDuesRows,
  type DuesSortableRow,
} from "@/lib/dues-sort";

const REPO_ROOT = path.resolve(__dirname, "../..");

const ROWS: DuesSortableRow[] = [
  { b: { guest_name: "Charlie", status: "Pending" }, dueDate: "2026-12-26", total: 6000, paid: 1000, due: 5000 },
  { b: { guest_name: "Alice", status: "Checked-In" }, dueDate: "2026-12-24", total: 3000, paid: 2500, due: 500 },
  { b: { guest_name: "Bob", status: "Advance Paid" }, dueDate: "2026-12-25", total: 9000, paid: 0, due: 9000 },
];

describe("Due Collection Report Column Sorting", () => {
  it("toggles ascending and descending order on repeated header clicks", () => {
    const first = nextDuesSortState({ key: "dueDate", dir: "asc" }, "guest");
    expect(first).toEqual({ key: "guest", dir: "asc" });

    const reversed = nextDuesSortState(first, "guest");
    expect(reversed).toEqual({ key: "guest", dir: "desc" });

    const numericFirst = nextDuesSortState(reversed, "due");
    expect(numericFirst).toEqual({ key: "due", dir: "desc" });

    const numericReversed = nextDuesSortState(numericFirst, "due");
    expect(numericReversed).toEqual({ key: "due", dir: "asc" });
  });

  it("sorts Guest Name, Due Date, Status, Total, Paid, and Due in both directions", () => {
    expect(sortDuesRows(ROWS, "guest", "asc").map((r) => r.b.guest_name)).toEqual(["Alice", "Bob", "Charlie"]);
    expect(sortDuesRows(ROWS, "guest", "desc").map((r) => r.b.guest_name)).toEqual(["Charlie", "Bob", "Alice"]);

    expect(sortDuesRows(ROWS, "dueDate", "asc").map((r) => r.dueDate)).toEqual(["2026-12-24", "2026-12-25", "2026-12-26"]);
    expect(sortDuesRows(ROWS, "dueDate", "desc").map((r) => r.dueDate)).toEqual(["2026-12-26", "2026-12-25", "2026-12-24"]);

    expect(sortDuesRows(ROWS, "status", "asc").map((r) => r.b.status)).toEqual(["Advance Paid", "Checked-In", "Pending"]);
    expect(sortDuesRows(ROWS, "status", "desc").map((r) => r.b.status)).toEqual(["Pending", "Checked-In", "Advance Paid"]);

    expect(sortDuesRows(ROWS, "total", "asc").map((r) => r.total)).toEqual([3000, 6000, 9000]);
    expect(sortDuesRows(ROWS, "total", "desc").map((r) => r.total)).toEqual([9000, 6000, 3000]);

    expect(sortDuesRows(ROWS, "paid", "asc").map((r) => r.paid)).toEqual([0, 1000, 2500]);
    expect(sortDuesRows(ROWS, "paid", "desc").map((r) => r.paid)).toEqual([2500, 1000, 0]);

    expect(sortDuesRows(ROWS, "due", "asc").map((r) => r.due)).toEqual([500, 5000, 9000]);
    expect(sortDuesRows(ROWS, "due", "desc").map((r) => r.due)).toEqual([9000, 5000, 500]);
  });

  it("wires SortableTh headers for all 6 columns in dues.tsx", () => {
    const duesSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src/routes/_authenticated/dues.tsx"),
      "utf8",
    );
    for (const key of ['"guest"', '"dueDate"', '"status"', '"total"', '"paid"', '"due"']) {
      expect(duesSrc).toContain(`sortKey=${key}`);
    }
  });
});
