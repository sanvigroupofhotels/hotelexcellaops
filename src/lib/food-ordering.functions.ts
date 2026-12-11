/**
 * Public, Portal & Kitchen server functions for Multi-Kitchen Food Ordering.
 * Delegates canonical catalog & order execution to `food-ordering-server.ts`.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { DEFAULT_PROPERTY_ID } from "@/lib/property-domain";
import type { FoodOrderRow } from "@/lib/food-ordering-core";
import {
  createCanonicalFoodOrderServer,
  createPublicFoodOrderSchema,
  fetchPublicFoodMenuServer,
  generateKotGuestWhatsAppLinkServer,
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
