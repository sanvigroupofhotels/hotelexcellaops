export type ExtractedMenuDietary = "veg" | "non_veg" | "egg";

export type ExtractedMenuItem = {
  name: string;
  category: string;
  dietary_type: ExtractedMenuDietary;
  price: number;
  description: string;
};

export type MenuPhotoReviewItem = ExtractedMenuItem & {
  id: string;
  selected: boolean;
  isDuplicate: boolean;
  existingId?: string;
};

export function normalizeDietaryType(raw: unknown): ExtractedMenuDietary {
  const v = String(raw ?? "").toLowerCase().trim();
  if (v.includes("egg")) return "egg";
  if (v.includes("non") || v.includes("chicken") || v.includes("mutton") || v.includes("fish") || v.includes("prawn") || v.includes("meat")) {
    return "non_veg";
  }
  return "veg";
}

export function normalizeMenuPhotoResponse(raw: unknown): ExtractedMenuItem[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as any).items)
      ? (raw as any).items
      : [];

  const seen = new Set<string>();
  const out: ExtractedMenuItem[] = [];
  for (const row of list) {
    if (!row || typeof row !== "object") continue;
    const name = String((row as any).name ?? "").trim();
    if (!name) continue;
    const priceClean = String((row as any).price ?? "").replace(/[^0-9.]/g, "");
    if (!priceClean) continue;
    const priceNum = Number(priceClean);
    if (!Number.isFinite(priceNum) || priceNum < 0) continue;
    const category = String((row as any).category ?? "General").trim() || "General";
    const dietary_type = normalizeDietaryType((row as any).dietary_type ?? name);
    const description = String((row as any).description ?? "").trim();
    const dedupeKey = `${category.toLowerCase()}::${name.toLowerCase()}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    out.push({
      name,
      category,
      dietary_type,
      price: Math.round(priceNum * 100) / 100,
      description,
    });
  }
  return out;
}

export function buildMenuPhotoReviewItems(
  extracted: ExtractedMenuItem[],
  existingItems: Array<{ id: string; name: string; category?: string | null }>,
): MenuPhotoReviewItem[] {
  const existingMap = new Map<string, string>();
  for (const ex of existingItems) {
    existingMap.set(ex.name.trim().toLowerCase(), ex.id);
  }
  return extracted.map((it, idx) => {
    const existingId = existingMap.get(it.name.trim().toLowerCase());
    const isDuplicate = Boolean(existingId);
    return {
      ...it,
      id: `photo-item-${idx}-${it.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
      selected: !isDuplicate,
      isDuplicate,
      existingId,
    };
  });
}

/**
 * Maps an extracted menu photo item into upsertMenuItem input while enforcing
 * third-party pricing privacy: third-party uploads ALWAYS go to `pending_review`
 * with `vendor_price` only (never silently overwriting `guest_price`).
 */
export function toMenuItemUpsertPayload(input: {
  item: MenuPhotoReviewItem;
  propertyId: string;
  kitchenId: string;
  kitchenName: string;
  kitchenType: "in_house" | "third_party";
  isKitchenRole: boolean;
  sortOrder: number;
}) {
  const { item, kitchenType, isKitchenRole } = input;
  const requiresApproval = kitchenType === "third_party" || isKitchenRole;
  const price = Math.max(0, Number(item.price) || 0);
  const dietaryLabel =
    item.dietary_type === "non_veg" ? "Non-Veg" : item.dietary_type === "egg" ? "Egg" : "Veg";

  return {
    id: item.existingId,
    property_id: input.propertyId,
    kitchen_id: input.kitchenId,
    kitchen_name: input.kitchenName,
    sort_order: Math.max(1, input.sortOrder),
    dietary_type: dietaryLabel,
    category: item.category.trim() || "General",
    name: item.name.trim(),
    description: item.description.trim(),
    in_stock: true,
    vendor_price: price,
    guest_price: requiresApproval ? undefined : price,
    pricing_status: requiresApproval ? ("pending_review" as const) : ("approved" as const),
  };
}
