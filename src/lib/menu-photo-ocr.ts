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

export type MenuUploadFileKind = "image" | "pdf" | "docx" | "doc" | "text" | "unsupported";

export type MenuExtractFileInput = {
  name: string;
  mimeType?: string;
  kind: Exclude<MenuUploadFileKind, "unsupported">;
  dataUrl?: string;
  textContent?: string;
};

export function normalizeMenuItemKey(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

export function classifyMenuUploadFile(file: { name: string; type?: string }): MenuUploadFileKind {
  const lowerName = (file.name || "").toLowerCase();
  const mime = (file.type || "").toLowerCase();

  if (mime.startsWith("image/") || /\.(png|jpe?g|webp|gif|bmp|heic|heif)$/i.test(lowerName)) {
    return "image";
  }
  if (mime === "application/pdf" || lowerName.endsWith(".pdf")) {
    return "pdf";
  }
  if (
    mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
    lowerName.endsWith(".docx")
  ) {
    return "docx";
  }
  if (mime === "application/msword" || lowerName.endsWith(".doc")) {
    return "doc";
  }
  if (mime.startsWith("text/") || /\.(txt|csv|md|tsv)$/i.test(lowerName)) {
    return "text";
  }
  return "unsupported";
}

export function normalizeDietaryType(raw: unknown): ExtractedMenuDietary {
  const v = String(raw ?? "").toLowerCase().trim();
  if (v.includes("egg")) return "egg";
  if (
    v.includes("non") ||
    v.includes("chicken") ||
    v.includes("mutton") ||
    v.includes("fish") ||
    v.includes("prawn") ||
    v.includes("meat")
  ) {
    return "non_veg";
  }
  return "veg";
}

export function dedupeExtractedMenuItems(items: ExtractedMenuItem[]): ExtractedMenuItem[] {
  const byKey = new Map<string, ExtractedMenuItem>();
  for (const item of items) {
    const key = normalizeMenuItemKey(item.name);
    if (!key) continue;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, item);
      continue;
    }
    byKey.set(key, {
      ...prev,
      price: prev.price > 0 ? prev.price : item.price,
      category: prev.category !== "General" ? prev.category : item.category,
      description: prev.description || item.description,
    });
  }
  return Array.from(byKey.values());
}

export function normalizeMenuPhotoResponse(raw: unknown): ExtractedMenuItem[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as any).items)
      ? (raw as any).items
      : [];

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
    out.push({
      name,
      category,
      dietary_type,
      price: Math.round(priceNum * 100) / 100,
      description,
    });
  }
  return dedupeExtractedMenuItems(out);
}

export function buildMenuPhotoReviewItems(
  extracted: ExtractedMenuItem[],
  existingItems: Array<{ id: string; name: string; category?: string | null }>,
): MenuPhotoReviewItem[] {
  const deduped = dedupeExtractedMenuItems(extracted);
  const existingMap = new Map<string, string>();
  for (const ex of existingItems) {
    existingMap.set(normalizeMenuItemKey(ex.name), ex.id);
  }
  return deduped.map((it, idx) => {
    const existingId = existingMap.get(normalizeMenuItemKey(it.name));
    const isDuplicate = Boolean(existingId);
    return {
      ...it,
      id: `extract-item-${idx}-${it.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
      selected: !isDuplicate,
      isDuplicate,
      existingId,
    };
  });
}

/**
 * Maps an extracted menu item into upsertMenuItem input while enforcing
 * third-party pricing privacy: third-party uploads ALWAYS go to `pending_review`
 * with `vendor_price` only (never silently overwriting `guest_price`).
 * Passing `existingId` guarantees updates never create duplicate menu rows.
 */
export function toMenuItemUpsertPayload(input: {
  item: MenuPhotoReviewItem;
  propertyId: string;
  kitchenId: string;
  kitchenName: string;
  kitchenType: "in_house" | "third_party";
  isKitchenRole: boolean;
  sortOrder: number;
  existingIdOverride?: string;
}) {
  const { item, kitchenType, isKitchenRole } = input;
  const requiresApproval = kitchenType === "third_party" || isKitchenRole;
  const price = Math.max(0, Number(item.price) || 0);
  const dietaryLabel =
    item.dietary_type === "non_veg" ? "Non-Veg" : item.dietary_type === "egg" ? "Egg" : "Veg";

  return {
    id: input.existingIdOverride ?? item.existingId,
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
