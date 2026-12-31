import { classifyMenuItemDiet } from "@/lib/food-ordering-core";

export const DINING_CATEGORY_ORDER = [
  "Idli, Vada & Bonda",
  "Andhra Pesarattu",
  "Dosa Classics",
  "Traditional Tiffins",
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
    const target = c.trim().toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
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

export interface UpsellMenuItemLike {
  id: string;
  name: string;
  category: string;
  dietary_type: string;
  in_stock: boolean;
  guest_price: number | null;
}

const PAIRING_TARGETS: Array<{ match: RegExp; targets: RegExp[] }> = [
  { match: /biryani|rice/i, targets: [/side/i, /cold beverage/i, /starter/i] },
  { match: /curr|sea\s*food/i, targets: [/bread/i, /rice/i, /cold beverage/i] },
  { match: /starter|tandoor|soup/i, targets: [/cold beverage/i, /bread/i, /biryani/i, /hot beverage/i] },
];

/** Suggest up to `limit` in-stock pairing items not already in the cart. */
export function suggestCartPairings<T extends UpsellMenuItemLike>(
  cartItems: ReadonlyArray<T>,
  allItems: ReadonlyArray<T>,
  limit = 3,
): T[] {
  if (cartItems.length === 0 || allItems.length === 0) return [];
  const cartIds = new Set(cartItems.map((i) => i.id));
  const cartHasNonVeg = cartItems.some(
    (i) => classifyMenuItemDiet(i.dietary_type, i.name) === "non_veg",
  );

  const candidates = allItems.filter((item) => {
    if (!item.in_stock || cartIds.has(item.id)) return false;
    if (!cartHasNonVeg && classifyMenuItemDiet(item.dietary_type, item.name) === "non_veg") {
      return false;
    }
    return true;
  });

  const targetRegexes: RegExp[] = [];
  for (const c of cartItems) {
    for (const rule of PAIRING_TARGETS) {
      if (rule.match.test(c.category)) {
        targetRegexes.push(...rule.targets);
      }
    }
  }
  if (targetRegexes.length === 0) {
    targetRegexes.push(/cold beverage/i, /side/i, /starter/i);
  }

  const picked: T[] = [];
  const pickedIds = new Set<string>();
  for (const rx of targetRegexes) {
    for (const item of candidates) {
      if (picked.length >= limit) return picked;
      if (pickedIds.has(item.id)) continue;
      if (rx.test(item.category)) {
        picked.push(item);
        pickedIds.add(item.id);
      }
    }
  }
  for (const item of candidates) {
    if (picked.length >= limit) break;
    if (!pickedIds.has(item.id)) {
      picked.push(item);
      pickedIds.add(item.id);
    }
  }
  return picked;
}

export interface LastOrderSnapshotItem {
  id: string;
  name: string;
  qty: number;
  notes?: string;
}

export interface LastOrderSnapshot {
  orderReference?: string;
  savedAt: string;
  items: LastOrderSnapshotItem[];
}

export function resolveRepeatOrderItems<T extends UpsellMenuItemLike>(
  snapshot: LastOrderSnapshot | null | undefined,
  liveItems: ReadonlyArray<T>,
): { matched: Array<{ item: T; qty: number; notes?: string }>; skippedCount: number } {
  if (!snapshot?.items?.length) return { matched: [], skippedCount: 0 };
  const byId = new Map(liveItems.map((it) => [it.id, it]));
  const matched: Array<{ item: T; qty: number; notes?: string }> = [];
  let skippedCount = 0;
  for (const saved of snapshot.items) {
    const live = byId.get(saved.id);
    if (!live || !live.in_stock) {
      skippedCount += 1;
      continue;
    }
    matched.push({ item: live, qty: Math.max(1, saved.qty || 1), notes: saved.notes });
  }
  return { matched, skippedCount };
}
