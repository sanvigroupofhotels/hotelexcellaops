import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export const LIFECYCLE_EVENT_STAGES = [
  "abandoned_enquiry",
  "pre_arrival",
  "win_back_90d",
] as const;

export const LIFECYCLE_EVENT_STATUSES = ["sent", "dismissed"] as const;

export type LifecycleEventStage = (typeof LIFECYCLE_EVENT_STAGES)[number];
export type LifecycleEventStatus = (typeof LIFECYCLE_EVENT_STATUSES)[number];

export interface LifecycleFollowupEventRow {
  id: string;
  property_id: string;
  stage: LifecycleEventStage;
  entity_key: string;
  status: LifecycleEventStatus;
  acted_by: string | null;
  acted_at: string;
  note: string | null;
}

function isMissingLifecycleTableError(err: any): boolean {
  const msg = String(err?.message ?? err?.details ?? "").toLowerCase();
  return (
    msg.includes("lifecycle_followup_events") &&
    (msg.includes("does not exist") || msg.includes("could not find"))
  );
}

async function assertStrictPropertyAccess(supabase: any, propertyId: string): Promise<string> {
  const pid = (propertyId ?? "").trim();
  if (!pid || pid === "all") {
    throw new Error("A specific property_id is required.");
  }
  const { data, error } = await supabase.rpc("has_property_access", { _property_id: pid });
  if (error || !data) {
    throw new Error("Forbidden — no access to this property.");
  }
  return pid;
}

export const listLifecycleFollowupEventsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({ propertyId: z.string().trim().min(1) }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const ctxSupabase = (context as any).supabase;
    const pid = await assertStrictPropertyAccess(ctxSupabase, data.propertyId);

    const { data: rows, error } = await ctxSupabase
      .from("lifecycle_followup_events")
      .select("*")
      .eq("property_id", pid)
      .order("acted_at", { ascending: false })
      .limit(500);

    if (error) {
      if (isMissingLifecycleTableError(error)) return [] as LifecycleFollowupEventRow[];
      throw error;
    }
    return (rows ?? []) as LifecycleFollowupEventRow[];
  });

export const recordLifecycleFollowupEventFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        propertyId: z.string().trim().min(1),
        stage: z.enum(LIFECYCLE_EVENT_STAGES),
        entityKey: z.string().trim().min(1).max(200),
        status: z.enum(LIFECYCLE_EVENT_STATUSES),
        note: z.string().trim().max(500).optional(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const ctxSupabase = (context as any).supabase;
    const userId = (context as any).userId as string;
    const pid = await assertStrictPropertyAccess(ctxSupabase, data.propertyId);

    const { data: row, error } = await ctxSupabase
      .from("lifecycle_followup_events")
      .upsert(
        {
          property_id: pid,
          stage: data.stage,
          entity_key: data.entityKey,
          status: data.status,
          acted_by: userId,
          acted_at: new Date().toISOString(),
          note: data.note ?? null,
        },
        { onConflict: "property_id,stage,entity_key" },
      )
      .select("*")
      .single();

    if (error) {
      if (isMissingLifecycleTableError(error)) {
        return { persisted: false, reason: "table_not_migrated" as const };
      }
      throw error;
    }

    return { persisted: true, row: row as LifecycleFollowupEventRow };
  });
