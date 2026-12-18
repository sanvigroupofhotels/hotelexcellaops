import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";

/** Verify protected roles using the authenticated caller, never email claims. */
export async function assertCopilotAuditAdmin(client: Pick<SupabaseClient<Database>, "rpc">): Promise<void> {
  const { data, error } = await client.rpc("is_admin");
  if (error || !data) throw new Error("Forbidden: Admin or Owner access required");
}