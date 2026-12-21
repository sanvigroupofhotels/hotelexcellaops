export const DINING_CATEGORY_ORDER = [
  "Soups",
  "Starters",
  "Tandoor Starters",
  "Biryanis",
  "Curries",
  "Sea Food",
  "Rices",
  "Breads",
  "Sides",
  "Hot Beverages",
  "Cold Beverages",
] as const;

export const SPICE_LEVELS = ["Mild", "Medium", "Spicy"] as const;
export type SpiceLevel = (typeof SPICE_LEVELS)[number];

function categoryRank(cat: string): number {
  const norm = cat.trim().toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const idx = DINING_CATEGORY_ORDER.findIndex((c) => {
    const target = c.toLowerCase();
    if (norm === target) return true;
    if (target === "sea food" && (norm === "seafood" || norm.includes("sea food"))) return true;
    if (target === "tandoor starters" && norm.includes("tandoor")) return true;
    if (target === "hot beverages" && norm.includes("hot beverage")) return true;
    if (target === "cold beverages" && norm.includes("cold beverage")) return true;
    return norm.includes(target);
  });
  return idx === -1 ? 999 : idx;
}

export function sortDiningCategories(categories: string[]): string[] {
  return [...categories].sort((a, b) => {
    const ra = categoryRank(a);
    const rb = categoryRank(b);
    if (ra !== rb) return ra - rb;
    return a.localeCompare(b);
  });
}

export function formatDishNoteWithSpice(spice: SpiceLevel | null, note: string): string {
  const cleanNote = note.trim();
  if (!spice) return cleanNote;
  return cleanNote ? `Spice: ${spice} · ${cleanNote}` : `Spice: ${spice}`;
}

export function parseDishNoteAndSpice(raw?: string): { spice: SpiceLevel | null; note: string } {
  const text = (raw ?? "").trim();
  if (!text) return { spice: null, note: "" };
  const m = text.match(/^Spice:\s*(Mild|Medium|Spicy)(?:\s*·\s*(.*))?$/i);
  if (!m) return { spice: null, note: text };
  const matched = SPICE_LEVELS.find((s) => s.toLowerCase() === m[1].toLowerCase()) ?? null;
  return { spice: matched, note: (m[2] ?? "").trim() };
}
