/**
 * Public, Portal & Kitchen server functions for Multi-Kitchen Food Ordering.
 * Delegates canonical catalog & order execution to `food-ordering-server.ts`.
 */
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { canAccessFrontdeskData, hasAdministratorAccess } from "@/lib/access-policy";
import { DEFAULT_PROPERTY_ID } from "@/lib/property-domain";
import type { FoodOrderRow } from "@/lib/food-ordering-core";
import {
  adjustKotItemsServer,
  cancelFoodOrderServer,
  cloneMenuFromPropertyServer,
  createCanonicalFoodOrderServer,
  createPublicFoodOrderSchema,
  fetchPublicFoodMenuServer,
  generateKotGuestWhatsAppLinkServer,
  rejectKotOutOfStockServer,
  settleVendorWithExpenseServer,
} from "@/lib/food-ordering-server";

export const getPublicFoodMenuFn = createServerFn({ method: "GET" })
  .inputValidator((input: { property_id?: string } | undefined) =>
    z.object({ property_id: z.string().optional().default(DEFAULT_PROPERTY_ID) }).parse(input ?? {}),
  )
  .handler(async ({ data }) => {
    return fetchPublicFoodMenuServer(data.property_id);
  });

export const createPublicFoodOrderFn = createServerFn({ method: "POST" })
  .inputValidator((input) => createPublicFoodOrderSchema.parse(input))
  .handler(async ({ data }) => {
    return createCanonicalFoodOrderServer(data);
  });

/**
 * Clones approved menu items from a source property (e.g. Hotel Excella) into
 * another property's kitchen (e.g. Hotel The Sunrise Inn). Admin/Owner only.
 */
export const cloneMenuFromPropertyFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z
      .object({
        sourcePropertyId: z.string().trim().min(1).default(DEFAULT_PROPERTY_ID),
        targetPropertyId: z.string().trim().min(1),
        targetKitchenId: z.string().uuid(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { data: roleRows, error: roleErr } = await context.supabase
      .from("user_roles")
      .select("role")
      .eq("user_id", context.userId);
    if (roleErr) throw new Error(roleErr.message);
    const roles = ((roleRows ?? []) as Array<{ role: string }>).map((r) => r.role);
    if (!hasAdministratorAccess(roles)) {
      throw new Error("Forbidden: Only Owner or Admin can clone menus across properties.");
    }
    return cloneMenuFromPropertyServer(data);
  });

/**
 * Cancels a food order and atomically rolls back any linked `booking_charges` row.
 * - Authenticated Front Desk / Admin staff: allowed prior to physical delivery with a reason.
 * - Guest / anonymous callers: allowed ONLY within 120 seconds of `created_at` with matching `order_reference`.
 */
export const cancelFoodOrderFn = createServerFn({ method: "POST" })
  .inputValidator((input) =>
    z
      .object({
        order_id: z.string().uuid(),
        order_reference: z.string().trim().optional().nullable(),
        reason: z.string().trim().max(300).optional().nullable(),
      })
      .parse(input),
  )
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    let isStaffOrAdmin = false;
    let actorName: string | null = null;

    const req = getRequest();
    const authHeader = req?.headers?.get("authorization") ?? "";
    if (authHeader.startsWith("Bearer ")) {
      const token = authHeader.slice(7).trim();
      if (token) {
        const { data: userRes } = await supabaseAdmin.auth.getUser(token);
        if (userRes?.user?.id) {
          const [{ data: roleRows }, { data: prof }] = await Promise.all([
            supabaseAdmin.from("user_roles").select("role").eq("user_id", userRes.user.id),
            supabaseAdmin.from("profiles").select("display_name,email").eq("id", userRes.user.id).maybeSingle(),
          ]);
          const roles = ((roleRows ?? []) as Array<{ role: string }>).map((r) => r.role);
          if (canAccessFrontdeskData(roles)) {
            isStaffOrAdmin = true;
            actorName = (prof as any)?.display_name || (prof as any)?.email || "Front Desk";
          }
        }
      }
    }

    return cancelFoodOrderServer({
      orderId: data.order_id,
      orderReference: data.order_reference,
      reason: data.reason,
      isStaffOrAdmin,
      actorName,
    });
  });

/**
 * Strict Kitchen-only item quantity adjustment & removal.
 * Recalculates KOT + order totals and syncs linked `booking_charges` unit_price & notes.
 */
export const adjustKotItemsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z
      .object({
        kot_id: z.string().uuid(),
        updates: z
          .array(
            z.object({
              item_id: z.string().uuid(),
              quantity: z.number().int().min(0).max(50),
            }),
          )
          .min(1)
          .max(60),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const [{ data: roleRows, error: roleErr }, { data: prof }] = await Promise.all([
      context.supabase.from("user_roles").select("role").eq("user_id", context.userId),
      supabaseAdmin
        .from("profiles")
        .select("display_name,email,assigned_kitchen_id")
        .eq("id", context.userId)
        .maybeSingle(),
    ]);
    if (roleErr) throw new Error(roleErr.message);
    const callerRoles = ((roleRows ?? []) as Array<{ role: string }>).map((r) => r.role);

    return adjustKotItemsServer({
      kotId: data.kot_id,
      updates: data.updates,
      callerRoles,
      assignedKitchenId: (prof as any)?.assigned_kitchen_id ?? null,
      actorName: (prof as any)?.display_name || (prof as any)?.email || "Kitchen",
    });
  });

export const rejectKotOutOfStockFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z
      .object({
        kot_id: z.string().uuid(),
        reason: z.string().trim().min(2).max(240),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const [{ data: roleRows, error: roleErr }, { data: prof }] = await Promise.all([
      context.supabase.from("user_roles").select("role").eq("user_id", context.userId),
      supabaseAdmin
        .from("profiles")
        .select("display_name,email,assigned_kitchen_id")
        .eq("id", context.userId)
        .maybeSingle(),
    ]);
    if (roleErr) throw new Error(roleErr.message);
    const callerRoles = ((roleRows ?? []) as Array<{ role: string }>).map((r) => r.role);

    return rejectKotOutOfStockServer({
      kotId: data.kot_id,
      reason: data.reason,
      callerRoles,
      assignedKitchenId: (prof as any)?.assigned_kitchen_id ?? null,
      actorName: (prof as any)?.display_name || (prof as any)?.email || "Kitchen",
    });
  });

/**
 * Generates a guest WhatsApp status update URL cleanly without returning guest phone
 * numbers to third-party kitchens.
 */
export const getKotGuestWhatsAppLinkFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z
      .object({
        kot_id: z.string().uuid(),
        stage: z.enum(["preparing", "ready", "delivered"]),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { data: roleRows, error: roleErr } = await context.supabase
      .from("user_roles")
      .select("role")
      .eq("user_id", context.userId);
    if (roleErr) throw new Error(roleErr.message);
    const callerRoles = ((roleRows ?? []) as Array<{ role: string }>).map((r) => r.role);

    return generateKotGuestWhatsAppLinkServer({
      kotId: data.kot_id,
      stage: data.stage,
      callerRoles,
    });
  });

export const getPortalFoodOrdersFn = createServerFn({ method: "GET" })
  .inputValidator((input) => z.object({ token: z.string().min(8) }).parse(input))
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: tok } = await supabaseAdmin
      .from("booking_tokens")
      .select("booking_id,expires_at")
      .eq("token", data.token)
      .maybeSingle();
    if (!tok || (tok.expires_at && new Date(tok.expires_at).getTime() < Date.now())) {
      return [];
    }
    const { data: orders } = await supabaseAdmin
      .from("food_orders" as any)
      .select("id,order_reference,room_number,subtotal,tax_rate,taxes,total,status,folio_charge_id,folio_posted_at,created_at")
      .eq("booking_id", tok.booking_id)
      .order("created_at", { ascending: false })
      .limit(10);
    const orderRows = (orders ?? []) as unknown as Array<Partial<FoodOrderRow> & { id: string }>;
    if (orderRows.length === 0) return [];
    const { data: items } = await supabaseAdmin
      .from("food_order_items" as any)
      .select("order_id,item_name,quantity")
      .in("order_id", orderRows.map((o) => o.id));
    const itemsByOrder = new Map<string, Array<{ item_name: string; quantity: number }>>();
    for (const it of (items ?? []) as unknown as Array<{ order_id: string; item_name: string; quantity: number }>) {
      const arr = itemsByOrder.get(it.order_id) ?? [];
      arr.push({ item_name: it.item_name, quantity: it.quantity });
      itemsByOrder.set(it.order_id, arr);
    }
    return orderRows.map((o) => ({ ...o, items: itemsByOrder.get(o.id) ?? [] }));
  });

/**
 * Atomic UPI / Bank Transfer vendor settlement (settlement row + finance_expenses + KOT lock
 * in one SECURITY DEFINER transaction). Uses the caller's authenticated client, so the SQL role
 * guard (`can_access_frontdesk_data()` + property access) applies and reception staff no longer
 * hit the `finance_expenses` is_admin() RLS error (42501).
 */
export const settleVendorWithExpenseServerFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z
      .object({
        propertyId: z.string().trim().min(1),
        kitchenId: z.string().uuid(),
        kotIds: z.array(z.string().uuid()).min(1).max(500),
        amountPaid: z.number().positive(),
        paymentMode: z.enum(["UPI", "Bank Transfer"]),
        paymentReference: z.string().trim().min(2).max(120),
        staffId: z.string().uuid().optional().nullable(),
        staffName: z.string().trim().max(120).optional().nullable(),
        notes: z.string().trim().max(400).optional().nullable(),
        occurredAt: z.string().trim().max(40).optional().nullable(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    return settleVendorWithExpenseServer(context.supabase as any, {
      ...data,
      createdBy: context.userId,
    });
  });
