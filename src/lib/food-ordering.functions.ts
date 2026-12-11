/**
 * Public & Portal server functions for Multi-Kitchen Food Ordering (`/order-food`).
 * Runs via supabaseAdmin with strict Zod validation so guests see ONLY approved,
 * in-stock dishes and orders never depend on WhatsApp completion to persist.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { normalizeOrThrow, phoneToWaDigits } from "@/lib/phone";
import { resolvePropertyBranding } from "@/lib/branding";
import { mergePropertyBranding, type PropertyBrandingRecord } from "@/lib/invoice-data";
import {
  DEFAULT_PROPERTY_ID,
  DEFAULT_RECEPTION_PHONE,
  getPropertyDisplayName,
  scopedSettingKey,
} from "@/lib/property-domain";
import {
  buildGuestFoodWhatsAppMessage,
  DEFAULT_FOOD_GST_PERCENT,
  FOOD_SAC_CODE,
  splitOrderByKitchen,
  type FoodOrderRow,
  type KitchenRow,
  type MenuItemRow,
} from "@/lib/food-ordering-core";

function genOrderRef(prefix?: string | null, propertyId?: string | null): string {
  const rnd = Math.random().toString(36).slice(2, 6).toUpperCase();
  const tag = String(Date.now()).slice(-4);
  const clean = (prefix ?? "").replace(/-+$/, "").trim();
  const propTag = propertyId && propertyId !== DEFAULT_PROPERTY_ID && clean ? `${clean}-` : "HEX-";
  return `FO-${propTag}${tag}${rnd}`;
}

export const getPublicFoodMenuFn = createServerFn({ method: "GET" })
  .inputValidator((input: { property_id?: string } | undefined) =>
    z.object({ property_id: z.string().optional().default(DEFAULT_PROPERTY_ID) }).parse(input ?? {}),
  )
  .handler(async ({ data }) => {
    const propertyId = data.property_id || DEFAULT_PROPERTY_ID;
    const isSecondary = propertyId !== DEFAULT_PROPERTY_ID;
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const settingKeys = isSecondary
      ? [scopedSettingKey("branding", propertyId), scopedSettingKey("ops", propertyId)]
      : ["hotel", "branding", "ops"];

    const [{ data: propRow }, { data: settingsRows }, { data: kitchens }, { data: items }] =
      await Promise.all([
        supabaseAdmin.from("properties" as any).select("*").eq("id", propertyId).maybeSingle(),
        supabaseAdmin.from("app_settings" as any).select("key,value").in("key", settingKeys),
        supabaseAdmin
          .from("kitchens" as any)
          .select("id,property_id,name,kitchen_type,active")
          .eq("property_id", propertyId)
          .eq("active", true)
          .order("created_at", { ascending: true }),
        supabaseAdmin
          .from("menu_items" as any)
          .select("id,property_id,kitchen_id,sort_order,dietary_type,category,name,description,image_url,in_stock,guest_price,pricing_status")
          .eq("property_id", propertyId)
          .eq("in_stock", true)
          .eq("pricing_status", "approved")
          .not("guest_price", "is", null)
          .order("sort_order", { ascending: true })
          .order("category", { ascending: true })
          .order("name", { ascending: true }),
      ]);

    const settings: Record<string, any> = {};
    for (const r of (settingsRows ?? []) as any[]) settings[r.key] = r.value;
    const brandingRaw = settings[scopedSettingKey("branding", propertyId)] ?? settings.branding ?? {};
    const opsRaw = settings[scopedSettingKey("ops", propertyId)] ?? settings.ops ?? {};
    const resolved = mergePropertyBranding(
      resolvePropertyBranding(propertyId, brandingRaw),
      (propRow ?? null) as PropertyBrandingRecord | null,
      propertyId,
      brandingRaw,
    );
    const foodTaxPctRaw = Number(opsRaw.food_tax_rate_percent);
    const foodTaxPercent =
      Number.isFinite(foodTaxPctRaw) && foodTaxPctRaw >= 0 && foodTaxPctRaw <= 100
        ? foodTaxPctRaw
        : DEFAULT_FOOD_GST_PERCENT;

    return {
      property: {
        id: propertyId,
        name: resolved.name || getPropertyDisplayName(propertyId),
        phone: resolved.whatsapp_phone || resolved.phone || (isSecondary ? "" : DEFAULT_RECEPTION_PHONE),
        logoUrl: resolved.logo_url || null,
        foodTaxPercent,
        foodTaxRate: foodTaxPercent / 100,
      },
      kitchens: (kitchens ?? []) as unknown as Array<Pick<KitchenRow, "id" | "property_id" | "name" | "kitchen_type" | "active">>,
      items: (items ?? []) as unknown as Array<Omit<MenuItemRow, "vendor_price">>,
    };
  });

export const createPublicFoodOrderFn = createServerFn({ method: "POST" })
  .inputValidator((input) =>
    z
      .object({
        property_id: z.string().optional().default(DEFAULT_PROPERTY_ID),
        guest_name: z.string().trim().min(2).max(120),
        phone: z.string().trim().min(8).max(20),
        room_number: z.string().trim().max(24).optional().nullable(),
        notes: z.string().trim().max(400).optional().nullable(),
        source: z.enum(["order_food", "portal", "qr"]).optional().default("order_food"),
        booking_reference: z.string().trim().max(40).optional().nullable(),
        items: z
          .array(
            z.object({
              menu_item_id: z.string().uuid(),
              quantity: z.number().int().min(1).max(50),
              notes: z.string().trim().max(200).optional().nullable(),
            }),
          )
          .min(1)
          .max(60),
      })
      .parse(input),
  )
  .handler(async ({ data }) => {
    const propertyId = data.property_id || DEFAULT_PROPERTY_ID;
    const isSecondary = propertyId !== DEFAULT_PROPERTY_ID;
    const phone = normalizeOrThrow(data.phone);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const itemIds = data.items.map((i) => i.menu_item_id);
    const opsKey = scopedSettingKey("ops", propertyId);
    const brandKey = scopedSettingKey("branding", propertyId);

    const [{ data: propRow }, { data: settingsRows }, { data: kitchenRows }, { data: menuRows }] =
      await Promise.all([
        supabaseAdmin.from("properties" as any).select("*").eq("id", propertyId).maybeSingle(),
        supabaseAdmin
          .from("app_settings" as any)
          .select("key,value")
          .in("key", isSecondary ? [opsKey, brandKey] : ["ops", "branding"]),
        supabaseAdmin.from("kitchens" as any).select("*").eq("property_id", propertyId),
        supabaseAdmin.from("menu_items" as any).select("*").eq("property_id", propertyId).in("id", itemIds),
      ]);

    const settings: Record<string, any> = {};
    for (const r of (settingsRows ?? []) as any[]) settings[r.key] = r.value;
    const opsRaw = settings[opsKey] ?? settings.ops ?? {};
    const brandRaw = settings[brandKey] ?? settings.branding ?? {};
    const foodTaxPctRaw = Number(opsRaw.food_tax_rate_percent);
    const foodTaxRate =
      Number.isFinite(foodTaxPctRaw) && foodTaxPctRaw >= 0 && foodTaxPctRaw <= 100
        ? foodTaxPctRaw / 100
        : DEFAULT_FOOD_GST_PERCENT / 100;

    const kitchensById = new Map(((kitchenRows ?? []) as unknown as KitchenRow[]).map((k) => [k.id, k]));
    const menuById = new Map(((menuRows ?? []) as unknown as MenuItemRow[]).map((m) => [m.id, m]));

    const cart = data.items.map((req) => {
      const menuItem = menuById.get(req.menu_item_id);
      if (!menuItem) throw new Error("One or more selected menu items could not be found.");
      return { menuItem, quantity: req.quantity, notes: req.notes };
    });

    const split = splitOrderByKitchen(cart, kitchensById, foodTaxRate);

    // Best-effort link to an active Checked-In stay (by booking ref, room number, or phone)
    let matchedBookingId: string | null = null;
    if (data.booking_reference) {
      const { data: bByRef } = await supabaseAdmin
        .from("bookings")
        .select("id")
        .eq("property_id", propertyId)
        .eq("booking_reference", data.booking_reference)
        .is("deleted_at", null)
        .maybeSingle();
      matchedBookingId = bByRef?.id ?? null;
    }
    if (!matchedBookingId && data.room_number?.trim()) {
      const { data: roomRow } = await supabaseAdmin
        .from("rooms")
        .select("id")
        .eq("property_id", propertyId)
        .ilike("room_number", data.room_number.trim())
        .maybeSingle();
      if (roomRow?.id) {
        const { data: itemMatch } = await supabaseAdmin
          .from("booking_items")
          .select("booking_id, bookings!inner(id,status,property_id,deleted_at)")
          .eq("assigned_room_id", roomRow.id)
          .eq("item_status", "Checked-In")
          .eq("bookings.property_id", propertyId)
          .is("bookings.deleted_at", null)
          .limit(1)
          .maybeSingle();
        matchedBookingId = (itemMatch as any)?.booking_id ?? null;
      }
    }
    if (!matchedBookingId) {
      const last10 = phone.replace(/\D/g, "").slice(-10);
      if (last10.length === 10) {
        const { data: phoneBookings } = await supabaseAdmin
          .from("bookings")
          .select("id,phone")
          .eq("property_id", propertyId)
          .eq("status", "Checked-In")
          .is("deleted_at", null)
          .ilike("phone", `%${last10}`);
        matchedBookingId = phoneBookings?.[0]?.id ?? null;
      }
    }

    const orderReference = genOrderRef((propRow as any)?.booking_prefix, propertyId);
    const { data: createdOrder, error: orderErr } = await supabaseAdmin
      .from("food_orders" as any)
      .insert({
        property_id: propertyId,
        order_reference: orderReference,
        booking_id: matchedBookingId,
        room_number: data.room_number?.trim() || null,
        guest_name: data.guest_name.trim(),
        phone,
        notes: data.notes?.trim() || null,
        subtotal: split.subtotal,
        tax_rate: split.taxRate,
        taxes: split.taxes,
        total: split.total,
        status: "new",
        source: data.source,
      } as any)
      .select()
      .single();
    if (orderErr) throw new Error(orderErr.message);
    const order = createdOrder as unknown as FoodOrderRow;

    const createdKots: any[] = [];
    for (let idx = 0; idx < split.kots.length; idx++) {
      const k = split.kots[idx];
      const kotRef = split.kots.length > 1 ? `${orderReference}-K${idx + 1}` : orderReference;
      const { data: kotData, error: kotErr } = await supabaseAdmin
        .from("food_order_kots" as any)
        .insert({
          order_id: order.id,
          property_id: propertyId,
          kitchen_id: k.kitchen.id,
          kot_reference: kotRef,
          order_reference: orderReference,
          room_number: order.room_number,
          guest_name: order.guest_name,
          order_notes: order.notes,
          status: "new",
          vendor_subtotal: k.vendor_subtotal,
          vendor_tax: k.vendor_tax,
          vendor_total: k.vendor_total,
          guest_subtotal: k.guest_subtotal,
        } as any)
        .select()
        .single();
      if (kotErr) throw new Error(kotErr.message);
      createdKots.push(kotData);

      const { error: itemErr } = await supabaseAdmin.from("food_order_items" as any).insert(
        k.items.map((it) => ({
          order_id: order.id,
          kot_id: (kotData as any).id,
          menu_item_id: it.menuItem.id,
          item_name: it.menuItem.name,
          category: it.menuItem.category,
          dietary_type: it.menuItem.dietary_type,
          quantity: it.quantity,
          vendor_unit_price: it.vendor_unit_price,
          guest_unit_price: it.guest_unit_price,
          vendor_line_total: it.vendor_line_total,
          guest_line_total: it.guest_line_total,
          notes: it.notes,
        })) as any,
      );
      if (itemErr) throw new Error(itemErr.message);
    }

    const resolvedBranding = mergePropertyBranding(
      resolvePropertyBranding(propertyId, brandRaw),
      (propRow ?? null) as PropertyBrandingRecord | null,
      propertyId,
      brandRaw,
    );
    const hotelName = resolvedBranding.name || getPropertyDisplayName(propertyId);
    const itemSummary = split.kots
      .flatMap((k) => k.items)
      .map((it) => `${it.quantity}× ${it.menuItem.name}`)
      .slice(0, 6)
      .join(", ");

    // Fire real-time multi-channel notification for Admin, FO, and Kitchen
    await supabaseAdmin
      .from("notifications" as any)
      .insert({
        type: "food_order_created",
        title: `Food Order · ${order.room_number ? `Room ${order.room_number}` : order.guest_name} (#${orderReference})`,
        body: [
          `Guest: ${order.guest_name} (${phone})`,
          `Items: ${itemSummary}`,
          `Total: ₹${Math.round(order.total)} (incl. SAC ${FOOD_SAC_CODE} GST)`,
          order.notes ? `Notes: ${order.notes}` : null,
        ]
          .filter(Boolean)
          .join("\n"),
        entity_type: "food_order",
        entity_id: order.id,
        entity_reference: orderReference,
        priority: "high",
        audience_role: "operations",
        property_id: propertyId,
        status: "unread",
        metadata: {
          order_id: order.id,
          order_reference: orderReference,
          booking_id: matchedBookingId,
          room_number: order.room_number,
          property_id: propertyId,
          total: order.total,
          kitchen_ids: split.kots.map((k) => k.kitchen.id),
        },
      } as any)
      .then(({ error }: any) => {
        if (error) console.warn("[food_order notify]", error.message);
      });

    const receptionWa = phoneToWaDigits(
      resolvedBranding.whatsapp_phone || resolvedBranding.phone || (isSecondary ? "" : DEFAULT_RECEPTION_PHONE),
    );
    const flatItems = split.kots.flatMap((k) =>
      k.items.map((it) => ({
        quantity: it.quantity,
        item_name: it.menuItem.name,
        guest_line_total: it.guest_line_total,
      })),
    );
    const waText = buildGuestFoodWhatsAppMessage({
      hotelName,
      orderReference,
      roomNumber: order.room_number,
      guestName: order.guest_name,
      phone,
      items: flatItems,
      subtotal: split.subtotal,
      taxRate: split.taxRate,
      taxes: split.taxes,
      total: split.total,
      notes: order.notes,
    });

    return {
      order,
      kots: createdKots,
      guestWhatsappUrl: receptionWa ? `https://wa.me/${receptionWa}?text=${encodeURIComponent(waText)}` : null,
    };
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
