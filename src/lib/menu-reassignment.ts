export interface ReassignableKitchen {
  id: string;
  property_id: string;
  name: string;
  kitchen_type: string;
}

export interface ReassignableMenuItem {
  id: string;
  property_id: string;
  kitchen_id: string;
  name: string;
  category?: string;
  guest_price?: number | null;
  pricing_status?: string;
}

export interface MenuReassignmentPlan {
  propertyId: string;
  destinationKitchen: ReassignableKitchen;
  movableItems: ReassignableMenuItem[];
  skippedSameKitchenIds: string[];
  sourceKitchenNames: string[];
  updatePayload: {
    kitchen_id: string;
    updated_at: string;
  };
  auditEntry: {
    action: "menu_items_reassigned";
    entity_type: "menu_item";
    property_id: string;
    user_id: string;
    notes: string;
    metadata: {
      moved_at: string;
      actor_id: string;
      actor_label: string;
      source_kitchen_ids: string[];
      source_kitchen_names: string[];
      destination_kitchen_id: string;
      destination_kitchen_name: string;
      moved_count: number;
      skipped_count: number;
      moved_items: Array<{ id: string; name: string; from_kitchen_id: string }>;
    };
  };
}

const ALLOWED_ADMIN_ROLES = new Set(["admin", "owner"]);

export function isAuthorizedMenuReassignRole(role: string | null | undefined): boolean {
  const clean = String(role ?? "").trim().toLowerCase();
  if (!clean || clean === "kitchen" || clean === "kitchen_vendor") return false;
  return ALLOWED_ADMIN_ROLES.has(clean);
}

export function buildMenuReassignmentPlan(input: {
  propertyId: string;
  actorId: string;
  actorLabel: string;
  actorRole: string | null | undefined;
  hasPropertyAccess: boolean;
  destinationKitchen: ReassignableKitchen | null | undefined;
  kitchensById: Map<string, ReassignableKitchen>;
  items: ReassignableMenuItem[];
  nowIso?: string;
}): MenuReassignmentPlan {
  const propertyId = String(input.propertyId ?? "").trim();
  if (!propertyId || propertyId === "all") {
    throw new Error("A specific hotel property_id is required.");
  }
  if (!isAuthorizedMenuReassignRole(input.actorRole) || !input.hasPropertyAccess) {
    throw new Error("Forbidden: only authorized hotel administrators can reassign menu items.");
  }
  const dest = input.destinationKitchen;
  if (!dest) {
    throw new Error("Destination kitchen not found.");
  }
  if (dest.property_id !== propertyId) {
    throw new Error("Forbidden: destination kitchen belongs to a different property.");
  }
  if (!input.items.length) {
    throw new Error("Select at least one menu item to reassign.");
  }

  const movableItems: ReassignableMenuItem[] = [];
  const skippedSameKitchenIds: string[] = [];
  const sourceKitchenIdsSet = new Set<string>();
  const sourceKitchenNamesSet = new Set<string>();

  for (const item of input.items) {
    if (item.property_id !== propertyId) {
      throw new Error(`Forbidden: menu item "${item.name}" belongs to a different property.`);
    }
    const srcKitchen = input.kitchensById.get(item.kitchen_id);
    if (!srcKitchen || srcKitchen.property_id !== propertyId) {
      throw new Error(
        `Forbidden: source kitchen for "${item.name}" is missing or belongs to a different property.`,
      );
    }
    if (item.kitchen_id === dest.id) {
      skippedSameKitchenIds.push(item.id);
      continue;
    }
    movableItems.push(item);
    sourceKitchenIdsSet.add(item.kitchen_id);
    sourceKitchenNamesSet.add(srcKitchen?.name ?? item.kitchen_id);
  }

  const nowIso = input.nowIso ?? new Date().toISOString();
  const sourceKitchenNames = Array.from(sourceKitchenNamesSet);
  const sourceLabel = sourceKitchenNames.length > 0 ? sourceKitchenNames.join(", ") : "Unknown";

  return {
    propertyId,
    destinationKitchen: dest,
    movableItems,
    skippedSameKitchenIds,
    sourceKitchenNames,
    updatePayload: {
      kitchen_id: dest.id,
      updated_at: nowIso,
    },
    auditEntry: {
      action: "menu_items_reassigned",
      entity_type: "menu_item",
      property_id: propertyId,
      user_id: input.actorId,
      notes: `Moved ${movableItems.length} menu item${movableItems.length === 1 ? "" : "s"} from ${sourceLabel} to ${dest.name} by ${input.actorLabel}`,
      metadata: {
        moved_at: nowIso,
        actor_id: input.actorId,
        actor_label: input.actorLabel,
        source_kitchen_ids: Array.from(sourceKitchenIdsSet),
        source_kitchen_names: sourceKitchenNames,
        destination_kitchen_id: dest.id,
        destination_kitchen_name: dest.name,
        moved_count: movableItems.length,
        skipped_count: skippedSameKitchenIds.length,
        moved_items: movableItems.map((m) => ({
          id: m.id,
          name: m.name,
          from_kitchen_id: m.kitchen_id,
        })),
      },
    },
  };
}

export type DishSaveWithReassignmentResult =
  | { outcome: "saved" }
  | { outcome: "moved_only"; destinationKitchenName: string }
  | { outcome: "moved_and_saved"; destinationKitchenName: string }
  | {
      outcome: "partial_moved_save_failed";
      destinationKitchenId: string;
      destinationKitchenName: string;
      saveErrorMessage: string;
    };

export async function saveDishWithOptionalReassignment(input: {
  itemId?: string;
  currentKitchenId: string;
  currentKitchenName: string;
  targetKitchenId?: string;
  canReassignKitchen: boolean;
  fieldsChanged: boolean;
  onReassign: (itemId: string, destKitchenId: string) => Promise<{ destinationKitchenName: string }>;
  upsertDish: (kitchenId: string, kitchenName: string) => Promise<void>;
}): Promise<DishSaveWithReassignmentResult> {
  const kitchenChanged = Boolean(
    input.itemId &&
      input.canReassignKitchen &&
      input.targetKitchenId &&
      input.targetKitchenId !== input.currentKitchenId,
  );

  if (!kitchenChanged) {
    await input.upsertDish(input.currentKitchenId, input.currentKitchenName);
    return { outcome: "saved" };
  }

  const targetKitchenId = input.targetKitchenId!;
  const reassignRes = await input.onReassign(input.itemId!, targetKitchenId);
  if (!input.fieldsChanged) {
    return {
      outcome: "moved_only",
      destinationKitchenName: reassignRes.destinationKitchenName,
    };
  }

  try {
    await input.upsertDish(targetKitchenId, reassignRes.destinationKitchenName);
    return {
      outcome: "moved_and_saved",
      destinationKitchenName: reassignRes.destinationKitchenName,
    };
  } catch (err: any) {
    return {
      outcome: "partial_moved_save_failed",
      destinationKitchenId: targetKitchenId,
      destinationKitchenName: reassignRes.destinationKitchenName,
      saveErrorMessage: err?.message || "Could not save dish details",
    };
  }
}
