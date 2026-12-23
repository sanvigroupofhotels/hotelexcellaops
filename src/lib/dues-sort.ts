export type DuesSortKey = "guest" | "dueDate" | "status" | "total" | "paid" | "due";
export type DuesSortDir = "asc" | "desc";

export interface DuesSortableRow {
  b: {
    guest_name: string;
    status: string;
  };
  dueDate: string;
  total: number;
  paid: number;
  due: number;
}

export function defaultSortDirForKey(key: DuesSortKey): DuesSortDir {
  return key === "total" || key === "paid" || key === "due" ? "desc" : "asc";
}

export function nextDuesSortState(
  current: { key: DuesSortKey; dir: DuesSortDir },
  clickedKey: DuesSortKey,
): { key: DuesSortKey; dir: DuesSortDir } {
  if (current.key === clickedKey) {
    return { key: clickedKey, dir: current.dir === "asc" ? "desc" : "asc" };
  }
  return { key: clickedKey, dir: defaultSortDirForKey(clickedKey) };
}

export function sortDuesRows<T extends DuesSortableRow>(
  rows: ReadonlyArray<T>,
  key: DuesSortKey,
  dir: DuesSortDir,
): T[] {
  const mult = dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    let cmp = 0;
    switch (key) {
      case "guest":
        cmp = String(a.b.guest_name ?? "").localeCompare(String(b.b.guest_name ?? ""), undefined, {
          sensitivity: "base",
        });
        break;
      case "dueDate":
        cmp = String(a.dueDate ?? "").localeCompare(String(b.dueDate ?? ""));
        break;
      case "status":
        cmp = String(a.b.status ?? "").localeCompare(String(b.b.status ?? ""), undefined, {
          sensitivity: "base",
        });
        break;
      case "total":
        cmp = Number(a.total || 0) - Number(b.total || 0);
        break;
      case "paid":
        cmp = Number(a.paid || 0) - Number(b.paid || 0);
        break;
      case "due":
        cmp = Number(a.due || 0) - Number(b.due || 0);
        break;
    }
    if (cmp !== 0) return cmp * mult;
    // Stable deterministic tie-breakers
    if (a.dueDate !== b.dueDate) return a.dueDate < b.dueDate ? -1 : 1;
    return b.due - a.due;
  });
}
