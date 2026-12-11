/**
 * Shared canonical server-side Food Ordering engine used by both TanStack Start RPCs
 * (`/order-food`, Guest Portal) and public REST endpoints (`/api/public/food-menu`, `/api/public/food-orders`).
 * Always runs via `supabaseAdmin` with zero vendor markup or customer privacy leaks.
 */
import { z } from "zod";
import { normalizeOrThrow, phoneToWaDigits } from "@/lib/phone";
import { resolvePropertyBranding } from "@/lib/branding";
import { mergePropertyBranding, type PropertyBrandingRecord } from "@/lib/invoice-data";
import { canAccessFrontdeskData } from "@/lib/access-policy";
import {
  DEFAULT_PROPERTY_ID,
  DEFAULT_RECEPTION_PHONE,
  getPropertyDisplayName,
  scopedSettingKey,
} from "@/lib/property-domain";
import {
  buildGuestFoodWhatsAppMessage,
  buildGuestOrderStatusWhatsAppLink,
  buildGuestOrderStatusWhatsAppMessage,
  DEFAULT_FOOD_GST_PERCENT,
  FOOD_SAC_CODE,
  resolveMenuImageUrl,
  splitOrderByKitchen,
  type FoodOrderItemRow,
  type FoodOrderKotRow,
  type FoodOrderRow,
  type KitchenRow,
  type MenuItemRow,
} from "@/lib/food-ordering-core";

export const createPublicFoodOrderSchema = z.object({
  property_id: z.string().optional().default(DEFAULT_PROPERTY_ID),
  guest_name: z.string().trim().min(2).max(120),
  phone: z.string().trim().min(8).max(20),
  room_number: z.string().trim().max(24).optional().nullable(),
  notes: z.string().trim().max(400).optional().nullable(),
  source: z.enum(["order_food", "portal", "qr", "website", "whatsapp"]).optional().default("order_food"),
  booking_reference: z.string().trim().max(40).optional().nullable(),
  external_order_id: z.string().trim().max(120).optional().nullable(),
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
});

export type CreatePublicFoodOrderInput = z.infer<typeof createPublicFoodOrderSchema>;

function genOrderRef(prefix?: string | null, propertyId?: string | null): string {
  const rnd = Math.random().toString(36).slice(2, 6).toUpperCase();
  const tag = String(Date.now()).slice(-4);
  const clean = (prefix ?? "").replace(/-+$/, "").trim();
  const propTag = propertyId && propertyId !== DEFAULT_PROPERTY_ID && clean ? `${clean}-` : "HEX-";
  return `FO-${propTag}${tag}${rnd}`;
}

export async function fetchPublicFoodMenuServer(propertyIdInput?: string | null) {
  const propertyId = (propertyIdInput || "").trim() || DEFAULT_PROPERTY_ID;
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

  const catalogItems = ((items ?? []) as unknown as Array<Omit<MenuItemRow, "vendor_price">>).map((it) => ({
    ...it,
    resolved_image_url: resolveMenuImageUrl(it.image_url),
  }));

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
    items: catalogItems,
  };
}

export async function createCanonicalFoodOrderServer(rawData: CreatePublicFoodOrderInput) {
  const data = createPublicFoodOrderSchema.parse(rawData);
  const propertyId = data.property_id || DEFAULT_PROPERTY_ID;
  const isSecondary = propertyId !== DEFAULT_PROPERTY_ID;
  const phone = normalizeOrThrow(data.phone);
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

  const opsKey = scopedSettingKey("ops", propertyId);
  const brandKey = scopedSettingKey("branding", propertyId);

  // Idempotency guard for external website retries
  if (data.external_order_id) {
    const { data: existingOrder } = await supabaseAdmin
      .from("food_orders" as any)
      .select("*")
      .eq("property_id", propertyId)
      .eq("external_order_id", data.external_order_id)
      .maybeSingle();
    if (existingOrder) {
      const ord = existingOrder as unknown as FoodOrderRow;
      const [{ data: propRow }, { data: settingsRows }, { data: existingKots }, { data: existingItems }] =
        await Promise.all([
          supabaseAdmin.from("properties" as any).select("*").eq("id", propertyId).maybeSingle(),
          supabaseAdmin
            .from("app_settings" as any)
            .select("key,value")
            .in("key", isSecondary ? [brandKey] : ["branding"]),
          supabaseAdmin.from("food_order_kots" as any).select("*").eq("order_id", ord.id),
          supabaseAdmin.from("food_order_items" as any).select("*").eq("order_id", ord.id),
        ]);
      const brandRaw = ((settingsRows ?? []) as any[]).find((r: any) => r.key === brandKey || r.key === "branding")?.value ?? {};
      const resolvedBranding = mergePropertyBranding(
        resolvePropertyBranding(propertyId, brandRaw),
        (propRow ?? null) as PropertyBrandingRecord | null,
        propertyId,
        brandRaw,
      );
      const receptionWa = phoneToWaDigits(
        resolvedBranding.whatsapp_phone || resolvedBranding.phone || (isSecondary ? "" : DEFAULT_RECEPTION_PHONE),
      );
      const waText = buildGuestFoodWhatsAppMessage({
        hotelName: resolvedBranding.name || getPropertyDisplayName(propertyId),
        orderReference: ord.order_reference,
        roomNumber: ord.room_number,
        guestName: ord.guest_name,
        phone: ord.phone,
        items: ((existingItems ?? []) as unknown as FoodOrderItemRow[]).map((it) => ({
          quantity: it.quantity,
          item_name: it.item_name,
          guest_line_total: it.guest_line_total,
        })),
        subtotal: ord.subtotal,
        taxRate: ord.tax_rate,
        taxes: ord.taxes,
        total: ord.total,
        notes: ord.notes,
      });
      return {
        order: ord,
        kots: (existingKots ?? []) as unknown as FoodOrderKotRow[],
        guestWhatsappUrl: receptionWa ? `https://wa.me/${receptionWa}?text=${encodeURIComponent(waText)}` : null,
        deduplicated: true,
      };
    }
  }

  const itemIds = data.items.map((i) => i.menu_item_id);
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
      external_order_id: data.external_order_id || null,
    } as any)
    .select()
    .single();
  if (orderErr) throw new Error(orderErr.message);
  const order = createdOrder as unknown as FoodOrderRow;

  const createdKots: FoodOrderKotRow[] = [];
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
    createdKots.push(kotData as unknown as FoodOrderKotRow);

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
        source: data.source,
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
    deduplicated: false,
  };
}

/**
 * Generates a guest WhatsApp status update URL server-side without returning raw guest mobile numbers.
 * Enforces privacy: third-party kitchen accounts cannot retrieve or dispatch guest WhatsApp links.
 */
export async function generateKotGuestWhatsAppLinkServer(opts: {
  kotId: string;
  stage: "preparing" | "ready" | "delivered";
  callerRoles: string[];
}) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data: kotRow, error: kotErr } = await supabaseAdmin
    .from("food_order_kots" as any)
    .select("*")
    .eq("id", opts.kotId)
    .single();
  if (kotErr || !kotRow) throw new Error("KOT ticket not found.");
  const kot = kotRow as unknown as FoodOrderKotRow;

  const [{ data: kitchenRow }, { data: orderRow }, { data: kotItems }, { data: propRow }] =
    await Promise.all([
      supabaseAdmin.from("kitchens" as any).select("id,kitchen_type,name").eq("id", kot.kitchen_id).single(),
      supabaseAdmin.from("food_orders" as any).select("id,phone,guest_name,room_number,order_reference").eq("id", kot.order_id).single(),
      supabaseAdmin.from("food_order_items" as any).select("item_name,quantity").eq("kot_id", kot.id),
      supabaseAdmin.from("properties" as any).select("id,name").eq("id", kot.property_id).maybeSingle(),
    ]);

  const kitchenType = (kitchenRow as any)?.kitchen_type ?? "in_house";
  const isFrontdesk = canAccessFrontdeskData(opts.callerRoles);
  if (!isFrontdesk && kitchenType !== "in_house") {
    throw new Error("Guest contact details are restricted for third-party kitchens. Front Office dispatches guest updates.");
  }

  const order = orderRow as unknown as Pick<FoodOrderRow, "id" | "phone" | "guest_name" | "room_number" | "order_reference">;
  const hotelName = (propRow as any)?.name || getPropertyDisplayName(kot.property_id);
  const itemSummary = ((kotItems ?? []) as unknown as Array<{ item_name: string; quantity: number }>)
    .map((it) => `${it.quantity}× ${it.item_name}`)
    .slice(0, 5)
    .join(", ");

  const msg = buildGuestOrderStatusWhatsAppMessage({
    hotelName,
    orderReference: order.order_reference,
    roomNumber: order.room_number,
    guestName: order.guest_name,
    status: opts.stage,
    itemSummary,
  });
  const whatsappUrl = buildGuestOrderStatusWhatsAppLink(order.phone, msg);
  if (!whatsappUrl) throw new Error("No valid guest mobile number on file for this order.");

  const nowIso = new Date().toISOString();
  const patch: Record<string, string> = { updated_at: nowIso };
  if (opts.stage === "preparing") patch.guest_notified_preparing_at = nowIso;
  if (opts.stage === "ready") patch.guest_notified_ready_at = nowIso;
  await supabaseAdmin.from("food_order_kots" as any).update(patch).eq("id", kot.id);

  return { whatsappUrl, notifiedAt: nowIso };
}

export const WEBSITE_BRIDGE_CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, apikey, x-website-order-key",
} as const;

/**
 * Matches external website / cron bridge callers using standard `apikey` header
 * against `SUPABASE_PUBLISHABLE_KEY` or optional `WEBSITE_ORDER_API_KEY`.
 */
export function isWebsiteBridgeAuthorized(request: Request, env: Record<string, string | undefined> = process.env): boolean {
  const provided = (request.headers.get("apikey") || request.headers.get("x-website-order-key") || "").trim();
  if (!provided) return false;
  const candidates = [env.SUPABASE_PUBLISHABLE_KEY, env.WEBSITE_ORDER_API_KEY]
    .map((v) => (v ?? "").trim())
    .filter(Boolean);
  return candidates.includes(provided);
}
