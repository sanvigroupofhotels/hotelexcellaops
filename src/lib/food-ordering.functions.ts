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
  fetchPublicFoodOrderStatusServer,
  generateKotGuestWhatsAppLinkServer,
  getVendorPayoutLedgerServer,
  publicFoodOrderStatusSchema,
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

export const getPublicFoodOrderStatusFn = createServerFn({ method: "POST" })
  .inputValidator((input) => publicFoodOrderStatusSchema.parse(input))
  .handler(async ({ data }) => {
    return fetchPublicFoodOrderStatusServer(data);
  });

export const createPublicFoodOrderFn = createServerFn({ method: "POST" })
  .inputValidator((input) => createPublicFoodOrderSchema.parse(input))
  .handler(async ({ data }) => {
    return createCanonicalFoodOrderServer(data, { enforceOrderingHours: true });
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
    let callerRoles: string[] = [];
    let assignedPropertyId: string | null = null;

    const req = getRequest();
    const authHeader = req?.headers?.get("authorization") ?? "";
    if (authHeader.startsWith("Bearer ")) {
      const token = authHeader.slice(7).trim();
      if (token) {
        const { data: userRes } = await supabaseAdmin.auth.getUser(token);
        if (userRes?.user?.id) {
          const [{ data: roleRows }, { data: prof }] = await Promise.all([
            supabaseAdmin.from("user_roles").select("role").eq("user_id", userRes.user.id),
            supabaseAdmin.from("profiles").select("display_name,email,assigned_property_id").eq("id", userRes.user.id).maybeSingle(),
          ]);
          callerRoles = ((roleRows ?? []) as Array<{ role: string }>).map((r) => r.role);
          assignedPropertyId = (prof as any)?.assigned_property_id ?? null;
          if (canAccessFrontdeskData(callerRoles)) {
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
      callerRoles,
      assignedPropertyId,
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
        .select("display_name,email,assigned_kitchen_id,assigned_property_id")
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
      assignedPropertyId: (prof as any)?.assigned_property_id ?? null,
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
        .select("display_name,email,assigned_kitchen_id,assigned_property_id")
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
      assignedPropertyId: (prof as any)?.assigned_property_id ?? null,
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
    const [{ data: roleRows, error: roleErr }, { data: prof }] = await Promise.all([
      context.supabase.from("user_roles").select("role").eq("user_id", context.userId),
      context.supabase
        .from("profiles")
        .select("assigned_kitchen_id,assigned_property_id")
        .eq("id", context.userId)
        .maybeSingle(),
    ]);
    if (roleErr) throw new Error(roleErr.message);
    const callerRoles = ((roleRows ?? []) as Array<{ role: string }>).map((r) => r.role);

    return generateKotGuestWhatsAppLinkServer({
      kotId: data.kot_id,
      stage: data.stage,
      callerRoles,
      assignedKitchenId: (prof as any)?.assigned_kitchen_id ?? null,
      assignedPropertyId: (prof as any)?.assigned_property_id ?? null,
    });
  });

export const getPortalFoodOrdersFn = createServerFn({ method: "GET" })
  .inputValidator((input) => z.object({ token: z.string().min(6) }).parse(input))
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { resolvePortalRef } = await import("@/lib/portal.functions");
    let bookingId: string;
    try {
      const resolved = await resolvePortalRef(data.token, { purpose: "polling" });
      bookingId = String((resolved.booking as any)?.id ?? "");
      if (!bookingId) return [];
    } catch {
      return [];
    }
    const { data: orders } = await supabaseAdmin
      .from("food_orders" as any)
      .select("id,order_reference,room_number,subtotal,tax_rate,taxes,total,status,folio_charge_id,folio_posted_at,created_at")
      .eq("booking_id", bookingId)
      .order("created_at", { ascending: false })
      .limit(10);
    const orderRows = (orders ?? []) as unknown as Array<Partial<FoodOrderRow> & { id: string }>;
    if (orderRows.length === 0) return [];
    const orderIds = orderRows.map((o) => o.id);
    const [{ data: items }, { data: kots }] = await Promise.all([
      supabaseAdmin
        .from("food_order_items" as any)
        .select("order_id,kot_id,item_name,quantity,guest_line_total")
        .in("order_id", orderIds),
      supabaseAdmin
        .from("food_order_kots" as any)
        .select("id,order_id,kot_reference,status,created_at")
        .in("order_id", orderIds),
    ]);

    const kotsByOrder = new Map<string, Array<{ id: string; kot_reference: string; status: string }>>();
    const cancelledKotIds = new Set<string>();
    for (const k of (kots ?? []) as unknown as Array<{ id: string; order_id: string; kot_reference: string; status: string }>) {
      if (k.status === "cancelled") cancelledKotIds.add(k.id);
      const arr = kotsByOrder.get(k.order_id) ?? [];
      arr.push({ id: k.id, kot_reference: k.kot_reference, status: k.status });
      kotsByOrder.set(k.order_id, arr);
    }

    const itemsByOrder = new Map<string, Array<{ item_name: string; quantity: number; guest_line_total?: number }>>();
    for (const it of (items ?? []) as unknown as Array<{ order_id: string; kot_id?: string | null; item_name: string; quantity: number; guest_line_total?: number }>) {
      // Filter out items belonging to cancelled KOTs so the guest never sees cancelled items on their active summary
      if (it.kot_id && cancelledKotIds.has(it.kot_id)) continue;
      const arr = itemsByOrder.get(it.order_id) ?? [];
      arr.push({ item_name: it.item_name, quantity: it.quantity, guest_line_total: it.guest_line_total });
      itemsByOrder.set(it.order_id, arr);
    }
    return orderRows.map((o) => ({
      ...o,
      kots: kotsByOrder.get(o.id) ?? [],
      items: itemsByOrder.get(o.id) ?? [],
    }));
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

/**
 * Vendor-safe payout ledger for `/kitchen` "My Payouts" tab.
 * Exposes settlement period, date, UTR/reference, KOT count, and amount paid —
 * strictly hiding hotel margins and guest selling prices.
 */
export const getVendorPayoutLedgerFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input?: { property_id?: string | null; kitchen_id?: string | null }) =>
    z
      .object({
        property_id: z.string().trim().optional().nullable(),
        kitchen_id: z.string().uuid().optional().nullable(),
      })
      .parse(input ?? {}),
  )
  .handler(async ({ data, context }) => {
    const [{ data: roleRows, error: roleErr }, { data: profile }] = await Promise.all([
      context.supabase.from("user_roles").select("role").eq("user_id", context.userId),
      context.supabase
        .from("profiles")
        .select("assigned_kitchen_id,assigned_property_id")
        .eq("id", context.userId)
        .maybeSingle(),
    ]);
    if (roleErr) throw new Error(roleErr.message);
    const callerRoles = ((roleRows ?? []) as Array<{ role: string }>).map((r) => r.role);

    return getVendorPayoutLedgerServer({
      propertyId: data.property_id ?? null,
      kitchenId: data.kitchen_id ?? null,
      callerRoles,
      assignedKitchenId: (profile as any)?.assigned_kitchen_id ?? null,
      assignedPropertyId: (profile as any)?.assigned_property_id ?? null,
    });
  });
