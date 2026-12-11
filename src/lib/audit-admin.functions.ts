import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  assertSuperAdmin,
  isAuditSuperAdminEmail,
  restoreAuditEntryServer,
  softDeleteAuditEntryServer,
} from "@/lib/audit-admin-policy";

export {
  assertSuperAdmin,
  isAuditSuperAdminEmail,
  restoreAuditEntryServer,
  softDeleteAuditEntryServer,
};

const TARGET_INPUT_Z = z.object({
  target: z.enum(["activity_log", "booking_activities", "booking_payment_activities"]),
  id: z.string().uuid(),
});

async function resolveAuthenticatedUser(context: { userId: string }) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data, error } = await supabaseAdmin.auth.admin.getUserById(context.userId);
  if (error) throw new Error(error.message);
  return {
    supabaseAdmin,
    user: data?.user ? { id: data.user.id, email: data.user.email ?? null } : null,
  };
}

export const softDeleteAuditEntryFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => TARGET_INPUT_Z.parse(input))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin, user } = await resolveAuthenticatedUser(context);
    return softDeleteAuditEntryServer(data, user, supabaseAdmin);
  });

export const restoreAuditEntryFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => TARGET_INPUT_Z.parse(input))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin, user } = await resolveAuthenticatedUser(context);
    return restoreAuditEntryServer(data, user, supabaseAdmin);
  });
