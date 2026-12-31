import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  buildMenuReassignmentPlan,
  type ReassignableKitchen,
  type ReassignableMenuItem,
} from "@/lib/menu-reassignment";

export interface ReassignMenuItemsResult {
  movedCount: number;
  skippedCount: number;
  failedIds: string[];
  failedReasons: string[];
  destinationKitchenId: string;
  destinationKitchenName: string;
  sourceKitchenNames: string[];
}

export async function executeMenuReassignmentServer(input: {
  callerSupabase: any;
  supabaseAdmin: any;
  userId: string;
  actorLabel: string;
  propertyId: string;
  destinationKitchenId: string;
  itemIds: string[];
}): Promise<ReassignMenuItemsResult> {
  const cleanPropertyId = input.propertyId.trim();
  if (!cleanPropertyId || cleanPropertyId === "all") {
    throw new Error("A specific hotel property_id is required.");
  }

  const [{ data: roleRows, error: roleErr }, { data: hasAccess, error: accessErr }] =
    await Promise.all([
      input.supabaseAdmin
        .from("user_roles")
        .select("role")
        .eq("user_id", input.userId),
      input.callerSupabase.rpc("has_property_access", {
        p_property_id: cleanPropertyId,
      }),
    ]);

  if (roleErr) throw roleErr;
  if (accessErr) throw accessErr;

  const roles = ((roleRows ?? []) as Array<{ role?: string | null }>).map((r) =>
    String(r.role ?? "").trim().toLowerCase(),
  );
  const effectiveRole = roles.includes("admin")
    ? "admin"
    : roles.includes("owner")
      ? "owner"
      : roles[0] ?? null;

  const uniqueItemIds = Array.from(new Set(input.itemIds));
  const [{ data: kitchenRows, error: kErr }, { data: itemRows, error: iErr }] =
    await Promise.all([
      input.supabaseAdmin
        .from("kitchens")
        .select("id, property_id, name, kitchen_type")
        .eq("property_id", cleanPropertyId),
      input.supabaseAdmin
        .from("menu_items")
        .select("id, property_id, kitchen_id, name, category, guest_price, pricing_status")
        .in("id", uniqueItemIds),
    ]);

  if (kErr) throw kErr;
  if (iErr) throw iErr;

  const kitchens = (kitchenRows ?? []) as ReassignableKitchen[];
  const kitchensById = new Map<string, ReassignableKitchen>(kitchens.map((k) => [k.id, k]));
  let destKitchen = kitchensById.get(input.destinationKitchenId);
  if (!destKitchen) {
    const { data: foreignDest } = await input.supabaseAdmin
      .from("kitchens")
      .select("id, property_id, name, kitchen_type")
      .eq("id", input.destinationKitchenId)
      .maybeSingle();
    destKitchen = (foreignDest ?? undefined) as ReassignableKitchen | undefined;
  }

  const foundItems = (itemRows ?? []) as ReassignableMenuItem[];
  if (foundItems.length !== uniqueItemIds.length) {
    throw new Error("One or more selected menu items could not be found.");
  }

  const plan = buildMenuReassignmentPlan({
    propertyId: cleanPropertyId,
    actorId: input.userId,
    actorLabel: input.actorLabel,
    actorRole: effectiveRole,
    hasPropertyAccess: Boolean(hasAccess),
    destinationKitchen: destKitchen,
    kitchensById,
    items: foundItems,
  });

  if (plan.movableItems.length === 0) {
    return {
      movedCount: 0,
      skippedCount: plan.skippedSameKitchenIds.length,
      failedIds: [],
      failedReasons: [],
      destinationKitchenId: plan.destinationKitchen.id,
      destinationKitchenName: plan.destinationKitchen.name,
      sourceKitchenNames: plan.sourceKitchenNames,
    };
  }

  const movedItems: ReassignableMenuItem[] = [];
  const failedIds: string[] = [];
  const failedReasons: string[] = [];

  for (const item of plan.movableItems) {
    const { data: updatedRow, error: updErr } = await input.supabaseAdmin
      .from("menu_items")
      .update(plan.updatePayload)
      .eq("id", item.id)
      .eq("property_id", cleanPropertyId)
      .eq("kitchen_id", item.kitchen_id)
      .select("id")
      .maybeSingle();

    if (updErr) {
      failedIds.push(item.id);
      failedReasons.push(`${item.name}: ${updErr.message}`);
    } else if (!updatedRow) {
      failedIds.push(item.id);
      failedReasons.push(`${item.name}: Modified concurrently by another user.`);
    } else {
      movedItems.push(item);
    }
  }

  if (movedItems.length > 0) {
    const auditMetadata = {
      ...plan.auditEntry.metadata,
      moved_count: movedItems.length,
      failed_count: failedIds.length,
      moved_items: movedItems.map((m) => ({
        id: m.id,
        name: m.name,
        from_kitchen_id: m.kitchen_id,
      })),
    };
    const { error: auditErr } = await input.supabaseAdmin.from("activity_log").insert({
      action: plan.auditEntry.action,
      page: "/menu",
      source: "staff_portal",
      entity_type: plan.auditEntry.entity_type,
      entity_id: movedItems.length === 1 ? movedItems[0].id : null,
      property_id: plan.auditEntry.property_id,
      property_key: plan.auditEntry.property_id,
      actor_id: plan.auditEntry.user_id,
      actor_name: input.actorLabel,
      summary: `Moved ${movedItems.length} menu item${movedItems.length === 1 ? "" : "s"} from ${plan.sourceKitchenNames.join(", ")} to ${plan.destinationKitchen.name} by ${input.actorLabel}`,
      metadata: auditMetadata,
    });
    if (auditErr) {
      const rollbackFailedIds: string[] = [];
      let rolledBackCount = 0;
      for (const moved of movedItems) {
        const { data: rbRow, error: rbErr } = await input.supabaseAdmin
          .from("menu_items")
          .update({
            kitchen_id: moved.kitchen_id,
            updated_at: new Date().toISOString(),
          })
          .eq("id", moved.id)
          .eq("property_id", cleanPropertyId)
          .eq("kitchen_id", plan.destinationKitchen.id)
          .select("id")
          .maybeSingle();
        if (rbErr || !rbRow) {
          rollbackFailedIds.push(moved.id);
        } else {
          rolledBackCount += 1;
        }
      }
      const rbSuffix =
        rollbackFailedIds.length > 0
          ? ` Rollback failed for ${rollbackFailedIds.join(", ")}.`
          : "";
      throw new Error(
        `Audit log failed (${auditErr.message}); rolled back ${rolledBackCount}/${movedItems.length} moved item(s).${rbSuffix}`,
      );
    }
  }

  return {
    movedCount: movedItems.length,
    skippedCount: plan.skippedSameKitchenIds.length,
    failedIds,
    failedReasons,
    destinationKitchenId: plan.destinationKitchen.id,
    destinationKitchenName: plan.destinationKitchen.name,
    sourceKitchenNames: plan.sourceKitchenNames,
  };
}

export const reassignMenuItemsKitchenFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        propertyId: z.string().trim().min(1),
        destinationKitchenId: z.string().uuid(),
        itemIds: z.array(z.string().uuid()).min(1).max(500),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const callerSupabase = (context as any).supabase;
    const userId = (context as any).userId as string;
    const userEmail = String((context as any).userEmail ?? "").trim();
    const actorLabel = userEmail || userId;

    return executeMenuReassignmentServer({
      callerSupabase,
      supabaseAdmin,
      userId,
      actorLabel,
      propertyId: data.propertyId,
      destinationKitchenId: data.destinationKitchenId,
      itemIds: data.itemIds,
    });
  });
