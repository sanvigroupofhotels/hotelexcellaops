/**
 * CRM / Leads — server functions.
 *
 * Authoritative source for lead reads/writes.
 *
 * Public (no auth, used by Booking Engine):
 *   - upsertLeadFromBookingEngine
 *   - touchLead
 *
 * Authenticated (PMS users):
 *   - listLeads
 *   - getLead
 *   - listLeadActivities
 *   - updateLead
 *   - markLeadLost
 *   - reopenLead
 *
 * The phone column is UNIQUE on leads. Every "new inquiry" becomes a touch on
 * the existing row — including reopening a Lost lead back to Interested.
 * History lives in lead_activities only.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  mergeAttribution,
  resolveAttributionWindowDays,
  type AttributionPayload,
} from "@/lib/attribution";
import { normalizeOrThrow } from "@/lib/phone";
import { DEFAULT_ABANDON_MINUTES } from "@/lib/access-policy";
import { LEAD_STAGES, buildLeadReceptionWhatsappUrl } from "@/lib/whatsapp-inbox-tools";
import {
  DEFAULT_PROPERTY_ID,
  SUNRISE_INN_PROPERTY_ID,
  getPropertyDisplayName,
} from "@/lib/property-domain";

// ---------------------------------------------------------------------------
// Internal: email dispatcher (best-effort).
// Records every notification into crm_outbound_emails and marks it 'sent' or
// 'skipped'. Actual SMTP/Resend wiring can be enabled later — table is the
// source of truth for what would be sent.
// ---------------------------------------------------------------------------
export async function dispatchCrmEmail(opts: {
  leadId: string | null;
  propertyId?: string | null;
  event: "lead_created" | "lead_abandoned" | "lead_converted" | "lead_lost" | "lead_reopened";
  subject: string;
  bodyText: string;
  bodyHtml?: string;
}) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

  let resolvedPropertyId = (opts.propertyId ?? "").trim();
  if (!resolvedPropertyId && opts.leadId) {
    const { data: leadRow } = await supabaseAdmin
      .from("leads")
      .select("property_id")
      .eq("id", opts.leadId)
      .maybeSingle();
    resolvedPropertyId = String((leadRow as any)?.property_id ?? "").trim();
  }
  if (!resolvedPropertyId) {
    console.error("[dispatchCrmEmail] Refusing to enqueue CRM email without resolved property_id", {
      leadId: opts.leadId,
      event: opts.event,
      hasExplicitPropertyId: Boolean(opts.propertyId),
    });
    throw new Error("Unable to resolve property_id for CRM outbound email.");
  }

  // Read CRM settings for recipients + per-event toggles
  const { scopedSettingKey } = await import("@/lib/property-domain");
  const crmKey = scopedSettingKey("crm", resolvedPropertyId);
  const { data: row } = await supabaseAdmin
    .from("app_settings").select("value").eq("key", crmKey).maybeSingle();
  const cfg = (row?.value as any) ?? {};
  const toggleByEvent: Record<string, string> = {
    lead_created: "notify_on_lead",
    lead_abandoned: "notify_on_abandon",
    lead_converted: "notify_on_converted",
    lead_lost: "notify_on_lost",
    lead_reopened: "notify_on_lead",
  };
  const toggle = toggleByEvent[opts.event];
  const enabled = toggle ? cfg[toggle] !== false : true;

  const recipients: string[] = Array.isArray(cfg.notify_reception_emails)
    ? cfg.notify_reception_emails.filter((s: any) => typeof s === "string" && s.includes("@"))
    : [];
  // Always include the default sentinel if list is empty
  if (recipients.length === 0) recipients.push("hotelexcellaoperations@gmail.com");

  await supabaseAdmin.from("crm_outbound_emails").insert({
    lead_id: opts.leadId,
    property_id: resolvedPropertyId,
    event: opts.event,
    recipients,
    subject: opts.subject,
    body_text: opts.bodyText,
    body_html: opts.bodyHtml ?? null,
    status: enabled ? "queued" : "skipped",
  } as any);

  // Note: actual outbound delivery (Resend / SMTP) is wired separately.
  // Records remain status='queued' until the delivery worker is connected.
}

function resolveLeadPropertyId(propertyId?: string | null, roomTypeName?: string | null): string {
  const clean = (propertyId ?? "").trim();
  if (clean) return clean;
  const rt = (roomTypeName ?? "").toLowerCase();
  if (rt.includes("deluxe")) return SUNRISE_INN_PROPERTY_ID;
  return DEFAULT_PROPERTY_ID;
}

async function emitLeadInAppNotification(opts: {
  lead: any;
  propertyId: string;
  reopened: boolean;
  whatsappDispatchUrl: string;
}) {
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const l = opts.lead;
    const hotelName = getPropertyDisplayName(opts.propertyId);
    const title = opts.reopened ? `Lead Reopened · ${hotelName}` : `New Guest Enquiry · ${hotelName}`;
    const body = [
      `Guest: ${l.guest_name || "—"}`,
      `Phone: ${l.phone || "—"}`,
      l.check_in && l.check_out ? `Stay: ${l.check_in} → ${l.check_out}` : null,
      l.room_type_name ? `Room: ${l.room_type_name}` : null,
    ]
      .filter(Boolean)
      .join("\n");

    const { error } = await supabaseAdmin.from("notifications" as any).insert({
      type: "lead_created",
      title,
      body,
      entity_type: "lead",
      entity_id: l.id,
      entity_reference: l.phone,
      priority: "high",
      audience_role: "operations",
      property_id: opts.propertyId,
      status: "unread",
      metadata: {
        property_id: opts.propertyId,
        lead_id: l.id,
        guest_name: l.guest_name,
        phone: l.phone,
        check_in: l.check_in ?? null,
        check_out: l.check_out ?? null,
        source_channel: l.source_channel ?? "BookingEngine",
        url: `/whatsapp-inbox?leadId=${encodeURIComponent(l.id)}`,
        whatsapp_dispatch_url: opts.whatsappDispatchUrl,
      },
    } as any);
    if (error) console.warn("[lead notify]", error.message);
  } catch (e: any) {
    console.warn("[lead notify]", e?.message ?? e);
  }
}

function leadHumanSummary(l: any): string {
  const lines: string[] = [];
  lines.push(`Name : ${l.guest_name}`);
  lines.push(`Phone: ${l.phone}`);
  if (l.email) lines.push(`Email: ${l.email}`);
  if (l.check_in || l.check_out) lines.push(`Stay : ${l.check_in ?? "?"} → ${l.check_out ?? "?"}`);
  if (l.room_type_name) lines.push(`Room : ${l.room_type_name}`);
  if (l.adults || l.children) lines.push(`Guests: ${l.adults ?? 0} adults, ${l.children ?? 0} children`);
  if (l.estimated_total != null) lines.push(`Estimate: ₹${Number(l.estimated_total).toLocaleString("en-IN")}`);
  lines.push(`Source: ${l.source_channel ?? "BookingEngine"}`);
  lines.push(`Status: ${l.status}`);
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// upsertLeadFromBookingEngine  (PUBLIC, called from Booking Engine Step A)
//
// One row per mobile. If a row exists for this phone:
//   - If status = Lost  → reopen to Interested
//   - Otherwise         → update fields, refresh last_activity_at
// Triggers an email notification on every new lead OR reopened lead.
// ---------------------------------------------------------------------------
export const publicAttributionSchema = z
  .object({
    utm_source: z.string().max(120).nullable().optional(),
    utm_medium: z.string().max(120).nullable().optional(),
    utm_campaign: z.string().max(160).nullable().optional(),
    utm_content: z.string().max(160).nullable().optional(),
    utm_term: z.string().max(160).nullable().optional(),
    gclid: z.string().max(200).nullable().optional(),
    gbraid: z.string().max(200).nullable().optional(),
    wbraid: z.string().max(200).nullable().optional(),
    fbclid: z.string().max(200).nullable().optional(),
    ga_client_id: z.string().max(120).nullable().optional(),
    consent_analytics: z.boolean().nullable().optional(),
    consent_updated_at: z.string().max(40).nullable().optional(),
    captured_at: z.string().max(40).nullable().optional(),
    landing_path: z.string().max(200).nullable().optional(),
    referrer_host: z.string().max(120).nullable().optional(),
  })
  .nullable()
  .optional();

export const publicLeadInputSchema = z.object({
  guest_name: z.string().trim().min(2).max(120),
  phone: z.string().trim().min(8).max(20),
  email: z.string().trim().email().max(255).optional().or(z.literal("")),
  check_in: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  check_out: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  adults: z.number().int().min(0).max(60).optional(),
  children: z.number().int().min(0).max(40).optional(),
  rooms: z.number().int().min(1).max(20).optional(),
  room_type_name: z.string().trim().max(500).optional(),
  estimated_total: z.number().nonnegative().optional(),
  notes: z.string().max(2000).optional(),
  source_channel: z.enum(["BookingEngine", "WhatsApp", "Website"]).optional(),
  booking_id: z.string().uuid().optional(),
  property_id: z.string().trim().min(1).max(80).optional(),
  attribution: publicAttributionSchema,
});

export type PublicLeadInput = z.infer<typeof publicLeadInputSchema>;

export async function upsertPublicLeadServer(data: PublicLeadInput) {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const phone = normalizeOrThrow(data.phone);
    const propertyId = resolveLeadPropertyId(data.property_id, data.room_type_name);

    const { data: existing } = await supabaseAdmin
      .from("leads").select("*").eq("phone", phone).eq("property_id", propertyId).maybeSingle();

    const mergedAttribution = mergeAttribution(
      (existing?.attribution as AttributionPayload | null) ?? null,
      (data.attribution as AttributionPayload | null) ?? null,
      resolveAttributionWindowDays(),
    );

    const patch = {
      guest_name: data.guest_name,
      email: data.email || null,
      check_in: data.check_in ?? null,
      check_out: data.check_out ?? null,
      adults: data.adults ?? null,
      children: data.children ?? null,
      rooms: data.rooms ?? null,
      room_type_name: data.room_type_name ?? null,
      estimated_total: data.estimated_total ?? null,
      notes: data.notes ?? null,
      source_channel: data.source_channel ?? "BookingEngine",
      property_id: propertyId,
      last_activity_at: new Date().toISOString(),
      ...(mergedAttribution
        ? {
            attribution: mergedAttribution,
            attribution_captured_at: mergedAttribution.captured_at ?? new Date().toISOString(),
          }
        : {}),
      ...(data.booking_id ? { booking_id: data.booking_id } : {}),
    } as any;

    const whatsappDispatchUrl = buildLeadReceptionWhatsappUrl(
      { ...patch, phone, property_id: propertyId },
      getPropertyDisplayName(propertyId),
    );

    if (existing) {
      // If Converted, don't reopen — guest already has a booking.
      // Just refresh fields without changing status.
      if (existing.status === "Converted" && !data.booking_id) {
        // Anonymous browsing must never alter an already-booked guest's linked enquiry.
        return {
          lead_id: existing.id as string,
          status: existing.status as string,
          reopened: false,
          property_id: (existing.property_id as string) || propertyId,
          whatsapp_dispatch_url: whatsappDispatchUrl,
        };
      }
      // If Lost → reopen to Interested. Otherwise keep current status.
      const reopen = existing.status === "Lost";
      const next: any = { ...patch };
      if (reopen) {
        next.status = "Interested";
        next.lost_at = null;
        next.lost_reason = null;
        next.abandoned_at = null;
      } else if (existing.status === "Abandoned" || existing.status === "Converted") {
        next.status = "Interested";
        next.abandoned_at = null;
      }
      const { error: updateError } = await supabaseAdmin.from("leads").update(next).eq("id", existing.id);
      if (updateError) throw updateError;
      // Fire email + in-app alert if reopened
      if (reopen) {
        const { data: lead } = await supabaseAdmin.from("leads").select("*").eq("id", existing.id).single();
        await Promise.all([
          dispatchCrmEmail({
            leadId: existing.id,
            propertyId: (lead as any)?.property_id ?? propertyId,
            event: "lead_reopened",
            subject: `Lead reopened — ${data.guest_name} (${phone})`,
            bodyText: `Previously Lost lead is interested again.\n\n${leadHumanSummary(lead)}`,
          }),
          emitLeadInAppNotification({
            lead: lead ?? { id: existing.id, ...next, phone },
            propertyId,
            reopened: true,
            whatsappDispatchUrl,
          }),
        ]);
      }
      return {
        lead_id: existing.id as string,
        status: (next.status ?? existing.status) as string,
        reopened: reopen,
        property_id: propertyId,
        whatsapp_dispatch_url: whatsappDispatchUrl,
      };
    }

    // Insert new lead
    // Public requests have no auth.uid(); the customer-link trigger requires attribution.
    const { data: systemUser, error: systemError } = await supabaseAdmin.from("user_roles")
      .select("user_id").eq("role", "admin").limit(1).maybeSingle();
    if (systemError || !systemUser?.user_id) throw new Error("Guest enquiries are temporarily unavailable.");
    const { data: created, error } = await supabaseAdmin
      .from("leads")
      .insert({
        user_id: systemUser.user_id,
        guest_name: data.guest_name,
        phone,
        ...patch,
        status: "Interested",
      })
      .select("*")
      .single();
    if (error) throw new Error(error.message);

    await Promise.all([
      dispatchCrmEmail({
        leadId: created.id,
        propertyId: (created as any)?.property_id ?? propertyId,
        event: "lead_created",
        subject: `New lead — ${data.guest_name} (${phone})`,
        bodyText: `A new guest started a booking inquiry.\n\n${leadHumanSummary(created)}`,
      }),
      emitLeadInAppNotification({
        lead: created,
        propertyId,
        reopened: false,
        whatsappDispatchUrl,
      }),
    ]);

    return {
      lead_id: created.id as string,
      status: "Interested",
      reopened: false,
      property_id: propertyId,
      whatsapp_dispatch_url: whatsappDispatchUrl,
    };
}

export const upsertLeadFromBookingEngine = createServerFn({ method: "POST" })
  .inputValidator((input) => publicLeadInputSchema.parse(input))
  .handler(async ({ data }) => upsertPublicLeadServer(data));

// ---------------------------------------------------------------------------
// touchLead  (PUBLIC) — refresh last_activity_at on existing lead
// ---------------------------------------------------------------------------
export const touchLead = createServerFn({ method: "POST" })
  .inputValidator((input) => z.object({ phone: z.string().trim().min(8) }).parse(input))
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const phone = normalizeOrThrow(data.phone);
    await supabaseAdmin
      .from("leads")
      .update({ last_activity_at: new Date().toISOString() })
      .eq("phone", phone);
    return { ok: true };
  });

// ---------------------------------------------------------------------------
// listLeads (auth) — for Customers tabs
// ---------------------------------------------------------------------------
export const listLeads = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input?: { property_id?: string }) =>
    z.object({ property_id: z.string().optional() }).optional().parse(input),
  )
  .handler(async ({ data, context }) => {
    const propertyId = data?.property_id;
    const { data: leadRows, error } = await context.supabase
      .from("leads")
      .select("*, bookings:booking_id(property_id)")
      .order("last_activity_at", { ascending: false });
    if (error) throw new Error(error.message);
    let rows = (leadRows ?? []) as any[];
    if (propertyId && propertyId !== "all") {
      rows = rows.filter((l) => {
        const direct = l.property_id || l.bookings?.property_id;
        if (direct) return direct === propertyId;
        const rt = String(l.room_type_name ?? "").toLowerCase();
        if (rt.includes("deluxe")) return propertyId === SUNRISE_INN_PROPERTY_ID;
        if (rt.includes("oak") || rt.includes("mapple") || rt.includes("maple")) return propertyId === DEFAULT_PROPERTY_ID;
        return propertyId === DEFAULT_PROPERTY_ID;
      });
    }
    if (!rows.length) return [];
    const { data: stages, error: stageError } = await context.supabase.from("lead_activities")
      .select("lead_id,new_value").eq("field", "Inbox Stage")
      .in("lead_id", rows.map((l) => l.id)).order("created_at", { ascending: false });
    if (stageError) throw new Error(stageError.message);
    const latest = new Map<string, string | null>();
    for (const stage of stages ?? []) if (!latest.has(stage.lead_id)) latest.set(stage.lead_id, stage.new_value);
    return rows.map((l) => ({ ...l, inbox_stage: latest.get(l.id) ?? null }));
  });

export const getLead = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => z.object({ id: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { data: row, error } = await context.supabase
      .from("leads").select("*").eq("id", data.id).single();
    if (error) throw new Error(error.message);
    return row;
  });

export const listLeadActivities = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => z.object({ lead_id: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { data: rows, error } = await context.supabase
      .from("lead_activities").select("*")
      .eq("lead_id", data.lead_id)
      .order("created_at", { ascending: false });
    if (error) throw new Error(error.message);
    return rows ?? [];
  });

export const listLeadActivitiesByCustomer = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z.object({ customer_id: z.string().uuid(), property_id: z.string().optional().nullable() }).parse(input),
  )
  .handler(async ({ data, context }) => {
    let q = context.supabase
      .from("leads")
      .select("id")
      .eq("customer_id", data.customer_id);
    const pid = data.property_id?.trim();
    if (pid && pid !== "all") {
      q = q.eq("property_id", pid);
    }
    const { data: leads } = await q;
    const ids = (leads ?? []).map((l: any) => l.id);
    if (ids.length === 0) return [];
    const { data: rows, error } = await context.supabase
      .from("lead_activities").select("*")
      .in("lead_id", ids)
      .order("created_at", { ascending: false });
    if (error) throw new Error(error.message);
    return rows ?? [];
  });

// Append-only inbox history reuses the CRM trail; never overwrite guest notes.
export const linkInboxBooking = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => z.object({ lead_id: z.string().uuid(), booking_id: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const [leadResult, bookingResult] = await Promise.all([
      context.supabase.from("leads").select("phone,booking_id,property_id").eq("id", data.lead_id).single(),
      context.supabase.from("bookings").select("phone,customer_id,property_id").eq("id", data.booking_id).single(),
    ]);
    if (leadResult.error || bookingResult.error || !leadResult.data || !bookingResult.data) throw new Error("Booking or enquiry unavailable");
    if ((leadResult.data as any).property_id && (bookingResult.data as any).property_id && (leadResult.data as any).property_id !== (bookingResult.data as any).property_id) {
      throw new Error("Booking belongs to a different property than this enquiry");
    }
    if (normalizeOrThrow(leadResult.data.phone) !== normalizeOrThrow(bookingResult.data.phone ?? "")) throw new Error("Booking contact does not match enquiry");
    if (leadResult.data.booking_id && leadResult.data.booking_id !== data.booking_id) throw new Error("Enquiry already linked to a booking");
    const { error } = await context.supabase.from("leads").update({ booking_id: data.booking_id,
      customer_id: bookingResult.data.customer_id, status: "Converted", converted_at: new Date().toISOString(),
    }).eq("id", data.lead_id).or(`booking_id.is.null,booking_id.eq.${data.booking_id}`).select("id").single();
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const addInboxActivity = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => z.object({
    lead_id: z.string().uuid(),
    kind: z.enum(["stage", "note", "offer", "payment_link"]),
    value: z.string().trim().max(2000),
  }).superRefine((v, ctx) => {
    if (v.kind === "stage" && v.value && !LEAD_STAGES.some((s) => s === v.value))
      ctx.addIssue({ code: "custom", message: "Invalid enquiry stage" });
    if (v.kind === "note" && !v.value) ctx.addIssue({ code: "custom", message: "Enter a note" });
    if (v.kind === "offer" && (!Number.isFinite(Number(v.value)) || Number(v.value) <= 0))
      ctx.addIssue({ code: "custom", message: "Enter a valid direct price" });
    if (v.kind === "payment_link" && !v.value)
      ctx.addIssue({ code: "custom", message: "Payment link URL is required" });
  }).parse(input))
  .handler(async ({ data, context }) => {
    const { data: lead, error: leadError } = await context.supabase.from("leads")
      .select("id").eq("id", data.lead_id).single();
    if (leadError || !lead) throw new Error("Enquiry unavailable");
    const { data: actor } = await context.supabase.from("profiles").select("display_name").eq("id", context.userId).maybeSingle();
    const { error } = await context.supabase.from("lead_activities").insert({
      lead_id: lead.id, actor_id: context.userId, actor_name: actor?.display_name || "Front Desk",
      action:
        data.kind === "note"
          ? "internal_note"
          : data.kind === "offer"
            ? "direct_offer"
            : data.kind === "payment_link"
              ? "payment_link_generated"
              : "stage_changed",
      field:
        data.kind === "stage"
          ? "Inbox Stage"
          : data.kind === "offer"
            ? "Direct Offer"
            : data.kind === "payment_link"
              ? "Payment Link"
              : null,
      new_value: data.value || null,
      summary:
        data.kind === "note"
          ? data.value
          : data.kind === "offer"
            ? `Direct offer: ₹${data.value} incl. taxes`
            : data.kind === "payment_link"
              ? `Payment link generated: ${data.value}`
              : data.value || "Stage cleared",
    });
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const markLeadLost = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z.object({ id: z.string().uuid(), reason: z.string().trim().min(1).max(500) }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase
      .from("leads")
      .update({ status: "Lost", lost_at: new Date().toISOString(), lost_reason: data.reason })
      .eq("id", data.id);
    if (error) throw new Error(error.message);

    const { data: lead } = await context.supabase.from("leads").select("*").eq("id", data.id).single();
    if (lead) {
      await dispatchCrmEmail({
        leadId: data.id,
        propertyId: (lead as any)?.property_id ?? null,
        event: "lead_lost",
        subject: `Lead marked Lost — ${lead.guest_name}`,
        bodyText: `Reason: ${data.reason}\n\n${leadHumanSummary(lead)}`,
      });
    }
    return { ok: true };
  });

export const reopenLead = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => z.object({ id: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase
      .from("leads")
      .update({
        status: "Interested", lost_at: null, lost_reason: null, abandoned_at: null,
        last_activity_at: new Date().toISOString(),
      })
      .eq("id", data.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const updateLead = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z.object({
      id: z.string().uuid(),
      guest_name: z.string().trim().min(1).optional(),
      email: z.string().trim().email().nullable().optional(),
      check_in: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
      check_out: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
      adults: z.number().int().nullable().optional(),
      children: z.number().int().nullable().optional(),
      rooms: z.number().int().nullable().optional(),
      room_type_name: z.string().nullable().optional(),
      estimated_total: z.number().nullable().optional(),
      notes: z.string().nullable().optional(),
    }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { id, ...patch } = data;
    const { error } = await context.supabase
      .from("leads")
      .update({ ...patch, last_activity_at: new Date().toISOString() })
      .eq("id", id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

// ---------------------------------------------------------------------------
// CRM Settings
// ---------------------------------------------------------------------------
export const getCrmSettings = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input?: { property_id?: string | null }) => input ?? {})
  .handler(async ({ data: input, context }) => {
    const pid = input?.property_id?.trim() || DEFAULT_PROPERTY_ID;
    const { scopedSettingKey } = await import("@/lib/property-domain");
    const crmKey = scopedSettingKey("crm", pid === "all" ? DEFAULT_PROPERTY_ID : pid);
    const { data } = await context.supabase
      .from("app_settings").select("value").eq("key", crmKey).maybeSingle();
    const v: any = data?.value ?? {};
    return {
      abandon_minutes: Number(v.abandon_minutes ?? DEFAULT_ABANDON_MINUTES),
      notify_reception_emails: Array.isArray(v.notify_reception_emails)
        ? v.notify_reception_emails
        : (pid === DEFAULT_PROPERTY_ID ? ["hotelexcellaoperations@gmail.com"] : []),
      notify_on_lead: v.notify_on_lead !== false,
      notify_on_abandon: v.notify_on_abandon !== false,
      notify_on_converted: v.notify_on_converted === true,
      notify_on_lost: v.notify_on_lost === true,
    };
  });

export const updateCrmSettings = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z.object({
      property_id: z.string().min(1).optional(),
      abandon_minutes: z.number().int().min(1).max(1440),
      notify_reception_emails: z.array(z.string().email()).max(20),
      notify_on_lead: z.boolean(),
      notify_on_abandon: z.boolean(),
      notify_on_converted: z.boolean(),
      notify_on_lost: z.boolean(),
    }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const pid = data.property_id?.trim() || "";
    if (pid === "all") throw new Error("Please select a specific property to update CRM settings.");
    const { scopedSettingKey } = await import("@/lib/property-domain");
    const crmKey = scopedSettingKey("crm", pid || DEFAULT_PROPERTY_ID);
    const { property_id: _omit, ...payload } = data;
    const { error } = await context.supabase
      .from("app_settings")
      .upsert({ key: crmKey, value: payload as any }, { onConflict: "key" });
    if (error) throw new Error(error.message);
    return { ok: true };
  });
